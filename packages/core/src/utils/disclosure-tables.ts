// disclosure-tables.ts — #729 PR-3 (RECORD 01 #6; prompt 01 C-3): core's class tables, beside the
// types they describe, and the three door functions that walk by them. Each table is written
// `satisfies Record<keyof T, DisclosureClass>` (per discriminant on a union), so a new field fails the
// compile until it is classified here. The door's own tables (the MCP envelope and the tool results)
// live in the MCP server, beside their types.
import type { Attributed } from '../engine/holder.js';
import type { GateInfo } from '../types/response-envelope.js';
import type { ExtensionIdentityEntry } from '../types/extension-identity.js';
import type { CodeSource, ProjectSource, StepCodeSource } from '../types/code-source.js';
import type {
  CapabilityBlock,
  ClaimModelWait,
  ClaimRecord,
  DriveFailureRecord,
  DriveFailuresField,
  EvidenceSnapshot,
  ModelAttempt,
  ModelChoice,
  ModelEffort,
  NotRemembered,
  PendingGate,
  RememberedItem,
  RememberedStamp,
  RunMove,
  RunProjectCode,
  RunRecord,
  SealedBy,
  SkipDetail,
  StepCacheDetail,
  StepDiagnostics,
  StructuredOutputMeta,
  UsageRecord,
  PrefixParts,
  CacheControlsRejected,
  CacheDiagnostics,
  CacheReference,
  ProgramSeen,
  WorkflowContextSnapshot,
} from '../types/run-record.js';
import { REPLACED_BY } from '../engine/model-choice.js';
import {
  EFFORT_NOT_SENT,
  EFFORT_SOURCES,
  EFFORTS,
  STEP_MODEL_SOURCES,
} from '../workflow/step-models.js';
import type { OutboundEntryView } from '../store/outbound-ledger.js';
import type { UnsavedTry } from '../store/unsaved-tries.js';
import type { CallbackView } from '../store/callback-store.js';
import {
  CACHE_REQUESTERS,
  CACHE_REQUESTS,
  CACHE_REQUEST_SOURCES,
  REQUEST_ENDPOINTS,
} from '../types/run-record.js';
import type { DisclosureAudience, DisclosureSet } from './redaction.js';
import {
  discloseByTable,
  disclosureReceipt,
  withheldCauseOf,
  type ClassTable,
  type ChosenClass,
  type DisclosureClass,
  type DisclosureReceipt,
  type DisclosureTally,
  type FactProducers,
  type KeysOfUnion,
  type WalkOptions,
  deriveOf,
  rememberDisclosed,
} from './disclosure-walk.js';

type Row<T> = Record<keyof T, DisclosureClass>;
type Element<T> = T extends readonly (infer E)[] ? E : never;

// ── The gate ──────────────────────────────────────────────────────────────────────────────────

/** A stored gate: the question at the declared tier, the preview as a value, the choices as facts
 *  (they are acts, never masked), the owner as a stated name (a fact, m-b). */
export const PENDING_GATE_TABLE = {
  gate_id: 'fact',
  step_name: 'fact',
  preview: 'value',
  choices: 'fact',
  opened_at: 'fact',
  owner: 'fact',
  answerers: 'fact',
  resolved_message: 'question',
  // Gap 2, unit (iv-a2-ii): the question's twin, for an assistant under `hidden`.
  resolved_message_shaped: 'question',
  resolution_messages: 'question',
  expires_at: 'fact',
  on_expiry: 'fact',
  default_choice: 'fact',
  reminder_seconds: 'fact',
  reminder_max: 'fact',
} as const satisfies Row<PendingGate>;

/** A reply's gate: `display` is the question; `response_spec` is the author's. `agent_hint` is the
 *  step's `instructions` RENDERED with run values (F1), so it is a value. */
export const GATE_INFO_TABLE = {
  gate_id: 'fact',
  step_name: 'fact',
  preview: 'value',
  choices: 'fact',
  display: 'question',
  agent_hint: 'value',
  response_spec: 'fact',
  expires_at: 'fact',
  first_reminder_due_at: 'fact',
} as const satisfies Row<GateInfo>;

// ── The record views (inspect, export) ────────────────────────────────────────────────────────

/** Caching 3-B (A6): a SHA-256 per part of a request's cached start, as sent — Realm's digests.
 *  Watcher W2: `bounded`, so a prompt's digest is shown as its shape when values are withheld (a
 *  short prompt's digest would confirm a guess); shown whole otherwise (a hex digest masks to
 *  itself). */
const PREFIX_PARTS_TABLE = {
  tools: 'bounded',
  system: 'bounded',
  prompt: 'bounded',
  format: 'bounded',
} as const satisfies Row<PrefixParts>;

/** Caching 3-B (A6, E3): an endpoint's refusal of Realm's cache fields — Realm's closed words; what
 *  the provider said stays in the verbatim error facts, never here. */
const CACHE_CONTROLS_REJECTED_TABLE = {
  status: 'fact',
  dropped: 'fact',
  proven: 'fact',
  fields: 'fact',
} as const satisfies Row<CacheControlsRejected>;

/**
 * Caching 3-M (piece B3a): `cache_diagnostics`, flat over its three arms. `result` is a `fact`, closed
 * at the write by `normalizeCacheDiagnostics`: under a `nested` row a string would show as its shape.
 * `reference_id` is a provider's id, a `value` as `response_id` is (F-S8).
 */
const CACHE_DIAGNOSTICS_TABLE = {
  asked: 'fact',
  cause: 'fact',
  reference_id: 'value',
  result: 'fact',
} as const satisfies Record<KeysOfUnion<CacheDiagnostics>, DisclosureClass>;

/**
 * A row for a field whose values are Realm's own closed words (`words`) but which a provider module
 * may fill with any text: chosen by its value. A string exactly equal to one of the words (case
 * counts: `Off` is not `off`) is Realm's own word, shown whole; anything else is text, checked at
 * every tier and counted where it is hidden, as a `bounded` row is. Watcher W2: also the row of a
 * word the step view copies as stored (`get_run_state`'s step tables).
 */
export function ownWordsRow(words: readonly string[]): ChosenClass {
  return {
    choose: (value) => (typeof value === 'string' && words.includes(value) ? 'fact' : 'bounded'),
  };
}

/** A provider's per-request usage. `model` is a value (the model a provider answered with can be
 *  anything a configuration says); realm agent's own prints, where the requested model is known,
 *  show it (01 #16). Caching 3-M (piece A-1): every row but `reference`, which holds a copy of some
 *  of these rows — declared apart so the copy can take its rows from here. The four fields that
 *  carry Realm's closed words (`cache_requested`, `cache_requested_source`, `cache_requested_by`,
 *  `endpoint`) choose their class by value (`ownWordsRow`): a provider module can write any text
 *  there, and its text is checked, never shown as one of Realm's words. */
