// openai-provider.ts — OpenAI LLM provider implementation for realm agent.
// Requires openai >= 4.0.0 as an optional peer dependency (npm install openai).
import {
  WorkflowError,
  chooseAutoOneLifetime,
  normalizeCacheAuto,
  validateAgentSubmission,
  type CacheChoice,
  type JsonSchema,
  type RequestEndpoint,
  type StructuredOutputMeta,
  type UsageRecord,
} from '@sensigo/realm';
import {
  ToolCapableLlmProvider,
  endpointOf,
  openAiExplicitCacheModel,
  responseModel,
  type AutoStepRule,
  type CallCacheChoice,
  type PromptCacheRequest,
  type ProviderCapabilities,
} from './llm-provider.js';
import type {
  ToolCallRecord,
  ToolDefinition,
  ToolExecutor,
  StepWithToolsResult,
} from '../mcp/mcp-extensions.js';
import {
  classBError,
  sanitizeError,
  serializeToolResult,
  parseNamespacedId,
  extractJsonObject,
  rejectAfter,
  buildSystemPrompt,
  renderSubmissionProblems,
  extractHttpStatus,
  extractApiErrorFields,
  sha256Hex,
  sendUnderGatewayRule,
  type CacheFieldMemory,
  driveCreate,
  clientRetries,
  type ModelResend,
  makeCountingFetch,
  type LlmClock,
  type WireCounters,
  attachBilledUsage,
  passedSnippet,
  toolErrorForModel,
} from './agent-utils.js';
import { openAiEndedEarly, refuseEndedEarly, type EndedEarly } from './answer-end.js';
import {
  carryTexts,
  newCallTexts,
  openAiAnsweredText,
  openAiSentText,
  pushAnswered,
  trackSend,
  type CallTexts,
  type ModelTextReport,
} from './model-text.js';

/**
 * Short alias so every `rawCreate` fits on ONE line — the issue-#401 source rail greps providers
 * for `.create(` and requires `rawCreate =` on the SAME line; a wrapped call would make the rail
 * stop matching, and a source-text guard that stops matching does not fail, it stops guarding
 * (the #189 purge-guard lesson).
 */
type Rec = Record<string, unknown>;

/**
 * Issue #313: the schema name OpenAI requires on `response_format.json_schema`. Must match
 * `[a-zA-Z0-9_-]{1,64}`; it is an identifier for the schema, never shown to the model as content.
 */
const JSON_SCHEMA_NAME = 'realm_step_output';

/**
 * Issue #600 PR 2 (B4) — the OpenAI SDK's own default address (`openai` 6.48.0, `client.js:151`):
 * a request through a client whose `baseURL` is anything else went to a custom endpoint. The o1
 * provider imports this one; there is no second copy.
 */
export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

/**
 * Caching 3-B (D2; B2, D4.6-10, -11) — one step's OpenAI cache plan. With a split
 * (`cachePrefixChars`), `head` is the prompt's first n characters, and `key` — the SHA-256 of the
 * head's UTF-8 bytes, 64 lowercase hex, the record's `prefix_sha256` — is set only when the key is
 * sent: on OpenAI's own endpoint under every setting but `off` (`off` is honoured); on a custom
 * endpoint only for a setting the operator STATED, other than `off` (the runner's default sends it
 * none); never for a head with no non-space character (every such step would share one key). A
 * provider built without a setting (a host constructing it directly) reads as the runner's default,
 * `auto`. Every request of one step carries the same key.
 */
export interface OpenAiCachePlan {
  head: string;
  key?: string;
}

export function openAiCachePlan(
  prompt: string,
  cachePrefixChars: number | undefined,
  endpoint: RequestEndpoint,
  promptCache: PromptCacheRequest | undefined,
): OpenAiCachePlan | undefined {
  if (cachePrefixChars === undefined) return undefined;
  const head = prompt.slice(0, cachePrefixChars);
  const value = promptCache?.value ?? 'auto';
  const stated = promptCache?.source === 'stated';
  const send = /\S/.test(head) && value !== 'off' && (endpoint === 'default' || stated);
  return send ? { head, key: sha256Hex(head) } : { head };
}

/** #896 (A1): the one lifetime Realm can ask OpenAI for on Chat Completions, in seconds. */
export const OPENAI_EXPLICIT_LIFETIME_S = 1800;

/** #896: an explicit cache mark on one text part. It never carries a `ttl` (refused on Chat). */
function markedPart(text: string): Rec {
  return { type: 'text', text, prompt_cache_breakpoint: { mode: 'explicit' } };
}

/**
 * #896 unit A (A1, A2) — a single-shot body with OpenAI's explicit cache controls, for a request in
 * the set (the `openai` provider, OpenAI's own address, {@link openAiExplicitCacheModel}). Under
 * `off`: explicit mode with no mark, which writes and reads nothing (measured). Otherwise: explicit
 * mode with the 30-minute lifetime, so only up to the marks is written; the system text as one
 * marked part (it is never blank); and the prompt in 3-B's shapes — head and tail both with text:
 * two parts, the head marked; a blank tail: one marked part, the whole text; a blank head, or no
 * split: the plain string. Only the system text and the prompt are shaped; the JSON retry's turns
 * after them go as they are, so every re-send carries the same options and marks.
 */
export function withExplicitCache(body: Rec, plan: OpenAiCachePlan | undefined, off: boolean): Rec {
  if (off) return { ...body, prompt_cache_options: { mode: 'explicit' } };
  const [system, user, ...rest] = body['messages'] as Array<{ role: string; content: string }>;
  let prompt: unknown = user!.content;
  if (plan !== undefined && /\S/.test(plan.head)) {
    const tail = user!.content.slice(plan.head.length);
    prompt = /\S/.test(tail)
      ? [markedPart(plan.head), { type: 'text', text: tail }]
      : [markedPart(user!.content)];
  }
  return {
    ...body,
    prompt_cache_options: { mode: 'explicit', ttl: '30m' },
    messages: [
      { ...system!, content: [markedPart(system!.content)] },
      { ...user!, content: prompt },
      ...rest,
    ],
  };
}

/** #896: whether a message's content (as sent) carries an explicit cache mark. */
function carriesMark(message: unknown): boolean {
  const content = (message as { content?: unknown } | undefined)?.content;
  return (
    Array.isArray(content) &&
    content.some((part) => (part as { prompt_cache_breakpoint?: unknown }).prompt_cache_breakpoint)
  );
}

/** Caching 3-B (D2): a Chat Completions body with the plan's key, when it is sent. */
export function withCacheKey(
  body: Record<string, unknown>,
  plan: OpenAiCachePlan | undefined,
): Record<string, unknown> {
  return plan?.key !== undefined ? { ...body, prompt_cache_key: plan.key } : body;
}

/**
 * Caching 3-B (A6, D2) — the facts of one OpenAI request, read off the body SENT: with a plan (the
 * step's prompt was split), the head's digest and length; on every request (3-M A-0), a digest per
 * part (the system text, the prompt part, the tools and the response format where the body has
 * them), the key when it went out, and whether strict did. The prompt part is the head with a plan,
 * else `promptText`: the step's prompt as the provider was given it (a repair attempt's carries the
 * feedback), never a message read back — o1 folds the system text into its one user message, and
 * its JSON retry's second message is the model's own answer. `cache_requested` stays
 * `provider_rules`: the key is a hint, not an ask (D4.6-9). #896: on a body with explicit marks,
 * `cache_marked` also names the marked system text and prompt head.
 */
