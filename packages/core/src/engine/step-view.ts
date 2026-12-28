// step-view.ts — issue #600 PR 1b: one cost view per step, derived ONCE in core, rendered by
// EVERY operator/agent surface that shows what a run's model calls cost (`realm run inspect`,
// `get_run_state`'s `include_steps`).
//
// Before this file, `packages/cli/src/commands/inspect.ts` computed its own sums directly off
// `StepDiagnostics.cache`/`DriveFailureRecord.usage`, and `get_run_state` had no per-step surface
// at all. Two independent implementations of "how do you sum a per-request counter honestly" is
// how the two surfaces could disagree about one number; this file is the ONE place that rule
// lives now.
//
// TOTALITY, following the `buildEntry` precedent (drive-failure.ts): no input a store can hand
// these functions — a non-array, `null` entries, non-object entries, `evidence` or
// `drive_failures` shaped wrong — makes any of them throw. A malformed record degrades to an
// absence or an `'unknown'` field, never an exception that takes the whole render down with it.
import {
  CACHE_MARKED_PARTS,
  CACHE_MISS_TYPES,
  type CacheAuto,
  type CacheMarkedPart,
  type CacheMissType,
  type AdmittedBy,
  type EvidenceSnapshot,
  type RequestFactAbsentCause,
  type RunRecord,
} from '../types/run-record.js';
import { normalizeCacheAuto } from '../economics/cache-lifetime.js';
import {
  isGateTrust,
  type ExecutionMode,
  type RememberConfig,
  type WorkflowDefinition,
} from '../types/workflow-definition.js';
import { isRememberBlock } from '../workflow/remember-block.js';
import { rememberedNothingSentence } from './remember-words.js';
import {
  counter,
  priceRequest,
  type NotPricedCause,
  type PricedBy,
  type PriceResult,
  type PriceSource,
} from '../economics/price-source.js';
import {
  cacheMissCauses,
  cacheMissGaps,
  cacheReadVerdicts,
  cacheWriteField,
  numField,
  type CacheLifetimeSource,
  type CacheMissCause,
  type CacheMissRule,
  type CachePredecessorPlace,
} from './cache-misses.js';
import {
  readDrivenBy,
  readGateClaimVerdict,
  readStatedAnswerer,
  readStoredName,
  type AccountAbsentCause,
  type ActorAbsent,
  type AdmittedByAbsentCause,
  type Attributed,
  type ClaimProofAbsentCause,
  type GateClaimVerdict,
} from './holder.js';
import { answerAccountOf } from './answer-facts.js';
import { codeDefinitionFor, codeSourceOf, type CodeSourceAbsentCause } from './code-source.js';
import type { StepCodeSource } from '../types/code-source.js';
import { isModelFailureDefault } from './defaulted-steps.js';
import { modelChoiceOf, type ModelChoiceView } from './model-choice.js';
import { parseStamp } from './instants.js';
import { normalizeRequestStart } from './request-facts.js';
import { driveFailuresToday, evidenceToday } from './step-name.js';

/**
 * One figure and the scope it was summed over. Never a guess, never a default — `value` is the sum
 * over ONLY the requests that reported the counter (`typeof === 'number'`; `null` is one of the
 * two absence spellings a provider's own type allows and is never coerced to `0`). A counter no
 * request reported has no `CostFigure` at all — the caller's absence, never a manufactured zero.
 */
export interface CostFigure {
  /** Sum over the requests that REPORTED this counter. */
  value: number;
  /** How many requests reported it. Always >= 1 — a figure nobody reported is ABSENT, not zero. */
  reported: number;
  /** How many requests this cost holds, whether or not each one reported this counter. */
  of: number;
  /** 0-based index into the requests. Present iff `reported === 1` — the one request it came from. */
  only_request_index?: number;
}

export interface CostView {
  requests: number;
  /** Verbatim when a string; absent when absent or `null` — never a re-derived guess. */
  basis?: string;
  /** Verbatim when a string; absent otherwise. */
  state?: string;
  /** `UsageRecord.prompt_tokens`. */
  prompt?: CostFigure;
  /** `UsageRecord.uncached_input_tokens`. */
  uncached_input?: CostFigure;
  /** `UsageRecord.cache_read_input_tokens`. */
  cache_read?: CostFigure;
  /**
   * `cache_creation_input_tokens`, else `cache_write_tokens` — the first one PRESENT per request,
   * never summed together (the two are alternative spellings of one provider fact, never two
   * components of it).
   */
  cache_write?: CostFigure;
  /** `UsageRecord.output_tokens`. */
  output?: CostFigure;
  /**
   * Issue #600 PR 2 — the models the provider's responses named (`UsageRecord.model`), or why none
   * is readable. Present iff `requests > 0`.
   */
  models?: CostModels;
  /**
   * Issue #600 PR 2 — what realm asked the provider to cache, per distinct ask, or why none is
   * readable. Present iff `requests > 0`.
   */
  cache_requested?: CostCacheRequested;
  /** Issue #600 PR 2 — `cache_creation.ephemeral_5m_input_tokens`: cache writes kept for 5 minutes. */
  cache_write_5m?: CostFigure;
  /** Issue #600 PR 2 — `cache_creation.ephemeral_1h_input_tokens`: cache writes kept for 1 hour. */
  cache_write_1h?: CostFigure;
  /**
   * Issue #600 caching PR P — how many requests went to a custom endpoint (`custom`) out of all
   * (`of`), from each request's `endpoint`; when no request records one, the typed absence by cause
   * (PR 2's rule). Present iff `requests > 0`.
   */
  endpoints?: CostEndpoints;
  /** Caching 3-B (A6): the cached head the requests sent, and what marked it. */
  cache_head?: CostCacheHead;
  /** Caching 3-B (A6, E3): the requests on which the endpoint's refusal of the cache fields is
   *  recorded. */
  cache_fields_refused?: CostCacheFieldsRefused;
  /**
   * Issue #600 caching PR P — what the requests cost, priced at read by the host's price source.
   * Present only when a price source was given and `requests > 0`; never stored.
   */
  money?: Money;
  /**
   * Caching 3-M A-2b1 — the requests that missed the cache, one entry per request
   * `cacheReadVerdicts` calls `missed`, in list order; absent when none missed (including when
   * none could be compared). Worked out when the run is read, never stored.
   */
  misses?: CostMiss[];
}

/**
 * Caching 3-M A-2b1 — one request that missed the cache. `derived` is worked out when the run is
 * read, never stored. Its `cause` is the first difference the record holds between the request
 * and the one it is compared with, or `possibly_expired` (a pause longer than the entry's
 * lifetime), or `unexplained` (no difference on the record): never a proven cause. `provider`
 * (piece B3b) is what the provider itself said, beside `derived` and never merged with it.
 */
export interface CostMiss {
  /** The request's place in the attempt's (or failed drive's) list, from 0 — never `request_index`. */
  position: number;
  derived: {
    cause: CacheMissCause;
    rule: CacheMissRule;
    expected_tokens: number;
    shortfall_tokens: number;
    predecessor: CachePredecessorPlace;
    /** Seconds between the predecessor's start and this request's, when both parse. */
    gap_s?: number;
    /** The predecessor's lifetime, present only with `lifetime_from`. */
    lifetime_s?: number;
    lifetime_from?: CacheLifetimeSource;
  };
  /**
   * Caching 3-M B3b — what Anthropic itself said about this miss, when the request asked it to
   * compare with the request before it in the same call and it answered. Beside `derived`, never
   * merged with it: the record's difference and Anthropic's comparison are different evidence, and
   * they can disagree. `reason` is Anthropic's reason or `no_divergence` (it found none), and
   * `cache_missed_input_tokens` its approximate count of the tokens that would have been read had
   * the request matched, when it gave one. Worked out when the run is read; never stored.
   */
  provider?: {
    reason: CacheMissType | 'no_divergence';
    cache_missed_input_tokens?: number;
  };
  /**
   * Caching 3-M A-2b3 — what this miss cost more than reading what was expected, in US dollars,
   * unrounded, at the runner's economics file's rates. Absent unless that file prices both the
   * request and the full read. Worked out when the run is read; never stored.
   */
  extra_usd?: number;
}