const USAGE_RECORD_ROWS = {
  request_index: 'fact',
  request_start: 'fact',
  prompt_tokens: 'fact',
  uncached_input_tokens: 'fact',
  cache_read_input_tokens: 'fact',
  cache_creation_input_tokens: 'fact',
  cache_write_tokens: 'fact',
  output_tokens: 'fact',
  cache_creation: 'fact',
  model: 'value',
  cache_requested: ownWordsRow(CACHE_REQUESTS),
  cache_lifetime_s: 'fact',
  cache_ttl_sent: 'fact',
  cache_requested_source: ownWordsRow(CACHE_REQUEST_SOURCES),
  cache_requested_by: ownWordsRow(CACHE_REQUESTERS),
  // closed at the write by `normalizeCacheAuto` (basis ∈ CACHE_AUTO_BASES; prices ∈ its five shapes); any other value drops the field
  cache_auto: 'fact',
  provider: 'fact',
  endpoint: ownWordsRow(REQUEST_ENDPOINTS),
  cache_split_offered: 'fact',
  // #715 (R): an id realm mints per request (`mintRequestIds`), never a provider's.
  request_id: 'fact',
  // Caching 3-M (piece B1): the provider's answer id (`msg_…`), a provider's text and so never a
  // fact (F-S8); closed at the adapter and the write by `normalizeResponseId`.
  response_id: 'value',
  // Caching 3-M (piece B3a): what the request asked Anthropic about a cache miss, closed at the write.
  cache_diagnostics: { nested: CACHE_DIAGNOSTICS_TABLE },
  // Caching 3-M (piece A-1b): the request's place in its provider call, a number realm mints
  // (`mintRequestIds`); normalised at the write (`boundRequestFacts`).
  request_in_call: 'fact',
  // Caching 3-B (A6): each written at the request's mint by the adapter, normalised at the write
  // (`boundRequestFacts`): digests of the head and parts as sent, a count, closed words, a boolean.
  // Watcher W2: the digests are `bounded`, shown as their shapes when values are withheld.
  prefix_sha256: 'bounded',
  prefix_chars: 'fact',
  prefix_parts: { nested: PREFIX_PARTS_TABLE },
  cache_marked: 'fact',
  request_strict_sent: 'fact',
  effort: ownWordsRow(EFFORTS),
  cache_controls_rejected: { nested: CACHE_CONTROLS_REJECTED_TABLE },
  cache_key_sent: 'fact',
} as const satisfies Row<Omit<UsageRecord, 'reference'>>;

/** Caching 3-M (piece A-1): a request's copied predecessor. `from` is Realm's closed word, and
 *  `agent_profile_changed` (piece C3) Realm's own `true`; every other row is the request's own row
 *  for that field, taken by key, never retyped. `request_id` stays `fact`, as on the request: it is
 *  Realm's own id (#715 (R)), not a provider's. */
const REFERENCE_TABLE = {
  from: 'fact',
  request_start: USAGE_RECORD_ROWS.request_start,
  request_id: USAGE_RECORD_ROWS.request_id,
  provider: USAGE_RECORD_ROWS.provider,
  model: USAGE_RECORD_ROWS.model,
  effort: USAGE_RECORD_ROWS.effort,
  endpoint: USAGE_RECORD_ROWS.endpoint,
  cache_requested: USAGE_RECORD_ROWS.cache_requested,
  cache_read_input_tokens: USAGE_RECORD_ROWS.cache_read_input_tokens,
  cache_creation_input_tokens: USAGE_RECORD_ROWS.cache_creation_input_tokens,
  cache_write_tokens: USAGE_RECORD_ROWS.cache_write_tokens,
  cache_creation: USAGE_RECORD_ROWS.cache_creation,
  cache_lifetime_s: USAGE_RECORD_ROWS.cache_lifetime_s,
  cache_ttl_sent: USAGE_RECORD_ROWS.cache_ttl_sent,
  cache_auto: USAGE_RECORD_ROWS.cache_auto,
  prefix_chars: USAGE_RECORD_ROWS.prefix_chars,
  prefix_parts: USAGE_RECORD_ROWS.prefix_parts,
  cache_marked: USAGE_RECORD_ROWS.cache_marked,
  request_strict_sent: USAGE_RECORD_ROWS.request_strict_sent,
  agent_profile_changed: 'fact',
} as const satisfies Row<CacheReference>;

/** A provider's per-request usage: its rows, and (caching 3-M, piece A-1) its copied predecessor. */
export const USAGE_RECORD_TABLE = {
  ...USAGE_RECORD_ROWS,
  reference: { nested: REFERENCE_TABLE },
} as const satisfies Row<UsageRecord>;

const STEP_CACHE_TABLE = {
  state: 'fact',
  basis: 'fact',
  requests: { nested: USAGE_RECORD_TABLE },
} as const satisfies Row<StepCacheDetail>;

type ToolArgs = NonNullable<StructuredOutputMeta['tool_args']>;
type DroppedMidAttempt = NonNullable<ToolArgs['dropped_mid_attempt']>;

const DROPPED_MID_ATTEMPT_TABLE = {
  reason: 'fact',
  api_message: 'bounded',
  api_param: 'bounded',
  api_code: 'bounded',
  strict_turns_before_drop: 'fact',
} as const satisfies Row<DroppedMidAttempt>;

const TOOL_ARGS_TABLE = {
  tools: 'fact',
  dropped_mid_attempt: { nested: DROPPED_MID_ATTEMPT_TABLE },
} as const satisfies Row<ToolArgs>;

/** A provider's answer about structured output: its own words are diagnostic copies. */
const STRUCTURED_OUTPUT_TABLE = {
  requested: 'fact',
  sent: 'fact',
  caveats: 'fact',
  downgrade_reason: 'fact',
  api_message: 'bounded',
  api_param: 'bounded',
  api_code: 'bounded',
  provider: 'fact',
  submission_channel: 'fact',
  tool_args: { nested: TOOL_ARGS_TABLE },
} as const satisfies Row<StructuredOutputMeta>;

const PRECONDITION_TRACE_TABLE = {
  expression: 'fact',
  passed: 'fact',
  resolved_value: 'value',
} as const satisfies Row<Element<StepDiagnostics['precondition_trace']>>;

const GUARD_CONDITION_TABLE = {
  condition: 'fact',
  resolved_value: 'value',
  passed: 'fact',
} as const satisfies Row<Element<NonNullable<StepDiagnostics['guard_conditions']>>>;

export const STEP_DIAGNOSTICS_TABLE = {
  input_token_estimate: 'fact',
  precondition_trace: { nested: PRECONDITION_TRACE_TABLE },
  guard_conditions: { nested: GUARD_CONDITION_TABLE },
  validation_rejections: 'fact',
  settled_by_default: 'fact',
  // gap 2, unit (ii-a): a closed word (`transient`, `permanent`), never the provider's text.
  failure_kind: 'fact',
  structured_output: { nested: STRUCTURED_OUTPUT_TABLE },
  cache: { nested: STEP_CACHE_TABLE },
} as const satisfies Row<StepDiagnostics>;

