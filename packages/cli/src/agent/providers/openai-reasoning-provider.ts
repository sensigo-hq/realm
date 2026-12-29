// openai-reasoning-provider.ts — OpenAI reasoning model provider (o1-series) for realm agent.
// Extends LlmProvider (not ToolCapableLlmProvider) — o1-series models do not support the tools parameter.
import type { Effort, RequestEndpoint, UsageRecord } from '@sensigo/realm';
import { WorkflowError } from '@sensigo/realm';
import { withChatEffort } from './openai-tool-wire.js';
import {
  LlmProvider,
  endpointOf,
  responseModel,
  type PromptCacheRequest,
  type ProviderCapabilities,
  type CallStepWithMetaResult,
} from './llm-provider.js';
// issue #600 PR 2 (B4): the OpenAI SDK's default address, OpenAI's one copy.
import { OPENAI_DEFAULT_BASE_URL } from './openai-provider.js';
// caching 3-B (D2): the one cache-key rule, shared with the Chat Completions provider.
import { openAiCachePlan, openAiSplitFacts, withCacheKey } from './openai-provider.js';
import { makeClient, type OwnPlace } from './own-place.js';
import { openAiEndedEarly, refuseEndedEarly, type EndedEarly } from './answer-end.js';
import {
  buildSystemPrompt,
  extractJsonObject,
  sanitizeError,
  driveCreate,
  clientRetries,
  type ModelResend,
  makeCountingFetch,
  type LlmClock,
  type WireCounters,
  attachBilledUsage,
  passedSnippet,
  sendUnderGatewayRule,
  type CacheFieldMemory,
} from './agent-utils.js';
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
 * issue #600 PR 1a — the response's `usage` block, typed LOCALLY (same discipline as the other two
 * providers; `bounded` is `Promise<any>` here too since `rawCreate` was already `Promise<unknown>`
 * — the third erasure D1 names for this provider was the RETURN type, not this shape).
 */
export interface OpenAiReasoningUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
}

