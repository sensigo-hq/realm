// agent-utils.ts — Shared utility functions for LLM provider agentic loops.
import type {
  AgentSubmissionValidation,
  CacheControlField,
  CacheControlsRejected,
  CacheReference,
  DriveFailureRecord,
  Effort,
  ExecuteChainOptions,
  ModelAttempt,
  RequestEndpoint,
  RetryConfig,
  UsageRecord,
} from '@sensigo/realm';
import {
  CLAIMABLE_ERROR_CLASSES,
  WorkflowError,
  classifyModelFailure,
  describeValidationProblems,
  failedRequestSends,
  modelRetryScheduleMs,
  modelRetryWaitMs,
  renderProblemsLines,
} from '@sensigo/realm';
import { createHash } from 'node:crypto';
import {
  buildDisclosureSet,
  disclose,
  discloseSplit,
  discloseValue,
  type DisclosureSet,
} from '@sensigo/realm';
import { stripMarks, writerSetFor } from '../../output/writer.js';
import { shownEnvironment } from '../../lib/settings-file.js';
import { toolCallEnd } from '../mcp/mcp-client.js';
import { answeredUnder, isOutage, waitOf, type ModelWait } from '../model-wait.js';

const SYSTEM_PROMPT_BASE =
  'You are an AI agent executing a step in a structured workflow.\n' +
  'Your task is described below. Respond with a JSON object only — no markdown, no explanation.';

// Used only when a `__realm_submit__` tool is actually offered on the call this prompt accompanies
// (anthropic-provider.ts callStep) — the JSON-only line is replaced with a call-the-tool-or-answer
// line so the model knows the tool exists. Otherwise output is byte-unchanged (see structuredToolOffered).
const SYSTEM_PROMPT_BASE_WITH_TOOL =
  'You are an AI agent executing a step in a structured workflow.\n' +
  'Your task is described below. Call the `__realm_submit__` tool with your result, or respond ' +
  'with a JSON object only — no markdown, no explanation.';

/**
 * Builds the system prompt for an agent step, optionally prepending an agent profile and/or
 * including the output schema.
 *
 * @param structuredToolOffered When true, the JSON-only line is replaced to mention the
 *   `__realm_submit__` tool. Pass true ONLY when a call actually offers that tool (never true
 *   just because a schema is present) — the default/absent path is byte-identical to before.
 */
export function buildSystemPrompt(
  inputSchema?: Record<string, unknown>,
  agentProfileInstructions?: string,
  structuredToolOffered?: boolean,
): string {
  const basePrompt =
    structuredToolOffered === true ? SYSTEM_PROMPT_BASE_WITH_TOOL : SYSTEM_PROMPT_BASE;
  const base =
    agentProfileInstructions !== undefined
      ? `${agentProfileInstructions}\n\n${basePrompt}`
      : basePrompt;
  if (inputSchema === undefined) return base;
  return `${base}\nThe JSON must conform to this schema: ${JSON.stringify(inputSchema)}`;
}

/**
 * #729 PR-3 (RECORD 01 #19; prompt 03 L-5): what a model is given and what the run record keeps of a
 * drive are disclosed by core's law, for the agent audience: the declared values of the drive's
 * manifest, the environment (core's one filter: 8 characters and over, the #407 rules, HOME and
 * values under it), the credential names and the anchors — every form of every value
 * (`variantsOf`), marked on the original text and replaced once. The set builder is core's
 * (`buildDisclosureSet`); this module keeps only the drive's declared values.
 */
let driveDeclared: Readonly<Record<string, string>> = {};

/**
 * The declared secret VALUES of this drive's manifest (dotenv-sourced values are absent from the
 * environment, so without this they would pass). Values only, module-level, never persisted; set
 * once per agent run by `runAgent` from the loaded extensions result.
 */
export function setAdditionalRedactionValues(values: readonly string[]): void {
  driveDeclared = Object.fromEntries(values.map((value, i) => [`manifest#${i + 1}`, value]));
}

/**
 * The set for what a model and the run record are given. Under the CLI's writer, its agent set —
 * every manifest this process loaded, and the manifests' not-secret lists; a library caller with no
 * writer gets the environment's set and the drive's declared values, built by core per call.
 */
export function agentDisclosureSet(): DisclosureSet {
  return (
    writerSetFor('agent') ??
    buildDisclosureSet({
      env: shownEnvironment(),
      cwd: process.cwd(),
      declared: driveDeclared,
      declaredState: 'resolved',
      audience: 'agent',
    }).set
  );
}

/** Text as a model and the run record are given it: every tier, and no span mark (D3/07 R3-4) —
 *  the marks removed BEFORE the law reads it (F26), so none can part a name from its value. */
export function discloseForAgent(text: string): string {
  return discloseForAgentCounted(text).text;
}

/** Gap 1, unit A1: {@link discloseForAgent}'s text, and how many values it hid (every tier). */
export function discloseForAgentCounted(text: string): { text: string; hidden: number } {
  const { text: shown, hidden } = disclose(stripMarks(text), agentDisclosureSet(), 'all');
  return { text: shown, hidden: hidden.declared + hidden.environment + hidden.pattern };
}

/**
 * Caching 3-B (C1, D4.6-7): {@link discloseForAgent}'s text cut in two at the brief's boundary
 * `chars` (the RAW prompt's UTF-16 code units), from the same set and the same one marking pass —
 * the head is the part a provider caches. `stripMarks` runs before the law, so the cut is moved left
 * by the span-mark characters (U+E000–U+E002) before it. A split is returned only when its two pieces
 * are exactly `discloseForAgent(prompt)`; otherwise none (the prompt is then sent unsplit). On this
 * edge that equality is the split law itself, so no real input fails it; the guard is the backstop.
 */
export function discloseForAgentSplit(
  prompt: string,
  chars: number,
  // The guard's stand-in seam: the text the pieces must equal, `discloseForAgent(prompt)` unless a
  // cell passes another (D4.6-7: on this edge no real input makes them differ).
  disclosed: string = discloseForAgent(prompt),
): { head: string; tail: string } | undefined {
  let marks = 0;
  for (let i = 0; i < Math.min(chars, prompt.length); i++) {
    const code = prompt.charCodeAt(i);
    if (code >= 0xe000 && code <= 0xe002) marks++;
  }
  const { head, tail } = discloseSplit(
    stripMarks(prompt),
    chars - marks,
    agentDisclosureSet(),
    'all',
  );
  return disclosed === head + tail ? { head, tail } : undefined;
}

/** Caching 3-B (A6, B2): the SHA-256 of a text's UTF-8 bytes, as 64 lowercase hex characters. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Converts an error value to a string and hides what the law hides for the agent audience
 * ({@link discloseForAgent}). The messages it returns are stored (`drive_failures`, a tool call's
 * error) and printed, so every tier applies before any cut.
 */
export function sanitizeError(err: unknown): string {
  let text: string;
  if (err instanceof Error) {
    text = err.message;
  } else if (typeof err === 'string') {
    text = err;
  } else {
    text = String(err);
  }
  return discloseForAgent(text);
}

/**
 * #729 PR-3 (D3/08 S2): a provider's snippet of what it was sent back — escaped (a newline, an
 * escape character or any other control is its JSON escape; the C1 controls and the line
 * separators too), then disclosed with every tier, then cut at `cap` with `…`. The cut comes last,
 * so no start of a secret is kept (I4); a long ordinary text shows its first `cap` characters.
 */