export function openAiSplitFacts(
  body: Record<string, unknown>,
  plan: OpenAiCachePlan | undefined,
  systemText: string,
  promptText: string,
): Partial<UsageRecord> {
  const keySent = typeof body['prompt_cache_key'] === 'string';
  // #896: what carried a mark or the key, from the body sent: the system text, the prompt's head.
  const messages = (body['messages'] ?? []) as unknown[];
  const marked = [
    ...(carriesMark(messages[0]) ? (['system'] as const) : []),
    ...(carriesMark(messages[1]) ? (['prompt'] as const) : []),
    ...(keySent ? (['key'] as const) : []),
  ];
  const tools = body['tools'] as Array<{ function?: { strict?: boolean } }> | undefined;
  const format = body['response_format'] as { json_schema?: { strict?: boolean } } | undefined;
  return {
    ...(plan !== undefined
      ? { prefix_sha256: sha256Hex(plan.head), prefix_chars: plan.head.length }
      : {}),
    prefix_parts: {
      ...(tools !== undefined ? { tools: sha256Hex(JSON.stringify(tools)) } : {}),
      system: sha256Hex(systemText),
      prompt: sha256Hex(plan !== undefined ? plan.head : promptText),
      ...(format !== undefined ? { format: sha256Hex(JSON.stringify(format)) } : {}),
    },
    ...(marked.length > 0 ? { cache_marked: marked } : {}),
    ...(keySent ? { cache_key_sent: true as const } : {}),
    request_strict_sent:
      format?.json_schema?.strict === true ||
      (tools ?? []).some((t) => t.function?.strict === true),
  };
}

/**
 * Issue #600 PR 2 (B3) — what realm asked for on an OpenAI request, and where it sent it: the
 * response's `model`, `provider_rules` (realm asks for nothing; OpenAI's own caching, if any,
 * applies — caching 3-B: the cache key, when sent, is a hint recorded as `cache_key_sent` by
 * {@link openAiSplitFacts}), the endpoint, and that OpenAI reports no lifetime split. Never
 * `provider`: `realm agent` stamps that. #896: a request in the explicit set records its ask
 * instead (`OpenAIProvider`'s `explicitAskFacts`).
 */
function openAiRequestFacts(response: unknown, client: unknown): Partial<UsageRecord> {
  const model = responseModel(response);
  const endpoint = endpointOf(client, OPENAI_DEFAULT_BASE_URL);
  return {
    ...(model !== undefined ? { model } : {}),
    cache_requested: 'provider_rules',
    ...(endpoint !== undefined ? { endpoint } : {}),
    cache_split_offered: false,
  };
}

/**
 * issue #600 PR 1a — the response's `usage` block, typed LOCALLY (the same reachable-but-untyped
 * discipline as the Anthropic sibling — `bounded` is `Promise<any>` at every create site here too).
 * Mirrors the installed SDK's `CompletionUsage` (`openai/resources/completions.d.ts:91-110/:140-154`):
 * `prompt_tokens`/`completion_tokens`/`total_tokens` are required numbers, never nullable;
 * `prompt_tokens_details` is where the cache counters live.
 */
export interface OpenAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: {
    /** "Cached tokens present in the prompt" — a SUBSET already included in `prompt_tokens`. */
    cached_tokens?: number;
    /** "The unadjusted number of prompt tokens written to cache." */
    cache_write_tokens?: number;
  };
}

/**
 * issue #600 PR 1a — one wire request's usage, mapped onto the record's ENGINE fields. OpenAI's
 * `prompt_tokens` IS the total (never Anthropic's "after the last breakpoint" remainder) — this
 * mapper reads it VERBATIM as `prompt_tokens` and never adds `cached_tokens` back onto it, which
 * would double-count the cache (D2's warning; mutant (ix) reds exactly this cell if violated).
 * `uncached_input_tokens` is the one DERIVED field here (`prompt_tokens - cached_tokens`), computed
 * only when both are known.
 */
function toUsageRecord(
  index: number,
  requestStart: string,
  u: OpenAiUsage | undefined,
  // issue #600 PR 2 (B3): what realm asked for and where it sent the request; spread in as given.
  facts: Partial<UsageRecord> = {},
): UsageRecord {
  const num = (v: number | undefined): number | undefined =>
    typeof v === 'number' ? v : undefined;
  const promptTokens = num(u?.prompt_tokens);
  const cachedTokens = num(u?.prompt_tokens_details?.cached_tokens);
  const cacheWriteTokens = num(u?.prompt_tokens_details?.cache_write_tokens);
  return {
    request_index: index,
    request_start: requestStart,
    ...(promptTokens !== undefined ? { prompt_tokens: promptTokens } : {}),
    ...(promptTokens !== undefined && cachedTokens !== undefined
      ? { uncached_input_tokens: promptTokens - cachedTokens }
      : {}),
    ...(cachedTokens !== undefined ? { cache_read_input_tokens: cachedTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cache_write_tokens: cacheWriteTokens } : {}),
    ...(num(u?.completion_tokens) !== undefined ? { output_tokens: u!.completion_tokens! } : {}),
    ...facts,
  };
}

/** Reads the usage block off a response of unknown shape. Absent stays absent. */
function readOpenAiUsage(response: unknown): OpenAiUsage | undefined {
  if (typeof response !== 'object' || response === null) return undefined;
  const u = (response as { usage?: unknown }).usage;
  if (typeof u !== 'object' || u === null) return undefined;
  return u as OpenAiUsage;
}

/**
 * Issue #313 — the OpenAI analog of the Anthropic ladder's error: thrown when the drop-strict
 * RETRY also fails, carrying the meta so run-agent's no-result arm can still arm sticky and
 * disclose the downgrade for an attempt that produced no output at all. run-agent reads
 * `.structuredOutput` duck-typed, so this deliberately does not import the Anthropic class —
 * the two provider modules stay independently loadable (each SDK is an optional peer dep).
 */
export class OpenAIStructuredOutputLadderError extends Error {
  readonly structuredOutput: StructuredOutputMeta;
  constructor(
    message: string,
    structuredOutput: StructuredOutputMeta,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'OpenAIStructuredOutputLadderError';
    this.structuredOutput = structuredOutput;
  }
}

/**
 * OpenAI LLM provider for realm agent.
 * Uses the Chat Completions API. Sends `response_format: json_object` on native
 * OpenAI endpoints; falls back to prompt-only JSON enforcement on compat endpoints
 * behind `--base-url`. Retries once if the model returns non-JSON content.
 */
export class OpenAIProvider extends ToolCapableLlmProvider {
  private readonly model: string;
  private readonly baseUrl: string | undefined;
  private readonly strictBaseUrl: boolean;
  /** Caching 3-B (D1): resolved once by `resolveProvider`; built directly, the flag decides. */
  private readonly endpoint: RequestEndpoint;
  /** Caching 3-B (D3): the runner's setting, which decides whether the cache key is sent. */
  private readonly promptCache: PromptCacheRequest | undefined;
  /** Caching 3-B (E3): this drive's memory of a gateway's refusal of the cache key. */
  private readonly cacheFields: CacheFieldMemory = {};
  /**
   * #896 unit B — in the explicit set, what a step without tools asks for: `off`, or the 30-minute
   * lifetime (`long`, the one lifetime's place in {@link chooseAutoOneLifetime}), when a call
   * carries no choice of its own. Settled at build; caching 3-M D-3: under `auto` it is the 30
   * minutes, never pending. A tool step reads the setting, never this.
   */
  private readonly explicitChoice: Exclude<CacheChoice, 'short'>;