const ATTRIBUTED_TABLE = {
  by: 'fact',
  by_source: 'fact',
  channel: 'fact',
} as const satisfies Row<Attributed>;

/** Gap 2, unit (i-a): one failed model try. Numbers, closed words, `null` and the try's send time
 *  only (watcher W1b: kept only in `request_start`'s shape), closed at the write
 *  (`closeModelAttempts`), so every member is a fact on every surface. */
const MODEL_ATTEMPT_TABLE = {
  request: 'fact',
  sent_at: 'fact',
  kind: 'fact',
  error_class: 'fact',
  status: 'fact',
  wait_ms: 'fact',
  retry_after_ms: 'fact',
  exhausted_by: 'fact',
  then: 'fact',
} as const satisfies Row<ModelAttempt>;

const EFFORT_ROW = ownWordsRow(EFFORTS);
/** How hard the model was asked to think: closed words, and `null` for nothing sent. */
export const MODEL_EFFORT_TABLE = {
  asked: EFFORT_ROW,
  source: ownWordsRow(EFFORT_SOURCES),
  sent: { choose: (value) => (value === null ? 'fact' : EFFORT_ROW.choose(value)) },
  why: ownWordsRow(EFFORT_NOT_SENT),
} as const satisfies Row<ModelEffort>;

/** Which model a try was sent to, and why. The model and what the step wrote are words an author or an
 *  operator typed, as a request's `model` is; the vendor is a fact, as a request's `provider` is. */
export const MODEL_CHOICE_TABLE = {
  model: 'value',
  vendor: 'fact',
  source: ownWordsRow(STEP_MODEL_SOURCES),
  wrote: 'value',
  replaced: 'value',
  replaced_by: ownWordsRow(REPLACED_BY),
  effort: { nested: MODEL_EFFORT_TABLE },
} as const satisfies Row<ModelChoice>;

/** Gap 3, unit 1a: a step's `remembered` stamp, flat over its two arms. The key's texts and the
 *  value are values, masked as an output's are; the memory's name, the key part's name and the choice
 *  are names the author wrote; why nothing was remembered and when it expires are facts. */
const REMEMBERED_TABLE = {
  as: 'fact',
  key: 'value',
  value: 'value',
  choice: 'fact',
  expires_at: 'fact',
  not_remembered: 'fact',
  key_name: 'fact',
} as const satisfies Record<KeysOfUnion<RememberedStamp>, DisclosureClass>;

// #828 unit 2c: which code an attempt chose (`code_source`). Every key is a fact: closed words, names
// realm resolved, hashes of files the record does not hold, and the path the identity also records.
// One table per form, picked by the value, each with its own producer registry below.
type ChosenCode = Extract<StepCodeSource, { from: CodeSource }>;
type NotRegisteredCode = Extract<StepCodeSource, { absent: 'not_registered' }>;
type NotLookedUpCode = Extract<StepCodeSource, { absent: 'not_looked_up' }>;
type ProjectHashes = Extract<ProjectSource, { entry_hash: string }>;
type ProjectUnavailable = Extract<ProjectSource, { absent: 'hashes_unavailable' }>;
type HostFingerprint = Extract<CodeSource, { code_text_sha256: string }>;
type HostUnavailable = Extract<CodeSource, { absent: 'code_text_unavailable' }>;

/** One table per form of `CodeSource`. */
const CODE_FROM_TABLES = {
  built_in: { source: 'fact' } satisfies Row<Extract<CodeSource, { source: 'built_in' }>>,
  catalog: { source: 'fact', use: 'fact' } satisfies Row<
    Extract<CodeSource, { source: 'catalog' }>
  >,
  project: {
    source: 'fact',
    declared: 'fact',
    via: 'fact',
    entry_hash: 'fact',
    folder_tree_hash: 'fact',
  } satisfies Row<ProjectHashes>,
  project_unavailable: {
    source: 'fact',
    declared: 'fact',
    via: 'fact',
    absent: 'fact',
  } satisfies Row<ProjectUnavailable>,
  host_registered: { source: 'fact', code_text_sha256: 'fact' } satisfies Row<HostFingerprint>,
  host_registered_unavailable: { source: 'fact', absent: 'fact' } satisfies Row<HostUnavailable>,
} as const;

/** A `code_source.from`'s table, by its `source` and whether it holds a typed absence. */
function codeFromTable(value: unknown): ClassTable {
  if (value === null || typeof value !== 'object') return UNKNOWN_KIND_TABLE;
  const absent = 'absent' in value;
  switch ((value as { source?: unknown }).source) {
    case 'built_in':
      return CODE_FROM_TABLES.built_in;
    case 'catalog':
      return CODE_FROM_TABLES.catalog;
    case 'project':
      return absent ? CODE_FROM_TABLES.project_unavailable : CODE_FROM_TABLES.project;
    case 'host_registered':
      return absent
        ? CODE_FROM_TABLES.host_registered_unavailable
        : CODE_FROM_TABLES.host_registered;
    default:
      return UNKNOWN_KIND_TABLE;
  }
}

/** One table per form of `code_source`: the code chosen, and the two absences. */
const CODE_SOURCE_TABLES = {
  chosen: {
    kind: 'fact',
    name: 'fact',
    service: 'fact',
    from: { nested: codeFromTable },
    realm_version: 'fact',
    replaces_built_in: 'fact',
  } satisfies Row<ChosenCode>,
  not_registered: {
    absent: 'fact',
    kind: 'fact',
    name: 'fact',
    service: 'fact',
  } satisfies Row<NotRegisteredCode>,
  not_looked_up: {
    absent: 'fact',
    kind: 'fact',
    name: 'fact',
    service: 'fact',
  } satisfies Row<NotLookedUpCode>,
} as const;

/** A `code_source`'s table: the chosen code's without `absent`, else its absence's. */
function codeSourceTable(value: unknown): ClassTable {
  if (value === null || typeof value !== 'object') return UNKNOWN_KIND_TABLE;
  if (!('absent' in value)) return CODE_SOURCE_TABLES.chosen;
  const absent = (value as { absent?: unknown }).absent;
  if (absent === 'not_registered') return CODE_SOURCE_TABLES.not_registered;
  return absent === 'not_looked_up' ? CODE_SOURCE_TABLES.not_looked_up : UNKNOWN_KIND_TABLE;
}

/** One evidence snapshot: its inputs and outputs are values, its error a diagnostic copy, the gate
 *  message the question it asked. #729 PR-3 correction 4 (I-9): a digest of value content is a value
 *  (`evidence_hash` of the output, `trace_digest` of the trace) — a short value's digest would
 *  confirm a guess; the agent profile FILE's digest is a fact (its content is not in the record). */