export function passedSnippet(value: unknown, cap = 200): string {
  const text =
    value instanceof Error ? value.message : typeof value === 'string' ? value : String(value);
  const escaped = JSON.stringify(text)
    .slice(1, -1)
    .replace(
      /[\u007f-\u009f\u2028\u2029]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
  const passed = discloseForAgent(escaped);
  return passed.length > cap ? `${passed.slice(0, cap)}…` : passed;
}

/**
 * Serializes an MCP tool result to a string, disclosed for the agent audience ONCE (L-5): a string
 * result through the law; any other result normalised through JSON and walked as a value (core's
 * `discloseValue`) BEFORE it is encoded — every key and string read DECODED, so a value JSON-escaped
 * by the result's encoding is raw again there, and a value under a credential name is hidden whole.
 * A number or boolean whose JSON text holds a member becomes `"[REDACTED]"`, so the output parses.
 * Then one pass over the encoded output with the same set (idempotent): it hides a value only the
 * encoded text spells — one ending in a lone `\`, which the walk cannot read — as the serializer did
 * before.
 *
 * The span marks are stripped FIRST, on both branches (the filter-mask fix, B3): a mark planted
 * inside a value would part it and defeat the match, so it goes before any mask (the walk strips
 * every string and key it reads, and the encoded output is stripped before its pass).
 *
 * A result `JSON.stringify` cannot encode (`undefined`, a function, a symbol) reads `undefined`, as
 * before; one it throws on (a cycle, a BigInt) throws, as before.
 */
export function serializeToolResult(result: unknown): string {
  const set = agentDisclosureSet();
  if (typeof result === 'string') return disclose(stripMarks(result), set, 'all').text;
  const encoded = JSON.stringify(result) as string | undefined;
  if (encoded === undefined) return 'undefined';
  const shown = discloseValue(JSON.parse(encoded) as unknown, set, 'agent').value;
  return disclose(stripMarks(JSON.stringify(shown)), set, 'all').text;
}

/** The `error` text for a Class-B result whose content carries no readable text at all. */
export const CLASS_B_NO_TEXT_MARKER = 'tool returned isError with no text content';

/**
 * Extracts the failure text from a POLITELY FAILED tool call — issue #345.
 *
 * MCP defines two ways a tool call fails. The transport can reject (Class A: an exception, which
 * the providers' catch branch already records honestly), or the call can RETURN normally with
 * `isError: true` inside the result (Class B: the polite failure the spec defines for a tool
 * reporting its own error to the model). Class B used to be minted as a success — no `error`
 * field, the failure text buried inside `result` — which made the record type's own doc contract
 * false and made every tool-reliability count read failures as successes.
 *
 * Returns the sanitized failure text for a Class-B result, or `undefined` for anything else — so
 * a caller writes `const err = classBError(raw)` and branches on presence.
 *
 * WHY `=== true` AND NOT TRUTHINESS. The SDK zod-validates every `callTool` response against
 * `CallToolResultSchema`, where `isError` is `z.boolean().optional()`. A non-boolean `isError`
 * fails that parse, the promise REJECTS, and the call lands in the catch branch as Class A —
 * recorded WITH an `error` either way. So the spec-illegal world cannot reach this mint through
 * the real transport, and a strict check cannot silently swallow a failure. (The fixture in the
 * strict-boolean cell models a wire state that cannot occur; it exists to pin the choice, not a
 * reachable case.) This premise breaks only if realm switches to
 * `CompatibilityCallToolResultSchema` or talks to a raw transport that skips validation — if that
 * ever happens, revisit this line first.
 */
export function classBError(rawResult: unknown): string | undefined {
  if (typeof rawResult !== 'object' || rawResult === null) return undefined;
  const result = rawResult as { isError?: unknown; content?: unknown };
  if (result.isError !== true) return undefined;

  const blocks = Array.isArray(result.content) ? result.content : [];
  const text = blocks
    .filter(
      (b): b is { type: 'text'; text: string } =>
        typeof b === 'object' &&
        b !== null &&
        (b as { type?: unknown }).type === 'text' &&
        typeof (b as { text?: unknown }).text === 'string',
    )
    .map((b) => b.text)
    // '\n' is specified rather than incidental: two providers mint this and a different join
    // would make the same failure read differently depending on which one ran.
    .join('\n');

  // Empty JOINED text, not merely absent blocks — `text: ''` is transport-legal, and an empty
  // `error` would be invisible to inspect's truthiness check, so a politely-failed call would
  // render as unfailed. The marker is what stops that.
  //
  // Tested on the TRIMMED text, and that is not fussiness: TWO empty blocks join to `'\n'`, which
  // is length 1 and would have sailed past a `length === 0` check — producing an `error` that is
  // technically truthy and visually nothing, which is the same invisible failure wearing a
  // different hat. (Found by the all-empty cell below, which is why it exists.) The returned text
  // is never trimmed — only the emptiness question is.
  if (text.trim().length === 0) return CLASS_B_NO_TEXT_MARKER;
  return sanitizeError(text);
}

/** Splits "server_id:tool_name" into its components. Throws if the format is invalid. */
export function parseNamespacedId(id: string): { serverId: string; toolName: string } {
  const colonIdx = id.indexOf(':');
  if (colonIdx === -1) {
    throw new Error(`Invalid namespaced tool id '${id}' (expected format: 'serverId:toolName')`);
  }
  return { serverId: id.slice(0, colonIdx), toolName: id.slice(colonIdx + 1) };
}

/** Returns the text of every ```-fenced code block (language tag optional), in document order. */
function extractFencedBlocks(text: string): string[] {
  const blocks: string[] = [];
  const fenceRe = /```[^\n`]*\n?([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(text)) !== null) {
    blocks.push(match[1] ?? '');
  }
  return blocks;
}

/**
 * Scans text for top-level (depth-0) balanced `{...}` substrings, left to right. A `{`/`}`
 * inside a string literal — including an escaped quote `\"` or escaped backslash `\\` — never
 * affects brace depth, so a value like `{"a":"}"}` is captured whole rather than truncated at
 * the brace inside the string.
 */
function findBalancedObjectCandidates(text: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escapeNext = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start !== -1) {
        candidates.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return candidates;
}

/** Parses each candidate; returns the LAST one that is a plain object, or null if none are. */
function lastParsedObject(candidates: string[]): Record<string, unknown> | null {
  let result: Record<string, unknown> | null = null;
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        result = parsed as Record<string, unknown>;
      }
    } catch {
      // A brace-balanced substring is not necessarily valid JSON on its own — skip and keep scanning.
    }
  }
  return result;
}

/**
 * Extracts a single JSON object from LLM output text — the robust fallback for a model that
 * ignores "respond with JSON only" and instead wraps its answer in a fenced code block, a
 * preamble/postamble, or an illustrative example before the real answer. Object-only: a bare
 * top-level array or scalar is rejected (returns null).
 *
 * Algorithm: prefer the content of ```-fenced code blocks, if any are present (falling back to
 * the raw text if fences yield no usable object); scan for top-level balanced `{...}` substrings
 * (string/escape-aware); return the LAST candidate that parses to a plain object. Preferring the
 * last candidate — not the first — defeats the "For example {...}. Answer: {...}" preamble trap,
 * where an earlier illustrative example must not be mistaken for the real answer.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const fenced = extractFencedBlocks(text);
  if (fenced.length > 0) {
    const fromFences = lastParsedObject(findBalancedObjectCandidates(fenced.join('\n')));
    if (fromFences !== null) return fromFences;
    // Fences present but didn't contain a usable object — fall back to the full raw text.
  }
  return lastParsedObject(findBalancedObjectCandidates(text));
}

// issue #224: the required-keys-only `validateSchema` check that used to gate both providers'
// in-conversation correction loops has been REPLACED at its only two call sites by the full-AJV
// `validateAgentSubmission` (core) — see anthropic-provider.ts/openai-provider.ts. Removed here
// rather than left dead: it had no other caller and no test referenced it directly.

// issue #759: the #224-local summarizer (`summarizeAgentValidationErrors`, its own cap of 10 and
// its `const` normalisation) and its line renderer (`renderValidationSummaryEntry`) MOVED to core —
// the one whitelist (`whitelistValidationRow`, with the schema's allowed values) and the LINES
// rendering (`renderProblemsLines`, the same words, then `and N more`) in
// `packages/core/src/validation/validation-problems.ts`.

/**
 * issue #759 (Part F): the providers' in-conversation correction trailer — the verdict's rows
 * (capped at `VALIDATION_PROBLEMS_SHOWN`) through core's one composer (the whitelist, with the
 * schema's own `enum`/`const` allowed values — never a submitted value), rendered as LINES, then
 * `and N more` from the verdict's carried total (`errorCount − rawErrors.length` — never a recount).
 * Both providers call this one function.
 */
export function renderSubmissionProblems(
  verdict: Pick<AgentSubmissionValidation, 'rawErrors' | 'errorCount'>,
): string {
  return renderProblemsLines(
    describeValidationProblems(verdict.rawErrors, 'c37').problems,
    verdict.errorCount - verdict.rawErrors.length,
  ).join('\n');
}

/** Returns a Promise that rejects with a timeout error after `ms` milliseconds. */
export function rejectAfter(ms: number): Promise<never> {
  return new Promise<never>((_, reject) =>
    setTimeout(() => reject(new ToolTimeout(`tool call timed out after ${ms}ms`)), ms),
  );
}

/** Realm stopped waiting for a tool ({@link rejectAfter}). The tool was not stopped: it may go on. */
class ToolTimeout extends Error {}

/** What the model reads of a tool call that threw; `said` is the error's text as the record keeps it. */
export function toolErrorForModel(err: unknown, said: string): string {
  if (said.length === 0) return 'Error: (redacted)';
  return err instanceof ToolTimeout || toolCallEnd(err) === 'broke_off'
    ? `Error: ${said}. It may still have run: check before calling it again.`
    : `Error: ${said}`;
}

/**
 * Issue #313: the ONE shared HTTP-status extractor, hoisted verbatim from anthropic-provider.ts
 * so both provider ladders key on the same duck-type instead of maintaining a copy each.
 *
 * Duck-typed by necessity — both `@anthropic-ai/sdk` and `openai` are consumer-supplied peer
 * dependencies (absent from this repo and CI), so neither SDK's real error class can be
 * imported or `instanceof`-checked here. `.status` is the documented public `APIError` contract
 * of both SDKs. ACCEPTED RESIDUAL, on record and owner-ratified: this shape cannot be verified
 * in CI. It inherits exactly the class the owner ratified for the Anthropic SDK in #236 — if a
 * future SDK major renamed the field, the ladder would stop engaging and every strict failure
 * would surface as a plain error rather than a silent wrong downgrade (fail-loud, not fail-quiet).
 */
export function extractHttpStatus(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return undefined;
}

/**
 * Issue #313: the provider's machine-readable error fields, captured VERBATIM for evidence.
 * `null` is preserved and meaningful — OpenAI returns `param: null, code: null` for the
 * model-unsupported class, where the message is prose-only. Strict stays status-keyed: the strict
 * ladders never key on these. On a custom endpoint, a 400 that names a cache field Realm added drops
 * that field ({@link cacheFieldRefusal}; owner, 2026-11-03).
 */
export function extractApiErrorFields(err: unknown): {
  api_param?: string | null;
  api_code?: string | null;
} {
  if (typeof err !== 'object' || err === null) return {};
  const e = err as { param?: unknown; code?: unknown };
  const out: { api_param?: string | null; api_code?: string | null } = {};
  if ('param' in e) out.api_param = typeof e.param === 'string' ? e.param : null;
  if ('code' in e) out.api_code = typeof e.code === 'string' ? e.code : null;
  return out;
}

// =================================================================================================
// issue #401 — the per-create budget: the counting fetch, the ceiling, and the attribution
//
// THE INVARIANT: no single model request can hold a drive hostage. The SDK's own `timeout` bounds
// one ATTEMPT; nothing bounded the whole create, so a server directing a two-hour Retry-After, or
// a connection that hung after headers, could park a drive indefinitely with nothing recorded.
//
// Scope, stated because the claim must not overreach: this bounds realm's IN-REPO providers, which
// consume the clock. A `--provider-module` provider still gets the RECORD when it fails — it just
// does not get the bound.
// =================================================================================================