  constructor(
    model: string,
    baseUrl?: string,
    strictBaseUrl = false,
    opts?: { endpoint?: RequestEndpoint; promptCache?: PromptCacheRequest },
  ) {
    super();
    this.model = model;
    this.baseUrl = baseUrl;
    this.strictBaseUrl = strictBaseUrl;
    this.endpoint = opts?.endpoint ?? (baseUrl === undefined ? 'default' : 'custom');
    this.promptCache = opts?.promptCache;
    const value = this.promptCache?.value;
    this.explicitChoice = value === 'off' ? 'off' : 'long';
  }

  /** Caching 3-M (D-1): the choice this call's requests follow: the call's own, else the provider's. */
  private choiceFor(call: CallCacheChoice | undefined): CacheChoice {
    return call?.choice ?? this.explicitChoice;
  }

  /**
   * Caching 3-M (D-2) — under `auto`, in the explicit set, the rule a drive chooses each step's
   * lifetime by: `chooseAutoOneLifetime` over one step's gaps, from the runner's prices
   * (`AutoPriceInput`), over `off` and OpenAI's one lifetime, 30 minutes. No `toolStep`: a
   * tool step is not part of the choice. Changes no state. Absent outside the set or under any other
   * setting.
   */
  autoStepRule(): AutoStepRule | undefined {
    if (this.promptCache?.value !== 'auto' || !this.explicitCache()) return undefined;
    return {
      choose: (gapsS, prices) =>
        chooseAutoOneLifetime({ gapsS, lifetime_s: OPENAI_EXPLICIT_LIFETIME_S, prices }),
    };
  }

  /**
   * Native OpenAI endpoints have a well-defined, tested capability surface that includes
   * json_object mode. Custom compat endpoints behind --base-url do not guarantee this feature.
   * Default to prompt-only enforcement for any unknown endpoint.
   *
   * Issue #313: `strictGate` is set on a compat endpoint UNLESS the author attested via
   * `--strict-base-url`. Compat endpoints range from full grammar enforcement (vLLM,
   * llama.cpp, LM Studio) to accepting `response_format` and quietly ignoring it, and no
   * capability-discovery API exists — so realm defaults to not sending strict there and
   * discloses `compat_endpoint` rather than risk a silent non-enforcement.
   *
   * `toolArgsStrict` is declared because this provider's tools wire builder genuinely consumes
   * `ToolDefinition.strict` (see `callStepWithTools` below) — the two ship together by design,
   * and the conformance suite asserts the pairing so a declaration can never outrun the wire.
   */
  capabilities(): ProviderCapabilities {
    return {
      jsonMode: this.baseUrl === undefined,
      providerId: 'openai',
      toolArgsStrict: true,
      ...(this.baseUrl !== undefined && !this.strictBaseUrl
        ? { strictGate: 'compat_endpoint' as const }
        : {}),
      // caching 3-B (D1, D3): OpenAI caches by its own rules; the endpoint decides the start line's
      // words and whether the key goes out. #896: in the explicit set, Realm asks for 30 minutes,
      // or for nothing under `off` (under `auto` each step's own choice is on its requests, caching
      // 3-M D-2).
      promptCache: this.explicitCache()
        ? this.explicitChoice === 'off'
          ? 'off'
          : { lifetime_s: OPENAI_EXPLICIT_LIFETIME_S }
        : 'provider',
      endpoint: this.endpoint,
    };
  }

  /**
   * #896 unit A — whether OpenAI's explicit cache controls apply: this model is GPT-5.6 or later,
   * at OpenAI's own address. The o-series route is another provider; custom addresses keep 3-B's.
   */
  private explicitCache(): boolean {
    return this.endpoint === 'default' && openAiExplicitCacheModel(this.model);
  }

  /**
   * #896 unit A — the ask a request in the explicit set records, as Anthropic's does: 30 minutes,
   * sent (OpenAI has no default to leave out), or `off`; the setting's source facts when given.
   * Under `auto` also `cache_auto` — the basis (`no_measurement` when the call carries no choice of
   * its own). A tool step records this only under a stated `off`, so never with `cache_auto`.
   * Caching 3-M (D-1): a call with its own choice records that choice and what it was chosen on,
   * prices included.
   */
  private explicitAskFacts(call?: CallCacheChoice): Partial<UsageRecord> {
    const p = this.promptCache;
    const choice = this.choiceFor(call);
    const cacheAuto =
      call !== undefined
        ? normalizeCacheAuto(call.auto)
        : p?.value === 'auto'
          ? normalizeCacheAuto(p.auto ?? { basis: 'no_measurement' })
          : undefined;
    return {
      ...(choice === 'off'
        ? { cache_requested: 'off' as const }
        : {
            cache_requested: 'lifetime' as const,
            cache_lifetime_s: OPENAI_EXPLICIT_LIFETIME_S,
            cache_ttl_sent: true,
          }),
      ...(p !== undefined ? { cache_requested_source: p.source, cache_requested_by: p.by } : {}),
      ...(cacheAuto !== undefined ? { cache_auto: cacheAuto } : {}),
    };
  }

  /**
   * #896 unit B — a single-shot step's plan in the explicit set: when the step asks for nothing
   * (`off` stated, or chosen by `auto`), no key goes out, as under a stated `off`. The split's
   * facts are still recorded from the head.
   */
  private explicitPlan(
    plan: OpenAiCachePlan | undefined,
    off: boolean,
  ): OpenAiCachePlan | undefined {
    return off && plan !== undefined ? { head: plan.head } : plan;
  }

  /** Caching 3-B (E3): the gateway's refusal, on the request that worked and every later one. */
  private rejectedFact(): Partial<UsageRecord> {
    return this.cacheFields.rejected !== undefined
      ? { cache_controls_rejected: this.cacheFields.rejected }
      : {};
  }