export const EVIDENCE_TABLE = {
  step_id: 'fact',
  started_at: 'fact',
  completed_at: 'fact',
  duration_ms: 'fact',
  input_summary: 'value',
  output_summary: 'value',
  status: 'fact',
  error: 'bounded',
  evidence_hash: 'value',
  attempt: 'fact',
  kind: 'fact',
  gate_message: 'question',
  responded_by: 'fact',
  driven_by: { nested: ATTRIBUTED_TABLE },
  output_source: 'fact',
  code_source: { nested: codeSourceTable },
  supplied_by: 'fact',
  claim_proof: 'fact',
  admitted_by: 'fact',
  resolution: 'fact',
  diagnostics: { nested: STEP_DIAGNOSTICS_TABLE },
  agent_profile: 'fact',
  agent_profile_hash: 'fact',
  tool_calls: 'value',
  // Gap 1, unit A1: each model call's text, masked for the agent when kept; a file masks it again.
  model_text: 'value',
  // Gap 2, unit (i-a): the failed model tries, no text: facts on every surface.
  model_attempts: { nested: MODEL_ATTEMPT_TABLE },
  model_choice: { nested: MODEL_CHOICE_TABLE },
  resolved_params: 'value',
  warn: 'bounded',
  debug_output: 'value',
  trace: 'value',
  trace_digest: 'value',
  trace_summary: 'fact',
  effective_timeout_seconds: 'fact',
  clipped_to_ms: 'fact',
  exhausted_by: 'fact',
  // Q1 (#592) unit a: a failed attempt's words — its error's code, category and action word, and
  // why retrying stopped. Closed vocabularies the engine writes, never a value.
  error_code: 'fact',
  error_category: 'fact',
  agent_action: 'fact',
  stop_reason: 'fact',
  // #627 W: how an answer arrived (a door's route id, a renderer's name), whether the client was asked
  // to have its user approve, and what the door's transport authenticated (an API key's id, a kind).
  answer: 'fact',
  client_prompt_requested: 'fact',
  principal: 'fact',
  // Gap 3, unit 1a: what the step remembered for later runs, or why it remembered nothing.
  remembered: { nested: REMEMBERED_TABLE },
  // The hash of the workflow text the entry was made with.
  definition_hash: 'fact',
} as const satisfies Row<EvidenceSnapshot>;

/** Correction 4 (I-9b, R43'): the output's digest derives from the output, the trace's from the
 *  trace — each shown as its shape wherever the law hid anything inside what it digests. */
export const EVIDENCE_DERIVED_OF = deriveOf(EVIDENCE_TABLE, {
  evidence_hash: 'output_summary',
  trace_digest: 'trace',
});

type WhenFalse = Extract<SkipDetail, { kind: 'when_false' }>;
const WHEN_FALSE_LEAF_TABLE = {
  leaf: 'fact',
  lhs_present: 'fact',
  resolved_value: 'value',
  passed: 'fact',
} as const satisfies Row<Element<WhenFalse['leaves']>>;

/** One table per `SkipDetail` kind. */
const SKIP_DETAIL_TABLES = {
  when_false: {
    kind: 'fact',
    expression: 'fact',
    leaves: { nested: WHEN_FALSE_LEAF_TABLE },
  } satisfies Row<WhenFalse>,
  trigger_rule_unsatisfiable: {
    kind: 'fact',
    rule: 'fact',
    blocking_deps: 'fact',
  } satisfies Row<Extract<SkipDetail, { kind: 'trigger_rule_unsatisfiable' }>>,
  handler_abort: { kind: 'fact' } satisfies Row<Extract<SkipDetail, { kind: 'handler_abort' }>>,
  guard_abort: { kind: 'fact' } satisfies Row<Extract<SkipDetail, { kind: 'guard_abort' }>>,
  gate_cancelled_by_abort: { kind: 'fact', gate_id: 'fact' } satisfies Row<
    Extract<SkipDetail, { kind: 'gate_cancelled_by_abort' }>
  >,
  gate_expired: { kind: 'fact', gate_id: 'fact' } satisfies Row<
    Extract<SkipDetail, { kind: 'gate_expired' }>
  >,
} as const satisfies Record<SkipDetail['kind'], ClassTable>;

/** An unknown kind (a record from a later release) has no table: every key is walked as a value. */
const UNKNOWN_KIND_TABLE: ClassTable = {};

function skipDetailTable(value: unknown): ClassTable {
  const kind = (value as { kind?: unknown } | null)?.kind;
  return typeof kind === 'string' && Object.hasOwn(SKIP_DETAIL_TABLES, kind)
    ? SKIP_DETAIL_TABLES[kind as SkipDetail['kind']]
    : UNKNOWN_KIND_TABLE;
}

/** #729, the claim window (CW-1): a claim's lease, a table of its own so that a key a stored lease
 *  holds beyond its id is walked as any unclassified field. Written by a store's `claimStep` when its
 *  caller passes the lease it holds (CW-2a). */
const CLAIM_LEASE_TABLE = {
  id: 'fact',
} as const satisfies Row<NonNullable<ClaimRecord['lease']>>;

/** What a step's program waits for while its model doesn't answer: times, a closed word and a status. */
const CLAIM_MODEL_WAIT_TABLE = {
  since: 'fact',
  until: 'fact',
  error_class: 'fact',
  status: 'fact',
} as const satisfies Row<ClaimModelWait>;

/** #597 D1a: an outbound ledger row as the port returns it (never its lease token): closed words,
 *  counts, times and keys, each a fact. A field added to the view fails to compile here until it is
 *  classed. Shown by nothing yet. */
export const OUTBOUND_VIEW_TABLE = {
  entry_key: 'fact',
  type: 'fact',
  occurrence: 'fact',
  of_max: 'fact',
  status: 'fact',
  lease_deadline: 'fact',
  attempts: 'fact',
  last_at: 'fact',
  last_outcome: 'fact',
  sent_at: 'fact',
  created_at: 'fact',
} as const satisfies Row<OutboundEntryView>;

/** A try of an agent step that is not on the record yet, as the port's `read` returns it: its calls and
 *  texts are values, as an evidence entry's are. A field added to it fails to compile here until it is
 *  classed. Shown by nothing yet. */
export const UNSAVED_TRY_TABLE = {
  run_id: 'fact',
  step_id: 'fact',
  try_id: 'fact',
  started_at: 'fact',
  saved_at: 'fact',
  tools: 'value',
  model_text: 'value',
} as const satisfies Row<UnsavedTry>;

/** R1.3 callback A1a: a callback row as the port's `read` returns it (never its address, body, token or webhook
 *  id): closed words, counts, a host label and times, each a fact. A field added to the view fails to
 *  compile here until it is classed. Shown by nothing yet. */