/** Realm's own retry count, passed EXPLICITLY to every SDK client. */
export const MAX_RETRIES = 2;

/** The longest pause a model client makes on its own between its tries. */
const CLIENT_LONGEST_PAUSE_MS = 8_000;

/** The download allowance the derived ceiling adds on top of the retry budget. */
const DOWNLOAD_ALLOWANCE_MS = 60_000;

/** What a provider attaches to an error it throws, so a chokepoint can classify it precisely. */
export interface DriveCallPayload {
  error_class?: string;
  /**
   * Attempts the wrapper SAW COMPLETE. An attempt still in flight when the ceiling fired is not
   * counted — so a pre-header hang records 0, truthfully: nothing came back.
   */
  attempts_sdk?: number;
  elapsed_ms?: number;
  last_observed_status?: number;
  retry_after_observed_ms?: number;
  declared_per_attempt_ms?: number;
  derived_ceiling_ms?: number;
  /**
   * Issue #610: what the requests that returned before the throw billed, one entry per request in
   * wire order (`attachBilledUsage`, or a provider's own typed throw). Absent when none returned.
   */
  usage?: UsageRecord[];
}

/** What one client's fetch wrapper has seen. Per-invocation, minted beside the client. */
export interface WireCounters {
  attempts: number;
  /** The origin of the address the last request went to. */
  origin?: string | undefined;
  /** The step waits for its model: Realm, not the model client, follows a long `Retry-After` of it. */
  isWaiting?: boolean;
  /** The answer is asked for in parts, so five minutes without any of it say that it broke. */
  isInParts?: boolean;
  lastStatus?: number;
  lastRetryAfterMs?: number;
}

/**
 * The step's limit passed while its answer still came. Another try would cost the same and end the
 * same, so it is an answer that Realm could not use, and there is none.
 */
export class StepLimitPassed extends WorkflowError {
  constructor(limitMs: number, lever: string) {
    super(
      `Anthropic had not finished its answer after ${limitMs / 1000} s, so Realm did not use it; ${lever}`,
      { code: 'ENGINE_STEP_FAILED', category: 'ENGINE', agentAction: 'stop', retryable: false },
    );
  }
}

/** The clock one step drives under. */
export interface LlmClock {
  ceilingMs: number;
  declaredPerAttemptMs?: number;
  /**
   * The limit on one try where nobody chose one and the model client's own ten minutes are too short
   * (the two highest efforts). It is not a declaration, so it is not recorded.
   */
  defaultPerAttemptMs?: number;
  /**
   * WHERE the per-attempt value came from. Set once, at run-agent's clock construction, and read
   * only by the disclosure: it decides whether `declared_per_attempt_ms` is recorded at all (a
   * default nobody chose is not a declaration) and which lever the abort message names.
   *
   * Absent on a hand-built clock — a unit cell, a caller that constructed one directly — and the
   * message then names BOTH levers, because with no provenance either could be the live one.
   */
  perAttemptSource?: 'step' | 'flag' | 'default';
  /**
   * Gap 2, unit (i-b): the step's `retry` policy, present only on an agent step that declares
   * `retry`. With it, Realm's own providers turn their model client's retries off and try each
   * model request again themselves, as the policy says; a provider module that declares
   * `handlesRetries` reads it and does the same.
   */
  retry?: ModelRetryPolicy;
}

/**
 * Gap 2, unit (i-b): how an agent step's failed model requests are tried again, on the clock its
 * provider is given (`LlmClock.retry`). Realm's own providers follow it; a provider module that
 * declares `handlesRetries` in its capabilities follows it itself.
 */
export interface ModelRetryPolicy {
  /** The step's `retry` block, as declared. */
  readonly retry: RetryConfig;
  /**
   * The cap on one model request with all its tries, waits and re-sends, in milliseconds, measured
   * from its first send: the step's `retry.total_timeout_seconds` when declared, else derived.
   */
  readonly capMs: number;
  /** Where `capMs` comes from: the step's `retry.total_timeout_seconds`, or Realm's derivation. */
  readonly capSource: 'declared' | 'derived';
  /**
   * Asked before each re-send after a wait: resolves `false` when nothing more may be sent (the
   * drive was told to stop, another drive took the step back, or the run ended). A provider that
   * handles retries calls it before each re-send.
   */
  readonly mayResend: () => Promise<boolean>;
}

/** Gap 2, unit (i-b): a re-send that answers a failed send of the same request (`ModelAttempt.then`). */
export type ModelResend = NonNullable<ModelAttempt['then']>;

/** What a {@link driveCreate} call is, beyond its body: a re-send of the request before it, and how
 *  the provider names a workspace refusal (Anthropic). */
export interface DriveCreateOptions {
  resend?: ModelResend | undefined;
  workspaceRefusal?: (err: unknown) => boolean;
  /** A failure the strict ladder takes at once, with no wait and no further try (Anthropic's
   *  grammar-unavailable 503 on a strict request). */
  toLadder?: ((err: unknown) => boolean) | undefined;
}

/** One step's record of its failed model tries, and the request now being tried. */
interface AttemptLog {
  attempts: ModelAttempt[];
  /** The current request's place among the step's requests, from 0; -1 before the first. */
  request: number;
  /** When the current request's cap runs out, on the monotonic clock. */
  deadline: number;
  /** Tries of the current request so far (its re-sends not counted). */
  triesUsed: number;
  /** The current request's last failure, for a re-send the tries no longer allow. */
  lastError?: unknown;
  random: () => number;
}

const ATTEMPT_LOGS = new WeakMap<ModelRetryPolicy, AttemptLog>();

function logOf(policy: ModelRetryPolicy): AttemptLog {
  let log = ATTEMPT_LOGS.get(policy);
  if (log === undefined) {
    log = { attempts: [], request: -1, deadline: 0, triesUsed: 0, random: Math.random };
    ATTEMPT_LOGS.set(policy, log);
  }
  return log;
}

/** Gap 2, unit (i-b): a step's retry policy, with an empty record of its failed tries. */
export function makeModelRetryPolicy(
  policy: ModelRetryPolicy,
  random: () => number = Math.random,
): ModelRetryPolicy {
  const made: ModelRetryPolicy = { ...policy };
  ATTEMPT_LOGS.set(made, { attempts: [], request: -1, deadline: 0, triesUsed: 0, random });
  return made;
}

/** Gap 2, unit (i-b): the failed tries a step's policy has recorded, in send order (a copy). */
export function modelAttemptsOf(policy: ModelRetryPolicy): ModelAttempt[] {
  return (ATTEMPT_LOGS.get(policy)?.attempts ?? []).map((entry) => ({ ...entry }));
}

/**
 * Gap 2, unit (i-b): the model client's own retries for a create under `clock`: none when the step
 * declares `retry` (Realm's loop owns them), else {@link MAX_RETRIES}, as before.
 */
export function clientRetries(clock: LlmClock | undefined): number {
  return clock?.retry !== undefined ? 0 : MAX_RETRIES;
}

/** The limit on one try of a model request; `undefined` leaves it to the model client. */
export const perAttemptMsOf = (clock: LlmClock | undefined): number | undefined =>
  clock?.declaredPerAttemptMs ?? clock?.defaultPerAttemptMs;

/** That limit, as the option a model client takes. */
export const timeoutOf = (clock: LlmClock | undefined): { timeout?: number } => {
  const timeout = perAttemptMsOf(clock);
  return timeout === undefined ? {} : { timeout };
};

/**
 * The largest delay a timer can hold. Past it `setTimeout` overflows and fires ~immediately,
 * which would inVERT a huge budget into an instant abort (gate-expiry-timer.ts:24 clamps for the
 * same reason). Both timers matter here: realm's own ceiling, and the `timeout` realm hands the
 * SDK — an unclamped per-attempt value overflows one layer down and returns as a
 * `connection_timeout` that has nothing to do with the connection.
 */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Derives the whole-create ceiling from a per-attempt value.
 *
 * `perAttempt × (MAX_RETRIES + 1)` covers every attempt the SDK will make, plus the backoff it
 * sleeps between them, plus a download allowance so a large-but-progressing response is never
 * killed for being large. The backoff term is the SDK's OWN schedule summed as an UPPER bound —
 * its jitter only ever reduces the wait, so budgeting the un-jittered sum cannot cut short a
 * retry the SDK scheduled for itself.
 *
 * A SERVER-DIRECTED wait is a different thing and is deliberately NOT budgeted. A `Retry-After`
 * can ask for hours; the ceiling outranks it on purpose, which is the point of the bound rather
 * than a gap in it.
 */
export function deriveLlmClock(perAttemptMs: number): LlmClock & { declaredPerAttemptMs: number } {
  let backoffMarginMs = 0;
  for (let n = 0; n < MAX_RETRIES; n++) backoffMarginMs += Math.min(0.5 * 2 ** n, 8) * 1000;
  // Clamped BEFORE the arithmetic and again after it, because both numbers arm a real timer. The
  // clamped per-attempt value is what gets recorded too — the record states what actually bounds
  // the attempt, not what someone asked for. There is deliberately no validator upper bound: a
  // huge value is not an authoring error, it is a request for "effectively no limit", and that is
  // what it gets.
  const perAttempt = Math.min(perAttemptMs, MAX_TIMEOUT_MS);
  return {
    ceilingMs: Math.min(
      perAttempt * (MAX_RETRIES + 1) + backoffMarginMs + DOWNLOAD_ALLOWANCE_MS,
      MAX_TIMEOUT_MS,
    ),
    declaredPerAttemptMs: perAttempt,
  };
}

/**
 * Gap 2, unit (i-b): the cap on one model request of an agent step that declares `retry`, with its
 * tries, waits and re-sends: its `total_timeout_seconds` when declared; otherwise `max_attempts` ×
 * the per-attempt timeout, plus the waits between the tries (without jitter, an upper bound), plus
 * the download allowance `deriveLlmClock` adds. Clamped, as every timer here is.
 */