/** The words a cache miss's `provider.reason` can hold: the type the list below is checked against. */
type ProviderMissReason = NonNullable<CostMiss['provider']>['reason'];
/**
 * Every reason a cache miss's `provider.reason` can give: each miss type, then `no_divergence`.
 * Built from `CACHE_MISS_TYPES`, so a type added there reaches it with no edit; compile-checked
 * both ways (Q1, #592, unit d1b, correction 1).
 */
export const PROVIDER_MISS_REASONS = [
  ...CACHE_MISS_TYPES,
  'no_divergence',
] as const satisfies readonly ProviderMissReason[];
type MissingProviderMissReasons = Exclude<
  ProviderMissReason,
  (typeof PROVIDER_MISS_REASONS)[number]
>;
const _everyProviderMissReasonsListed: [MissingProviderMissReasons] extends [never]
  ? true
  : MissingProviderMissReasons = true;
void _everyProviderMissReasonsListed;

/** Issue #600 caching PR P — the requests sent to a custom endpoint, or why none records one. */
export type CostEndpoints =
  { custom: number; of: number } | { absent_cause: RequestFactAbsentCause };

/**
 * Issue #600 caching PR P — one source of the priced requests: what priced them (`PricedBy`'s
 * fields), how many it priced (`count`) and how many of those at the call's date (`dated`).
 */
export interface MoneySource {
  source_class: PricedBy['source_class'];
  source_ref: string;
  version?: string;
  matched_provider?: string;
  matched_model: string;
  count: number;
  dated: number;
  endpoint_note?: string;
  source_note?: string;
}

/**
 * Issue #600 caching PR P — money, derived at read and never stored, in USD and unrounded. `total`
 * and `uncached_counterfactual` (what the same requests would cost with no caching) are sums over
 * the PRICED requests only; `net` = counterfactual − total (what caching saved; negative when it
 * cost more). `priced` of `of` requests were priced; every other request is counted under the
 * cause it was not priced for.
 */
export interface Money {
  total: number;
  uncached_counterfactual: number;
  net: number;
  priced: number;
  of: number;
  /** How many of the priced requests were priced at the call's date (a dated price). */
  dated: number;
  /** One per source and model priced: what priced them, how many, how many at the call's date. */
  sources: MoneySource[];
  /**
   * The same counts per source alone (the economics file, or one price list version), whatever
   * model each priced: what a surface names when several sources priced the requests.
   */
  source_totals: MoneySourceTotal[];
  not_priced?: Array<{ cause: NotPricedCause; count: number; detail?: string }>;
}

/** Issue #600 caching PR P — one source's counts over every model it priced. */
export interface MoneySourceTotal {
  source_class: PricedBy['source_class'];
  source_ref: string;
  version?: string;
  count: number;
  dated: number;
}

/**
 * Issue #600 caching PR P — what a run cost: every step's total and every failed drive's billed
 * requests on the record; how many failed drives are not on the record any more (the record keeps
 * the last 5); how many on the record carry no usage figures; and how many attempts realm has no
 * usage for, by cause.
 */
export interface RunCost {
  total: Money;
  failed_drives_not_on_record: number;
  /**
   * Failed drives on the record whose `usage` is not an array or is empty: realm has nothing to
   * price for them, and a request may have billed (one that failed on the wire, or a tools-step
   * drive that Realm 0.48.0 or earlier recorded).
   */
  failed_drives_without_usage: number;
  unmeasured: { tool_calling_step: number; not_measured_by_realm: number; cost_unreadable: number };
}

/**
 * Issue #600 PR 2 — the models a step's requests named: the distinct readable names in request
 * order, with how many requests named a readable one (`reported`, at least 1) out of all (`of`).
 * When no request names a readable one, the typed absence by cause (framework §5 E1) instead.
 */
export type CostModels =
  { names: string[]; reported: number; of: number } | { absent_cause: RequestFactAbsentCause };

/**
 * Issue #600 PR 2 — one distinct ask: `value` (a `CACHE_REQUESTS` word, verbatim when a string),
 * `lifetime_s` (kept when a number, of any value — the render judges it), `ttl_sent` (kept when a
 * boolean), `source` (verbatim when a string), `by` (read through `readStoredName`) and — the
 * lifetime unit — `auto` (what `--prompt-cache auto` chose on, read through `normalizeCacheAuto`, so
 * a stored word this Realm does not list leaves it out). Issue #898: `auto.prices` is where the
 * choice took its prices; no `prices` means none was needed (no kept gap).
 */
export interface CacheRequestedEntry {
  value: string;
  lifetime_s?: number;
  ttl_sent?: boolean;
  source?: string;
  by?: string;
  auto?: CacheAuto;
  /** Caching 3-B (D2): with `provider_rules`, the requests of this ask carried OpenAI's cache key. */
  key_sent?: true;
  /**
   * #896 unit B — the provider that answered this ask's requests (`UsageRecord.provider`), when they
   * record a readable name; read as `by` is. A reader names an `auto` fallback's window by it.
   */
  provider?: string;
}

/**
 * Caching 3-B (A6): the cached head of a step's requests — each distinct `prefix_chars` with what
 * carried a marker or the key (`marked`; absent after the endpoint refused the cache fields), in
 * request order. Present iff a request records a readable `prefix_chars`.
 */
export interface CostCacheHead {
  entries: { chars: number; marked?: CacheMarkedPart[] }[];
}

/**
 * Caching 3-B (A6, E3): how many of a step's requests (`of`) recorded that the endpoint refused
 * Realm's cache fields (`refused`). Present iff at least one did.
 */
export interface CostCacheFieldsRefused {
  refused: number;
  of: number;
}

/**
 * Issue #600 PR 2 — the asks a step's requests made: the distinct entries in request order, with how
 * many requests recorded one (`reported`, at least 1) out of all (`of`); else the typed absence by
 * cause.
 */
export type CostCacheRequested =
  | { entries: CacheRequestedEntry[]; reported: number; of: number }
  | { absent_cause: RequestFactAbsentCause };

/**
 * The closed set of reasons a step's evidence entry carries no `cache` at all. Classification only
 * ever picks between these two — it never asserts a model call happened (see `composeStepViews`
 * rule 5): `tool_calling_step` when the entry declares `tool_calls` and has no `cache` (written by
 * Realm 0.48.0 or earlier, or by a host that records tool calls without usage; issue #610);
 * `not_measured_by_realm` for an agent step realm has no usage figures
 * for — for example, its model request failed before an answer came, an outside agent over MCP
 * `execute_step` made it, a person typed its answer at a `realm workflow run` prompt, or realm
 * 0.45.0 or earlier recorded it.
 */
export const COST_UNRECORDED_CAUSES = ['tool_calling_step', 'not_measured_by_realm'] as const;
export type CostUnrecordedCause = (typeof COST_UNRECORDED_CAUSES)[number];

/**
 * Watcher W1: why an attempt has no `started_at`. `start_not_recorded`: an agent step whose first
 * model request's first send Realm has no time for (an outside agent's answer, a default answer, a
 * first request that got no answer with none of its tries timed, failed tries that are not a list,
 * or a re-send of the first request with no send time); `step_kind_unknown`: no definition is
 * passed, or it does not name the step; `unreadable`: the time the rule names is not text, or a
 * model request's time is not in Realm's shape.
 */
export const STARTED_AT_ABSENT_CAUSES = [
  'start_not_recorded',
  'step_kind_unknown',
  'unreadable',
] as const;
export type StartedAtAbsentCause = (typeof STARTED_AT_ABSENT_CAUSES)[number];

/**
 * Gap 3, unit 1b-ii: why an attempt or an answer that is due a `remember:` stamp shows none
 * (`remembered_absent`), worked out when the run is read. `settled_by_expiry`: its question expired
 * and took its default; `not_recorded`: its entry was written without one (an older Realm ran the
 * file, or the stamp was not written); `unreadable`: what it carries is not a stamp this Realm can
 * read.
 */
export const REMEMBERED_ABSENT_CAUSES = [
  'settled_by_expiry',
  'not_recorded',
  'unreadable',
] as const;
/** One of the words in `REMEMBERED_ABSENT_CAUSES`. */
export type RememberedAbsentCause = (typeof REMEMBERED_ABSENT_CAUSES)[number];