export const CALLBACK_VIEW_TABLE = {
  workflow_id: 'fact',
  host: 'fact',
  status: 'fact',
  attempts: 'fact',
  last_status: 'fact',
  next_attempt_at: 'fact',
  first_attempt_at: 'fact',
  last_attempt_at: 'fact',
  created_at: 'fact',
  finished_at: 'fact',
} as const satisfies Row<CallbackView>;

/** A claim: its token is the claim's proof, shown as a fact on record views as it is today; export
 *  replaces a live one with its own marker. */
const CLAIM_TABLE = {
  deadline: 'fact',
  // Q1 (#592) unit f2: a word from a closed list, like `deadline`.
  deadline_absent: 'fact',
  token: 'fact',
  holder: { nested: ATTRIBUTED_TABLE },
  since: 'fact',
  lease: { nested: CLAIM_LEASE_TABLE },
  model_wait: { nested: CLAIM_MODEL_WAIT_TABLE },
} as const satisfies Row<ClaimRecord>;

const CAPABILITY_BLOCK_TABLE = {
  requirement: 'fact',
  code: 'fact',
  at: 'fact',
} as const satisfies Row<CapabilityBlock>;

const DRIVE_FAILURE_TABLE = {
  at: 'fact',
  step: 'fact',
  provider: 'fact',
  error_class: 'fact',
  message: 'bounded',
  evidence_count: 'fact',
  gate_id: 'fact',
  attempts_sdk: 'fact',
  elapsed_ms: 'fact',
  declared_per_attempt_ms: 'fact',
  derived_ceiling_ms: 'fact',
  last_observed_status: 'fact',
  retry_after_observed_ms: 'fact',
  usage: { nested: USAGE_RECORD_TABLE },
  // Gap 1, unit A2a: the model calls' texts a drive failure keeps, masked as values for the file.
  model_text: 'value',
  // Gap 2, unit (i-a): the failed model tries this failure covers, no text: facts on every surface.
  model_attempts: { nested: MODEL_ATTEMPT_TABLE },
  model_choice: { nested: MODEL_CHOICE_TABLE },
} as const satisfies Row<DriveFailureRecord>;

const DRIVE_FAILURES_TABLE = {
  first_failed_at: 'fact',
  total: 'fact',
  entries: { nested: DRIVE_FAILURE_TABLE },
} as const satisfies Row<DriveFailuresField>;

/** A context file's snapshot: its content is a value; its path is configuration. Correction 4 (I-9):
 *  the content's digest is a value with it. */
const PROGRAM_SEEN_TABLE = {
  at: 'fact',
  path: 'fact',
  sha: 'fact',
  since: 'fact',
  version: 'value',
} as const satisfies Row<ProgramSeen>;
const CONTEXT_SNAPSHOT_TABLE = {
  source_path: 'fact',
  content: 'value',
  content_hash: 'value',
  loaded_at: 'fact',
  error: 'bounded',
  kept: 'value',
  not_text: 'fact',
  program: { nested: { name: 'fact', seen: { nested: PROGRAM_SEEN_TABLE } } },
} as const satisfies Row<WorkflowContextSnapshot>;

/** Correction 4 (I-9b, R43'): the context file's digest derives from its content, its copy's name too. */
export const CONTEXT_SNAPSHOT_DERIVED_OF = deriveOf(CONTEXT_SNAPSHOT_TABLE, {
  content_hash: 'content',
  kept: 'content',
});

const SEALED_BY_TABLE = {
  arm: 'fact',
  step: 'fact',
  classified: 'fact',
  // #625 PR-2b, the actor unit: the program that ended the run, as every recorded program is; the
  // command or tool, realm's own word.
  by: { nested: ATTRIBUTED_TABLE },
  door: 'fact',
  adjudicated: {
    nested: {
      by: 'fact',
      at: 'fact',
      previous_arm: 'fact',
      reason: 'bounded',
    } satisfies Row<NonNullable<SealedBy['adjudicated']>>,
  },
} as const satisfies Row<SealedBy>;

/** `abort_message` is a handler's runtime message (F2): a diagnostic copy. */
const ABORTED_AT_TABLE = {
  step_id: 'fact',
  conditions: { nested: GUARD_CONDITION_TABLE },
  abort_message: 'bounded',
} as const satisfies Row<NonNullable<RunRecord['aborted_at']>>;

/** One extension identity entry: hashes, paths and names realm recorded, and `error`, a load error's
 *  text (F3), a diagnostic copy. */
const EXTENSION_IDENTITY_TABLE = {
  captured_at: 'fact',
  pid: 'fact',
  modules: 'fact',
  tree: 'fact',
  signals: 'fact',
  coverage: 'fact',
  manifest: 'fact',
  secret_names: 'fact',
  override_active: 'fact',
  error: 'bounded',
  // #729 PR-3 correction 5 (J-5): `'start'` — realm's own word.
  origin: 'fact',
  project_code: 'fact',
  // #828 unit 1 (PR B): the lockfile's paths and hash, classed as `manifest` is.
  lockfile: 'fact',
} as const satisfies Row<ExtensionIdentityEntry>;

/**
 * #729 PR-3 correction 2 (E-11''): the fixed `terminal_reason` sentences — core's one literal, the
 * CLI's one default (`realm run abandon` with no `--reason`) and (correction 3, H-8) the MCP door's
 * one default (`abandon_run` with no `reason`). A record whose reason is exactly one of them shows it
 * as realm's own words, so a variable holding the same word cannot hide it; any other reason
 * (rendered with run values) is a diagnostic copy.
 */
export const FIXED_TERMINAL_REASONS: readonly string[] = [
  'Workflow completed.',
  'Abandoned via realm run abandon',
  'Abandoned via abandon_run',
];

/** E-11'': `terminal_reason`'s row, chosen by its value. */
export const TERMINAL_REASON_ROW: ChosenClass = {
  choose: (value) =>
    typeof value === 'string' && FIXED_TERMINAL_REASONS.includes(value) ? 'fact' : 'bounded',
};

/** The workflow text a run is held to: a hash, where it came from, and when. */
const RUN_DEFINITION_TABLE = {
  hash: 'fact',
  origin: 'fact',
  at: 'fact',
  follows: 'fact',
} as const satisfies Row<NonNullable<RunRecord['definition']>>;

/** The project code a run was started with: a hash, whether Realm has it, Node's major version, and one
 *  of a few words. */
const RUN_PROJECT_CODE_TABLE = {
  hash: 'fact',
  node: 'fact',
  kept: 'fact',
  why: 'fact',
} as const satisfies Record<KeysOfUnion<RunProjectCode>, DisclosureClass>;