export function deriveRetryCap(
  retry: RetryConfig,
  perAttemptMs: number,
): { capMs: number; capSource: ModelRetryPolicy['capSource'] } {
  if (retry.total_timeout_seconds !== undefined) {
    return {
      capMs: Math.min(retry.total_timeout_seconds * 1000, MAX_TIMEOUT_MS),
      capSource: 'declared',
    };
  }
  const perAttempt = Math.min(perAttemptMs, MAX_TIMEOUT_MS);
  return {
    capMs: Math.min(
      (retry.max_attempts ?? 1) * perAttempt + modelRetryScheduleMs(retry) + DOWNLOAD_ALLOWANCE_MS,
      MAX_TIMEOUT_MS,
    ),
    capSource: 'derived',
  };
}

/**
 * Parses all three Retry-After forms into milliseconds: `retry-after-ms`, a numeric
 * `Retry-After` in seconds, and an HTTP-date `Retry-After`. Observed; a step that declares `retry`
 * honours it within its cap (gap 2, unit (i-b)).
 *
 * The date form is legal, the SDKs honor it, and a parser that only understood numbers dropped a
 * whole header form on the floor — recording nothing for a rate limit that was clearly signalled.
 * A date already in the past observes as 0 (the wait is over; a negative number would be a
 * nonsense measurement), while a header nobody can parse observes as nothing at all — realm has
 * no idea what was asked for and says so by omission rather than by inventing a zero.
 */
function parseRetryAfterMs(headers: Headers): number | undefined {
  const ms = headers.get('retry-after-ms');
  if (ms !== null && ms.trim() !== '' && Number.isFinite(Number(ms))) return Number(ms);
  const after = headers.get('retry-after');
  if (after === null || after.trim() === '') return undefined;
  if (Number.isFinite(Number(after))) return Number(after) * 1000;
  // `Number`, deliberately, not `parseFloat`. RFC 9110 says a Retry-After is EITHER digits-only
  // seconds or an HTTP-date; `parseFloat('7200abc')` would happily read 7200 out of a header that
  // is neither, and record a measurement the server never sent. The strict parse falls through to
  // the date arm and then to nothing, which is the truthful answer for a malformed header.
  const at = Date.parse(after);
  if (!Number.isFinite(at)) return undefined;
  return Math.max(0, at - Date.now());
}

/** The origin of the address a request goes to; `undefined` when it can't be read. */
export const originOf = (input: RequestInfo | URL): string | undefined =>
  URL.parse(input instanceof Request ? input.url : input)?.origin;

/** Where Node keeps the dispatcher that sends every `fetch`: its own, or a proxy's from the environment. */
const DISPATCHER = Symbol.for('undici.globalDispatcher.1');

/** The efforts that can take a model many minutes and a long answer: Anthropic asks to send it in parts. */
export const thinksLong = (effort: Effort | undefined): boolean =>
  effort === 'xhigh' || effort === 'max';

/** Node's own limit on an answer that has not begun, or stands still. */
const NODE_SILENCE_MS = 300_000;

/**
 * `init`, sent by the dispatcher in force but without Node's own two limits: it hangs up when an answer
 * has not begun, or stands still, for five minutes. Realm's limit on the request is the one that counts:
 * a model may think for longer. They stay for an answer in parts, which is never silent for so long:
 * they count what arrives, the vendor's keep-alives included. As it was where no dispatcher is found.
 */
function withNodeLimits(
  init: RequestInit | undefined,
  { isInParts = false }: WireCounters,
): RequestInit | undefined {
  const inForce = (
    globalThis as { [DISPATCHER]?: { dispatch(options: object, handler: unknown): boolean } }
  )[DISPATCHER];
  if (inForce === undefined) return init;
  const limit = isInParts ? NODE_SILENCE_MS : 0;
  const dispatch = (options: object, handler: unknown): boolean =>
    inForce.dispatch({ ...options, headersTimeout: limit, bodyTimeout: limit }, handler);
  // `dispatcher` is Node's own addition to `fetch`, which the type leaves out.
  return { ...init, dispatcher: { dispatch } } as RequestInit;
}

/**
 * Wraps `fetch` so realm can SEE what the SDK's retry ladder did — how many attempts it made, the
 * last status, and any Retry-After the server asked for, in all three of its legal forms
 * (`retry-after-ms`, a numeric `Retry-After`, an HTTP-date `Retry-After`).
 *
 * Observation only, here. Recording a Retry-After is what lets an operator tell a rate limit apart
 * from a hang; a step that declares `retry` honours it within its cap, in `driveCreate`'s loop
 * (gap 2, unit (i-b)). The inner fetch is injectable so the wrapper is unit-testable without a socket.
 */
export function makeCountingFetch(
  counters: WireCounters,
  innerFetch: typeof fetch = globalThis.fetch,
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    counters.origin = originOf(input);
    try {
      const res = await innerFetch(input, withNodeLimits(init, counters));
      counters.attempts++;
      counters.lastStatus = res.status;
      const retryAfter = parseRetryAfterMs(res.headers);
      if (retryAfter !== undefined) counters.lastRetryAfterMs = retryAfter;
      // The client would sleep through it unseen, up to Realm's limit on the request.
      if (
        counters.isWaiting &&
        isOutage(res.status) &&
        (retryAfter ?? 0) > CLIENT_LONGEST_PAUSE_MS
      ) {
        const headers = new Headers(res.headers);
        headers.delete('retry-after');
        headers.delete('retry-after-ms');
        return new Response(res.body, { status: res.status, headers });
      }
      return res;
    } catch (err) {
      // A rejection is still an attempt — it just carries no status to observe.
      counters.attempts++;
      throw err;
    }
  };
}

/**
 * Attaches a payload to an error, WITHOUT overwriting one that is already there.
 *
 * TOTAL. Both the probe and the assignment can throw on a value realm did not create — `in` runs
 * a proxy's `has` trap, and assigning to a frozen object throws in strict mode. Either one would
 * hand the caller the attacher's own TypeError in place of the failure it was trying to describe,
 * which is the whole attribution chain defeated by the last link in it. An error that cannot be
 * enriched still propagates, intact and unenriched; shape classification never needed the payload.
 */
export function attachDriveCall(err: unknown, payload: DriveCallPayload): void {
  if (typeof err !== 'object' || err === null) return;
  try {
    if ('driveCall' in err) return; // e.g. getClient's sdk_missing attach — never re-attributed
    (err as { driveCall: DriveCallPayload }).driveCall = payload;
  } catch {
    /* enrichment never out-throws the error being attributed */
  }
}

/**
 * Converts any thrown value to display text, TOTALLY.
 *
 * The chokepoints interpolate the thrown value into their console line BEFORE recording it, so a
 * poisoned `toString` used to out-throw at the print — replacing the operator's error with a
 * secondary one before the (already hardened) mint could run.
 */
export function safeErrorText(err: unknown): string {
  try {
    return err instanceof Error ? err.message : String(err);
  } catch {
    return 'unrenderable thrown value';
  }
}

/**
 * Issue #676 — asks the provider for its one-sentence explanation of a failure, TOTALLY.
 *
 * `explainFailure` is optional and may come from a third-party `--provider-module`, so it is
 * called inside a `try`: a method that throws must not replace the operator's error, or the
 * provider's error in the drive-failure record, with its own. Only a string with something other
 * than spaces in it is returned; anything else (a throw, a non-string, `''`, `'   '`) gives
 * `undefined`, and the caller prints nothing.
 */