/**
 * Gap 3, unit 1b-ii: what a step remembered, as a view shows its entry's stamp: the memory's name,
 * each key part as text, and when it expires. The value it kept is in the run's export, not here;
 * an answer's choice is on the answer view.
 */
export interface RememberedItemView {
  as: string;
  key: Record<string, string>;
  expires_at: string;
}

/** Gap 3, unit 1b-ii: why a step remembered nothing, as its entry's stamp records it. */
export interface NotRememberedView {
  as: string;
  /**
   * One of `NOT_REMEMBERED_REASONS`, or a word a later Realm writes: stored word for word, never
   * checked against the list.
   */
  not_remembered: string;
  key_name?: string;
}

/** Gap 3, unit 1b-ii: an entry's `remember:` stamp as a view shows it. */
export type RememberedView = RememberedItemView | NotRememberedView;

export interface AttemptView {
  /**
   * 1-based position among the step's EXECUTION entries (gate_response entries, and since #729 CW-5b
   * reclaim entries, are never attempts).
   */
  attempt: number;
  /** The entry's `status`, verbatim when a string, else `'unknown'`. */
  status: string;
  /**
   * When the attempt started: the earliest of its first model request's `request_start` and the
   * `sent_at` of that request's timed tries, when the entry records either, its failed tries (if
   * any) are a list, and no re-send of that request lacks a send time; else, for a step Realm runs
   * itself (`auto`, `guard`, `finalizer`), the entry's `started_at`. Absent when neither applies or
   * the time is not readable (see `started_at_absent`).
   */
  started_at?: string;
  /**
   * When the attempt finished: its entry's `completed_at`, as stored. Absent when the entry holds
   * none, or one that is not text.
   */
  completed_at?: string;
  /** Why there is no `started_at`. */
  started_at_absent?: StartedAtAbsentCause;
  cost?: CostView;
  cost_unrecorded?: CostUnrecordedCause;
  /** The entry carried a `cache` whose `requests` is not an array — present, not readable. */
  cost_unreadable?: true;
  /**
   * Issue #625 (the holder slice): the host PROGRAM whose code and credentials did this attempt's
   * work — read by the one reader every stored `Attributed` goes through. `driver_not_recorded`
   * when the entry carries none (it predates the field, or no host passed a name);
   * `name_unreadable` when what it carries is not a readable name with its source.
   */
  driven_by: Attributed | ActorAbsent;
  /**
   * Gap 3, unit 1b-ii: on a successful attempt of an ungated step with `remember:`, what it
   * remembered, or why it remembered nothing, from its entry's stamp.
   */
  remembered?: RememberedView;
  /**
   * Gap 3, unit 1b-ii: why such an attempt shows no `remembered`: `not_recorded` or `unreadable`
   * (`REMEMBERED_ABSENT_CAUSES`).
   */
  remembered_absent?: RememberedAbsentCause;
  /**
   * #828 unit 3a-ii: which code Realm chose for the attempt, as `codeSourceOf` reads its entry: the
   * recorded `{ source }`, or `{ absent_cause }` when the entry does not record it. The reader gets
   * the view's definition only when it is the run's own version (`codeDefinitionFor`).
   */
  code_source: { source: StepCodeSource } | { absent_cause: CodeSourceAbsentCause };
  /**
   * On a try of an agent step: which model it was sent to and why that one, or why its entry does not
   * say. The default answer of a step whose model failed has none; the try before it does.
   */
  model_choice?: ModelChoiceView;
}

/**
 * Issue #625 (the holder slice): one answer to a step's question — read off a `gate_response`
 * entry. `answered_by` is the caller-STATED, unverified name, or why there is none: an entry the
 * gate's expiry wrote with its default choice (it carries `resolution`) reads `settled_by_expiry` — no
 * one answered — whatever its `responded_by` holds. The entry an `on_expiry: abort` expiry writes is
 * not an answer and has no view (`isAnswerEntry`). `claim_proof` is the verdict recorded on the entry; when there is none,
 * `claim_proof_absent` says why — never a blank.
 */
export interface AnswerView {
  choice?: string;
  answered_by: { by: string; by_source: 'stated' } | ActorAbsent;
  /** #729 PR-6a (B8): when the answer was given — its entry's `completed_at`, as stored (ISO). */
  at?: string;
  claim_proof?: GateClaimVerdict;
  claim_proof_absent?: ClaimProofAbsentCause;
  /**
   * #603 A3b: the account the answer's channel reported for it (`answer.channel_evidence`, read by
   * `answerAccountOf`) — the channel's statement, never verified; `team` is never printed. When there
   * is none, `account_absent` says why.
   */
  account?: { user: string; team?: string };
  account_absent?: AccountAbsentCause;
  /** #603 A3a/A3b: how the answer's sender was let through, as recorded; else why there is none. */
  admitted_by?: AdmittedBy;
  admitted_by_absent?: AdmittedByAbsentCause;
  /**
   * Gap 3, unit 1b-ii: on the answer of a gated step with `remember:`, what it remembered, or why it
   * remembered nothing, from its entry's stamp.
   */
  remembered?: RememberedView;
  /**
   * Gap 3, unit 1b-ii: why such an answer shows no `remembered`: `settled_by_expiry`,
   * `not_recorded` or `unreadable` (`REMEMBERED_ABSENT_CAUSES`).
   */
  remembered_absent?: RememberedAbsentCause;
}

/** #603 A3b: the five `admitted_by` values a record can hold (compile-forced complete). */
const ADMITTED_BY_VALUES: Readonly<Record<AdmittedBy, true>> = {
  owner: true,
  answerers: true,
  project_answerers: true,
  no_named_answerer: true,
  owner_not_checked_on_route: true,
};

export interface StepView {
  attempts: AttemptView[];
  /** One per answer entry (`isAnswerEntry`), in entry order. Absent when the step has no answer. */
  answers?: AnswerView[];
  /**
   * Issue #600 caching PR P — the money across the step's attempts. Present only when a price
   * source was given and at least one attempt has priced or unpriced requests.
   */
  total?: Money;
}

/** Reads a numeric field one level down (`cache_creation.ephemeral_5m_input_tokens`), the same way. */
function nestedNumField(entry: unknown, outer: string, inner: string): number | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  return numField((entry as Record<string, unknown>)[outer], inner);
}

/** A field of an unknown entry, or `undefined` when the entry is not an object. */
function fieldOf(entry: unknown, key: string): unknown {
  if (typeof entry !== 'object' || entry === null) return undefined;
  return (entry as Record<string, unknown>)[key];
}

/**
 * Issue #600 PR 2 (A5) — why a request fact has no readable value: `none_readable` when realm drove
 * the requests (at least one carries `provider`, which only realm's own drive stamps), else
 * `predates_request_facts` (Realm 0.47.0 or earlier, or a host that does not record it).
 */
function requestFactAbsence(requests: readonly unknown[]): {
  absent_cause: RequestFactAbsentCause;
} {
  const drivenByRealm = requests.some((r) => typeof fieldOf(r, 'provider') === 'string');
  return { absent_cause: drivenByRealm ? 'none_readable' : 'predates_request_facts' };
}

/** Issue #600 PR 2 — the models the requests named, each read through `readStoredName`. */
function composeModels(requests: readonly unknown[]): CostModels {
  const names: string[] = [];
  let reported = 0;
  for (const r of requests) {
    const name = readStoredName(fieldOf(r, 'model'));
    if (name === undefined) continue;
    reported += 1;
    if (!names.includes(name)) names.push(name);
  }
  if (reported === 0) return requestFactAbsence(requests);
  return { names, reported, of: requests.length };
}