function toUsageRecord(
  index: number,
  requestStart: string,
  u: OpenAiReasoningUsage | undefined,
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

/**
 * Issue #600 PR 2 (B3) — what realm asked for on an o1 request, and where it sent it: the
 * response's `model`, `provider_rules` (realm asks for nothing; caching 3-B: a cache key, when sent,
 * is recorded as `cache_key_sent`), the endpoint, and that OpenAI reports no lifetime split. Never
 * `provider`: `realm agent` stamps that.
 */
function reasoningRequestFacts(response: unknown, client: unknown): Partial<UsageRecord> {
  const model = responseModel(response);
  const endpoint = endpointOf(client, OPENAI_DEFAULT_BASE_URL);
  return {
    ...(model !== undefined ? { model } : {}),
    cache_requested: 'provider_rules',
    ...(endpoint !== undefined ? { endpoint } : {}),
    cache_split_offered: false,
  };
}

function readOpenAiReasoningUsage(response: unknown): OpenAiReasoningUsage | undefined {
  if (typeof response !== 'object' || response === null) return undefined;
  const u = (response as { usage?: unknown }).usage;
  if (typeof u !== 'object' || u === null) return undefined;
  return u as OpenAiReasoningUsage;
}

/**
 * Short alias so `rawCreate` fits on ONE line — the issue-#401 source rail greps providers for
 * `.create(` and requires `rawCreate =` on the SAME line; a wrapped call would make the rail stop
 * matching, and a source-text guard that stops matching does not fail, it stops guarding (the
 * #189 purge-guard lesson).
 */
type Rec = Record<string, unknown>;

/**
 * Returns the max_completion_tokens for the given OpenAI reasoning model.
 * For o1-series models this covers both reasoning tokens and visible output.
 * Source: https://platform.openai.com/docs/models
 */
function resolveMaxCompletionTokens(model: string): number {
  if (/^o1-mini/i.test(model)) return 65536;
  // o1, o1-preview, and any other o1 variant default to 32768.
  return 32768;
}

/**
 * OpenAI reasoning model provider for realm agent.
 * Handles the o1-series (o1, o1-mini, o1-preview), which differ from standard chat completions:
 * - No `response_format` parameter (JSON enforced via system prompt + retry).
 * - System prompt content is folded into the first user message — the safe
 *   universal approach for the full o1 lineage. (o1 originally rejected the
 *   system role; later versions accept it as a developer role, but prepending
 *   to the user message works uniformly across all revisions.)
 * - Tool calling is not supported — this class extends LlmProvider, not
 *   ToolCapableLlmProvider, so `isToolCapable` returns false for these instances.
 *   o3 and later support tools and route to OpenAIProvider instead.
 */
export class OpenAIReasoningProvider extends LlmProvider {
  private readonly model: string;
  /** Caching 3-B (D1): resolved once by `resolveProvider` (the client reads `OPENAI_BASE_URL`). */
  private readonly endpoint: RequestEndpoint;
  /** The key of a name in `realm.yaml`, when it has its own. */
  private readonly own: OwnPlace | undefined;
  /** Caching 3-B (D3): the runner's setting, which decides whether the cache key is sent. */
  private readonly promptCache: PromptCacheRequest | undefined;
  /** Caching 3-B (E3): this drive's memory of a gateway's refusal of the cache key. */
  private readonly cacheFields: CacheFieldMemory = {};

  constructor(
    model: string,
    opts?: {
      endpoint?: RequestEndpoint;
      promptCache?: PromptCacheRequest;
      own?: OwnPlace | undefined;
    },
  ) {
    super();
    this.model = model;
    this.own = opts?.own;
    this.endpoint = opts?.endpoint ?? 'default';
    this.promptCache = opts?.promptCache;
  }

  /**
   * Issue #313: DECLARATION ONLY. `jsonMode` keeps the base value (this provider enforces JSON
   * through the prompt), and `providerId` exists so evidence names the provider honestly and so
   * the eligibility profile resolves explicitly rather than by accident. No `response_format`
   * work here: the o1 family's structured-output support is deliberately out of scope (#351).
   */
  capabilities(): ProviderCapabilities {
    // caching 3-B (D1, D3): OpenAI caches by its own rules; the endpoint decides the key's words.
    return {
      jsonMode: false,
      providerId: 'openai-reasoning',
      promptCache: 'provider',
      endpoint: this.endpoint,
    };
  }

  /**
   * issue #600 PR 1a (D1a) — the shared body, matching the other two providers'
   * `callStepInternal`. `callStep`'s public signature stays untouched (constraint 2) — it calls
   * this and discards `usage` by construction.
   */
  private async callStepInternal(
    prompt: string,
    inputSchema?: Record<string, unknown>,
    agentProfileInstructions?: string,
    callOpts?: { llmClock?: LlmClock; cachePrefixChars?: number; effort?: Effort },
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

    const options = {
      // issue #401: realm's own bound (see the twin comment in anthropic-provider.ts).
      ...(clock?.declaredPerAttemptMs !== undefined ? { timeout: clock.declaredPerAttemptMs } : {}),
      maxRetries: clientRetries(clock),
      fetch: makeCountingFetch(counters),
    };
    const client = makeClient(mod.default, 'openai', options, this.own);

    const rawCreate = (b: Rec, o: Rec): Promise<unknown> => client.chat.completions.create(b, o);
    // Gap 2, unit (i-b): `resend` names the gateway rule's re-send, which uses no try.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bounded = (asked: Rec, resend?: ModelResend): Promise<any> => {
      const body = withChatEffort(asked, callOpts?.effort);
      return clock !== undefined
        ? driveCreate(rawCreate, body, clock, counters, { resend })
        : rawCreate(body, {});
    };

    // Fold system prompt into the user message — safe for all o1-series API revisions.
    const systemPrompt = buildSystemPrompt(inputSchema, agentProfileInstructions);
    const userContent = `${systemPrompt}\n\n${prompt}`;
    // caching 3-B (D2, site 5): the cache key, on this request and on its JSON retry.
    const plan = openAiCachePlan(
      prompt,
      callOpts?.cachePrefixChars,
      this.endpoint,
      this.promptCache,
    );

    type Message = { role: 'user' | 'assistant'; content: string };
    const messages: Message[] = [{ role: 'user', content: userContent }];

    // issue #600 PR 1a: ONE entry per WIRE REQUEST, in wire order.
    const requests: UsageRecord[] = billed ?? [];
    // Gap 1, unit A1: each answered request's text, one per entry of `requests`. Its system text is
    // folded into the user message, so its messages are that one user message, as sent (unit A2b:
    // and the last send while it has no answer).
    const texts = callTexts.answered;
    const makeRequest = async (
      msgs: Message[],
    ): Promise<{ content: string; endedEarly: EndedEarly | undefined }> => {
      const requestStart = new Date().toISOString();
      const base = {
        model: this.model,
        max_completion_tokens: resolveMaxCompletionTokens(this.model),
        messages: msgs,
      };
      // caching 3-B (E3): under the gateway rule — a custom endpoint that refuses the key gets the
      // request once more without it.
      let body: Record<string, unknown> = base;
      // Gap 1, unit A2b: while it has no answer, the call's unanswered request is the body last built.
      const response = await trackSend(
        callTexts,
        () => openAiSentText(body),
        () =>
          sendUnderGatewayRule(this.cacheFields, this.endpoint, (withCache, resend) => {
            body = withCache ? withCacheKey(base, plan) : base;
            return bounded(body, resend);
          }),
      );
      // Gap 1, unit A1: the request's text beside its record, in the same statement.
      pushAnswered(
        requests,
        toUsageRecord(requests.length, requestStart, readOpenAiReasoningUsage(response), {
          ...reasoningRequestFacts(response, client),
          // caching 3-M (A-0): on every request; the prompt part is the step's prompt as given,
          // never `messages[0]` (the system text folded in) or the retry's answer.
          ...openAiSplitFacts(body, plan, systemPrompt, prompt),
          ...(this.cacheFields.rejected !== undefined
            ? { cache_controls_rejected: this.cacheFields.rejected }
            : {}),
        }),
        texts,
        openAiAnsweredText(body, response),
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
    // issue #600 PR 1a (D9): two billed, completed requests preceded this throw.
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
    callOpts?: { llmClock?: LlmClock; effort?: Effort },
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
   * issue #600 PR 1a (D1a/D1b) — this provider previously had NO override at all, so it inherited
   * the base default, which routes through the PUBLIC `callStep` and returns `{ output }` — usage
   * was computed and dropped at that boundary for every step, structured_output-declared or not
   * (the o1 family never supports structured_output — #351 — so this override always takes the
   * bare shape). Now it calls its own private internal directly.
   */
  override async callStepWithMeta(
    prompt: string,
    inputSchema?: Record<string, unknown>,
    agentProfileInstructions?: string,
    opts?: {
      structuredOutputStrict?: boolean;
      llmClock?: LlmClock;
      cachePrefixChars?: number;
      effort?: Effort;
    },
  ): Promise<CallStepWithMetaResult> {
    const billed: UsageRecord[] = [];
    const callTexts = newCallTexts(opts?.llmClock);
    try {
      return await this.callStepInternal(
        prompt,
        inputSchema,
        agentProfileInstructions,
        {
          ...(opts?.llmClock !== undefined ? { llmClock: opts.llmClock } : {}),
          ...(opts?.cachePrefixChars !== undefined
            ? { cachePrefixChars: opts.cachePrefixChars }
            : {}),
          ...(opts?.effort !== undefined ? { effort: opts.effort } : {}),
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
}