/** One move to another version: two hashes, when, the program, the command, step names, and the code. */
const RUN_MOVE_TABLE = {
  from: 'fact',
  to: 'fact',
  at: 'fact',
  by: { nested: ATTRIBUTED_TABLE },
  door: 'fact',
  dropped: 'fact',
  renamed: 'fact',
  entries_before: 'fact',
  failures_before: 'fact',
  project_code: {
    nested: { from: { nested: RUN_PROJECT_CODE_TABLE }, to: { nested: RUN_PROJECT_CODE_TABLE } },
  },
  taken: 'fact',
} as const satisfies Row<RunMove>;

/** A stored run: params and every step's data are values; ids, step sets, times and ledgers are
 *  facts; the terminal reason is a diagnostic copy. */
export const RUN_RECORD_TABLE = {
  id: 'fact',
  workflow_id: 'fact',
  workflow_version: 'fact',
  parent_run_id: 'fact',
  idempotency_key: 'value',
  rerun_of: 'fact',
  definition: { nested: RUN_DEFINITION_TABLE },
  moves: { nested: RUN_MOVE_TABLE },
  project_code: { nested: RUN_PROJECT_CODE_TABLE },
  completed_steps: 'fact',
  in_progress_steps: 'fact',
  failed_steps: 'fact',
  skipped_steps: 'fact',
  skip_details: { map: skipDetailTable },
  claims: { map: CLAIM_TABLE },
  capability_blocks: { map: CAPABILITY_BLOCK_TABLE },
  run_phase: 'fact',
  version: 'fact',
  params: 'value',
  evidence: { nested: EVIDENCE_TABLE },
  workflow_context_snapshots: { map: CONTEXT_SNAPSHOT_TABLE },
  workflow_context_added: { map: CONTEXT_SNAPSHOT_TABLE },
  extension_identity: { nested: EXTENSION_IDENTITY_TABLE },
  agent_pid: 'fact',
  agent_started_at: 'fact',
  drive_failures: { nested: DRIVE_FAILURES_TABLE },
  created_at: 'fact',
  updated_at: 'fact',
  terminal_state: 'fact',
  terminal_reason: TERMINAL_REASON_ROW,
  sealed_by: { nested: SEALED_BY_TABLE },
  pending_gate: { nested: PENDING_GATE_TABLE },
  aborted_at: { nested: ABORTED_AT_TABLE },
  abandoned_at: 'fact',
  validation_rejections: 'fact',
  defaulted_steps: 'fact',
  settled: 'fact',
  finalizer_ledger: 'fact',
} as const satisfies Row<RunRecord>;

// ── F5: what produces each `fact` row that can hold a string (compile-forced) ──────────────────

export const PENDING_GATE_FACTS = {
  gate_id: 'id',
  step_name: 'author_literal',
  choices: 'author_literal',
  opened_at: 'time',
  owner: 'id',
  answerers: 'id',
  expires_at: 'time',
  on_expiry: 'enum',
  default_choice: 'author_literal',
} as const satisfies FactProducers<typeof PENDING_GATE_TABLE, PendingGate>;

export const GATE_INFO_FACTS = {
  gate_id: 'id',
  step_name: 'author_literal',
  choices: 'author_literal',
  response_spec: 'author_literal',
  expires_at: 'time',
  first_reminder_due_at: 'time',
} as const satisfies FactProducers<typeof GATE_INFO_TABLE, GateInfo>;

// `cache_requested`, `cache_requested_source`, `cache_requested_by` and `endpoint` are not here: their
// rows choose by value (`ownWordsRow`), and only a `fact` row names a producer.
export const USAGE_RECORD_FACTS = {
  request_start: 'time',
  // closed at the write by `normalizeCacheAuto` (basis ∈ CACHE_AUTO_BASES; prices ∈ its five shapes); any other value drops the field
  cache_auto: 'enum',
  provider: 'enum',
  request_id: 'id',
  cache_marked: 'enum',
} as const satisfies FactProducers<typeof USAGE_RECORD_TABLE, UsageRecord>;

/** Caching 3-M (piece A-1): each producer taken from the request's own registry by key. */
export const REFERENCE_FACTS = {
  from: 'enum',
  request_start: USAGE_RECORD_FACTS.request_start,
  request_id: USAGE_RECORD_FACTS.request_id,
  provider: USAGE_RECORD_FACTS.provider,
  cache_auto: USAGE_RECORD_FACTS.cache_auto,
  cache_marked: USAGE_RECORD_FACTS.cache_marked,
} as const satisfies FactProducers<typeof REFERENCE_TABLE, CacheReference>;

/** Caching 3-M (piece B3a): per arm, as `SKIP_DETAIL_FACTS`: over the union nothing would be forced. */
export const CACHE_DIAGNOSTICS_FACTS = {
  rejected: { cause: 'enum' } satisfies FactProducers<
    typeof CACHE_DIAGNOSTICS_TABLE,
    Extract<CacheDiagnostics, { asked: false }>
  >,
  named: { result: 'enum' } satisfies FactProducers<
    typeof CACHE_DIAGNOSTICS_TABLE,
    Extract<CacheDiagnostics, { reference_id: string }>
  >,
} as const;

export const CACHE_CONTROLS_REJECTED_FACTS = {
  dropped: 'enum',
  proven: 'enum',
  fields: 'enum',
} as const satisfies FactProducers<typeof CACHE_CONTROLS_REJECTED_TABLE, CacheControlsRejected>;

export const STEP_CACHE_FACTS = {
  state: 'enum',
  basis: 'enum',
} as const satisfies FactProducers<typeof STEP_CACHE_TABLE, StepCacheDetail>;

export const DROPPED_MID_ATTEMPT_FACTS = {
  reason: 'enum',
} as const satisfies FactProducers<typeof DROPPED_MID_ATTEMPT_TABLE, DroppedMidAttempt>;

export const TOOL_ARGS_FACTS = {
  tools: 'author_literal',
} as const satisfies FactProducers<typeof TOOL_ARGS_TABLE, ToolArgs>;

export const STRUCTURED_OUTPUT_FACTS = {
  caveats: 'enum',
  downgrade_reason: 'enum',
  provider: 'enum',
  submission_channel: 'enum',
} as const satisfies FactProducers<typeof STRUCTURED_OUTPUT_TABLE, StructuredOutputMeta>;

export const PRECONDITION_TRACE_FACTS = {
  expression: 'author_literal',
} as const satisfies FactProducers<
  typeof PRECONDITION_TRACE_TABLE,
  Element<StepDiagnostics['precondition_trace']>
>;

export const GUARD_CONDITION_FACTS = {
  condition: 'author_literal',
} as const satisfies FactProducers<
  typeof GUARD_CONDITION_TABLE,
  Element<NonNullable<StepDiagnostics['guard_conditions']>>
>;

export const STEP_DIAGNOSTICS_FACTS = {
  failure_kind: 'enum',
} as const satisfies FactProducers<typeof STEP_DIAGNOSTICS_TABLE, StepDiagnostics>;

export const ATTRIBUTED_FACTS = {
  by: 'id',
  by_source: 'enum',
  channel: 'enum',
} as const satisfies FactProducers<typeof ATTRIBUTED_TABLE, Attributed>;