/** Issue #600 PR 2 — the distinct asks the requests recorded. */
function composeCacheRequested(requests: readonly unknown[]): CostCacheRequested {
  const entries: CacheRequestedEntry[] = [];
  const seen = new Set<string>();
  let reported = 0;
  for (const r of requests) {
    const value = fieldOf(r, 'cache_requested');
    if (typeof value !== 'string') continue;
    reported += 1;
    const lifetime = fieldOf(r, 'cache_lifetime_s');
    const ttlSent = fieldOf(r, 'cache_ttl_sent');
    const source = fieldOf(r, 'cache_requested_source');
    const by = readStoredName(fieldOf(r, 'cache_requested_by'));
    const provider = readStoredName(fieldOf(r, 'provider'));
    const auto = normalizeCacheAuto(fieldOf(r, 'cache_auto'));
    const entry: CacheRequestedEntry = {
      value,
      ...(typeof lifetime === 'number' ? { lifetime_s: lifetime } : {}),
      ...(typeof ttlSent === 'boolean' ? { ttl_sent: ttlSent } : {}),
      ...(typeof source === 'string' ? { source } : {}),
      ...(by !== undefined ? { by } : {}),
      ...(auto !== undefined ? { auto } : {}),
      ...(fieldOf(r, 'cache_key_sent') === true ? { key_sent: true as const } : {}),
      ...(provider !== undefined ? { provider } : {}),
    };
    // `auto` is normalised (its keys in one order) and its typed absence derived deterministically
    // (#898), so two requests with the same basis, gaps and prices make one entry whatever key
    // order the store returned.
    const key = JSON.stringify([
      entry.value,
      entry.lifetime_s,
      entry.ttl_sent,
      entry.source,
      entry.by,
      entry.auto,
      entry.key_sent,
      entry.provider,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  if (reported === 0) return requestFactAbsence(requests);
  return { entries, reported, of: requests.length };
}

/** Caching 3-B (A6): the distinct heads the requests recorded, or `undefined` when none did. */
function composeCacheHead(requests: readonly unknown[]): CostCacheHead | undefined {
  const entries: CostCacheHead['entries'] = [];
  const seen = new Set<string>();
  for (const r of requests) {
    const chars = fieldOf(r, 'prefix_chars');
    if (typeof chars !== 'number' || !Number.isSafeInteger(chars) || chars < 0) continue;
    const raw = fieldOf(r, 'cache_marked');
    const marked =
      Array.isArray(raw) &&
      raw.length > 0 &&
      raw.every((w) => (CACHE_MARKED_PARTS as readonly unknown[]).includes(w))
        ? (raw as CacheMarkedPart[])
        : undefined;
    const key = JSON.stringify([chars, marked]);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ chars, ...(marked !== undefined ? { marked: [...marked] } : {}) });
  }
  return entries.length > 0 ? { entries } : undefined;
}

/** Caching 3-B (A6, E3): the requests whose record holds the endpoint's refusal of the cache fields. */
function composeCacheFieldsRefused(
  requests: readonly unknown[],
): CostCacheFieldsRefused | undefined {
  let refused = 0;
  for (const r of requests) {
    const rejected = fieldOf(r, 'cache_controls_rejected');
    if (rejected !== null && typeof rejected === 'object' && !Array.isArray(rejected)) refused += 1;
  }
  return refused > 0 ? { refused, of: requests.length } : undefined;
}

/** Issue #600 caching PR P — the custom-endpoint count, or the typed absence by PR 2's rule. */
function composeEndpoints(requests: readonly unknown[]): CostEndpoints {
  let custom = 0;
  let recorded = 0;
  for (const r of requests) {
    const endpoint = fieldOf(r, 'endpoint');
    if (endpoint !== 'default' && endpoint !== 'custom') continue;
    recorded += 1;
    if (endpoint === 'custom') custom += 1;
  }
  if (recorded === 0) return requestFactAbsence(requests);
  return { custom, of: requests.length };
}

/** Issue #600 caching PR P — money with nothing in it. */
function emptyMoney(): Money {
  return {
    total: 0,
    uncached_counterfactual: 0,
    net: 0,
    priced: 0,
    of: 0,
    dated: 0,
    sources: [],
    source_totals: [],
  };
}

/** Issue #600 caching PR P — the money of each request's price result, summed over the priced ones. */
function moneyOf(results: readonly PriceResult[]): Money {
  const money = emptyMoney();
  for (const result of results) {
    money.of += 1;
    if ('not_priced' in result) {
      const entry = {
        cause: result.not_priced,
        count: 1,
        ...(result.detail !== undefined ? { detail: result.detail } : {}),
      };
      mergeNotPriced(money, [entry]);
      continue;
    }
    money.priced += 1;
    if (result.priced_by.date_basis === 'dated') money.dated += 1;
    money.total += result.priced.total;
    money.uncached_counterfactual += result.priced.uncached_counterfactual;
    const by = result.priced_by;
    mergeSources(money, [
      {
        source_class: by.source_class,
        source_ref: by.source_ref,
        ...(by.version !== undefined ? { version: by.version } : {}),
        ...(by.matched_provider !== undefined ? { matched_provider: by.matched_provider } : {}),
        matched_model: by.matched_model,
        count: 1,
        dated: by.date_basis === 'dated' ? 1 : 0,
        ...(by.endpoint_note !== undefined ? { endpoint_note: by.endpoint_note } : {}),
        ...(by.source_note !== undefined ? { source_note: by.source_note } : {}),
      },
    ]);
  }
  money.net = money.uncached_counterfactual - money.total;
  return money;
}

/** One source's identity: what priced it, and the notes its figure carries. */
function sourceKey(s: MoneySource): string {
  return JSON.stringify([
    s.source_class,
    s.source_ref,
    s.version,
    s.matched_provider,
    s.matched_model,
    s.endpoint_note,
    s.source_note,
  ]);
}

function mergeSources(into: Money, sources: readonly MoneySource[]): void {
  for (const source of sources) {
    const same = into.sources.find((s) => sourceKey(s) === sourceKey(source));
    if (same !== undefined) {
      same.count += source.count;
      same.dated += source.dated;
    } else {
      into.sources.push({ ...source });
    }
    const totals = into.source_totals.find(
      (t) =>
        t.source_class === source.source_class &&
        t.source_ref === source.source_ref &&
        t.version === source.version,
    );
    if (totals !== undefined) {
      totals.count += source.count;
      totals.dated += source.dated;
    } else {
      into.source_totals.push({
        source_class: source.source_class,
        source_ref: source.source_ref,
        ...(source.version !== undefined ? { version: source.version } : {}),
        count: source.count,
        dated: source.dated,
      });
    }
  }
}

function mergeNotPriced(
  into: Money,
  entries: ReadonlyArray<{ cause: NotPricedCause; count: number; detail?: string }>,
): void {
  for (const entry of entries) {
    const list = (into.not_priced ??= []);
    const same = list.find((e) => e.cause === entry.cause && e.detail === entry.detail);
    if (same !== undefined) same.count += entry.count;
    else list.push({ ...entry });
  }
}

/** Issue #600 caching PR P — two moneys summed (the net re-derived from the sums). */
function addMoney(into: Money, more: Money): void {
  into.total += more.total;
  into.uncached_counterfactual += more.uncached_counterfactual;
  into.priced += more.priced;
  into.of += more.of;
  into.dated += more.dated;
  mergeSources(into, more.sources);
  if (more.not_priced !== undefined) mergeNotPriced(into, more.not_priced);
  into.net = into.uncached_counterfactual - into.total;
}

/**
 * Caching 3-M A-2b3 — below this a difference is not a cost: equal rates leave float noise near
 * 1e-17, and the smallest real figure is about 1e-8.
 */
const MISS_COST_FLOOR_USD = 1e-12;

/**
 * Caching 3-M A-2b3 — the stored request as if it had read `shortfall` tokens more, and written that
 * many fewer: in whichever write counter it uses, and, when it has a split, from the 5-minute write
 * first and then the 1-hour write, so the split still adds up. What the writes cannot cover comes
 * out of the uncached part, which a price works out from the prompt, the read and the write. All
 * it edits is a copy or a new object, `cache_creation` included: nothing stored changes.
 */
function asFullRead(request: unknown, shortfall: number): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(request as Record<string, unknown>) };
  copy['cache_read_input_tokens'] = (numField(request, 'cache_read_input_tokens') ?? 0) + shortfall;
  const fallen = Math.min(shortfall, cacheWriteField(request) ?? 0);
  for (const key of ['cache_creation_input_tokens', 'cache_write_tokens']) {
    const written = numField(request, key);
    if (written === undefined) continue;
    copy[key] = written - fallen;
    break;
  }
  const w5m = nestedNumField(request, 'cache_creation', 'ephemeral_5m_input_tokens');
  const w1h = nestedNumField(request, 'cache_creation', 'ephemeral_1h_input_tokens');
  if (w5m !== undefined || w1h !== undefined) {
    const from5m = Math.min(fallen, w5m ?? 0);
    copy['cache_creation'] = {
      ephemeral_5m_input_tokens: (w5m ?? 0) - from5m,
      ephemeral_1h_input_tokens: (w1h ?? 0) - (fallen - from5m),
    };
  }
  return copy;
}