export function safeExplainFailure(
  provider: { explainFailure?: (err: unknown) => unknown },
  err: unknown,
): string | undefined {
  try {
    const sentence = provider.explainFailure?.(err);
    return typeof sentence === 'string' && sentence.trim().length > 0 ? sentence : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Classifies an SDK-raised error by shape, for the payload's `error_class`.
 *
 * BOTH `name` and `constructor.name` are checked, and the second is the one that works. Neither
 * installed SDK sets `.name` on its error classes — a real `APIConnectionError` from either one
 * reports `name === 'Error'` and carries its identity on the constructor — so a check on `.name`
 * alone recorded every genuine connection failure and every genuine request timeout as `other`.
 * `.name` is kept because a wrapper that re-throws with a copied name is a real shape too.
 *
 * The timeout arm sits first as a belt: under exact string equality a real timeout cannot match
 * the connection arm anyway (its constructor name is the leaf), but a wrapper copying a parent
 * `.name` onto a timeout instance could.
 *
 * TOTAL. This runs inside driveCreate's catch, where a throw would replace the operator's failure
 * with realm's own — and reading `constructor` and `name` off a value realm did not create can
 * throw. (That hole predates the constructor check: a poisoned `.name` getter out-threw here.)
 */
function shapeClass(err: unknown): string {
  try {
    if (err instanceof StepLimitPassed) return 'aborted_by_budget';
    const name = (err as { name?: unknown } | null)?.name;
    const ctor = (err as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    if (name === 'APIConnectionTimeoutError' || ctor === 'APIConnectionTimeoutError') {
      return 'connection_timeout';
    }
    if (name === 'APIConnectionError' || ctor === 'APIConnectionError') return 'connection_error';
    if (extractHttpStatus(err) !== undefined) return 'api_status';
    return 'other';
  } catch {
    return 'other';
  }
}

/**
 * Runs ONE model create under realm's ceiling.
 *
 * Two mechanisms, because one is not enough. The timer is what bounds the wall clock; the abort is
 * what actually stops work — but only as far as the SDK will let it. The SDK's sleep primitive is
 * signal-aware, yet its retry site passes no signal, so a raced-out backoff sleep runs to
 * completion in the worker. That is the ceiling's known reach, not a bug in it: an SDK bump that
 * threads the signal there would make the race leg partially redundant, and it would still be
 * earning its keep on the post-header body hang.
 *
 * Wraps the CREATE only. Client construction stays outside — that is where a missing SDK attaches
 * its own payload, and this must never re-attribute it.
 */
export async function driveCreate<T>(
  rawCreate: (body: Record<string, unknown>, opts: Record<string, unknown>) => Promise<T>,
  body: Record<string, unknown>,
  clock: LlmClock,
  counters: WireCounters,
  options: DriveCreateOptions = {},
): Promise<T> {
  // Gap 2, unit (i-b): a step without `retry` sends once, under its own fresh ceiling, exactly as
  // before; one that declares it goes through the loop below. Gap 2, unit (ii-b1): a failed send
  // here keeps its kind beside it, for `decideModelFailure` (the error is thrown as it is).
  if (clock.retry === undefined) {
    const send = (): Promise<T> =>
      createOnce(
        rawCreate,
        body,
        clock,
        counters,
        clock.ceilingMs,
        clock.ceilingMs,
        levers(clock),
      ).catch((err: unknown) => {
        keepNoRetryKind(err, options);
        throw err;
      });
    const wait = waitOf(clock);
    return wait === undefined ? send() : sendWaiting(wait, options, () => counters.origin, send);
  }
  const policy = clock.retry;
  const lever =
    policy.capSource === 'declared'
      ? 'raise retry.total_timeout_seconds on the step'
      : levers(clock);
  return tryModelRequest(policy, options, clock, (left) =>
    createOnce(rawCreate, body, clock, counters, left, policy.capMs, lever),
  );
}

/**
 * One request of a step that waits for its model (`runner.wait_for_model`): `send` is made again after
 * each failure that `wait` waits for, until it is answered. Any other failure is thrown as it is.
 */
export async function sendWaiting<T>(
  wait: ModelWait,
  options: DriveCreateOptions,
  address: () => string | undefined,
  send: () => Promise<T>,
): Promise<T> {
  wait.begins(options.resend);
  const started = performance.now();
  for (;;) {
    const sentAt = trySendTime();
    try {
      const answer = await send();
      await wait.answered();
      return answer;
    } catch (err) {
      const isLadders = options.toLadder?.(err) === true;
      const attempt = attemptOf(err, wait.request, options, sentAt);
      if (!(await wait.failed(attempt, address(), isLadders)))
        throw tookInAll(err, Math.round(performance.now() - started));
    }
  }
}

/**
 * The lever a fired ceiling names: the one that is actually LIVE. Telling an operator to raise a
 * flag that a step key is already overriding sends them to change something with no effect — so
 * provenance decides which arm renders. With no provenance at all (a hand-built clock) both arms
 * render, because either could be the live one.
 */
export function levers(clock: LlmClock): string {
  const source = clock.perAttemptSource;
  const stepArm = source === undefined || source === 'step';
  const flagArm = source === undefined || source === 'flag' || source === 'default';
  return [
    ...(stepArm ? ['raise llm_timeout_seconds on the step'] : []),
    ...(flagArm ? ['pass a larger --llm-timeout'] : []),
  ].join(' or ');
}

/** One send under a ceiling of `timerMs`, recorded as `ceilingMs`; a fired ceiling names `lever`. */
async function createOnce<T>(
  rawCreate: (body: Record<string, unknown>, opts: Record<string, unknown>) => Promise<T>,
  body: Record<string, unknown>,
  clock: LlmClock,
  counters: WireCounters,
  timerMs: number,
  ceilingMs: number,
  lever: string,
): Promise<T> {
  const before: WireCounters = { ...counters };
  // The observations are cleared, the attempt total is not. `attempts` is a running count, so a
  // delta is the right question for it; a status is an OBSERVATION, and asking "did it change?"
  // means a second identical 429 reads as nothing observed at all — the discriminator vanishing
  // exactly during the rate-limit storm it exists to describe. Cleared here, they are present in
  // the payload if and only if THIS create saw them.
  delete counters.lastStatus;
  delete counters.lastRetryAfterMs;
  counters.isWaiting = waitOf(clock) !== undefined;
  // issue #715 (a) (D6-23): a monotonic start mark — `elapsed_ms` is a duration, never a wall difference.
  const started = performance.now();
  const controller = new AbortController();

  let timer: ReturnType<typeof setTimeout> | undefined;
  let fired = false;
  const ceiling = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      fired = true;
      reject(new Error('__realm_ceiling__'));
    }, timerMs);
  });
  // A race has a LOSER, and an unobserved rejected promise takes the process down on Node >= 15.
  // DEFENSE IN DEPTH, stated precisely: `Promise.race` subscribes to every promise it is given,
  // and that subscription counts as handling — so as long as the race below actually runs, neither
  // loser can go unhandled, and probing this line away does NOT trip an unhandledRejection trap.
  // What made the class real was the path where the race NEVER RAN: a create that threw
  // synchronously escaped before `Promise.race`, leaving this timer to fire into nothing and kill
  // the process. That path is closed structurally below; this line is the belt for a future
  // refactor that stops racing, which is why it survives a probe showing it does nothing today.
  void ceiling.catch(() => undefined);

  // Declared out here so the fired path can observe the loser; ASSIGNED inside the try, because a
  // provider whose create throws SYNCHRONOUSLY (a bad argument, a mocked double) would otherwise
  // escape past both the classification and the `finally` — leaving the error unattributed and
  // the timer running to fire into nothing.
  let sdkCall: Promise<T> | undefined;

  try {
    sdkCall = (async () => rawCreate(body, { signal: controller.signal }))();
    return await Promise.race([sdkCall, ceiling]);
  } catch (err) {
    // Present iff THIS create observed them — the fields were cleared at the top, so a stale
    // status from a previous create cannot attach to this failure and tell a confident lie about
    // what just happened.
    const sawStatus = counters.lastStatus !== undefined;
    const sawRetryAfter = counters.lastRetryAfterMs !== undefined;
    const delta: DriveCallPayload = {
      attempts_sdk: counters.attempts - before.attempts,
      elapsed_ms: Math.max(0, Math.round(performance.now() - started)),
      ...(sawStatus ? { last_observed_status: counters.lastStatus } : {}),
      ...(sawRetryAfter ? { retry_after_observed_ms: counters.lastRetryAfterMs } : {}),
      ...(clock.declaredPerAttemptMs !== undefined
        ? { declared_per_attempt_ms: clock.declaredPerAttemptMs }
        : {}),
      derived_ceiling_ms: ceilingMs,
    };

    if (fired) {
      controller.abort();
      // The loser's rejection still arrives — an APIUserAbortError, moments later. Same defense
      // in depth as the timer's catch above, and the same honest caveat: the race is already
      // subscribed, so this is insurance rather than the thing currently preventing a crash.
      void sdkCall?.catch(() => undefined);
      const aborted = new Error(
        `LLM create exceeded the per-create ceiling (${String(ceilingMs)}ms) — ${lever}`,
      );
      attachDriveCall(aborted, { error_class: 'aborted_by_budget', ...delta });
      throw aborted;
    }

    attachDriveCall(err, { error_class: shapeClass(err), ...delta });
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (counters.lastStatus !== undefined && counters.origin !== undefined) {
      answeredUnder(clock)?.add(counters.origin);
    }
  }
}