export const EVIDENCE_FACTS = {
  step_id: 'author_literal',
  started_at: 'time',
  completed_at: 'time',
  status: 'enum',
  kind: 'enum',
  responded_by: 'id',
  output_source: 'enum',
  supplied_by: 'enum',
  claim_proof: 'enum',
  admitted_by: 'enum',
  resolution: 'enum',
  agent_profile: 'author_literal',
  agent_profile_hash: 'hash',
  trace_summary: 'enum',
  exhausted_by: 'enum',
  error_code: 'enum',
  error_category: 'enum',
  agent_action: 'enum',
  stop_reason: 'enum',
  answer: 'id',
  principal: 'id',
  definition_hash: 'hash',
} as const satisfies FactProducers<typeof EVIDENCE_TABLE, EvidenceSnapshot>;

/** Gap 3, unit 1a: per arm, as `CACHE_DIAGNOSTICS_FACTS`: over the union nothing would be forced. */
export const REMEMBERED_FACTS = {
  remembered: {
    as: 'author_literal',
    choice: 'author_literal',
    expires_at: 'time',
  } satisfies FactProducers<typeof REMEMBERED_TABLE, RememberedItem>,
  not_remembered: {
    as: 'author_literal',
    not_remembered: 'enum',
    key_name: 'author_literal',
  } satisfies FactProducers<typeof REMEMBERED_TABLE, NotRemembered>,
} as const;

/** #828 unit 2c: per form, as `SKIP_DETAIL_FACTS`: over the union nothing would be forced. */
export const CODE_SOURCE_FACTS = {
  chosen: {
    kind: 'enum',
    name: 'id',
    service: 'id',
    realm_version: 'id',
  } satisfies FactProducers<typeof CODE_SOURCE_TABLES.chosen, ChosenCode>,
  not_registered: {
    absent: 'enum',
    kind: 'enum',
    name: 'id',
    service: 'id',
  } satisfies FactProducers<typeof CODE_SOURCE_TABLES.not_registered, NotRegisteredCode>,
  not_looked_up: {
    absent: 'enum',
    kind: 'enum',
    name: 'id',
    service: 'id',
  } satisfies FactProducers<typeof CODE_SOURCE_TABLES.not_looked_up, NotLookedUpCode>,
} as const;

/** #828 unit 2c: per form of `code_source.from`. `declared` is the path the identity's
 *  `modules[].declared` also holds, so it is produced the same way. */
export const CODE_FROM_FACTS = {
  built_in: { source: 'enum' } satisfies FactProducers<
    typeof CODE_FROM_TABLES.built_in,
    Extract<CodeSource, { source: 'built_in' }>
  >,
  catalog: { source: 'enum', use: 'id' } satisfies FactProducers<
    typeof CODE_FROM_TABLES.catalog,
    Extract<CodeSource, { source: 'catalog' }>
  >,
  project: {
    source: 'enum',
    declared: 'path_fact',
    via: 'enum',
    entry_hash: 'hash',
    folder_tree_hash: 'hash',
  } satisfies FactProducers<typeof CODE_FROM_TABLES.project, ProjectHashes>,
  project_unavailable: {
    source: 'enum',
    declared: 'path_fact',
    via: 'enum',
    absent: 'enum',
  } satisfies FactProducers<typeof CODE_FROM_TABLES.project_unavailable, ProjectUnavailable>,
  host_registered: { source: 'enum', code_text_sha256: 'hash' } satisfies FactProducers<
    typeof CODE_FROM_TABLES.host_registered,
    HostFingerprint
  >,
  host_registered_unavailable: { source: 'enum', absent: 'enum' } satisfies FactProducers<
    typeof CODE_FROM_TABLES.host_registered_unavailable,
    HostUnavailable
  >,
} as const;

export const WHEN_FALSE_LEAF_FACTS = {
  leaf: 'author_literal',
} as const satisfies FactProducers<typeof WHEN_FALSE_LEAF_TABLE, Element<WhenFalse['leaves']>>;

export const SKIP_DETAIL_FACTS = {
  when_false: { kind: 'enum', expression: 'author_literal' } satisfies FactProducers<
    typeof SKIP_DETAIL_TABLES.when_false,
    WhenFalse
  >,
  trigger_rule_unsatisfiable: {
    kind: 'enum',
    rule: 'enum',
    blocking_deps: 'author_literal',
  } satisfies FactProducers<
    typeof SKIP_DETAIL_TABLES.trigger_rule_unsatisfiable,
    Extract<SkipDetail, { kind: 'trigger_rule_unsatisfiable' }>
  >,
  handler_abort: { kind: 'enum' } satisfies FactProducers<
    typeof SKIP_DETAIL_TABLES.handler_abort,
    Extract<SkipDetail, { kind: 'handler_abort' }>
  >,
  guard_abort: { kind: 'enum' } satisfies FactProducers<
    typeof SKIP_DETAIL_TABLES.guard_abort,
    Extract<SkipDetail, { kind: 'guard_abort' }>
  >,
  gate_cancelled_by_abort: { kind: 'enum', gate_id: 'id' } satisfies FactProducers<
    typeof SKIP_DETAIL_TABLES.gate_cancelled_by_abort,
    Extract<SkipDetail, { kind: 'gate_cancelled_by_abort' }>
  >,
  gate_expired: { kind: 'enum', gate_id: 'id' } satisfies FactProducers<
    typeof SKIP_DETAIL_TABLES.gate_expired,
    Extract<SkipDetail, { kind: 'gate_expired' }>
  >,
} as const;

export const CLAIM_FACTS = {
  deadline: 'time',
  // Q1 (#592) unit f2: a word from claimDeadlineOf's closed list.
  deadline_absent: 'enum',
  token: 'id',
  since: 'time',
} as const satisfies FactProducers<typeof CLAIM_TABLE, ClaimRecord>;

/** #729, the claim window (CW-1): the lease's id is the store's own (`hold()` mints it). */
export const CLAIM_LEASE_FACTS = {
  id: 'id',
} as const satisfies FactProducers<typeof CLAIM_LEASE_TABLE, NonNullable<ClaimRecord['lease']>>;

export const CLAIM_MODEL_WAIT_FACTS = {
  since: 'time',
  until: 'time',
  error_class: 'enum',
} as const satisfies FactProducers<typeof CLAIM_MODEL_WAIT_TABLE, ClaimModelWait>;

export const CAPABILITY_BLOCK_FACTS = {
  requirement: 'author_literal',
  code: 'enum',
  at: 'time',
} as const satisfies FactProducers<typeof CAPABILITY_BLOCK_TABLE, CapabilityBlock>;