/**
 * Caching 3-M A-2b3 — what a miss cost more than a full read, or `undefined` unless the runner's own
 * file prices both sides and the difference is a cost. The same request priced twice, through the
 * port every other figure uses, so both sides sit at the request's own tier and date.
 */
function missExtraUsd(
  request: unknown,
  shortfall: number,
  source: PriceSource,
): number | undefined {
  const actual = priceRequest(request, source);
  const fullRead = priceRequest(asFullRead(request, shortfall), source);
  if (!('priced' in actual) || !('priced' in fullRead)) return undefined;
  if (actual.priced_by.source_class !== 'economics') return undefined;
  if (fullRead.priced_by.source_class !== 'economics') return undefined;
  const extra = actual.priced.total - fullRead.priced.total;
  return extra > MISS_COST_FLOOR_USD ? extra : undefined;
}

/**
 * Caching 3-M B3b — what Anthropic said about one request, from its own `cache_diagnostics`: only
 * an answer to a question that named an earlier request counts, never `pending`, `not_returned`, a
 * refused question or a call's first request. This reads a stored record, and `realm run import`
 * takes a file's values as they are: so `type` outside the list is `unknown`, a `type` that is not
 * a string says nothing, and a count that is no counter goes alone.
 */
function providerSaid(request: unknown): CostMiss['provider'] {
  const field = (entry: unknown, key: string): unknown =>
    typeof entry === 'object' && entry !== null
      ? (entry as Record<string, unknown>)[key]
      : undefined;
  const asked = field(request, 'cache_diagnostics');
  if (field(asked, 'asked') !== true || typeof field(asked, 'reference_id') !== 'string') {
    return undefined;
  }
  const result = field(asked, 'result');
  if (result === 'no_divergence') return { reason: 'no_divergence' };
  const type = field(result, 'type');
  if (typeof type !== 'string') return undefined;
  const reason = (CACHE_MISS_TYPES as readonly string[]).includes(type)
    ? (type as CacheMissType)
    : 'unknown';
  const tokens = counter(field(result, 'cache_missed_input_tokens'));
  return typeof tokens === 'number' ? { reason, cache_missed_input_tokens: tokens } : { reason };
}

/**
 * Caching 3-M A-2b1 — the requests of one list that missed the cache, composed from the miss
 * module's three readers (the verdict, the cause, the gap); `undefined` when none missed. A-2b3:
 * with a price source, each also carries what it cost when the runner's own file prices it. B3b:
 * each also carries what Anthropic said, when it answered.
 */
function composeMisses(
  requests: readonly unknown[],
  source: PriceSource | undefined,
): CostMiss[] | undefined {
  const verdicts = cacheReadVerdicts(requests);
  const causes = cacheMissCauses(requests);
  const gaps = cacheMissGaps(requests);
  const misses: CostMiss[] = [];
  verdicts.forEach((verdict, position) => {
    if (verdict.outcome !== 'missed') return;
    const cause = causes[position];
    // Every missed request has a cause; a list position without one is skipped, never guessed.
    if (cause === undefined) return;
    const extra =
      source !== undefined
        ? missExtraUsd(requests[position], verdict.shortfall_tokens, source)
        : undefined;
    const said = providerSaid(requests[position]);
    misses.push({
      position,
      derived: {
        cause,
        rule: verdict.rule,
        expected_tokens: verdict.expected_tokens,
        shortfall_tokens: verdict.shortfall_tokens,
        predecessor: verdict.predecessor,
        ...(gaps[position] ?? {}),
      },
      ...(said !== undefined ? { provider: said } : {}),
      ...(extra !== undefined ? { extra_usd: extra } : {}),
    });
  });
  return misses.length > 0 ? misses : undefined;
}

/** The one summation rule, shared by every counter this file derives. */
function sumFigure(
  requests: readonly unknown[],
  pick: (entry: unknown) => number | undefined,
): CostFigure | undefined {
  const of = requests.length;
  let total = 0;
  let reported = 0;
  let onlyIndex = 0;
  for (let i = 0; i < of; i += 1) {
    const v = pick(requests[i]);
    if (typeof v === 'number') {
      total += v;
      reported += 1;
      onlyIndex = i;
    }
  }
  if (reported === 0) return undefined;
  return {
    value: total,
    reported,
    of,
    ...(reported === 1 ? { only_request_index: onlyIndex } : {}),
  };
}

/**
 * The per-request detail, composed into one roll-up. Returns `undefined` only for a non-array
 * `requests` — an empty array yields `{ requests: 0 }`, a fact distinct from absence (D1 rule 6).
 * With `deps.priceSource` (issue #600 caching PR P), each request is priced through core's checks
 * (`priceRequest`) and the view carries `money`, and a miss the runner's own file prices carries
 * `extra_usd` (caching 3-M A-2b3); with none, neither key is written.
 */
export function composeCostView(
  requests: unknown,
  extra?: { basis?: unknown; state?: unknown },
  deps?: { priceSource?: PriceSource },
): CostView | undefined {
  if (!Array.isArray(requests)) return undefined;
  const view: CostView = { requests: requests.length };
  if (typeof extra?.basis === 'string') view.basis = extra.basis;
  if (typeof extra?.state === 'string') view.state = extra.state;
  const prompt = sumFigure(requests, (r) => numField(r, 'prompt_tokens'));
  if (prompt !== undefined) view.prompt = prompt;
  const uncachedInput = sumFigure(requests, (r) => numField(r, 'uncached_input_tokens'));
  if (uncachedInput !== undefined) view.uncached_input = uncachedInput;
  const cacheRead = sumFigure(requests, (r) => numField(r, 'cache_read_input_tokens'));
  if (cacheRead !== undefined) view.cache_read = cacheRead;
  const cacheWrite = sumFigure(requests, cacheWriteField);
  if (cacheWrite !== undefined) view.cache_write = cacheWrite;
  const output = sumFigure(requests, (r) => numField(r, 'output_tokens'));
  if (output !== undefined) view.output = output;
  // issue #600 PR 2 (A4): the request facts, from every request, never guessed.
  if (requests.length > 0) {
    view.models = composeModels(requests);
    view.cache_requested = composeCacheRequested(requests);
  }
  const write5m = sumFigure(requests, (r) =>
    nestedNumField(r, 'cache_creation', 'ephemeral_5m_input_tokens'),
  );
  if (write5m !== undefined) view.cache_write_5m = write5m;
  const write1h = sumFigure(requests, (r) =>
    nestedNumField(r, 'cache_creation', 'ephemeral_1h_input_tokens'),
  );
  if (write1h !== undefined) view.cache_write_1h = write1h;
  // issue #600 caching PR P: where the requests went, and what they cost.
  // caching 3-B (A6): the cached head and the endpoint's refusal of the cache fields.
  const head = composeCacheHead(requests);
  if (head !== undefined) view.cache_head = head;
  const refused = composeCacheFieldsRefused(requests);
  if (refused !== undefined) view.cache_fields_refused = refused;
  // caching 3-M A-2b1: which requests missed the cache, from the one miss rule.
  const misses = composeMisses(requests, deps?.priceSource);
  if (misses !== undefined) view.misses = misses;
  if (requests.length > 0) {
    view.endpoints = composeEndpoints(requests);
    const source = deps?.priceSource;
    if (source !== undefined) view.money = moneyOf(requests.map((r) => priceRequest(r, source)));
  }
  return view;
}

/**
 * True when an evidence entry is an ANSWER to a step's question: a `gate_response` entry, except the
 * one an `on_expiry: abort` expiry writes (`resolution: 'expired_abort'`). That entry answers nothing
 * and settles nothing — the run ends and the step is skipped (`skip_details[step].kind:
 * 'gate_expired'` says so) — so it is never shown as an answer. One rule for every reader.
 */