  /**
   * issue #600 PR 1a (D1a) — the shared body for `callStep`/`callStepWithMeta`'s non-strict arm.
   * The Anthropic sibling names its own version `callStepInternal`
   * (`anthropic-provider.ts:302`); this is the same shape. `callStep`'s PUBLIC signature stays
   * untouched (constraint 2) — it calls this and discards `usage` by construction.
   */
  private async callStepInternal(
    prompt: string,
    inputSchema?: Record<string, unknown>,
    agentProfileInstructions?: string,
    callOpts?: { llmClock?: LlmClock; cachePrefixChars?: number; cacheChoice?: CallCacheChoice },
    // issue #600 PR 1a (D9): owned by the entry point so one `catch` there sees everything billed.
    billed?: UsageRecord[],
    // Gap 1, unit A2b: owned by the entry point, as `billed` is, so its catch carries the texts.
    callTexts: CallTexts = newCallTexts(),
  ): Promise<{
    output: Record<string, unknown>;
    usage?: UsageRecord[];
    modelText?: ModelTextReport[];
  }> {
    const clock = callOpts?.llmClock;
    // issue #401: per-invocation counters, minted beside the client they count for.
    const counters: WireCounters = { attempts: 0 };
    // Dynamically import openai to keep it an optional peer dependency.
    // Assigning the module specifier to a typed variable via 'string' makes TS
    // treat it as Promise<any>, bypassing static module resolution at build time.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mod: any;
    try {
      const moduleId: string = 'openai';
      mod = await import(moduleId);
    } catch {
      // issue #401: THROW, never exit. A `process.exit` here killed the process before any
      // catch could record why the drive failed — the run then read healthy for 24 hours.
      // The message is preserved exactly; the payload lets the chokepoint classify it as
      // `sdk_missing` rather than a shapeless `other`.
      const err = new Error('realm agent requires the openai package. Run: npm install openai');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (err as any).driveCall = { error_class: 'sdk_missing', attempts_sdk: 0, elapsed_ms: 0 };
      throw err;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = new (mod.default as new (opts: Record<string, unknown>) => any)({
      apiKey: process.env['OPENAI_API_KEY'],
      ...(this.baseUrl !== undefined ? { baseURL: this.baseUrl } : {}),
      // issue #401: realm's own bound (see the twin comment in anthropic-provider.ts).
      ...(clock?.declaredPerAttemptMs !== undefined ? { timeout: clock.declaredPerAttemptMs } : {}),
      maxRetries: clientRetries(clock),
      fetch: makeCountingFetch(counters),
    });

    const rawCreate = (b: Rec, o: Rec): Promise<unknown> => client.chat.completions.create(b, o);
    // Gap 2, unit (i-b): `resend` names the gateway rule's re-send, which uses no try.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bounded = (body: Rec, resend?: ModelResend): Promise<any> =>
      clock !== undefined
        ? driveCreate(rawCreate, body, clock, counters, { resend })
        : rawCreate(body, {});

    const systemPrompt = buildSystemPrompt(inputSchema, agentProfileInstructions);
    // #896: OpenAI's explicit cache controls, in the set (GPT-5.6+, OpenAI's own address); unit B:
    // `off` is stated, or is the call's own choice.
    const explicit = this.explicitCache();
    const off = explicit && this.choiceFor(callOpts?.cacheChoice) === 'off';
    // caching 3-B (D2, site 1): the cache key, on this request and on its JSON retry.
    const plan = this.explicitPlan(
      openAiCachePlan(prompt, callOpts?.cachePrefixChars, this.endpoint, this.promptCache),
      off,
    );
    type Message = { role: 'system' | 'user' | 'assistant'; content: string };
    const messages: Message[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ];

    // issue #600 PR 1a: ONE entry per WIRE REQUEST, in wire order — the provider owns the loop
    // (the non-JSON retry is a second wire request), so a single usage object here would be a
    // false number by construction the moment the retry fires.
    const requests: UsageRecord[] = billed ?? [];
    // Gap 1, unit A1: each answered request's text, one per entry of `requests` (unit A2b: and the
    // last send while it has no answer).
    const texts = callTexts.answered;
    const makeRequest = async (
      msgs: Message[],
    ): Promise<{ content: string; endedEarly: EndedEarly | undefined }> => {
      const base: Record<string, unknown> = {
        model: this.model,
        messages: msgs,
      };
      if (this.capabilities().jsonMode) {
        base['response_format'] = { type: 'json_object' };
      }
      const requestStart = new Date().toISOString();
      // caching 3-B (E3): under the gateway rule — a custom endpoint that refuses the key gets the
      // request once more without it.
      let opts = base;
      // Gap 1, unit A2b: while it has no answer, the call's unanswered request is the body last built.
      const response = await trackSend(
        callTexts,
        () => openAiSentText(opts),
        () =>
          sendUnderGatewayRule(this.cacheFields, this.endpoint, (withCache, resend) => {
            opts = withCache ? withCacheKey(base, plan) : base;
            // #896 (A1, A2): in the explicit set, the marks and the mode (the retry carries the same).
            if (explicit) opts = withExplicitCache(opts, plan, off);
            return bounded(opts, resend);
          }),
      );
      // Gap 1, unit A1: the request's text beside its record, in the same statement.
      pushAnswered(
        requests,
        toUsageRecord(requests.length, requestStart, readOpenAiUsage(response), {
          ...openAiRequestFacts(response, client),
          ...(explicit ? this.explicitAskFacts(callOpts?.cacheChoice) : {}),
          ...openAiSplitFacts(opts, plan, systemPrompt, prompt),
          ...this.rejectedFact(),
        }),
        texts,
        openAiAnsweredText(opts, response),
      );
      const content = (response.choices[0]?.message?.content as string | undefined) ?? '';
      return { content, endedEarly: openAiEndedEarly(response) };
    };

    const { content, endedEarly } = await makeRequest(messages);
    // A cut answer is not used, even when it parses: the one retry below asks for it whole. Asking a
    // model that refused again is of no use.
    if (endedEarly?.why === 'refused') refuseEndedEarly(endedEarly);
    const parsed = endedEarly === undefined ? extractJsonObject(content) : null;
    if (parsed !== null) return { output: parsed, usage: requests, modelText: texts };
    // Retry once with an explicit reminder to return JSON.
    const retryMessages: Message[] = [
      ...messages,
      { role: 'assistant', content },
      {
        role: 'user',
        content: 'Your previous response was not valid JSON. Respond with a JSON object only.',
      },
    ];
    const { content: retry, endedEarly: retryEndedEarly } = await makeRequest(retryMessages);
    refuseEndedEarly(retryEndedEarly);
    const retryParsed = extractJsonObject(retry);
    if (retryParsed !== null) return { output: retryParsed, usage: requests, modelText: texts };
    // issue #600 PR 1a (D9): two billed, completed requests (the first generation and this
    // retry) preceded this throw — attaching them here is the only way that money is ever
    // recorded; without it a drive that throws is indistinguishable from one that spent nothing.
    // Gap 2, unit (ii-b1): an answer Realm could not use carries Realm's code, as Anthropic's does.
    const err = new WorkflowError(
      sanitizeError(`OpenAI returned non-JSON content after retry: ${passedSnippet(retry)}`),
      { code: 'ENGINE_STEP_FAILED', category: 'ENGINE', agentAction: 'stop', retryable: false },
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (err as any).driveCall = { usage: requests };
    throw err;
  }

  async callStep(
    prompt: string,
    inputSchema?: Record<string, unknown>,
    agentProfileInstructions?: string,
    callOpts?: { llmClock?: LlmClock },
  ): Promise<Record<string, unknown>> {
    const billed: UsageRecord[] = [];
    const callTexts = newCallTexts();
    try {
      const { output } = await this.callStepInternal(
        prompt,
        inputSchema,
        agentProfileInstructions,
        callOpts,
        billed,
        callTexts,
      );
      return output;
    } catch (err) {
      attachBilledUsage(err, billed);
      // Gap 1, unit A2b: the call's texts ride beside the thrown error, which stays as it is.
      carryTexts(err, callTexts);
      throw err;
    }
  }

  /**
   * Issue #313 — the structured_output-aware entry point (the #236 rail against an OpenAI
   * override is formally overturned; see llm-provider.ts).
   *
   * Two paths, deliberately disjoint:
   *
   * - Strict NOT requested (a gate-ineligible, sticky, or compat-gated attempt, where run-agent
   *   already holds the meta it will record): delegate to `callStepInternal` VERBATIM (issue
   *   #600 PR 1a, D1a — through the PRIVATE shared body, not the public `callStep`, so `usage`
   *   travels here even though it never did through the old `callStep` delegation). The request
   *   built is byte-identical to pre-#313 by construction, not by careful copying.
   * - Strict requested: Chat Completions `response_format: json_schema` with `strict: true`
   *   ALWAYS explicit. Omitting `strict` is NOT a neutral default — probe P1 executed it: an
   *   omitted flag yields 200 with the schema unenforced, i.e. a silent non-enforcement mode.
   *
   * The strict ladder is status-keyed (caching 3-B: on a custom endpoint, a 400 that names the cache
   * key Realm added drops that key first — the gateway rule; owner, 2026-11-03): a 400 on a
   * strict-carrying request drops
   * strict and retries the turn once; a second 400 throws an error CARRYING the meta. Anything
   * else — 5xx, transport, timeouts — propagates untouched and never drops or sticks, because
   * OpenAI has no 503-grammar analog and a slow first strict call (schema compilation) must be
   * retried as transport, never recorded as a schema failure.
   */
  async callStepWithMeta(
    prompt: string,
    inputSchema?: Record<string, unknown>,
    agentProfileInstructions?: string,
    opts?: {
      structuredOutputStrict?: boolean;
      llmClock?: LlmClock;
      cachePrefixChars?: number;
      cacheChoice?: CallCacheChoice;
    },
  ): Promise<{
    output: Record<string, unknown>;
    meta?: StructuredOutputMeta;
    usage?: UsageRecord[];
    modelText?: ModelTextReport[];
  }> {
    const clock = opts?.llmClock;
    // issue #401: the clock MUST travel across this delegation. Every step that DECLARED strict
    // but resolved to not sending it lands here — and a step that never declared anything at all
    // does not reach this method, it goes straight to `callStepInternal` (via `callStep`). A
    // clock dropped here unbounds that first class entirely.
    if (opts?.structuredOutputStrict !== true || inputSchema === undefined) {
      const billed: UsageRecord[] = [];
      const callTexts = newCallTexts(clock);
      try {
        return await this.callStepInternal(
          prompt,
          inputSchema,
          agentProfileInstructions,
          {
            ...(clock !== undefined ? { llmClock: clock } : {}),
            ...(opts?.cachePrefixChars !== undefined
              ? { cachePrefixChars: opts.cachePrefixChars }
              : {}),
            ...(opts?.cacheChoice !== undefined ? { cacheChoice: opts.cacheChoice } : {}),
          },
          billed,
          callTexts,
        );
      } catch (err) {
        attachBilledUsage(err, billed);
        // Gap 1, unit A2b: the call's texts ride beside the thrown error, which stays as it is.
        carryTexts(err, callTexts);
        throw err;
      }
    }
    // Gap 1, unit A2b: the strict path's texts, carried by the catch around ALL of it below, so
    // `sdk_missing` (thrown before the inner `try`) carries them too, empty before the first send.
    const callTexts = newCallTexts(clock);
    try {
      return await this.strictCall(prompt, inputSchema, agentProfileInstructions, opts, callTexts);
    } catch (err) {
      // Gap 1, unit A2b: the call's texts ride beside the thrown error, which stays as it is.
      carryTexts(err, callTexts);
      throw err;
    }
  }

  /** Issue #313's strict path, behind `callStepWithMeta` (gap 1, unit A2b: which owns its texts). */
  private async strictCall(
    prompt: string,
    inputSchema: Record<string, unknown>,
    agentProfileInstructions: string | undefined,
    opts: { llmClock?: LlmClock; cachePrefixChars?: number; cacheChoice?: CallCacheChoice },
    callTexts: CallTexts,
  ): Promise<{
    output: Record<string, unknown>;
    meta?: StructuredOutputMeta;
    usage?: UsageRecord[];
    modelText?: ModelTextReport[];
  }> {
    const clock = opts.llmClock;
    // Per-invocation counters, minted beside the client below.
    const counters: WireCounters = { attempts: 0 };

    // Dynamically import openai to keep it an optional peer dependency (same `moduleId` idiom as
    // callStep — the indirection is what keeps the import out of static resolution).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mod: any;
    try {
      const moduleId: string = 'openai';
      mod = await import(moduleId);
    } catch {
      // issue #401: THROW, never exit. A `process.exit` here killed the process before any
      // catch could record why the drive failed — the run then read healthy for 24 hours.
      // The message is preserved exactly; the payload lets the chokepoint classify it as
      // `sdk_missing` rather than a shapeless `other`.
      const err = new Error('realm agent requires the openai package. Run: npm install openai');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (err as any).driveCall = { error_class: 'sdk_missing', attempts_sdk: 0, elapsed_ms: 0 };
      throw err;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = new (mod.default as new (opts: Record<string, unknown>) => any)({
      apiKey: process.env['OPENAI_API_KEY'],
      ...(this.baseUrl !== undefined ? { baseURL: this.baseUrl } : {}),
      // issue #401: realm's own bound (see the twin comment in anthropic-provider.ts).
      ...(clock?.declaredPerAttemptMs !== undefined ? { timeout: clock.declaredPerAttemptMs } : {}),
      maxRetries: clientRetries(clock),
      fetch: makeCountingFetch(counters),
    });

    const systemPrompt = buildSystemPrompt(inputSchema, agentProfileInstructions);
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ];
    // #896 (A1, A2): in the explicit set, the strict body and its drop retry carry the same marks;
    // unit B: `off` is stated or chosen by `auto`.
    const explicit = this.explicitCache();
    const off = explicit && this.choiceFor(opts.cacheChoice) === 'off';
    // caching 3-B (D2, site 2): the cache key, on the strict request and on its drop retry.
    const plan = this.explicitPlan(
      openAiCachePlan(prompt, opts.cachePrefixChars, this.endpoint, this.promptCache),
      off,
    );
    const buildOpts = (strict: boolean, withCache: boolean): Record<string, unknown> => {
      const body = buildKeyedOpts(strict, withCache);
      return explicit ? withExplicitCache(body, plan, off) : body;
    };
    const buildKeyedOpts = (strict: boolean, withCache: boolean): Record<string, unknown> =>
      (withCache ? withCacheKey : (body: Record<string, unknown>) => body)(
        {
          model: this.model,
          messages,
          ...(strict
            ? {
                response_format: {
                  type: 'json_schema',
                  json_schema: { name: JSON_SCHEMA_NAME, strict: true, schema: inputSchema },
                },
              }
            : this.capabilities().jsonMode
              ? { response_format: { type: 'json_object' } }
              : {}),
        },
        plan,
      );

    const rawCreate = (b: Rec, o: Rec): Promise<unknown> => client.chat.completions.create(b, o);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const create = (o: Rec, resend?: ModelResend): Promise<any> =>
      clock !== undefined
        ? driveCreate(rawCreate, o, clock, counters, { resend })
        : rawCreate(o, {});

    // issue #600 PR 1a (D2/D9): ONE entry per WIRE REQUEST, recorded the instant the response
    // comes back — a billed-but-unparseable response (readContent below can still throw on it)
    // must not lose the money that was already spent (D9: "money burned on a call that threw").
    const requests: UsageRecord[] = [];
    // Gap 1, unit A1: each answered request's text, one per entry of `requests` (unit A2b: and the
    // last send while it has no answer).
    const texts = callTexts.answered;
    // Watcher W1b: a request's start is its first send, which a re-send after a refusal keeps.
    let firstSendStart: string | undefined;
    try {
      const timedCreate = async (
        o: Rec,
        resend?: ModelResend,
      ): Promise<Record<string, unknown>> => {
        if (resend === undefined || firstSendStart === undefined) {
          firstSendStart = new Date().toISOString();
        }
        const requestStart = firstSendStart;
        // Gap 1, unit A2b: while this send has no answer, it is the call's unanswered request.
        const response = await trackSend(
          callTexts,
          () => openAiSentText(o),
          () => create(o, resend),
        );
        // Gap 1, unit A1: the request's text beside its record, in the same statement.
        pushAnswered(
          requests,
          toUsageRecord(requests.length, requestStart, readOpenAiUsage(response), {
            ...openAiRequestFacts(response, client),
            ...(explicit ? this.explicitAskFacts(opts.cacheChoice) : {}),
            ...openAiSplitFacts(o, plan, systemPrompt, prompt),
            ...this.rejectedFact(),
          }),
          texts,
          openAiAnsweredText(o, response),
        );
        return response as Record<string, unknown>;
      };

      /**
       * Reads the answer; one that ended early (a refusal included) fails the request, since this
       * path asks only once.
       *
       * issue #600 PR 1a: the parameter type used to declare ONLY
       * `choices[].message.{content,refusal}` — usage was erased HERE, by the parameter, even
       * though `create` already returns `any`. Widened to document the real shape (type safety,
       * not new reach — `usage` is read by the caller via `readOpenAiUsage`, not here).
       */
      const readContent = (response: {
        choices?: Array<{ message?: { content?: string; refusal?: string | null } }>;
        usage?: OpenAiUsage;
      }): Record<string, unknown> => {
        refuseEndedEarly(openAiEndedEarly(response));
        const message = response.choices?.[0]?.message;
        const parsed = extractJsonObject(message?.content ?? '');
        if (parsed !== null) return parsed;
        throw new WorkflowError(
          sanitizeError(
            `OpenAI returned non-JSON content under strict decoding: ${passedSnippet(message?.content ?? '')}`,
          ),
          { code: 'ENGINE_STEP_FAILED', category: 'ENGINE', agentAction: 'stop', retryable: false },
        );
      };

      // caching 3-B (E3, D4.5): the gateway rule first, then #313's status-keyed strict ladder on
      // anything it does not take (a 400 drops strict and retries once; anything else propagates).
      let meta: StructuredOutputMeta = { requested: true, sent: true };
      const response = await sendUnderGatewayRule(
        this.cacheFields,
        this.endpoint,
        (withCache, resend) => timedCreate(buildOpts(true, withCache), resend),
        async (err, withCache) => {
          const status = extractHttpStatus(err);
          // 5xx / transport / timeout: NEVER a downgrade and never sticky — the schema is not what
          // failed. Propagates so the caller's own retry treats it as the transport error it is.
          if (status !== 400) throw err;
          const api_message = err instanceof Error ? err.message : String(err);
          const dropped: StructuredOutputMeta = {
            requested: true,
            sent: false,
            downgrade_reason: 'api_rejected_schema',
            api_message,
            ...extractApiErrorFields(err),
          };
          try {
            const retry = await timedCreate(buildOpts(false, withCache), 'strict_ladder');
            meta = dropped;
            return retry;
          } catch (retryErr) {
            throw new OpenAIStructuredOutputLadderError(
              retryErr instanceof Error ? retryErr.message : String(retryErr),
              dropped,
              { cause: retryErr },
            );
          }
        },
      );
      return { output: readContent(response), meta, usage: requests, modelText: texts };
    } catch (err) {
      attachBilledUsage(err, requests);
      throw err;
    }
  }

  /**
   * Agentic loop for tool-capable steps. Executes tool calls serially (V1 constraint)
   * until the model returns a final JSON answer or the tool call budget is exhausted.
   */
  async callStepWithTools(
    prompt: string,
    tools: ToolDefinition[],
    executor: ToolExecutor,
    options: {
      inputSchema?: Record<string, unknown>;
      validationInputSchema?: Record<string, unknown>;
      validationOutputSchema?: Record<string, unknown>;
      maxToolCalls?: number;
      maxFanOut?: number;
      toolTimeoutMs?: number;
      agentProfileInstructions?: string;
      llmClock?: LlmClock;
      /** Caching 3-B (C2, D2): derives the cache key of every request of the loop. */
      cachePrefixChars?: number;
    },
  ): Promise<StepWithToolsResult> {
    // issue #610: the accumulator is owned by the ENTRY POINT, as `callStep`'s is. One catch here
    // sees every request that got an answer, whatever throws below: a wire error on a later turn,
    // an unknown tool name, arguments that do not parse, or a final answer that does not parse.
    const requests: UsageRecord[] = [];
    // Gap 1, unit A1: each answered request's text, one per entry of `requests` (unit A2b: and the
    // last send while it has no answer).
    const callTexts = newCallTexts(options.llmClock);
    try {
      const result = await this.callStepWithToolsInternal(
        prompt,
        tools,
        executor,
        options,
        requests,
        callTexts,
      );
      return requests.length > 0
        ? { ...result, usage: requests, modelText: callTexts.answered }
        : result;
    } catch (err) {
      attachBilledUsage(err, requests);
      // Gap 1, unit A2b: the call's texts ride beside the thrown error, which stays as it is.
      carryTexts(err, callTexts);
      throw err;
    }
  }

  /** The tool loop. Issue #610 put it behind the entry point above, which owns `requests`. */
  private async callStepWithToolsInternal(
    prompt: string,
    tools: ToolDefinition[],
    executor: ToolExecutor,
    options: Parameters<OpenAIProvider['callStepWithTools']>[3],
    requests: UsageRecord[],
    callTexts: CallTexts,
  ): Promise<StepWithToolsResult> {
    const clock = options.llmClock;
    // issue #401: per-invocation counters, minted beside the client below.
    const counters: WireCounters = { attempts: 0 };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mod: any;
    try {
      const moduleId: string = 'openai';
      mod = await import(moduleId);
    } catch {
      // issue #401: THROW, never exit. A `process.exit` here killed the process before any
      // catch could record why the drive failed — the run then read healthy for 24 hours.
      // The message is preserved exactly; the payload lets the chokepoint classify it as
      // `sdk_missing` rather than a shapeless `other`.
      const err = new Error('realm agent requires the openai package. Run: npm install openai');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (err as any).driveCall = { error_class: 'sdk_missing', attempts_sdk: 0, elapsed_ms: 0 };
      throw err;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = new (mod.default as new (opts: Record<string, unknown>) => any)({
      apiKey: process.env['OPENAI_API_KEY'],
      ...(this.baseUrl !== undefined ? { baseURL: this.baseUrl } : {}),
      // issue #401: realm's own bound (see the twin comment in anthropic-provider.ts).
      ...(clock?.declaredPerAttemptMs !== undefined ? { timeout: clock.declaredPerAttemptMs } : {}),
      maxRetries: clientRetries(clock),
      fetch: makeCountingFetch(counters),
    });

    const rawCreate = (b: Rec, o: Rec): Promise<unknown> => client.chat.completions.create(b, o);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const send = (body: Rec, resend?: ModelResend): Promise<any> =>
      clock !== undefined
        ? driveCreate(rawCreate, body, clock, counters, { resend })
        : rawCreate(body, {});
    // caching 3-B (D2, sites 3 and 4): one key for every request of the loop — its main turns
    // (and #311's retry) and its final request.
    const systemText = buildSystemPrompt(options.inputSchema, options.agentProfileInstructions);
    const plan = openAiCachePlan(prompt, options.cachePrefixChars, this.endpoint, this.promptCache);
    // #896 (A2): in the explicit set under `off`, every request of the loop asks OpenAI to cache
    // nothing (explicit mode, no mark); under any other setting the loop is as on the base. Unit B:
    // the stated setting, never `auto`'s choice — a tool step is not part of the choice.
    const explicitOff = this.explicitCache() && this.promptCache?.value === 'off';
    // issue #610: the ONE point every request of this loop goes through, and the one place it is
    // recorded. The record is pushed the instant the answer arrives, before any code reads it: a
    // throw while reading must not lose what was billed. A request that fails on the wire has no
    // record, as on the single-shot path. Watcher W1b: a request's start is its first send, which a
    // re-send after a refusal keeps.
    let firstSendStart: string | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bounded = async (body: Rec, resend?: ModelResend): Promise<any> => {
      if (resend === undefined || firstSendStart === undefined) {
        firstSendStart = new Date().toISOString();
      }
      const requestStart = firstSendStart;
      // Gap 1, unit A2b: while this send has no answer, it is the call's unanswered request.
      const response = await trackSend(
        callTexts,
        () => openAiSentText(body),
        () => send(body, resend),
      );
      // Gap 1, unit A1: the request's text beside its record, in the same statement.
      pushAnswered(
        requests,
        toUsageRecord(requests.length, requestStart, readOpenAiUsage(response), {
          ...openAiRequestFacts(response, client),
          ...(explicitOff ? this.explicitAskFacts() : {}),
          ...openAiSplitFacts(body, plan, systemText, prompt),
          ...this.rejectedFact(),
        }),
        callTexts.answered,
        openAiAnsweredText(body, response),
      );
      return response;
    };

    const responseFormat = this.capabilities().jsonMode
      ? ({ type: 'json_object' } as const)
      : undefined;

    // toolIdMap: bareName → namespaced id, used to recover routing key from LLM responses.
    // Collision guard: two MCP servers may not expose the same bare tool name in the same step.
    const toolIdMap = new Map<string, string>();
    const openaiTools: Array<{
      type: 'function';
      function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
        strict?: boolean; // issue #313 — OpenAI's per-tool strict lives INSIDE `function`
      };
    }> = [];
    for (const tool of tools) {
      if (toolIdMap.has(tool.name)) {
        throw new Error(
          `invariant: duplicate bare tool name '${tool.name}' in toolIdMap — this should have been caught at toolDefs assembly in run-agent.ts`,
        );
      }
      toolIdMap.set(tool.name, tool.id);
      openaiTools.push({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
          // issue #313: per-tool strict, consumed from the marker run-agent set. The key only
          // appears for a selected tool, so an unmarked tool's wire entry is byte-identical to
          // pre-#313 — and mixing marked with unmarked in one request is legal (probe P4).
          ...(tool.strict === true ? { strict: true } : {}),
        },
      });
    }

    const maxCalls = options.maxToolCalls ?? 20;
    const maxFanOut = options.maxFanOut;
    let fan_out_count = 0;
    let fan_out_budget_exhausted = false;
    let tool_call_count = 0;
    // issue #224 (D6): in-conversation schema corrections draw on the SAME shared `maxToolCalls`
    // budget as tool calls (deliberate — see the design record's shared-budget rationale), with
    // ZERO `tool_call_records` entry each, so a step can starve its own tool budget invisibly.
    // This counter + the per-correction stderr breadcrumb below are the chosen mitigation
    // (visibility, not budget separation).
    let correction_count = 0;
    const tool_call_records: ToolCallRecord[] = [];
    /** Attaches `correctionCount` to a result only when at least one correction happened. */
    /** Attaches `correctionCount` when corrections happened, plus (issue #313) the tool-args drop
     *  facts when the ladder dropped strict mid-attempt. The single result chokepoint for this
     *  method, so neither field can be forgotten on a new exit path. */
    const withCorrectionCount = (result: StepWithToolsResult): StepWithToolsResult => ({
      ...result,
      ...(correction_count > 0 ? { correctionCount: correction_count } : {}),
      ...(toolArgsStrictDrop !== undefined ? { toolArgsStrictDrop } : {}),
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const history: any[] = [
      {
        role: 'system',
        content: systemText,
      },
      { role: 'user', content: prompt },
    ];

    const buildMainCallOpts = (withCache = true): Record<string, unknown> => {
      const opts: Record<string, unknown> = { model: this.model, messages: history };
      if (openaiTools.length > 0) {
        // issue #313: after a drop, later turns send STRIPPED COPIES rather than the mutated
        // originals. Mutating in place would retroactively rewrite the request objects already
        // handed to the SDK for earlier turns — the aliasing hazard #311 hit on the Anthropic
        // side, which also makes the wire history unreadable. Pre-drop the original array is
        // passed with no copy at all.
        opts['tools'] = toolArgsStrictStripped
          ? openaiTools.map((t) => {
              const { strict: _strict, ...fn } = t.function;
              return { ...t, function: fn };
            })
          : openaiTools;
      }
      if (responseFormat !== undefined) opts['response_format'] = responseFormat;
      if (explicitOff) opts['prompt_cache_options'] = { mode: 'explicit' };
      return withCache ? withCacheKey(opts, plan) : opts;
    };

    // -------------------------------------------------------------------------------------------
    // issue #313 — the TOOLS-fork ladder. Deliberately SIMPLER than the output ladder and simpler
    // than Anthropic's tools ladder, and the evidence says so: OpenAI has no 503-grammar analog,
    // so ONLY a 400 on a strict-carrying request drops. 5xx, transport errors and timeouts
    // propagate untouched — first-call schema-compile latency must be retried as the transport
    // event it is, never recorded as a schema failure.
    //
    // A second 400 after the drop propagates PLAINLY. That is the shipped tools-fork discipline
    // (the meta-carrying error device belongs to the OUTPUT dimension, where run-agent has a
    // no-result arm to consume it; the tools path has none).
    // -------------------------------------------------------------------------------------------
    let toolArgsStrictActive = openaiTools.some((t) => t.function.strict === true);
    let toolArgsStrictStripped = false;
    let strictTurnsBeforeDrop = 0;
    let toolArgsStrictDrop: StepWithToolsResult['toolArgsStrictDrop'];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const createMainTurn = async (): Promise<any> => {
      const carriedStrict = toolArgsStrictActive;
      return sendUnderGatewayRule(
        this.cacheFields,
        this.endpoint,
        async (withCache, resend) => {
          const sentStrict = toolArgsStrictActive;
          const response = await bounded(buildMainCallOpts(withCache), resend);
          if (sentStrict) strictTurnsBeforeDrop += 1;
          return response;
        },
        // A turn that carried strict: #313's tools ladder (a 400 drops strict, retries once; a second
        // 400 propagates plainly), after the gateway rule (caching 3-B, D4.5).
        carriedStrict
          ? async (err, withCache) => {
              if (extractHttpStatus(err) !== 400) throw err;
              toolArgsStrictDrop = {
                reason: 'api_rejected_schema',
                api_message: err instanceof Error ? err.message : String(err),
                strict_turns_before_drop: strictTurnsBeforeDrop,
                ...extractApiErrorFields(err),
              };
              toolArgsStrictActive = false;
              toolArgsStrictStripped = true;
              return await bounded(buildMainCallOpts(withCache), 'strict_ladder');
            }
          : undefined,
      );
    };

    const buildFinalCallOpts = (withCache = true): Record<string, unknown> => {
      const opts: Record<string, unknown> = { model: this.model, messages: history };
      if (responseFormat !== undefined) opts['response_format'] = responseFormat;
      if (explicitOff) opts['prompt_cache_options'] = { mode: 'explicit' };
      return withCache ? withCacheKey(opts, plan) : opts;
    };

    // Injects the over-budget message and calls the API without tools to produce a final answer.
    const performFinalExtraction = async (): Promise<StepWithToolsResult> => {
      history.push({
        role: 'user',
        content:
          'You have reached the maximum number of tool calls. Produce your final JSON answer now using only what you have already gathered. No further tool calls will be executed.',
      });
      // caching 3-B (E3): the final request under the gateway rule too.
      const final = await sendUnderGatewayRule(
        this.cacheFields,
        this.endpoint,
        (withCache, resend) => bounded(buildFinalCallOpts(withCache), resend),
      );
      refuseEndedEarly(openAiEndedEarly(final));
      const text: string = (final.choices[0].message.content as string | null) ?? '';
      const parsed = extractJsonObject(text);
      // issue #224 (D4, §4 budget-exhaustion terminal): RETURN the best-effort output
      // UNCONDITIONALLY here — never gate this return on schema conformance (this UNIFIES OpenAI
      // onto Anthropic's pre-existing posture; see anthropic-provider.ts's twin comment for the
      // full #220-terminalization rationale). A still-invalid output routes back through the
      // engine's Step 2c `countRejection`, so issue #220 counts the rejection and terminalizes at
      // threshold (or default-substitutes for a `mode:'default'` step) — throwing here instead
      // would be caught at run-agent.ts:579-584 and return 'failed' WITHOUT ever calling
      // executeChain, leaving the run record uncounted and re-executing every tool call on
      // re-attach. Only a genuine PARSE failure (no usable object at all) still throws.
      if (parsed !== null) {
        return withCorrectionCount({ output: parsed, toolCalls: tool_call_records });
      }
      throw new WorkflowError('max_tool_calls reached; final extraction failed', {
        code: 'ENGINE_STEP_FAILED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
      });
    };

    while (true) {
      const response = await createMainTurn();
      // Before any tool of this answer is called, a whole call beside the cut one included.
      refuseEndedEarly(openAiEndedEarly(response));
      const message = response.choices[0].message as {
        content: string | null;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };

      if (message.tool_calls?.length) {
        const batch = message.tool_calls;
        history.push(message);
        let budget_exhausted_mid_batch = false;

        for (const tool of batch) {
          const llmToolCallId = tool.id; // captured verbatim — API returns 400 if echoed incorrectly

          if (tool_call_count >= maxCalls || fan_out_budget_exhausted) {
            // Budget exhausted — must still answer every id in the assistant message.
            history.push({
              role: 'tool',
              tool_call_id: llmToolCallId,
              content: 'Error: tool call budget exhausted',
            });
            budget_exhausted_mid_batch = true;
            continue;
          }

          const originalId = toolIdMap.get(tool.function.name)!;
          const { serverId, toolName } = parseNamespacedId(originalId);
          const args = JSON.parse(tool.function.arguments || '{}') as Record<string, unknown>;
          const start = performance.now();

          let resultContent: string;
          let record: ToolCallRecord;

          try {
            const rawResult = await Promise.race([
              executor(originalId, args),
              rejectAfter(options.toolTimeoutMs ?? 30000),
            ]);
            const serialized = serializeToolResult(rawResult);
            // issue #345: a call that RETURNED with `isError: true` failed politely — Class B. The
            // record gains `error` so it stops reading as a success; `result` keeps the full
            // serialized payload (evidence is never discarded) and `resultContent` — what the
            // MODEL sees — is byte-untouched, because how the model is told is a conversation
            // decision this fix has no business changing.
            const classB = classBError(rawResult);
            record = {
              server_id: serverId,
              tool: toolName,
              args,
              result: serialized,
              duration_ms: Math.max(0, Math.round(performance.now() - start)),
              ...(classB !== undefined ? { error: classB } : {}),
            };
            resultContent = serialized;
          } catch (err) {
            const sanitized = sanitizeError(err);
            record = {
              server_id: serverId,
              tool: toolName,
              args,
              result: null,
              duration_ms: Math.max(0, Math.round(performance.now() - start)),
              error: sanitized,
            };
            resultContent = toolErrorForModel(err, sanitized);
          }

          tool_call_records.push(record);
          tool_call_count++;
          if (
            maxFanOut !== undefined &&
            (toolName === 'start_run' || toolName === 'start_run_batch')
          ) {
            fan_out_count++;
            if (fan_out_count >= maxFanOut) {
              fan_out_budget_exhausted = true;
              budget_exhausted_mid_batch = true;
            }
          }
          history.push({ role: 'tool', tool_call_id: llmToolCallId, content: resultContent });
        }

        if (budget_exhausted_mid_batch || tool_call_count >= maxCalls) {
          return performFinalExtraction();
        }
      } else {
        // No tool calls — attempt to parse the final answer.
        // issue #224 (D4, the primary edit): the required-keys-only `validateSchema` pre-check is
        // REPLACED with the full-AJV `validateAgentSubmission` (core) — right-keys-wrong-type/
        // enum/nested-shape output is now caught and corrected IN-CONVERSATION (tool results
        // retained, nothing re-executes), instead of passing through to die at the engine's drive.
        const text: string = (message.content as string | null) ?? '';
        const parsed = extractJsonObject(text);
        const verdict =
          parsed !== null
            ? validateAgentSubmission(
                parsed,
                {
                  ...(options.validationInputSchema !== undefined
                    ? { inputSchema: options.validationInputSchema as JsonSchema }
                    : {}),
                  ...(options.validationOutputSchema !== undefined
                    ? { outputSchema: options.validationOutputSchema as JsonSchema }
                    : {}),
                },
                'callStepWithTools',
              )
            : undefined;
        if (parsed !== null && verdict?.valid === true) {
          return withCorrectionCount({ output: parsed, toolCalls: tool_call_records });
        }
        // Invalid (schema-invalid OR unparseable) — append a leak-safe correction and keep
        // looping. D5: names/paths/keywords + expected types + enum/const allowedValues, NEVER
        // the offending value. D6: one breadcrumb per correction.
        correction_count++;
        const summary =
          verdict !== undefined
            ? renderSubmissionProblems(verdict)
            : 'no valid JSON object could be extracted from the response';
        console.error(`  ⚠ output rejected (in-conversation); correcting (${correction_count})`);
        history.push({ role: 'assistant', content: text });
        history.push({
          role: 'user',
          content: `Your response did not match the required JSON schema: ${summary}. Try again.`,
        });
        tool_call_count++; // schema correction consumes a slot
        if (tool_call_count >= maxCalls) {
          return performFinalExtraction();
        }
      }
    }
  }
}