export const DRIVE_FAILURE_FACTS = {
  at: 'time',
  step: 'author_literal',
  provider: 'enum',
  error_class: 'enum',
  // #715 (b) (02 §D.2): the open question's id when the entry was appended.
  gate_id: 'id',
} as const satisfies FactProducers<typeof DRIVE_FAILURE_TABLE, DriveFailureRecord>;

/** Gap 2, unit (i-a): a try's words, each closed at the write by `closeModelAttempts`; watcher W1b:
 *  its send time, Realm's clock reading in `request_start`'s shape. */
export const MODEL_ATTEMPT_FACTS = {
  sent_at: 'time',
  kind: 'enum',
  error_class: 'enum',
  exhausted_by: 'enum',
  then: 'enum',
} as const satisfies FactProducers<typeof MODEL_ATTEMPT_TABLE, ModelAttempt>;

export const DRIVE_FAILURES_FACTS = {
  first_failed_at: 'time',
} as const satisfies FactProducers<typeof DRIVE_FAILURES_TABLE, DriveFailuresField>;

export const CONTEXT_SNAPSHOT_FACTS = {
  source_path: 'path_fact',
  loaded_at: 'time',
} as const satisfies FactProducers<typeof CONTEXT_SNAPSHOT_TABLE, WorkflowContextSnapshot>;

export const SEALED_BY_FACTS = {
  arm: 'enum',
  step: 'author_literal',
  // #625 PR-2b, the actor unit: the command or tool that ended the run (the nested `by` row's
  // producers are ATTRIBUTED_FACTS).
  door: 'enum',
} as const satisfies FactProducers<typeof SEALED_BY_TABLE, SealedBy>;

export const SEALED_BY_ADJUDICATED_FACTS = {
  by: 'id',
  at: 'time',
  previous_arm: 'enum',
} as const satisfies FactProducers<
  typeof SEALED_BY_TABLE.adjudicated.nested,
  NonNullable<SealedBy['adjudicated']>
>;

export const ABORTED_AT_FACTS = {
  step_id: 'author_literal',
} as const satisfies FactProducers<typeof ABORTED_AT_TABLE, NonNullable<RunRecord['aborted_at']>>;

export const EXTENSION_IDENTITY_FACTS = {
  captured_at: 'time',
  modules: 'path_fact',
  tree: 'hash',
  signals: 'hash',
  coverage: 'enum',
  manifest: 'path_fact',
  secret_names: 'author_literal',
  origin: 'enum',
  project_code: 'hash',
  // #828 PR B: the lockfile's paths and their hash, as `manifest`'s.
  lockfile: 'path_fact',
} as const satisfies FactProducers<typeof EXTENSION_IDENTITY_TABLE, ExtensionIdentityEntry>;

export const RUN_DEFINITION_FACTS = {
  hash: 'hash',
  origin: 'enum',
  at: 'time',
} as const satisfies FactProducers<
  typeof RUN_DEFINITION_TABLE,
  NonNullable<RunRecord['definition']>
>;

export const RUN_MOVE_FACTS = {
  from: 'hash',
  to: 'hash',
  at: 'time',
  door: 'enum',
  dropped: 'author_literal',
  renamed: 'author_literal',
  taken: 'author_literal',
} as const satisfies FactProducers<typeof RUN_MOVE_TABLE, RunMove>;

export const RUN_PROJECT_CODE_FACTS = {
  hash: 'hash',
  why: 'enum',
} as const satisfies FactProducers<typeof RUN_PROJECT_CODE_TABLE, RunProjectCode>;

export const RUN_RECORD_FACTS = {
  id: 'id',
  workflow_id: 'author_literal',
  parent_run_id: 'id',
  rerun_of: 'id',
  completed_steps: 'author_literal',
  in_progress_steps: 'author_literal',
  failed_steps: 'author_literal',
  skipped_steps: 'author_literal',
  run_phase: 'enum',
  agent_started_at: 'time',
  created_at: 'time',
  updated_at: 'time',
  abandoned_at: 'time',
  defaulted_steps: 'author_literal',
  settled: 'enum',
  finalizer_ledger: 'enum',
} as const satisfies FactProducers<typeof RUN_RECORD_TABLE, RunRecord>;

// ── The door functions ────────────────────────────────────────────────────────────────────────

declare const shownGate: unique symbol;
/** A gate as an audience is shown it: the question at the declared tier, the preview disclosed
 *  (shaped on `broadcast`), the choices as they are. Only {@link discloseGate} mints one, so a
 *  composer that takes it (QuestionView, Slack's post) cannot be handed a raw gate. */
export type ShownGate<G extends PendingGate | GateInfo = PendingGate> = G & {
  readonly [shownGate]: true;
};

/** A gate for `audience` (D1 §3.3). #729 PR-4 (F10): `onTally` receives the walk's tally, so a
 *  host that counts what it hides (realm agent's `Disclosure:` line) walks the gate once. */
export function discloseGate<G extends PendingGate | GateInfo>(
  gate: G,
  set: DisclosureSet,
  audience: DisclosureAudience,
  options: WalkOptions & { onTally?: (tally: DisclosureTally) => void } = {},
): ShownGate<G> {
  const table: ClassTable = 'opened_at' in gate ? PENDING_GATE_TABLE : GATE_INFO_TABLE;
  const { onTally, ...walk } = options;
  const walked = discloseByTable(gate, table, set, audience, walk);
  onTally?.(walked.tally);
  const shown = walked.value as ShownGate<G>;
  rememberDisclosed(shown.preview, gate.preview);
  return shown;
}

/** A stored run for `audience` (inspect, export), with its receipt. The record is not changed. */
export function discloseRecord(
  record: RunRecord,
  set: DisclosureSet,
  audience: DisclosureAudience,
  options: WalkOptions = {},
): { record: RunRecord; receipt: DisclosureReceipt } {
  const walked = discloseByTable(record, RUN_RECORD_TABLE, set, audience, options);
  return { record: walked.value as RunRecord, receipt: disclosureReceipt(set, walked.tally) };
}

/**
 * A reply for `audience`, walked by the door's table, with the receipt as its top-level
 * `disclosure` field. The door passes its own table (the MCP envelope's, a tool result's).
 */
export function discloseReply(
  reply: object,
  set: DisclosureSet,
  audience: DisclosureAudience,
  table: ClassTable,
  options: WalkOptions = {},
): Record<string, unknown> & { disclosure: DisclosureReceipt } {
  // #729 PR-3 correction 3 (H-11'): the door has no flag to accept partial disclosure, so the set's
  // cause alone decides — a failed or changed manifest withholds, and (watcher W2) so does a set made
  // for a caller that only watches runs; none declared never does.
  const withhold = withheldCauseOf(set);
  const walked = discloseByTable(reply, table, set, audience, {
    ...options,
    ...(withhold !== undefined ? { withhold } : {}),
  });
  return {
    ...(walked.value as Record<string, unknown>),
    disclosure: disclosureReceipt(set, walked.tally),
  };
}