export function isAnswerEntry(entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null) return false;
  const e = entry as Record<string, unknown>;
  return e['kind'] === 'gate_response' && e['resolution'] !== 'expired_abort';
}

/**
 * Who answered, as one `gate_response` entry records it — the ONE reading, for the answer view and
 * for an answer reply's `gate_claim.answered_by` (#625 PR-2b A2a). An entry the gate's expiry wrote
 * carries `resolution` (and the settlement's literal `responded_by: 'timeout'`, never migrated): no
 * answer was recorded in time — the expiry wrote the default choice. Keyed on `resolution`, never on
 * the literal — a caller may state `timeout` as its own name. Any other entry: its stated name
 * (`readStatedAnswerer`). Total.
 */
export function answererOf(
  entry: Record<string, unknown>,
): { by: string; by_source: 'stated' } | ActorAbsent {
  return entry['resolution'] !== undefined
    ? { by: null, absent_cause: 'settled_by_expiry' }
    : readStatedAnswerer(entry['responded_by']);
}

/** One `gate_response` entry as an answer. Total. */
function composeAnswerView(entry: Record<string, unknown>): AnswerView {
  const input = entry['input_summary'];
  const output = entry['output_summary'];
  const inputChoice =
    typeof input === 'object' && input !== null
      ? (input as Record<string, unknown>)['choice']
      : undefined;
  const outputChoice =
    typeof output === 'object' && output !== null
      ? (output as Record<string, unknown>)['choice']
      : undefined;
  const choice =
    typeof inputChoice === 'string'
      ? inputChoice
      : typeof outputChoice === 'string'
        ? outputChoice
        : undefined;
  const settledByExpiry = entry['resolution'] !== undefined;
  const answer: AnswerView = { answered_by: answererOf(entry) };
  if (choice !== undefined) answer.choice = choice;
  // #729 PR-6a (B8): when the answer was given — the entry's `completed_at`, as stored.
  const at = entry['completed_at'];
  if (typeof at === 'string') answer.at = at;
  const proof = readGateClaimVerdict(entry['claim_proof']);
  if (proof !== undefined) {
    answer.claim_proof = proof;
  } else if (entry['claim_proof'] !== undefined) {
    answer.claim_proof_absent = 'proof_unreadable';
  } else if (settledByExpiry) {
    answer.claim_proof_absent = 'settled_by_expiry';
  } else {
    answer.claim_proof_absent = 'proof_not_recorded';
  }
  // #603 A3b: the account the channel reported, and how the sender was let through — or why not.
  if (settledByExpiry) {
    answer.account_absent = 'settled_by_expiry';
    answer.admitted_by_absent = 'settled_by_expiry';
    return answer;
  }
  const account = answerAccountOf(entry as Parameters<typeof answerAccountOf>[0]);
  if ('absent' in account) answer.account_absent = account.absent;
  else answer.account = account;
  const admitted = entry['admitted_by'];
  if (admitted === undefined) answer.admitted_by_absent = 'admission_not_recorded';
  else if (
    typeof admitted === 'string' &&
    Object.prototype.hasOwnProperty.call(ADMITTED_BY_VALUES, admitted)
  ) {
    answer.admitted_by = admitted as AdmittedBy;
  } else answer.admitted_by_absent = 'admission_unreadable';
  return answer;
}

/** True when a definition resolves and names `stepId` an `execution: 'agent'` step. */
function definitionSaysAgent(
  stepId: string,
  definition: WorkflowDefinition | undefined,
): boolean | undefined {
  if (definition === undefined) return undefined;
  const stepDef = definition.steps[stepId];
  if (stepDef === undefined) return undefined;
  return stepDef.execution === 'agent';
}

/**
 * Whether an entry is a try of an agent step, which has a model to tell of: what the definition says,
 * and without one, whether a model's work left a trace on the entry. The entry's own `model_choice`
 * is always told; a default answer that no model was asked for never has one.
 */
function isTryOfAgentStep(
  entry: Record<string, unknown>,
  stepId: string,
  definition: WorkflowDefinition | undefined,
): boolean {
  if (isModelFailureDefault(entry)) return false;
  if (entry['model_choice'] !== undefined) return true;
  const { cache } = (entry['diagnostics'] ?? {}) as { cache?: unknown };
  return (
    definitionSaysAgent(stepId, definition) ??
    [entry['agent_profile'], entry['tool_calls'], cache].some((trace) => trace !== undefined)
  );
}

/**
 * Watcher W1: the step kinds whose work Realm does itself, so an entry's own `started_at` is the
 * work's start (an `auto` step's or a finalizer's handler call, a guard's check). Compile-forced
 * complete: a new kind needs a decision here.
 */
const REALM_RUNS: Readonly<Record<ExecutionMode, boolean>> = {
  auto: true,
  guard: true,
  finalizer: true,
  agent: false,
};

/**
 * Watcher W1 and W1b: what the entry records of its first model request's first send — whether
 * request 0 has a record in `diagnostics.cache.requests`, and every time Realm noted for it: the
 * record's `request_start` and the `sent_at` of each try of request 0 in `model_attempts`, each
 * kept only in `request_start`'s shape. Since W1b every Realm stamp site takes a request's start at
 * its first send (a re-send after a refusal keeps it) and each failed try notes when it was sent,
 * so the earliest of these is the first send, a provider module's whole-call retry included. Two
 * refusals come first, before any record is read (`undefined`): `model_attempts` that is not a
 * list, which cannot show what was tried; and a try of request 0 answered by a re-send (`then`)
 * with no valid `sent_at`, an entry written before W1b, whose record may carry the re-send's later
 * start.
 */
function firstSendTimes(
  entry: Record<string, unknown>,
): { recorded: boolean; times: string[] } | undefined {
  const tries = entry['model_attempts'];
  if (tries !== undefined && !Array.isArray(tries)) return undefined;
  const ofFirst = (Array.isArray(tries) ? (tries as unknown[]) : []).filter(
    (t) => fieldOf(t, 'request') === 0,
  );
  const untimedResend = (t: unknown): boolean =>
    fieldOf(t, 'then') !== undefined && normalizeRequestStart(fieldOf(t, 'sent_at')) === undefined;
  if (ofFirst.some(untimedResend)) return undefined;
  const requests = fieldOf(fieldOf(entry['diagnostics'], 'cache'), 'requests');
  const record: unknown = Array.isArray(requests)
    ? requests.find((r) => fieldOf(r, 'request_index') === 0)
    : undefined;
  const times = [fieldOf(record, 'request_start'), ...ofFirst.map((t) => fieldOf(t, 'sent_at'))]
    .map(normalizeRequestStart)
    .filter((t): t is string => t !== undefined);
  return { recorded: record !== undefined, times };
}

/** Watcher W1b: the earliest of times in `request_start`'s shape, compared as instants (an offset
 *  is admitted, so never as text); the first listed wins a tie. */
function earliest(times: readonly string[]): string | undefined {
  let first: string | undefined;
  let at = Infinity;
  for (const t of times) {
    const ms = parseStamp(t) ?? Infinity;
    if (ms < at) [first, at] = [t, ms];
  }
  return first;
}

/** Watcher W1: an attempt's start and finish, read from its entry as stored (Behaviour 1–3). */
function attemptTimes(
  entry: Record<string, unknown>,
  stepId: string,
  definition: WorkflowDefinition | undefined,
): Pick<AttemptView, 'started_at' | 'completed_at' | 'started_at_absent'> {
  const sends = firstSendTimes(entry);
  const kind: unknown = definition?.steps[stepId]?.execution;
  let start: unknown;
  let absent: StartedAtAbsentCause | undefined;
  if (sends !== undefined && sends.times.length > 0) start = earliest(sends.times);
  else if (sends?.recorded === true) absent = 'unreadable';
  else if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(REALM_RUNS, kind))
    absent = 'step_kind_unknown';
  else if (REALM_RUNS[kind as ExecutionMode]) start = entry['started_at'];
  else absent = 'start_not_recorded';
  if (absent === undefined && typeof start !== 'string') absent = 'unreadable';
  const completed = entry['completed_at'];
  return {
    ...(absent === undefined ? { started_at: start as string } : {}),
    ...(typeof completed === 'string' ? { completed_at: completed } : {}),
    ...(absent !== undefined ? { started_at_absent: absent } : {}),
  };
}