/** A text the error carries at `key`, or `null`. */
function textAt(value: unknown, key: string): string | null {
  try {
    const v = (value as Record<string, unknown> | null)?.[key];
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** Watcher W1b: a try's send time, from the computer's clock, as a request's `request_start` is. */
function trySendTime(): string {
  return new Date().toISOString();
}

/**
 * Gap 2, unit (i-b): the kind of a failed send, by core's `classifyModelFailure`, from the values
 * the error carries: its class and status, the provider's error type (both SDKs set `type`;
 * Anthropic's body also carries it) and code (OpenAI's `code`), the `x-should-retry` header as
 * given, and a workspace refusal. Every send is phase `model_request`. TOTAL: a value Realm did not
 * create cannot out-throw the failure being classified. Watcher W1b: `sentAt`, when the retry loop
 * gives it, is when the try was sent (the callers that read only its `kind` give none, and nothing
 * they build is recorded).
 */
function attemptOf(
  err: unknown,
  request: number,
  options: DriveCreateOptions,
  sentAt?: string,
): ModelAttempt {
  let payload: DriveCallPayload | undefined;
  try {
    payload = (err as { driveCall?: DriveCallPayload } | null)?.driveCall;
  } catch {
    payload = undefined;
  }
  const named = payload?.error_class ?? shapeClass(err);
  // Q1 (#592) unit c: a claimed class closes against the classes a provider may claim — a payload
  // (a third-party provider module's included) cannot claim `startup_failure`: it becomes `other`.
  const cls = (CLAIMABLE_ERROR_CLASSES as readonly string[]).includes(named)
    ? (named as DriveFailureRecord['error_class'])
    : 'other';
  const status = extractHttpStatus(err) ?? null;
  let header: string | null = null;
  let refusal = false;
  try {
    const headers = (err as { headers?: unknown } | null)?.headers;
    header = headers instanceof Headers ? headers.get('x-should-retry') : null;
    refusal = options.workspaceRefusal?.(err) === true;
  } catch {
    /* an unreadable error is classified on what could be read */
  }
  const body = (() => {
    try {
      return (err as { error?: { error?: unknown } } | null)?.error?.error;
    } catch {
      return undefined;
    }
  })();
  const kind = classifyModelFailure({
    error_class: cls,
    status,
    provider_error_type: textAt(err, 'type') ?? textAt(body, 'type'),
    provider_error_code: textAt(err, 'code'),
    should_retry: header,
    workspace_refusal: refusal,
    realm_code: null,
    phase: err instanceof StepLimitPassed ? 'after_response' : 'model_request',
  });
  return {
    request,
    ...(sentAt !== undefined ? { sent_at: sentAt } : {}),
    kind,
    error_class: cls,
    status,
    wait_ms: null,
    retry_after_ms: payload?.retry_after_observed_ms ?? null,
  };
}

/** Resolves as `work` does, or with {@link CAP} at the request's deadline when that comes first. */
async function beforeDeadline<V>(work: Promise<V>, deadline: number): Promise<V | typeof CAP> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<typeof CAP>((resolve) => {
    timer = setTimeout(() => resolve(CAP), Math.max(0, deadline - performance.now()));
  });
  try {
    return await Promise.race([work, cap]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
const CAP = Symbol('cap');

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `err`, with the time of its whole request in place of its last send's. */
function tookInAll(err: unknown, elapsedMs: number): unknown {
  try {
    const payload = (err as { driveCall?: { elapsed_ms?: unknown } } | null)?.driveCall;
    if (typeof payload?.elapsed_ms === 'number') payload.elapsed_ms = elapsedMs;
  } catch {
    /* the error is thrown as it is */
  }
  return err;
}

/**
 * Gap 2, unit (i-b): one model request of an agent step that declares `retry`, tried as the policy
 * says. A send that is not a re-send begins a new request: its cap starts, and its first send is
 * its first try. A re-send (the gateway rule, the cache probe, the strict ladder) belongs to the
 * request before it: it is sent at once, never uses a try, and names itself on the failed send it
 * follows; a transient failure of it is tried again only while tries are left. Every failed send is
 * recorded. A failure is tried again only when core calls it `transient` (a timeout not when the
 * step declares `on_timeout: false`), a try is left, and the wait (the policy's, or the provider's
 * longer `Retry-After`) ends inside the cap; and after the wait, only when the drive says nothing
 * stops it. Otherwise the last error is thrown, as a single send's would be. The cap holds over
 * every send, wait and check: when it runs out during one, the request ends as a fired ceiling.
 * `send` makes one send, bounded by the time left (a provider module's whole call, which Realm
 * cannot stop in flight, ignores the bound: Realm then only takes no wait that crosses the cap).
 */
export async function tryModelRequest<T>(
  policy: ModelRetryPolicy,
  options: DriveCreateOptions,
  clock: LlmClock | undefined,
  send: (leftMs: number) => Promise<T>,
): Promise<T> {
  const log = logOf(policy);
  const lever =
    policy.capSource === 'declared' || clock === undefined
      ? 'raise retry.total_timeout_seconds on the step'
      : levers(clock);
  if (options.resend === undefined) {
    log.request += 1;
    log.triesUsed = 0;
    log.deadline = performance.now() + policy.capMs;
    delete log.lastError;
  } else {
    // The failed send this re-send follows is answered at once, by it.
    const last = log.attempts[log.attempts.length - 1];
    if (last !== undefined && last.request === log.request) {
      last.then = options.resend;
      last.wait_ms = 0;
    }
  }
  // Correction 1: the request's time, from its first send (its cap started there) to now.
  const requestElapsed = (): number =>
    Math.max(0, Math.round(performance.now() - (log.deadline - policy.capMs)));
  // Correction 1: a failed send that ends the request is thrown with the whole request's time as
  // its `elapsed_ms` (its tries, waits and re-sends), as a step without `retry` records the
  // client's tries and waits; the send's own span is only the last send's. TOTAL: an error Realm
  // did not make cannot out-throw the failure it carries.
  const ends = (err: unknown): unknown => tookInAll(err, requestElapsed());
  // The request's last try, when it is this request's: nothing follows it once the cap has fired
  // (no wait and no re-send), so it is the try that ended the request.
  const capFired = (last: ModelAttempt | undefined): Error => {
    if (last !== undefined && last.request === log.request) {
      last.wait_ms = null;
      delete last.then;
      last.exhausted_by = 'total_timeout';
    }
    const aborted = new Error(
      `LLM create exceeded the per-create ceiling (${String(policy.capMs)}ms) — ${lever}`,
    );
    attachDriveCall(aborted, {
      error_class: 'aborted_by_budget',
      attempts_sdk: 0,
      elapsed_ms: requestElapsed(),
      ...(clock?.declaredPerAttemptMs !== undefined
        ? { declared_per_attempt_ms: clock.declaredPerAttemptMs }
        : {}),
      derived_ceiling_ms: policy.capMs,
    });
    return aborted;
  };
  // An absent `max_attempts` (the loader admits one) means 1, as on an auto step.
  const maxAttempts = policy.retry.max_attempts ?? 1;
  let first = true;
  for (;;) {
    const counted = !(first && options.resend !== undefined);
    first = false;
    if (counted && log.triesUsed >= maxAttempts && log.lastError !== undefined) {
      throw ends(log.lastError);
    }
    const left = log.deadline - performance.now();
    if (left <= 0) throw capFired(log.attempts[log.attempts.length - 1]);
    if (counted) log.triesUsed += 1;
    // Watcher W1b: when this try is sent, kept on its entry if it fails.
    const sentAt = trySendTime();
    try {
      return await send(left);
    } catch (err) {
      log.lastError = err;
      const entry = attemptOf(err, log.request, options, sentAt);
      log.attempts.push(entry);
      if (entry.error_class === 'aborted_by_budget' && entry.kind !== 'permanent') {
        entry.exhausted_by = 'total_timeout';
        throw ends(err);
      }
      // A failure the strict ladder takes goes to it at once: no wait, no further try.
      if (options.toLadder?.(err) === true) throw ends(err);
      const timedOut = entry.error_class === 'connection_timeout';
      if (entry.kind !== 'transient' || (timedOut && policy.retry.on_timeout === false)) {
        throw ends(err);
      }
      if (log.triesUsed >= maxAttempts) {
        entry.exhausted_by = 'attempts';
        throw ends(err);
      }
      const wait = Math.max(
        modelRetryWaitMs(policy.retry, log.triesUsed, log.random),
        entry.retry_after_ms ?? 0,
      );
      if (wait >= log.deadline - performance.now()) {
        entry.exhausted_by = 'total_timeout';
        throw ends(err);
      }
      entry.wait_ms = Math.round(wait);
      if ((await beforeDeadline(sleep(wait), log.deadline)) === CAP) throw capFired(entry);
      const may = await beforeDeadline(policy.mayResend(), log.deadline);
      if (may === CAP) throw capFired(entry);
      if (may !== true) {
        entry.wait_ms = null;
        throw ends(err);
      }
    }
  }
}

/**
 * Gap 2, unit (ii-b1): the kinds of failed sends on a step without `retry`, where the model client's
 * own tries ran (case 2 of `decideModelFailure`), keyed on the thrown error. They are computed in
 * `driveCreate`, the one place the provider's workspace-refusal rule reaches, by the facts the retry
 * loop reads (`attemptOf`). A lookup beside the error, never on it: nothing here reaches a record,
 * and a provider module cannot set one.
 */
const NO_RETRY_KINDS = new WeakMap<object, ModelAttempt['kind']>();

/** Keeps a failed send's kind beside its error. TOTAL: the failure is thrown as it is, whatever. */
function keepNoRetryKind(err: unknown, options: DriveCreateOptions): void {
  if (typeof err !== 'object' || err === null) return;
  try {
    NO_RETRY_KINDS.set(err, attemptOf(err, 0, options).kind);
  } catch {
    /* no kind kept: the failure is given back */
  }
}

/**
 * The kind kept for the error or the nearest error it wraps (a provider's ladder wraps the failure of
 * its re-send, as `findDriveCall` walks), or `undefined` when none was kept.
 */
function noRetryKindOf(err: unknown): ModelAttempt['kind'] | undefined {
  let e: unknown = err;
  for (let depth = 0; e !== null && typeof e === 'object' && depth < 8; depth++) {
    if (NO_RETRY_KINDS.has(e)) return NO_RETRY_KINDS.get(e);
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The facts `executeChain`'s `modelFailure` takes. */
export type ModelFailureMember = NonNullable<ExecuteChainOptions['modelFailure']>;

/**
 * Gap 2, unit (ii-b1): what the drive holds at a provider catch, for {@link decideModelFailure}.
 */
export interface FailedModelRequest {
  /** The thrown value. */
  err: unknown;
  /** The drive-failure entry the catch built from it (`buildEntry`). */
  entry: DriveFailureRecord;
  /**
   * Whether the provider was called. `false` for a throw before the first send: the step's MCP
   * tools listed, a tool name the server does not offer or offers twice, the tool-capable check.
   */
  providerCalled: boolean;
  /** The step's `retry` block, as declared; `undefined` when it declares none. */
  retry: RetryConfig | undefined;
  /** The step's failed tries as its entry keeps them; `undefined` when it recorded none. */
  tries: readonly ModelAttempt[] | undefined;
  /**
   * Who sends: Realm's own providers (`realm`), a provider module that says it handles retries
   * (`module_handles_retries`), or one that does not (`module`).
   */
  provider: 'realm' | 'module_handles_retries' | 'module';
  /** Whether the step has tools. */
  hasTools: boolean;
}

/** Either the facts `executeChain`'s `modelFailure` takes, or the step is given back (left open). */
export type ModelFailureDecision =
  | { readonly outcome: 'fail'; readonly modelFailure: ModelFailureMember }
  | { readonly outcome: 'give_back' };

const GIVE_BACK: ModelFailureDecision = { outcome: 'give_back' };

/**
 * Gap 2, unit (ii-b1): what a failed model request becomes — the facts `executeChain`'s
 * `modelFailure` takes, or "give the step back" (it stays open, as today). The rows run in this
 * order, and the first that matches wins:
 * 1. The provider was not called: give back.
 * 2. An answer Realm could not use (a throw carrying `ENGINE_STEP_FAILED` after a response, core's
 *    phase `after_response`): `permanent` × `non_retryable`, attempt 1.
 * 3. By who sends and the step's `retry`:
 *    - Realm's providers with `retry`, and a module with `retry`, no tools and no own retries (Realm
 *      tries its whole call): from the last try, when it ended a request. Marked used up:
 *      `transient` × `attempts`; the cap fired: `transient` × `total_timeout`; a timeout under
 *      `retry.on_timeout: false`: `transient` × `non_retryable`; any other transient try (the drive
 *      stopped resending): give back; `permanent`: `permanent` × `non_retryable`; `setup` or no kind:
 *      give back. The attempt is that request's sends.
 *    - Realm's providers without `retry`: the kind of the failed send, by the facts the retry loop
 *      reads (a workspace refusal and a used-up quota are `setup`).
 *    - A module with `retry` and tools, and a module that handles its own retries with `retry`
 *      (Realm's retry did not run): the error's kind × `non_retryable`.
 *    - A module without `retry`: the error's kind.
 *    For the last three, `transient` without `retry` is `no_retry_policy`, with it `non_retryable`;
 *    `permanent` is `non_retryable`; `setup` or no kind gives back; the attempt is the model client's
 *    `attempts_sdk` when it is 1 or more, else 1.
 * 4. Anything else: give back.
 * The class, status and message are the entry's (its class is never `startup_failure`; its message is
 * masked and cut at 500 characters). An `attempts_sdk` of 0 is left out. Pure and TOTAL: no I/O, no
 * write, and a value Realm did not make gives back rather than throwing.
 */
export function decideModelFailure(request: FailedModelRequest): ModelFailureDecision {
  try {
    return decide(request);
  } catch {
    return GIVE_BACK;
  }
}

function decide(request: FailedModelRequest): ModelFailureDecision {
  const { err, entry, retry } = request;
  // Row 0: no model request was sent.
  if (!request.providerCalled) return GIVE_BACK;
  const cls = (CLAIMABLE_ERROR_CLASSES as readonly string[]).includes(entry.error_class)
    ? (entry.error_class as ModelFailureMember['error_class'])
    : 'other';
  const observed = entry.last_observed_status;
  const sdk = entry.attempts_sdk;
  const sdkCount = typeof sdk === 'number' && Number.isInteger(sdk) && sdk >= 1 ? sdk : undefined;
  const fail = (
    kind: ModelFailureMember['kind'],
    stopReason: ModelFailureMember['stop_reason'],
    attempt: number,
  ): ModelFailureDecision => ({
    outcome: 'fail',
    modelFailure: {
      kind,
      stop_reason: stopReason,
      message: entry.message,
      attempt,
      error_class: cls,
      status:
        typeof observed === 'number' && Number.isInteger(observed) && observed >= 0
          ? observed
          : null,
      ...(sdkCount !== undefined ? { attempts_sdk: sdkCount } : {}),
    },
  });
  // Row 7: an answer arrived and could not be used. The phase is set from the code, because under
  // `model_request` core places `ENGINE_STEP_FAILED` nowhere.
  const realmCode = err instanceof WorkflowError ? err.code : null;
  if (
    realmCode === 'ENGINE_STEP_FAILED' &&
    classifyModelFailure({ error_class: cls, realm_code: realmCode, phase: 'after_response' }) ===
      'permanent'
  ) {
    return fail('permanent', 'non_retryable', 1);
  }
  const declared = retry !== undefined;
  // Rows 1a-1f and case 3: Realm tried the request itself, so its tries say how it ended.
  if (
    declared &&
    (request.provider === 'realm' || (request.provider === 'module' && !request.hasTools))
  ) {
    const tries = request.tries;
    const sends = failedRequestSends(tries);
    if (sends === undefined || tries === undefined) return GIVE_BACK;
    const last = tries[tries.length - 1]!;
    if (last.exhausted_by === 'attempts') return fail('transient', 'attempts', sends);
    if (last.exhausted_by === 'total_timeout') return fail('transient', 'total_timeout', sends);
    if (last.kind === 'transient') {
      return last.error_class === 'connection_timeout' && retry.on_timeout === false
        ? fail('transient', 'non_retryable', sends)
        : GIVE_BACK;
    }
    return last.kind === 'permanent' ? fail('permanent', 'non_retryable', sends) : GIVE_BACK;
  }
  // Case 2 (Realm's providers, no `retry`): the kind kept where the send failed. Cases 4-6 (a module
  // Realm did not try again): the error's kind, by the same facts (a module names no workspace rule).
  const kind = request.provider === 'realm' ? noRetryKindOf(err) : attemptOf(err, 0, {}).kind;
  const attempt = sdkCount ?? 1;
  if (kind === 'transient')
    return fail('transient', declared ? 'non_retryable' : 'no_retry_policy', attempt);
  if (kind === 'permanent') return fail('permanent', 'non_retryable', attempt);
  return GIVE_BACK;
}

/**
 * Issue #600 PR 1a (D9) — money already billed survives ANY throw, not only the two the provider
 * mints itself.
 *
 * Each provider accumulates one `UsageRecord` per wire request as the responses come back. Until
 * this helper, the accumulator was attached to the error at the provider's OWN typed throws (a
 * truncated response, non-JSON content after retry) and nowhere else — so the failure an operator
 * actually meets, a wire error from the model (500, rate limit, timeout, reset), discarded every
 * number and a drive that had already paid for a cache write was indistinguishable on screen from
 * one that spent nothing. The accumulator is owned by the entry point and handed down, so one
 * `catch` at the top covers every throw below it, whatever its origin.
 *
 * MERGE, never skip. A wire error does not arrive here bare: `driveCreate`, which wraps every
 * create whenever a clock is present — that is, on every real drive — has already attached the
 * failure's CLASSIFICATION (class, attempts, status) and nothing about what earlier requests
 * billed, because it wraps one request and cannot see its siblings. That payload is a different
 * fact, not a richer copy of this one, so the usage is merged into it. Skipping it, as this helper
 * once did, dropped the billed usage on exactly the failure it exists for, and every cell ran
 * without a clock so none could see it (executed: a 900-token cache write, then a 500 — clockless
 * the record kept the write, clocked it held only `{"error_class":"other",…}`). Only a payload
 * that already carries `usage` is left alone: a provider's typed throw attaches its own.
 *
 * Absence is preserved deliberately, and it is narrower than it looks. Nothing is attached until a
 * request RETURNS, so `usage: undefined` covers a failure before any request left the process (a
 * pre-dispatch `sdk_missing`) AND a first request that failed on the wire (a 5xx, a timeout, a
 * dropped connection): it never proves no request was made. `callStepWithTools` attaches through
 * this helper at its entry, like the other entry points (issue #610).
 *
 * TOTAL, like `attachDriveCall`: a frozen error, or a proxy whose traps throw, propagates intact
 * and unenriched — the recording machinery never replaces the failure it is recording.
 */
export function attachBilledUsage(err: unknown, billed: UsageRecord[]): void {
  if (billed.length === 0) return;
  if (typeof err !== 'object' || err === null) return;
  try {
    const e = err as { driveCall?: unknown };
    const existing = e.driveCall;
    if (existing === undefined) {
      e.driveCall = { usage: billed };
      return;
    }
    if (typeof existing === 'object' && existing !== null && !('usage' in existing)) {
      (existing as { usage?: UsageRecord[] }).usage = billed;
    }
  } catch {
    /* enrichment never out-throws the error being attributed */
  }
}

/**
 * Appends one call's requests to what the step already billed, re-basing `request_index` so the
 * step's requests stay 0-based in wire order across schema-repair calls (UsageRecord's contract).
 * Pure: returns a new array and never mutates either input. The overloads are load-bearing: the
 * result is assigned to `DriveFailureRecord.usage`, which under `exactOptionalPropertyTypes` cannot
 * take `undefined`.
 */
export function appendRequests(
  prior: readonly UsageRecord[],
  next: readonly UsageRecord[] | undefined,
): UsageRecord[];
export function appendRequests(
  prior: readonly UsageRecord[] | undefined,
  next: readonly UsageRecord[],
): UsageRecord[];
export function appendRequests(
  prior: readonly UsageRecord[] | undefined,
  next: readonly UsageRecord[] | undefined,
): UsageRecord[] | undefined;
export function appendRequests(
  prior: readonly UsageRecord[] | undefined,
  next: readonly UsageRecord[] | undefined,
): UsageRecord[] | undefined {
  // Both absent stays absent: no production caller passes two `undefined`s, and the rule keeps the
  // helper total rather than inventing an empty record.
  if (prior === undefined && next === undefined) return undefined;
  return [...(prior ?? []), ...(next ?? [])].map((entry, index) => ({
    ...entry,
    request_index: index,
  }));
}

/** Caching 3-M (piece A-1): the predecessor's fields a reference copies — compile-forced to be
 *  exactly `CacheReference`'s, aside from `from` and `agent_profile_changed` (piece C3), which no
 *  request holds: `attachRecordedReference` writes those two itself. */
const REFERENCE_FIELDS = {
  request_start: true,
  request_id: true,
  provider: true,
  model: true,
  effort: true,
  endpoint: true,
  cache_requested: true,
  cache_read_input_tokens: true,
  cache_creation_input_tokens: true,
  cache_write_tokens: true,
  cache_creation: true,
  cache_lifetime_s: true,
  cache_ttl_sent: true,
  cache_auto: true,
  prefix_chars: true,
  prefix_parts: true,
  cache_marked: true,
  request_strict_sent: true,
} as const satisfies Record<Exclude<keyof CacheReference, 'from' | 'agent_profile_changed'>, true>;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Caching 3-M (piece C2): a step's predecessor found outside the arriving list, and where it was
 *  found. The source travels with the request, so no site that attaches a copy names it. */
export interface RecordedPredecessor {
  readonly request: UsageRecord;
  readonly from: CacheReference['from'];
  /** Caching 3-M (piece C3): the agent profile's hash on the evidence entry that held `request`.
   *  Absent when that entry has none, and for a request found on a `drive_failures` entry, which
   *  records no hash. */
  readonly earlier_profile_hash?: string;
  /** Caching 3-M (piece C3): the hash of the step's agent profile in the running definition. Absent
   *  for a step with no profile. */
  readonly current_profile_hash?: string;
}

/**
 * Caching 3-M (piece A-1) — gives a step's first request in a drive the copy of its predecessor when
 * one was found (`recorded`: the first request of the step's last call on the run's record, piece
 * A-1b, or the same step's request in an earlier run, piece C2): `arrived[0]` gains `reference`,
 * `recorded.from` plus each of `CacheReference`'s copied fields its request has (never its
 * `request_index` or `request_in_call`), and, piece C3, `agent_profile_changed: true` when both
 * profile hashes `recorded` holds are present and differ (no field otherwise). Every
 * other request's predecessor is an earlier entry of the same stored list, so nothing is copied for
 * it. Called on each arriving array after its mint, with `prior` the requests the step
 * already holds in this drive (`usageForStep`), at the points where a provider's usage enters the
 * record: the three success returns and the tools and single-shot catches in `run-agent.ts`.
 *
 * When `prior` is non-empty, `recorded` is absent, or `arrived` is empty, no entry gains one. A
 * `recorded.request` that is not a plain object with a string `request_start` counts as absent; if
 * `arrived[0]` is not a plain object, no entry gains one. A `reference` key an arriving entry
 * carried is always removed or replaced (as `mintRequestIds` replaces `request_id`). Pure and total:
 * returns new objects, never mutates its inputs, and never throws — at the catches it runs outside
 * `recordDriveFailure`'s fence, where a throw would replace the user's error. An entry that is not a
 * plain object passes through unchanged.
 */
export function attachRecordedReference(
  prior: readonly UsageRecord[] | undefined,
  arrived: readonly UsageRecord[],
  recorded: RecordedPredecessor | undefined,
): UsageRecord[] {
  const predecessor =
    (prior === undefined || prior.length === 0) &&
    recorded !== undefined &&
    isPlainRecord(recorded.request) &&
    typeof recorded.request['request_start'] === 'string'
      ? recorded
      : undefined;
  return arrived.map((entry, index) => {
    if (!isPlainRecord(entry)) return entry;
    const { reference: _carried, ...rest } = entry as UsageRecord;
    if (index !== 0 || predecessor === undefined) return rest;
    const reference: Record<string, unknown> = { from: predecessor.from };
    for (const field of Object.keys(REFERENCE_FIELDS) as (keyof typeof REFERENCE_FIELDS)[]) {
      if (Object.hasOwn(predecessor.request, field) && predecessor.request[field] !== undefined) {
        reference[field] = predecessor.request[field];
      }
    }
    const { earlier_profile_hash: earlier, current_profile_hash: current } = predecessor;
    if (earlier !== undefined && current !== undefined && earlier !== current) {
      reference['agent_profile_changed'] = true;
    }
    return { ...rest, reference: reference as CacheReference };
  });
}

/**
 * Issue #715 (R; D6-28, D6-44) — gives every request a provider's answer carried its identity: a
 * new `request_id`, a random UUID (version 4), ALWAYS overwriting any `request_id` the provider's
 * usage held. Caching 3-M (piece A-1b): and its place in the call, `request_in_call` = the entry's
 * slot in the arriving array (slots count every entry, as `request_index` does), ALWAYS overwriting
 * any value the provider's usage held. Each arriving array is exactly one provider call's recorded
 * requests in wire order, so the slot is the place; at a drive failure the throwing call's usage gets
 * its places the same way. Called once per arriving array, at the points where a provider's usage
 * enters realm's own records: the three success returns in `run-agent.ts` and the usage a provider
 * attached to a thrown error (`buildEntry`). Never inside `appendRequests` — it re-bases and spreads
 * every entry on every append, so a mint there would give an earlier request a new id each time and
 * count a later call's places over the step's whole list — never on `usageForStep` or a stored
 * record, and never at a write boundary: one in-memory request is written into more than one record
 * (the step's evidence, a drive-failure entry), and `sameRequest` matches them by this id.
 *
 * `effort` is what Realm asked for on the call: it too overwrites any the usage held, and absent
 * leaves none.
 *
 * Pure and total, like `stampRequestProvider`: returns new objects and never mutates its input (a
 * frozen input is fine); an entry that is not a plain object (a provider module's `null`) passes
 * through unchanged; an empty array returns an empty array.
 */
export function mintRequestIds(requests: readonly UsageRecord[], effort?: Effort): UsageRecord[] {
  return requests.map((entry, slot) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    const { effort: _its, ...rest } = entry;
    return {
      ...rest,
      ...(effort !== undefined ? { effort } : {}),
      request_id: crypto.randomUUID(),
      request_in_call: slot,
    };
  });
}

// =================================================================================================
// Caching 3-B (Part E; owner, 2026-11-03: "Claude Code's way, on gateways only") — the gateway rule.
// =================================================================================================

/** The phrases a gateway's 400 uses when it refuses a field it does not know (HB7-02…06, -10). */
const CACHE_REFUSAL_PHRASES = [
  'not permitted',
  'unknown field',
  'unrecognized',
  'unrecognised',
  'additional propert',
  'extra inputs',
  'cannot be set',
  'unknown name',
] as const;

/** Realm's own faults with a cache marker (B1 prevents the first two; the count is Realm's to
 *  keep): a 400 that says one of these is never a gateway's refusal. */
const OWN_CACHE_FAULTS = ['non-whitespace', 'empty text block', 'a maximum of'] as const;

/**
 * Caching 3-B (E2) — the ONE decider every adapter uses: the cache fields a custom endpoint's 400
 * refused, or `undefined`. On a provider's own endpoint, for any other status, and for Realm's own
 * faults, nothing matches and the error goes on as before.
 * - `cache_control` (Anthropic's markers, at `system.0`, on the head block or #899's last block, or
 *   its `.ttl`): the message carries `capability_rejected: cache_control_field`, or names
 *   `cache_control` beside a refusal phrase — whatever path comes before it;
 * - `prompt_cache_key` (OpenAI's key): `error.param` is it or ends with `.prompt_cache_key` (vLLM's
 *   `body.<path>`), or the message names it beside a refusal phrase or with Azure's
 *   `code: 'unrecognized_request_argument'`.
 */
export function cacheFieldRefusal(
  error: unknown,
  endpoint: RequestEndpoint,
): CacheControlField[] | undefined {
  if (endpoint !== 'custom' || extractHttpStatus(error) !== 400) return undefined;
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (OWN_CACHE_FAULTS.some((fault) => message.includes(fault))) return undefined;
  const refusal = CACHE_REFUSAL_PHRASES.some((phrase) => message.includes(phrase));
  const { api_param, api_code } = extractApiErrorFields(error);
  const fields: CacheControlField[] = [];
  if (
    message.includes('capability_rejected: cache_control_field') ||
    (message.includes('cache_control') && refusal)
  ) {
    fields.push('cache_control');
  }
  if (
    api_param === 'prompt_cache_key' ||
    (typeof api_param === 'string' && api_param.endsWith('.prompt_cache_key')) ||
    (message.includes('prompt_cache_key') &&
      (refusal || api_code === 'unrecognized_request_argument'))
  ) {
    fields.push('prompt_cache_key');
  }
  return fields.length > 0 ? fields : undefined;
}

/**
 * Caching 3-B (E3) — what a drive remembers about a gateway's refusal: set once a request without
 * the cache fields worked, then every later request of the drive goes without them and records it.
 * One per provider instance, which lives for one drive.
 */
export interface CacheFieldMemory {
  rejected?: CacheControlsRejected;
}

/**
 * Caching 3-B (E3) — one request under the gateway rule. `send(withCache)` makes the request with or
 * without Realm's cache fields (strict as the caller decides); with a remembered drop it goes
 * without. On a turn that carried strict the caller passes `strictLadder` (#311's status-keyed
 * ladder: drop strict, retry once, `withCache` as given), and this decider runs FIRST (D4.5):
 * - a refusal ({@link cacheFieldRefusal}) is retried ONCE without the cache fields, strict kept;
 *   when that works, the drop is remembered (`proven: 'cache_fields'`);
 * - when that retry answers 400 on a strict turn, `strictLadder` runs on THAT answer with the cache
 *   fields still dropped; when its request works, the drop is remembered (`proven: 'none'`);
 * - any other failure of the retry propagates, and nothing is remembered (HB7-07);
 * - an error that is not a refusal goes to `strictLadder` unchanged, or is thrown.
 */
export async function sendUnderGatewayRule<R>(
  memory: CacheFieldMemory,
  endpoint: RequestEndpoint,
  // Gap 2, unit (i-b): `send` is told when it is the rule's re-send (`'gateway'`).
  send: (withCache: boolean, resend?: ModelResend) => Promise<R>,
  strictLadder?: (err: unknown, withCache: boolean) => Promise<R>,
): Promise<R> {
  const withCache = memory.rejected === undefined;
  try {
    return await send(withCache);
  } catch (err) {
    const fields = withCache ? cacheFieldRefusal(err, endpoint) : undefined;
    if (fields === undefined) {
      if (strictLadder !== undefined) return strictLadder(err, withCache);
      throw err;
    }
    // The drop is held while its retry is in flight, so the record a request writes as its answer
    // arrives carries it; a retry that fails takes it back (only a retry that worked is remembered).
    try {
      memory.rejected = { status: 400, dropped: ['cache_fields'], proven: 'cache_fields', fields };
      return await send(false, 'gateway');
    } catch (retryErr) {
      delete memory.rejected;
      if (strictLadder === undefined || extractHttpStatus(retryErr) !== 400) throw retryErr;
      try {
        memory.rejected = { status: 400, dropped: ['cache_fields'], proven: 'none', fields };
        return await strictLadder(retryErr, false);
      } catch (ladderErr) {
        delete memory.rejected;
        throw ladderErr;
      }
    }
  }
}