/**
 * True when an evidence entry is one of its step's ATTEMPTS: an execution entry (no `kind`, or
 * `execution`) that is not a reclaim's audit entry (`output_summary.reclaimed`, #729 CW-5b).
 */
function isAttemptEntry(entry: Record<string, unknown>): boolean {
  const kind = entry['kind'];
  if (kind !== undefined && kind !== 'execution') return false;
  const output = entry['output_summary'];
  return !(
    typeof output === 'object' &&
    output !== null &&
    (output as Record<string, unknown>)['reclaimed'] === true
  );
}

/** A plain object (not `null`, not an array), or `undefined`. */
function plainObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The fields only a remembered item carries, and those only a not-remembered stamp carries. */
const ITEM_FIELDS = ['key', 'value', 'choice', 'expires_at'] as const;
const NOT_REMEMBERED_FIELDS = ['not_remembered', 'key_name'] as const;

/**
 * Gap 3, unit 1b-ii: an entry's stored `remembered` as a view shows it, or `undefined` when it is not
 * a stamp this Realm can read: not an object; neither kind or both kinds' fields; a field of the
 * wrong type; a key with no part (the block always has one). A field this Realm does not know is
 * left out. The value and the choice are checked, never copied.
 */
function readRememberedStamp(raw: unknown): RememberedView | undefined {
  const stamp = plainObject(raw);
  if (stamp === undefined || typeof stamp['as'] !== 'string') return undefined;
  const has = (field: string): boolean => stamp[field] !== undefined;
  const item = ITEM_FIELDS.some(has);
  if (item === NOT_REMEMBERED_FIELDS.some(has)) return undefined;
  const as = stamp['as'];
  if (!item) {
    const reason = stamp['not_remembered'];
    const keyName = stamp['key_name'];
    if (typeof reason !== 'string') return undefined;
    if (keyName !== undefined && typeof keyName !== 'string') return undefined;
    return { as, not_remembered: reason, ...(keyName !== undefined ? { key_name: keyName } : {}) };
  }
  const key = plainObject(stamp['key']);
  const expiresAt = stamp['expires_at'];
  if (key === undefined || typeof expiresAt !== 'string') return undefined;
  const parts = Object.entries(key);
  if (parts.length === 0 || parts.some(([, text]) => typeof text !== 'string')) return undefined;
  if (stamp['value'] !== undefined && plainObject(stamp['value']) === undefined) return undefined;
  if (stamp['choice'] !== undefined && typeof stamp['choice'] !== 'string') return undefined;
  return { as, key: Object.fromEntries(parts) as Record<string, string>, expires_at: expiresAt };
}

/**
 * Gap 3, unit 1b-ii: the `remember:` block of `stepId` when its definition declares one the stamp
 * reads (`isRememberBlock`): a stamp is due only then.
 */
function declaredRememberBlock(
  definition: Pick<WorkflowDefinition, 'steps'> | undefined,
  stepId: string,
): RememberConfig | undefined {
  const steps: unknown = definition?.steps;
  if (typeof steps !== 'object' || steps === null || !Object.hasOwn(steps, stepId))
    return undefined;
  const block = (steps as WorkflowDefinition['steps'])[stepId]?.remember;
  return isRememberBlock(block) ? block : undefined;
}

/**
 * Gap 3, unit 1b-ii: the memory name `stepId`'s definition declares (`remember.as`), when it declares
 * a block the stamp reads: what a surface names for an entry with no stamp.
 */
export function declaredRememberAs(
  definition: Pick<WorkflowDefinition, 'steps'> | undefined,
  stepId: string,
): string | undefined {
  return declaredRememberBlock(definition, stepId)?.as;
}

/** Gap 3, unit 1b-ii: what a view says about an entry's `remember:`. */
export type RememberedFacts =
  { remembered: RememberedView } | { remembered_absent: RememberedAbsentCause };

/**
 * Gap 3, unit 1b-ii: the ONE reader of an entry's `remembered`, for every view and line. An attempt
 * or an answer that carries one: what it says, or `unreadable` — whatever the definition says. With
 * the definition, a step that declares `remember:` and an entry that carries none: a successful
 * attempt of an ungated step is `not_recorded`; an answer the gate's expiry wrote (it carries
 * `resolution`) is `settled_by_expiry`, any other answer `not_recorded`. `undefined` for everything
 * else: a gated step's attempt (its answer carries the stamp), a failed attempt, a step without
 * `remember:`, an entry that is not an attempt or an answer, and an entry with no stamp when no
 * definition is passed. Total.
 */
export function rememberedFactsOf(
  entry: unknown,
  definition?: Pick<WorkflowDefinition, 'steps'>,
): RememberedFacts | undefined {
  const e = plainObject(entry);
  if (e === undefined) return undefined;
  const answer = isAnswerEntry(e);
  if (!answer && !isAttemptEntry(e)) return undefined;
  if (e['remembered'] !== undefined) {
    const view = readRememberedStamp(e['remembered']);
    return view !== undefined ? { remembered: view } : { remembered_absent: 'unreadable' };
  }
  const stepId = e['step_id'];
  if (typeof stepId !== 'string' || declaredRememberBlock(definition, stepId) === undefined) {
    return undefined;
  }
  if (answer) {
    return {
      remembered_absent: e['resolution'] !== undefined ? 'settled_by_expiry' : 'not_recorded',
    };
  }
  if (e['status'] !== 'success' || isGateTrust(definition!.steps[stepId]!.trust)) return undefined;
  return { remembered_absent: 'not_recorded' };
}

/**
 * Gap 3, unit 1b-ii: the line a driver prints for one entry of a step whose definition declares
 * `remember:` when the entry remembered nothing — a `not_remembered` stamp, or no stamp where one is
 * due (Words 3); `undefined` for anything else. `quote` renders the stored words. Total.
 */
export function rememberedNothingLineOf(
  entry: unknown,
  definition: Pick<WorkflowDefinition, 'steps'>,
  quote?: (word: string) => string,
): string | undefined {
  const facts = rememberedFactsOf(entry, definition);
  const stepId = plainObject(entry)?.['step_id'];
  if (facts === undefined || typeof stepId !== 'string') return undefined;
  const as = declaredRememberAs(definition, stepId);
  if (as === undefined) return undefined;
  if ('remembered' in facts) {
    const stamp = facts.remembered;
    return 'not_remembered' in stamp
      ? rememberedNothingSentence(stepId, stamp.as, stamp, quote)
      : undefined;
  }
  const cause = facts.remembered_absent;
  return cause === 'unreadable' ? undefined : rememberedNothingSentence(stepId, as, cause, quote);
}

/**
 * One `StepView` per `step_id` that has at least one EXECUTION entry (rule 3) — or at least one
 * ANSWER (issue #625): a `gate_response` entry is never an attempt, but it is a fact the step's view
 * must carry, so it creates the step's view with `attempts: []` when no execution entry exists. A
 * reclaim's audit entry (`output_summary.reclaimed`, #729 CW-5b) is never an attempt either, and
 * creates no view: a step whose only entries are reclaims has none. An entry that is not an object,
 * or has no string `step_id`, is skipped entirely (rule 1's totality).
 *
 * Cost comes from `cache` alone, never from classification (rule 4) — this holds whatever the
 * definition says, and whether or not one exists at all: an `execution: 'auto'` step whose entry
 * still carries a `cache` object gets its cost rendered exactly like an agent step's would.
 * Classification (rule 5) only picks the ABSENCE cause for an entry with no `cache`, and picks none
 * for the default answer of a step with `on_model_failure: default` (gap 2, unit (iii)): that entry
 * makes no model call, and its request's cost is on the error entry before it.
 */
export function composeStepViews(
  run: RunRecord,
  deps?: { definition?: WorkflowDefinition; priceSource?: PriceSource },
): Record<string, StepView> {
  const evidence: unknown = evidenceToday(run);
  const list: readonly unknown[] = Array.isArray(evidence) ? evidence : [];
  const result: Record<string, StepView> = {};
  // #828 unit 3a-ii: the code reader reads only the run's own version of its workflow.
  const codeDefinition = codeDefinitionFor(run, deps?.definition);
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const stepId = entry['step_id'];
    if (typeof stepId !== 'string') continue;
    const kind = entry['kind'];
    if (kind === 'gate_response') {
      // Never an attempt. An answer (see `isAnswerEntry`) creates the step's view when there is no
      // execution entry; the abort expiry's entry is not an answer and adds nothing.
      if (!isAnswerEntry(entry)) continue;
      const answerStep = (result[stepId] ??= { attempts: [] });
      (answerStep.answers ??= []).push({
        ...composeAnswerView(entry),
        ...rememberedFactsOf(entry, deps?.definition),
      });
      continue;
    }
    // Any other kind is never an attempt. #729 CW-5b: nor is a reclaim's audit entry (a person's
    // reclaim, or an automatic take-back): it records that a claim was removed, not an attempt, so
    // it is out of the step's attempts and its cost count.
    if (!isAttemptEntry(entry)) continue;

    const view = (result[stepId] ??= { attempts: [] });
    const statusRaw = entry['status'];
    const status = typeof statusRaw === 'string' ? statusRaw : 'unknown';
    const attempt: Omit<AttemptView, 'code_source'> = {
      attempt: view.attempts.length + 1,
      status,
      ...attemptTimes(entry, stepId, deps?.definition),
      driven_by: readDrivenBy(entry),
    };

    const diagnostics = entry['diagnostics'];
    const diag = typeof diagnostics === 'object' && diagnostics !== null ? diagnostics : undefined;
    const cache = (diag as Record<string, unknown> | undefined)?.['cache'];
    if (typeof cache === 'object' && cache !== null) {
      const cacheObj = cache as Record<string, unknown>;
      const requestsField = cacheObj['requests'];
      if (Array.isArray(requestsField)) {
        const cv = composeCostView(
          requestsField,
          { basis: cacheObj['basis'], state: cacheObj['state'] },
          deps?.priceSource !== undefined ? { priceSource: deps.priceSource } : undefined,
        );
        if (cv !== undefined) attempt.cost = cv;
      } else {
        attempt.cost_unreadable = true;
      }
    } else if (isModelFailureDefault(entry)) {
      // Gap 2, unit (iii): the default answer after a failed model request makes no model call; its
      // request's cost, or its absence, is on the attempt before it.
    } else {
      // Rule 5 — classification, only ever for an entry with no `cache` at all.
      if (entry['tool_calls'] !== undefined) {
        attempt.cost_unrecorded = 'tool_calling_step';
      } else {
        const byDefinition = definitionSaysAgent(stepId, deps?.definition);
        const isAgentStep = byDefinition ?? entry['agent_profile'] !== undefined;
        if (isAgentStep) attempt.cost_unrecorded = 'not_measured_by_realm';
        // Otherwise: a handler step. Nothing was ever going to be recorded — no annotation at all.
      }
    }
    if (isTryOfAgentStep(entry, stepId, deps?.definition))
      attempt.model_choice = modelChoiceOf(entry);
    // Gap 3, unit 1b-ii: what the attempt remembered, or why not, through the one reader.
    Object.assign(attempt, rememberedFactsOf(entry, deps?.definition));
    // #828 unit 3a-ii: which code the attempt chose, or why its entry does not say.
    view.attempts.push({
      ...attempt,
      code_source: codeSourceOf(entry as unknown as EvidenceSnapshot, codeDefinition),
    });
  }
  // issue #600 caching PR P: the money across each step's attempts, when a price source was given.
  if (deps?.priceSource !== undefined) {
    for (const view of Object.values(result)) {
      const priced = view.attempts.filter((a) => a.cost?.money !== undefined);
      if (priced.length === 0) continue;
      const total = emptyMoney();
      for (const attempt of priced) addMoney(total, attempt.cost!.money!);
      view.total = total;
    }
  }
  return result;
}

/** One drive-failure entry's cost. Named once here; `get_run_state` reuses it, never re-declares it. */
export interface DriveFailureCost {
  at?: string;
  step?: string;
  error_class?: string;
  cost?: CostView;
}

/**
 * Lines up 1:1 with `run.drive_failures.entries` (rule 6): one element per entry, in order, even a
 * malformed one — its string fields are simply absent rather than a hand-typed field holding
 * `undefined`. `cost` is present iff the entry's `usage` is an array; a `composeCostView` built from
 * a bare `usage` carries no `basis`/`state` (a drive failure's usage carries no classification).
 */
export function composeDriveFailureCosts(
  run: RunRecord,
  deps?: { priceSource?: PriceSource },
): DriveFailureCost[] {
  const driveFailures: unknown = run.drive_failures;
  if (typeof driveFailures !== 'object' || driveFailures === null) return [];
  const entriesField: unknown = driveFailuresToday(run);
  if (!Array.isArray(entriesField)) return [];
  const result: DriveFailureCost[] = [];
  for (const raw of entriesField) {
    const out: DriveFailureCost = {};
    if (typeof raw === 'object' && raw !== null) {
      const rec = raw as Record<string, unknown>;
      if (typeof rec['at'] === 'string') out.at = rec['at'];
      if (typeof rec['step'] === 'string') out.step = rec['step'];
      if (typeof rec['error_class'] === 'string') out.error_class = rec['error_class'];
      const usage = rec['usage'];
      if (Array.isArray(usage)) {
        const cv = composeCostView(
          usage,
          undefined,
          deps?.priceSource !== undefined ? { priceSource: deps.priceSource } : undefined,
        );
        if (cv !== undefined) out.cost = cv;
      }
    }
    result.push(out);
  }
  return result;
}

/**
 * Issue #600 caching PR P — what a run cost, priced at read: every step's `total` and every failed
 * drive's billed requests on the record, how many failed drives are no longer on the record
 * (`drive_failures.total` − the entries kept), how many on the record carry no usage figures, and
 * the attempts realm has no usage for, by cause.
 * `undefined` with no price source. Total: a malformed record degrades, never throws.
 */
export function composeRunCost(
  run: RunRecord,
  deps?: { definition?: WorkflowDefinition; priceSource?: PriceSource },
): RunCost | undefined {
  const source = deps?.priceSource;
  if (source === undefined) return undefined;
  const total = emptyMoney();
  const unmeasured = { tool_calling_step: 0, not_measured_by_realm: 0, cost_unreadable: 0 };
  const steps = composeStepViews(run, {
    ...(deps?.definition !== undefined ? { definition: deps.definition } : {}),
    priceSource: source,
  });
  for (const view of Object.values(steps)) {
    if (view.total !== undefined) addMoney(total, view.total);
    for (const attempt of view.attempts) {
      if (attempt.cost_unreadable === true) unmeasured.cost_unreadable += 1;
      else if (attempt.cost_unrecorded !== undefined) unmeasured[attempt.cost_unrecorded] += 1;
    }
  }
  for (const failure of composeDriveFailureCosts(run, { priceSource: source })) {
    if (failure.cost?.money !== undefined) addMoney(total, failure.cost.money);
  }
  const driveFailures: unknown = run.drive_failures;
  let notOnRecord = 0;
  let withoutUsage = 0;
  if (typeof driveFailures === 'object' && driveFailures !== null) {
    const recorded = (driveFailures as Record<string, unknown>)['total'];
    const entries = (driveFailures as Record<string, unknown>)['entries'];
    if (typeof recorded === 'number' && Number.isFinite(recorded)) {
      notOnRecord = Math.max(0, recorded - (Array.isArray(entries) ? entries.length : 0));
    }
    if (Array.isArray(entries)) {
      for (const entry of entries as unknown[]) {
        const usage =
          typeof entry === 'object' && entry !== null
            ? (entry as Record<string, unknown>)['usage']
            : undefined;
        if (!Array.isArray(usage) || usage.length === 0) withoutUsage += 1;
      }
    }
  }
  return {
    total,
    failed_drives_not_on_record: notOnRecord,
    failed_drives_without_usage: withoutUsage,
    unmeasured,
  };
}
