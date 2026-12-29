// run-store-fidelity-contract.ts — framework-agnostic Test Compatibility Kit (TCK) for RunStore
// field-fidelity honesty + claimStep single-owner conformance (issue #188, PR-2).
//
// Pure case descriptors, NOT describe/it/expect — mirrors per-run-artifact-store-contract.ts's
// own precedent (issue #183) and its rationale: importing vitest here would make it a runtime
// dependency of this published package (this module ships in @sensigo/realm-testing's dist).
// Each calling test file supplies an adapter and wires the returned descriptors into ITS OWN test
// framework.
//
// This is "the forcing part" (issue #188): FIDELITY_HONESTY does not just check that a store
// SAYS it persists a field — it writes a real sample value through create/update and reads it
// back, so a store that DECLARES `persistedRunRecordFields` dishonestly (claims a field, drops it
// on write) fails conformance here, before it ever ships. A store that declares NOTHING gets one
// case of this law: the identity entry a run is created with (`extension_identity`) must not come
// back, since the store does not list that field (J-5) — see `runStoreFidelityContract`'s own doc.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { crossCopyNote } from './cross-copy-note.js';
import { storeReleaseLineLaw } from './store-release-line-law.js';
import {
  WorkflowError,
  workflowVersionOf,
  SCAN_MAX_PAGE_SIZE,
  memoryRowsOf,
  memoryKeyHashOf,
  type MemoryKeyRequest,
  type MemoryReserveAnswer,
  readAttributed,
  type Attributed,
  type ClaimModelWait,
  type ClaimRecord,
  type EvidenceSnapshot,
  type CreateResult,
  type DriveFailureModelText,
  type DriveFailureRecord,
  type ListedRecord,
  type ListedSnapshot,
  type MemoryRow,
  type ModelAttempt,
  type ModelChoice,
  type PurgedItem,
  type RunStore,
  type RunRecord,
  type LoadBearingRunRecordField,
  type ModelText,
  type CacheDiagnostics,
  type CacheReference,
  type ScanFilter,
  type ScanOptions,
  type SettlementDelta,
  type UsageRecord,
  type WorkflowDefinition,
  evidenceToday,
} from '@sensigo/realm';

/**
 * The laws every `RunStore` implementation should be run against — EXPORTED as a const so a wiring
 * file can derive the list it runs from it (issue #625): a law added here then runs everywhere the
 * contract is wired, or is named, with a reason, in that file's `NOT_RUN` list. The members, in
 * order: `FIDELITY_HONESTY` and `CLAIM_SINGLE_OWNER` (issue #188), `SEALED_BY_ROUNDTRIP` (issue
 * #367 — the seal arm survives a proper terminal write byte-for-byte), `CLAIM_NAMES_HOLDER` (issue
 * #625 — a claim reads back with the program that took the step and when),
 * `EVIDENCE_KEEPS_DRIVER_AND_PROOF` (issue #625 — the program that did a step's work and the proof
 * on an answer's entry survive a round trip), `STORE_RELEASE_LINE_TRUE` (issue #620 PR-C — the
 * store's declared release line is its errors' line) and `USAGE_RECORD_ROUNDTRIP` (issue #600 PR 2 —
 * a request record's facts, the model and what realm asked to cache among them, survive a round trip
 * in a step's evidence and in a failed drive's usage) and `SUPPLIER_ROUND_TRIPS` (issue #729 PR-0,
 * T-17 (iv), §5 E1 (iv) — the supplier's role an evidence entry records survives a round trip, and
 * an entry written without one reads back without one, never a role the store made up) and
 * `EVIDENCE_KEEPS_ANSWER_FACTS` (issue #627 W, §5.8 — how an answer arrived: the route its door
 * declared with what showed the question, the program that recorded it, whether the door asked the
 * user's app to ask the person, and the transport's principal, each read back exactly, typed
 * absences included) and `EVIDENCE_WRITE_ORDER` (#872 (b1) — a run's evidence reads back in the
 * order it was written: `get_run_state` pages a run's steps in that order, by a step's place in it)
 * and `DRIVE_FAILURE_KEEPS_ITS_FENCE` (#715 (b), 02 §D.2 — a failed drive's entry reads back with the
 * evidence count and the open question's id it was appended at, and one written without them reads
 * back without them: the `drive_failing` finding tells a legacy entry by their absence) and
 * `CREATE_REPORTS_CREATED` (#616 PR-1a unit 16a — a create says whether it made a new run:
 * `created: true` for an unkeyed create, a keyed create on a fresh key and a keyed `rerun` over a
 * finished run, which makes a new run, with a different id, whose `rerun_of` names the run it
 * replaces, in the create's result and as `get` returns it; `created: false`, with the live run's
 * id, for a keyed create that reuses that run; and a create resolves `{ record, at, created }`).
 * #616 PR-2c c4-i adds six: `SCAN_PAGES_EVERY_RECORD_ONCE` and `SCAN_FILTERS_HOLD` (a scan's pages
 * and filters), `KEY_RESOLVES_THREE_WAYS` (who holds a key: held, purged or unseen),
 * `PURGED_RUNS_SCAN_AS_TOMBSTONES` and `HORIZON_BELOW_TOMBSTONES` (a deleted run's tombstone and the
 * horizon below it), and `PURGE_CAPABILITY_WIRED` (the store's `purgesRuns` agrees with the adapter's
 * `purge`); the three purge laws' cases are skipped for a store that never deletes a run. Gap 1, unit
 * A0, adds `LISTING_LEAVES_MODEL_TEXT`: a store's `scanListed` gives each run without its model
 * calls' texts, every other value as `get` reads it, and refuses the listed record written back; its
 * cases are skipped for a store with no `scanListed`, which Realm lists through `scan`. Gap 1, unit
 * A1, adds `EVIDENCE_KEEPS_MODEL_TEXT`: an evidence entry's `model_text` (each model call's text)
 * reads back exactly as written, its marker too, and an entry written without it reads back without.
 * Gap 1, unit A2a, adds `DRIVE_FAILURE_KEEPS_MODEL_TEXT`: a drive-failure entry's `model_text` reads
 * back exactly as written, its marker too, and one written without it reads back without; a listing
 * leaves the texts out at every ring position, and lists a run with no drive failures, or an empty
 * ring, as `get` reads it (its listing cases are skipped for a store with no `scanListed`). It also
 * extends `LISTING_LEAVES_MODEL_TEXT`'s write-back cases to a drive failure's text. Q1 (#592) unit a
 * adds `EVIDENCE_KEEPS_FAILURE_WORDS`: an evidence entry's `error_code`, `error_category`,
 * `agent_action` and `stop_reason` read back unchanged, and an entry written without them reads back
 * without them, never with a word the store made up. Gap 2, unit (i-a), adds
 * `RECORD_KEEPS_MODEL_ATTEMPTS`: an evidence entry and a drive-failure entry written with
 * `model_attempts` (a step's failed model tries) and `model_choice` (the model it was sent to, and why
 * that one, since the per-step models) read back with both unchanged, from `get` and from a
 * listing, and an `update` that keeps it unchanged is accepted; entries written without it read back
 * without it (its listing case is skipped for a store with no `scanListed`). Gap 2, unit (ii-a), adds
 * `EVIDENCE_KEEPS_FAILURE_KIND`: an evidence entry written with `diagnostics.failure_kind` (why a
 * step's model request failed, on the entry that failed the step or, under `on_model_failure:
 * default`, completed it with its default answer) reads back with it unchanged, from `get` and from a
 * listing, and an `update` that keeps it unchanged is accepted; an entry written without it reads
 * back without it (its listing case is skipped for a store with no `scanListed`). Q1 (#592), unit
 * f2, adds `CLAIM_KEEPS_DEADLINE_CAUSE`: a claim on a step Realm cannot time-box carries
 * `deadline: null` and why, `deadline_absent` (`step_not_auto` on an agent step, `finalizer_bearing`
 * on an `auto` step of a workflow with finalizer steps), written in the claim's own write, and a
 * claim with a string deadline carries no cause; each reads back from `get`. The law makes its own
 * three workflows, and is skipped for a store that keeps no claims.
 * `CLAIM_KEEPS_MODEL_WAIT`: an `update` that writes `model_wait` on a claim (what a step's program waits
 * for while its model doesn't answer) reads back with it unchanged, beside the claim's other fields, and
 * one that leaves it out reads back without it. Skipped for a store that keeps no claims.
 * #625 PR-2b, named keys, adds `CLAIM_HOLDER_KEEPS_KEY_SOURCE`: a claim taken for a caller that
 * presented one of `realm serve`'s named keys reads back, through core's reader, with
 * `by_source: 'key'`. Gap 3, unit 1a, adds `EVIDENCE_KEEPS_REMEMBERED`: an evidence entry written
 * with `remembered` (what a step remembered for later runs, or why it remembered nothing) reads back
 * with it, equal, and one written without it reads back without it.
 * #828 unit 2c adds `EVIDENCE_KEEPS_CODE_SOURCE`: evidence entries written with
 * `code_source` (which code an attempt chose, or why none), one of each form, read back with it
 * field for field, from `get` and from a listing, and an `update` that keeps them unchanged is
 * accepted; an entry written without it reads back without it (its listing case is skipped for a
 * store with no `scanListed`).
 * `RECORD_KEEPS_WORKFLOW_VERSION`: a run created with its definition names that text (`definition`)
 * after the create, a claim, a settle and an update, and the entry the settle wrote keeps its
 * `definition_hash`; a claim and a settle that bring another version are refused with
 * `STATE_WORKFLOW_VERSION_MISMATCH` and write nothing; a run created without a definition is held to
 * the version its first claim brings; and only a `move_run` settle changes the version a run is held
 * to, adding its entry to `moves`, and one judged at another version of the record writes nothing.
 * Skipped for a store that does not declare `definition`.
 * `MOVE_RENAMES_STEPS`: after a `move_run` settle with `renamed`, the run's own row names the step by
 * its new name, its history keeps the old one, and `moves` keeps the pairs with the counts of what was
 * there; a later step that takes the old name again is itself, in the row and in the history as
 * `evidenceToday` reads it. The law makes its own workflow. Skipped for a store that does not declare
 * `definition`.
 * `RECORD_KEEPS_PROJECT_CODE`: a run created with `projectCode` (the code it was started with, or why
 * Realm kept no copy, also one this version does not know) names it as `project_code`, unchanged, after
 * the create, a claim, a settle and an update. Only a `move_run` settle that brings `project_code`
 * changes it, and its entry in `moves` says from what to what. Skipped for a store that does not
 * declare `project_code`.
 * `RECORD_KEEPS_WORKFLOW_CONTEXT`: a run created with `workflowContext` names those texts as
 * `workflow_context_snapshots`; a create with `refuseNew` throws it and writes no run, and one whose
 * idempotency key finds a run returns that run instead, unchanged. Skipped for a store that does not
 * declare `workflow_context_added`.
 * Gap 3, unit 2c, adds three laws for a store that keeps memory (`RunStore.memory`):
 * `MEMORY_ROW_PER_STAMP`, `MEMORY_OUTLIVES_PURGE` and `MEMORY_IMPORT_SKIPS_EXPIRED`. Their cases are
 * skipped for a store with no `memory`.
 * Gap 3, unit 3, adds `MEMORY_READ_BY_KEY`: `rowsForKey` returns the rows of one workflow, memory and
 * key hash that are inside the window and not past their time, from every run but the one left out,
 * newest first and at most as many as asked. Skipped for a store with no `memory`.
 * Gap 3, unit 3b, adds `MEMORY_PRIVATE_TO_WORKFLOW`: a `rowsForKey` asked by a workflow that does not
 * own the memory is refused, naming both, never answered. Skipped for a store with no `memory`.
 * Gap 3, the reservation, adds `MEMORY_RESERVED_BY_ONE_RUN`: of the runs that ask `reserve` for the
 * same key, one holds it until it saves, its send is skipped, or its time ends. Its cases make their
 * own workflow and settle its steps through the store. Skipped for a store with no `memory`, or one
 * whose `memory` has no `reserve`.
 */
export const RUN_STORE_FIDELITY_LAWS = [
  'FIDELITY_HONESTY',
  'CLAIM_SINGLE_OWNER',
  'SEALED_BY_ROUNDTRIP',
  'CLAIM_NAMES_HOLDER',
  'EVIDENCE_KEEPS_DRIVER_AND_PROOF',
  'STORE_RELEASE_LINE_TRUE',
  'USAGE_RECORD_ROUNDTRIP',
  'SUPPLIER_ROUND_TRIPS',
  'EVIDENCE_KEEPS_ANSWER_FACTS',
  'EVIDENCE_WRITE_ORDER',
  'DRIVE_FAILURE_KEEPS_ITS_FENCE',
  'CREATE_REPORTS_CREATED',
  'SCAN_PAGES_EVERY_RECORD_ONCE',
  'SCAN_FILTERS_HOLD',
  'KEY_RESOLVES_THREE_WAYS',
  'PURGED_RUNS_SCAN_AS_TOMBSTONES',
  'HORIZON_BELOW_TOMBSTONES',
  'PURGE_CAPABILITY_WIRED',
  'LISTING_LEAVES_MODEL_TEXT',
  'EVIDENCE_KEEPS_MODEL_TEXT',
  'DRIVE_FAILURE_KEEPS_MODEL_TEXT',
  'EVIDENCE_KEEPS_FAILURE_WORDS',
  'RECORD_KEEPS_MODEL_ATTEMPTS',
  'EVIDENCE_KEEPS_FAILURE_KIND',
  'CLAIM_KEEPS_DEADLINE_CAUSE',
  'CLAIM_KEEPS_MODEL_WAIT',
  'CLAIM_HOLDER_KEEPS_KEY_SOURCE',
  'EVIDENCE_KEEPS_REMEMBERED',
  'EVIDENCE_KEEPS_CODE_SOURCE',
  'RECORD_KEEPS_WORKFLOW_VERSION',
  'MOVE_RENAMES_STEPS',
  'RECORD_KEEPS_PROJECT_CODE',
  'RECORD_KEEPS_WORKFLOW_CONTEXT',
  'MEMORY_ROW_PER_STAMP',
  'MEMORY_OUTLIVES_PURGE',
  'MEMORY_IMPORT_SKIPS_EXPIRED',
  'MEMORY_READ_BY_KEY',
  'MEMORY_PRIVATE_TO_WORKFLOW',
  'MEMORY_RESERVED_BY_ONE_RUN',
] as const;

export type RunStoreFidelityLaw = (typeof RUN_STORE_FIDELITY_LAWS)[number];

/**
 * A single, framework-agnostic contract case. `run()` throws (rejects) on failure — any test
 * framework's `await run()` (rejecting fails the test) or `expect(run()).resolves...` /
 * `expect(run()).rejects...` maps directly onto this.
 */
export interface RunStoreFidelityContractCase {
  law: RunStoreFidelityLaw;
  name: string;
  run: () => Promise<void>;
  /** Set on a case this store cannot run (issue #616 PR-1b B5): its `name` says why, and its `run`
   *  does nothing. Register it with your test runner's own skip. */
  skipped?: true;
}

/** Adapter a calling test file supplies to parameterize the contract against one concrete store. */
export interface RunStoreFidelityContractAdapter {
  /** The store under test. */
  store: RunStore;
  /**
   * Deletes one ENDED run by id and leaves its tombstone (#616 PR-2c c4-i): supply it for a store
   * with `purgesRuns: true`, whose purge laws then run; leave it out for a store that never deletes
   * a run, whose purge laws' cases are then skipped. The contract ends the run before it calls it.
   */
  purge?: (runId: string) => Promise<void>;
  /**
   * Writes one whole run as the store's import does, given the importer's reading `now` (gap 3, unit
   * 2c), for `MEMORY_IMPORT_SKIPS_EXPIRED`. Leave it out for a store that does not import runs: that
   * law's cases are then registered as skipped.
   */
  save?: (record: RunRecord, now?: Date) => Promise<unknown>;
  /**
   * A workflow definition carrying exactly one step, named `stepName`, that is immediately
   * eligible on a freshly-created run (no unmet `depends_on`) — used by CLAIM_SINGLE_OWNER to
   * race two concurrent `claimStep` calls against a fresh run of this definition.
   */
  definition: WorkflowDefinition;
  stepName: string;
}

/**
 * Caching 3-M (piece A-1) — the copied predecessor `USAGE_RECORD_ROUNDTRIP` writes on its request:
 * every field of `CacheReference` (`satisfies Required<…>`, so a field left off fails the compile),
 * each a value no store default could produce, `prefix_parts` with its four parts and `cache_auto` in
 * its shape with the most keys (as on the request), so a store that drops a key inside it fails the
 * law.
 */
const TCK_REFERENCE = {
  from: 'run',
  request_start: '2025-12-31T23:59:58.000Z',
  request_id: '3a1a0000-0000-4000-8000-0000000003a1',
  provider: 'tck-reference-provider',
  model: 'tck-reference-model-2025-12-31',
  effort: 'medium',
  endpoint: 'custom',
  cache_requested: 'provider_rules',
  cache_read_input_tokens: 1234,
  cache_creation_input_tokens: 567,
  cache_write_tokens: 89,
  cache_creation: { ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 67 },
  cache_lifetime_s: 300,
  cache_ttl_sent: true,
  cache_auto: {
    basis: 'step_gaps',
    gaps_s: [62, 3598],
    prices: { from: 'economics', excluded: ['long'], missing: ['cache_write_1h'] },
  },
  prefix_chars: 1234,
  prefix_parts: {
    tools: '5555555555555555555555555555555555555555555555555555555555555555',
    system: '6666666666666666666666666666666666666666666666666666666666666666',
    prompt: '7777777777777777777777777777777777777777777777777777777777777777',
    format: '8888888888888888888888888888888888888888888888888888888888888888',
  },
  cache_marked: ['system', 'prompt', 'key'],
  request_strict_sent: true,
  agent_profile_changed: true,
} satisfies Required<CacheReference>;

/**
 * Issue #600 PR 2 — the request facts `USAGE_RECORD_ROUNDTRIP` writes, every one with a value no store
 * default could produce (`true` for the booleans, words other than `off` and `default`). The law
 * checks each field on this list; a field left off it is a field no store is held to. Issue #715 (R)
 * adds the request's identity, `request_id`: a fixed UUID no store default could produce. Caching
 * 3-B adds the split's seven facts: digests, a count, closed words and booleans, the objects in the
 * shape with the most keys. Caching 3-M (piece A-1) adds `reference`, the copy of a request's
 * predecessor: `TCK_REFERENCE`, every one of its fields. Piece A-1b adds `request_in_call`, the
 * request's place in its provider call: a place other than 0, which no store default could produce.
 * Piece B1 adds `response_id`, the id of the provider's answer: Anthropic's documented example id.
 * Piece B3a adds `cache_diagnostics`, in its state with a reason object.
 */
const TCK_REQUEST_FACTS: Required<
  Pick<
    UsageRecord,
    | 'model'
    | 'effort'
    | 'cache_requested'
    | 'cache_lifetime_s'
    | 'cache_ttl_sent'
    | 'cache_requested_source'
    | 'cache_requested_by'
    | 'cache_auto'
    | 'provider'
    | 'endpoint'
    | 'cache_split_offered'
    | 'request_id'
    | 'prefix_sha256'
    | 'prefix_chars'
    | 'prefix_parts'
    | 'cache_marked'
    | 'request_strict_sent'
    | 'cache_controls_rejected'
    | 'cache_key_sent'
    | 'reference'
    | 'request_in_call'
    | 'response_id'
    | 'cache_diagnostics'
  >
> = {
  model: 'tck-model-2026-01-01',
  effort: 'high',
  cache_requested: 'lifetime',
  cache_lifetime_s: 3600,
  cache_ttl_sent: true,
  cache_requested_source: 'stated',
  cache_requested_by: 'tck-runner',
  // issue #600 (the lifetime unit): an object no store default produces; issue #898: its `prices`
  // in the shape with the most keys, so a store that drops a nested key fails (the law compares by
  // deep equality, so a store that keeps the keys in another order passes)
  cache_auto: {
    basis: 'step_gaps',
    gaps_s: [61, 3599],
    prices: { from: 'economics', excluded: ['long'], missing: ['cache_write_1h'] },
  },
  provider: 'tck-provider',
  endpoint: 'custom',
  cache_split_offered: true,
  request_id: '715a0000-0000-4000-8000-00000000715a',
  // caching 3-B (A6): the split's facts
  prefix_sha256: '3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b',
  prefix_chars: 4321,
  prefix_parts: {
    tools: '1111111111111111111111111111111111111111111111111111111111111111',
    system: '2222222222222222222222222222222222222222222222222222222222222222',
    prompt: '3333333333333333333333333333333333333333333333333333333333333333',
    format: '4444444444444444444444444444444444444444444444444444444444444444',
  },
  cache_marked: ['system', 'prompt'],
  request_strict_sent: true,
  cache_controls_rejected: {
    status: 400,
    dropped: ['cache_fields'],
    proven: 'none',
    fields: ['cache_control', 'prompt_cache_key'],
  },
  cache_key_sent: true,
  reference: TCK_REFERENCE,
  // caching 3-M (piece A-1b): the request's place in its call
  request_in_call: 7,
  // caching 3-M (piece B1): the answer's id, Anthropic's documented example (anth-pc@2026-10-09.md:1107)
  response_id: 'msg_01XFDUDYJgAACzvnptvVoYEL',
  // caching 3-M (piece B3a): the shape with the most keys, a reason with its count
  cache_diagnostics: {
    asked: true,
    reference_id: 'msg_01XFDUDYJgAACzvnptvVoYEL',
    result: { type: 'messages_changed', cache_missed_input_tokens: 1200 },
  },
};

/**
 * Caching 3-M (piece B3a): the other two states of `cache_diagnostics`, written as the second and third
 * request beside `TCK_REQUEST_FACTS`'s reason object. The commonest state, a call's first request,
 * holds a `null`, and the refusal's holds a `cause`: a store that drops a null key or a key inside the
 * value fails on them, which the first request's state, with every key set, cannot show.
 */
const TCK_DIAGNOSTICS_STATES: readonly CacheDiagnostics[] = [
  { asked: true, reference_id: null },
  { asked: false, cause: 'rejected' },
];

/** The program the holder laws name — a synthetic label, never a real host or user. */
const TCK_CLAIMANT: Attributed = { by: 'tck-program', by_source: 'stated', channel: 'tck' };
/** #625 PR-2b, named keys: a claim taken for a caller of `realm serve` that presented a named key. */
const KEY_CLAIMANT: Attributed = { by: 'ana-laptop', by_source: 'key', channel: 'mcp-http' };

/**
 * `CLAIM_NAMES_HOLDER`'s one assertion: the step's claim carries a `since` inside the bracket
 * [before, after] taken around the claiming call (`since` is the STORE's own act, at the write that
 * creates the claim), and carries the claimant as `holder` — or, when none was passed, no `holder`
 * key at all.
 */
function assertClaimNames(
  record: RunRecord,
  stepName: string,
  claimant: Attributed | undefined,
  before: number,
  after: number,
  where: string,
): void {
  const claim = record.claims?.[stepName];
  if (claim === undefined) {
    throw new Error(
      `CLAIM_NAMES_HOLDER (${where}): the store wrote no claim for step '${stepName}'`,
    );
  }
  if (typeof claim.since !== 'string') {
    throw new Error(
      `CLAIM_NAMES_HOLDER (${where}): the claim carries no 'since' — a store stamps it on EVERY ` +
        `claim, in the write that creates it (got ${JSON.stringify(claim.since)})`,
    );
  }
  const at = Date.parse(claim.since);
  if (!(at >= before && at <= after)) {
    throw new Error(
      `CLAIM_NAMES_HOLDER (${where}): 'since' ${claim.since} is outside the bracket around the ` +
        `claiming call (${new Date(before).toISOString()} .. ${new Date(after).toISOString()}) — ` +
        "it is the store's own act, stamped at the claim write",
    );
  }
  if (claimant === undefined) {
    if ('holder' in claim) {
      throw new Error(
        `CLAIM_NAMES_HOLDER (${where}): a claim made with no claimant must carry no 'holder' ` +
          `(got ${JSON.stringify(claim.holder)})`,
      );
    }
    return;
  }
  if (JSON.stringify(claim.holder) !== JSON.stringify(claimant)) {
    throw new Error(
      `CLAIM_NAMES_HOLDER (${where}): expected holder ${JSON.stringify(claimant)}, got ` +
        `${JSON.stringify(claim.holder)} — claimStep's fourth argument must be written as ` +
        '`claims[step].holder`',
    );
  }
}

/**
 * `CREATE_REPORTS_CREATED`'s words for what a create reported: its `created` (`left out` when the
 * result carries none, as a store that never sets it reports).
 */
function reportedCreated(result: { created?: unknown }): string {
  return result.created === undefined
    ? '`created` left out'
    : `created: ${JSON.stringify(result.created)}`;
}

/** `CREATE_REPORTS_CREATED`'s words for a run's `rerun_of`, returned by `create` or read by `get`. */
function reportedLink(rerunOf: string | undefined): string {
  return rerunOf === undefined ? 'no rerun_of' : `rerun_of ${rerunOf}`;
}

/** A workflow id and idempotency key no other case, and no earlier run of this case, uses. */
function mintCreatedTag(): string {
  return `tck-created-${Math.random().toString(36).slice(2)}`;
}

/** A workflow id (and key) for one case of the scan, key and purge laws: no other case uses it. */
function mintTag(what: string): string {
  return `tck-${what}-${Math.random().toString(36).slice(2)}`;
}

/** The one shape a store's stamps take, `toISOString()`'s. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Whether `call` is refused: it throws, or the promise it returns rejects. */
async function refuses(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return false;
  } catch {
    return true;
  }
}

/** A whole scan, page by page: each page's run ids, tombstones and `next_after`, and all of them. */
async function scanAll(
  store: RunStore,
  filter: ScanFilter,
  options: ScanOptions,
  law: RunStoreFidelityLaw,
) {
  const pages: Array<{ runs: string[]; purged: PurgedItem[]; next_after?: string }> = [];
  for await (const page of store.scan(filter, options)) {
    if (pages.length === 1000) throw new Error(`${law}: the scan did not end after 1,000 pages`);
    const runs: string[] = [];
    const purged: PurgedItem[] = [];
    for (const item of page.items) {
      if (item.kind === 'purged') purged.push(item);
      else runs.push('record' in item.run ? item.run.record.id : item.run.id);
    }
    pages.push({
      runs,
      purged,
      ...(page.next_after !== undefined ? { next_after: page.next_after } : {}),
    });
  }
  return { pages, runs: pages.flatMap((p) => p.runs), purged: pages.flatMap((p) => p.purged) };
}

/** Ends `run` with the contract's own terminal write (`SEALED_BY_ROUNDTRIP`'s). */
async function endRun(store: RunStore, run: RunRecord): Promise<void> {
  await store.update({
    ...run,
    completed_steps: ['tck-step'],
    terminal_state: true,
    sealed_by: { arm: 'complete', step: 'tck-step' },
    terminal_reason: 'Workflow completed.',
  });
}

/**
 * The purge laws' wiring check (#616 PR-2c c4-i), which `PURGE_CAPABILITY_WIRED` and every purge case
 * run first: the store's `purgesRuns` is a boolean, the adapter's `purge` is a function or left out,
 * and the two agree. A disagreement throws, its message beginning `ADAPTER_WIRING:`.
 */
function checkPurgeWiring(adapter: RunStoreFidelityContractAdapter): void {
  const flag: unknown = adapter.store.purgesRuns;
  const purge: unknown = adapter.purge;
  const wiring = (why: string) => new Error(`ADAPTER_WIRING: ${why}`);
  if (typeof flag !== 'boolean') {
    throw wiring(
      `a store says whether it deletes runs with \`purgesRuns: true\` or \`false\`; this store's is ${String(flag)}`,
    );
  }
  if (purge !== undefined && typeof purge !== 'function') {
    throw wiring(
      `the adapter's \`purge\` must be a function that deletes one ended run; it is a ${typeof purge}`,
    );
  }
  if (flag && purge === undefined) {
    throw wiring(
      'the store says it deletes runs (`purgesRuns: true`), but the adapter supplies no `purge`: supply one, or set `purgesRuns: false`',
    );
  }
  if (!flag && purge !== undefined) {
    throw wiring(
      'the adapter supplies `purge`, but the store says it never deletes a run (`purgesRuns: false`): set `purgesRuns: true`, or leave `purge` out',
    );
  }
}

/**
 * A purge law's case: skipped, by name, for a store with `purgesRuns: false` and no `purge` (it
 * deletes no run, so it has no tombstone to show); otherwise `run`, after the wiring check.
 */
function purgeCase(
  adapter: RunStoreFidelityContractAdapter,
  law: RunStoreFidelityLaw,
  name: string,
  run: () => Promise<void>,
): RunStoreFidelityContractCase {
  if (adapter.store.purgesRuns === false && adapter.purge === undefined) {
    return {
      law,
      name: `SKIPPED — store does not delete runs (purgesRuns: false): ${name}`,
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    };
  }
  return {
    law,
    name,
    run: async () => {
      checkPurgeWiring(adapter);
      await run();
    },
  };
}

/**
 * `EVIDENCE_KEEPS_MODEL_TEXT`'s recorded fixture. A text cut after a 4-byte character (its `cut`
 * says so), a text holding U+0000 (a store that writes JSON to a column that refuses `\u0000` fails
 * here), and a request with `request_id: null` and `reply: null` (a failed request's shape).
 */
const TCK_RECORDED_TEXT: ModelText = {
  recorded: true,
  messages: [
    { role: 'system', text: 'The TCK system text.' },
    { role: 'user', text: 'before\u0000after', hidden: 1 },
    {
      role: 'assistant',
      text: 'cut after this: \u{1F600}',
      cut: { kept_bytes: 20, full_bytes: 70000 },
    },
  ],
  tools: [{ json: '[{"name":"tck_tool"}]' }],
  requests: [
    { request_id: 'tck-request-1', sent: [0, 1], tools: 0, reply: [2] },
    { request_id: null, sent: [0, 1, 2], reply: null },
  ],
};

/** Writes one entry carrying `modelText` (none when `undefined`) and reads it back with `get`. */
async function modelTextRoundTrip(
  adapter: RunStoreFidelityContractAdapter,
  what: string,
  modelText: ModelText | undefined,
): Promise<{ entry: EvidenceSnapshot | undefined; got: unknown; wrote: ModelText | undefined }> {
  const { record: run } = await adapter.store.create({
    workflowId: `tck-model-text-${what}-${Math.random().toString(36).slice(2)}`,
    workflowVersion: 1,
    params: {},
  });
  const entry: EvidenceSnapshot = {
    step_id: adapter.stepName,
    started_at: '2026-01-01T00:00:00.000Z',
    completed_at: '2026-01-01T00:00:01.000Z',
    duration_ms: 1,
    input_summary: {},
    output_summary: {},
    status: 'success',
    evidence_hash: `tck-model-text-${what}`,
    ...(modelText !== undefined ? { model_text: structuredClone(modelText) } : {}),
  };
  await adapter.store.update({ ...run, evidence: [entry] });
  const { record: reread } = await adapter.store.get(run.id);
  const read = reread.evidence[0];
  return { entry: read, got: read?.model_text, wrote: modelText };
}

/** A model_text in a failure message: its counts and each text's length, then the value (the TCK's own
 *  fake texts). */
function describeModelText(value: unknown): string {
  if (value === undefined) return 'no model_text';
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  const v = value as { messages?: Array<{ text?: unknown }>; requests?: unknown[] };
  if (!Array.isArray(v.messages)) return JSON.stringify(value);
  const lengths = v.messages.map((m) => (typeof m.text === 'string' ? m.text.length : 'no text'));
  return `${v.messages.length} messages (lengths ${lengths.join(', ')}), ${v.requests?.length ?? 0} requests: ${JSON.stringify(value)}`;
}

/**
 * `DRIVE_FAILURE_KEEPS_MODEL_TEXT`'s recorded fixture: as the evidence one (a text cut after a 4-byte
 * character, a text holding U+0000, a request that got no answer), with `dropped_messages`.
 */
const TCK_FAILURE_TEXT: DriveFailureModelText = {
  recorded: true,
  messages: [
    { role: 'system', text: 'The TCK failure system text.' },
    { role: 'user', text: 'failed before\u0000after', hidden: 1 },
    {
      role: 'assistant',
      text: 'cut after this: \u{1F600}',
      cut: { kept_bytes: 20, full_bytes: 70000 },
    },
  ],
  tools: [{ json: '[{"name":"tck_failure_tool"}]' }],
  requests: [
    { request_id: 'tck-failure-request-1', sent: [0, 1], tools: 0, reply: [2] },
    { request_id: null, sent: [0, 1, 2], reply: null },
  ],
  dropped_messages: 2,
};

/** A distinct text for drive failure `n`, so a comparison by position cannot pass for one by number. */
function failureText(n: number): DriveFailureModelText {
  return {
    recorded: true,
    messages: [{ role: 'user', text: `the TCK text of drive failure ${n}` }],
    tools: [],
    requests: [{ request_id: null, sent: [0], reply: null }],
  };
}

/** Drive failure `n` (the TCK's own fake values), carrying `modelText` when given. */
function tckFailure(
  adapter: RunStoreFidelityContractAdapter,
  n: number,
  modelText?: DriveFailureModelText,
): DriveFailureRecord {
  return {
    at: `2026-01-01T00:00:${String(10 + n).padStart(2, '0')}.000Z`,
    step: adapter.stepName,
    provider: 'tck-provider',
    error_class: 'other',
    message: `tck drive failure ${n}`,
    elapsed_ms: n + 1,
    ...(modelText !== undefined ? { model_text: structuredClone(modelText) } : {}),
  };
}

/** A run of a workflow of its own, with the drive-failure ring `drive_failures` written by `update`. */
async function runWithFailures(
  adapter: RunStoreFidelityContractAdapter,
  what: string,
  driveFailures: RunRecord['drive_failures'],
): Promise<{ tag: string; runId: string }> {
  const tag = `tck-failure-${what}-${Math.random().toString(36).slice(2)}`;
  const { record: run } = await adapter.store.create({
    workflowId: tag,
    workflowVersion: 1,
    params: {},
  });
  if (driveFailures !== undefined) {
    await adapter.store.update({ ...run, drive_failures: driveFailures });
  }
  return { tag, runId: run.id };
}

/** A ring of `texted.length` failures numbered 0 on, `total` that length: entry `i` has a text when `texted[i]`. */
function ringOf(
  adapter: RunStoreFidelityContractAdapter,
  texted: readonly boolean[],
): NonNullable<RunRecord['drive_failures']> {
  return {
    first_failed_at: '2026-01-01T00:00:10.000Z',
    total: texted.length,
    entries: texted.map((has, i) => tckFailure(adapter, i, has ? failureText(i) : undefined)),
  };
}

/** How many `"model_text"` keys the JSON of `value` holds. */
function textKeyCount(value: unknown): number {
  return JSON.stringify(value ?? null).split('"model_text"').length - 1;
}

/** The `model_text` of each of `record`'s drive failures, in ring order (`undefined` where none). */
function failureTexts(record: RunRecord): unknown[] {
  return (record.drive_failures?.entries ?? []).map((entry) => entry.model_text);
}

/**
 * A `DRIVE_FAILURE_KEEPS_MODEL_TEXT` listing case: skipped, by name, for a store with no `scanListed`
 * (Realm lists such a store through `scan`, and leaves the texts out itself); otherwise `run`.
 */
function failureListingCase(
  adapter: RunStoreFidelityContractAdapter,
  name: string,
  run: () => Promise<void>,
): RunStoreFidelityContractCase {
  if (typeof adapter.store.scanListed !== 'function') {
    return {
      law: 'DRIVE_FAILURE_KEEPS_MODEL_TEXT',
      name: `SKIPPED — store has no scanListed: ${name}`,
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    };
  }
  return { law: 'DRIVE_FAILURE_KEEPS_MODEL_TEXT', name, run };
}

/**
 * `RECORD_KEEPS_MODEL_ATTEMPTS`'s tries: every member, a `null` in each nullable one, each of the
 * three optional members (`sent_at` with `Z` and with an offset), and two requests (the TCK's own
 * fake values; no store reads into them).
 */
const TCK_MODEL_ATTEMPTS: ModelAttempt[] = [
  {
    request: 0,
    sent_at: '2026-12-02T10:00:00.000Z',
    kind: 'transient',
    error_class: 'api_status',
    status: 503,
    wait_ms: 500,
    retry_after_ms: null,
  },
  {
    request: 0,
    sent_at: '2026-12-02T12:00:00.500+02:00',
    kind: 'transient',
    error_class: 'api_status',
    status: 429,
    wait_ms: null,
    retry_after_ms: 30000,
    exhausted_by: 'attempts',
  },
  {
    request: 1,
    kind: null,
    error_class: null,
    status: null,
    wait_ms: 0,
    retry_after_ms: null,
    then: 'strict_ladder',
  },
];

/** The model those tries were sent to, every member, kept beside them on both entries. */
const TCK_MODEL_CHOICE: ModelChoice = {
  model: 'tck-model',
  vendor: 'openai',
  source: 'step',
  wrote: 'tck-model-asked',
  replaced: 'tck-model-asked',
  replaced_by: 'bind',
  effort: { asked: 'high', source: 'step', sent: null, why: 'model_takes_none' },
};

/**
 * `RECORD_KEEPS_MODEL_ATTEMPTS`'s fixture: a run of a workflow of its own whose evidence entry and
 * drive-failure entry carry `model_attempts` when `withAttempts`, written by `update`.
 */
async function runWithAttempts(
  adapter: RunStoreFidelityContractAdapter,
  what: string,
  withAttempts: boolean,
): Promise<{ tag: string; runId: string }> {
  const tag = `tck-attempts-${what}-${Math.random().toString(36).slice(2)}`;
  const { record: run } = await adapter.store.create({
    workflowId: tag,
    workflowVersion: 1,
    params: {},
  });
  const attempts = withAttempts ? structuredClone(TCK_MODEL_FIELDS) : {};
  const entry: EvidenceSnapshot = {
    step_id: adapter.stepName,
    started_at: '2026-01-01T00:00:00.000Z',
    completed_at: '2026-01-01T00:00:01.000Z',
    duration_ms: 1,
    input_summary: {},
    output_summary: { answer: 'kept' },
    status: 'success',
    evidence_hash: `tck-attempts-${what}`,
    ...attempts,
  };
  const failure: DriveFailureRecord = {
    ...tckFailure(adapter, 0),
    ...attempts,
  };
  await adapter.store.update({
    ...run,
    evidence: [entry],
    drive_failures: { first_failed_at: failure.at, total: 1, entries: [failure] },
  });
  return { tag, runId: run.id };
}

/** What `runWithAttempts` writes on both entries. */
const TCK_MODEL_FIELDS = { model_attempts: TCK_MODEL_ATTEMPTS, model_choice: TCK_MODEL_CHOICE };

/** The two fields of `record`'s evidence entry and of its drive-failure entry, as JSON (`absent` where neither is). */
function attemptsOf(record: RunRecord | ListedRecord | undefined): {
  evidence: string;
  failure: string;
} {
  const read = (entry: object | undefined): string => {
    if (entry === undefined) return 'no entry';
    const kept = Object.keys(TCK_MODEL_FIELDS)
      .filter((field) => Object.prototype.hasOwnProperty.call(entry, field))
      .map((field) => [field, (entry as Record<string, unknown>)[field]]);
    return kept.length > 0 ? JSON.stringify(Object.fromEntries(kept)) : 'absent';
  };
  return {
    evidence: read(record?.evidence[0]),
    failure: read(record?.drive_failures?.entries[0]),
  };
}

/**
 * A `RECORD_KEEPS_MODEL_ATTEMPTS` listing case: skipped, by name, for a store with no `scanListed`
 * (Realm lists such a store through `scan`); otherwise `run`.
 */
function attemptsListingCase(
  adapter: RunStoreFidelityContractAdapter,
  name: string,
  run: () => Promise<void>,
): RunStoreFidelityContractCase {
  if (typeof adapter.store.scanListed !== 'function') {
    return {
      law: 'RECORD_KEEPS_MODEL_ATTEMPTS',
      name: `SKIPPED — store has no scanListed: ${name}`,
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    };
  }
  return { law: 'RECORD_KEEPS_MODEL_ATTEMPTS', name, run };
}

/**
 * `EVIDENCE_KEEPS_FAILURE_KIND`'s fixture: a run of a workflow of its own whose one evidence entry, a
 * failed step's, carries `diagnostics.failure_kind` when `withKind`, written by `update`.
 */
async function runWithFailureKind(
  adapter: RunStoreFidelityContractAdapter,
  what: string,
  withKind: boolean,
): Promise<{ tag: string; runId: string }> {
  const tag = `tck-failure-kind-${what}-${Math.random().toString(36).slice(2)}`;
  const { record: run } = await adapter.store.create({
    workflowId: tag,
    workflowVersion: 1,
    params: {},
  });
  const entry: EvidenceSnapshot = {
    step_id: adapter.stepName,
    started_at: '2026-01-01T00:00:00.000Z',
    completed_at: '2026-01-01T00:00:00.000Z',
    duration_ms: 0,
    input_summary: {},
    output_summary: {},
    status: 'error',
    error: 'TCK model request failed',
    evidence_hash: `tck-failure-kind-${what}`,
    diagnostics: {
      input_token_estimate: 1,
      precondition_trace: [],
      ...(withKind ? { failure_kind: 'permanent' as const } : {}),
    },
  };
  await adapter.store.update({ ...run, evidence: [entry] });
  return { tag, runId: run.id };
}

/** `record`'s evidence entry's `diagnostics.failure_kind`, as JSON (`absent` where none). */
function failureKindOf(record: RunRecord | ListedRecord | undefined): string {
  const diag = record?.evidence[0]?.diagnostics;
  if (diag === undefined) return 'no entry or no diagnostics';
  return Object.prototype.hasOwnProperty.call(diag, 'failure_kind')
    ? JSON.stringify(diag.failure_kind)
    : 'absent';
}

/** `EVIDENCE_KEEPS_CODE_SOURCE`'s entries: one of each form an attempt's `code_source` takes. */
const TCK_CODE_SOURCES: readonly NonNullable<EvidenceSnapshot['code_source']>[] = [
  {
    kind: 'handler',
    name: 'check_quotes',
    from: {
      source: 'project',
      declared: './tck/check-quotes.js',
      via: 'extensions_file',
      entry_hash: 'a'.repeat(64),
      folder_tree_hash: 'b'.repeat(64),
    },
    replaces_built_in: true,
  },
  {
    kind: 'adapter',
    name: 'filesystem',
    service: 'files',
    from: { source: 'built_in' },
    realm_version: '0.0.0-tck',
  },
  {
    kind: 'handler',
    name: 'tck_host',
    from: { source: 'host_registered', absent: 'code_text_unavailable' },
  },
  { absent: 'not_registered', kind: 'adapter', name: 'tck_missing', service: 'files' },
  { absent: 'not_looked_up', kind: 'adapter', service: 'tck_undeclared' },
];

/**
 * `EVIDENCE_KEEPS_CODE_SOURCE`'s fixture: a run of a workflow of its own whose evidence entries
 * carry each of {@link TCK_CODE_SOURCES} when `withSource`, written by `update`.
 */
async function runWithCodeSource(
  adapter: RunStoreFidelityContractAdapter,
  what: string,
  withSource: boolean,
): Promise<{ tag: string; runId: string }> {
  const tag = `tck-code-source-${what}-${Math.random().toString(36).slice(2)}`;
  const { record: run } = await adapter.store.create({
    workflowId: tag,
    workflowVersion: 1,
    params: {},
  });
  const evidence: EvidenceSnapshot[] = TCK_CODE_SOURCES.map((codeSource, i) => ({
    step_id: adapter.stepName,
    started_at: '2026-01-01T00:00:00.000Z',
    completed_at: '2026-01-01T00:00:00.000Z',
    duration_ms: 0,
    input_summary: {},
    output_summary: {},
    status: 'success',
    evidence_hash: `tck-code-source-${what}-${i}`,
    attempt: i + 1,
    ...(withSource ? { code_source: codeSource } : {}),
  }));
  await adapter.store.update({ ...run, evidence });
  return { tag, runId: run.id };
}

/** Which of `record`'s entries do not hold their written `code_source` exactly, as JSON. */
function codeSourceMismatches(
  record: RunRecord | ListedRecord | undefined,
  withSource: boolean,
): string[] {
  if (record === undefined) return ['no such run'];
  if (record.evidence.length !== TCK_CODE_SOURCES.length)
    return [`${record.evidence.length} entries, ${TCK_CODE_SOURCES.length} written`];
  return record.evidence.flatMap((entry, i) => {
    const has = Object.prototype.hasOwnProperty.call(entry, 'code_source');
    if (!withSource) return has ? [`entry ${i}: ${JSON.stringify(entry.code_source)}`] : [];
    return has && isDeepStrictEqual(entry.code_source, TCK_CODE_SOURCES[i])
      ? []
      : [`entry ${i}: ${has ? JSON.stringify(entry.code_source) : 'absent'}`];
  });
}

/** Runs `write`, and returns the error it threw, or `undefined` when it was accepted. */
async function refusalOf(write: () => Promise<unknown>): Promise<unknown> {
  try {
    await write();
    return undefined;
  } catch (err) {
    return err;
  }
}

/**
 * A `LISTING_LEAVES_MODEL_TEXT` case: skipped, by name, for a store with no `scanListed` (Realm
 * lists such a store through `scan`, and leaves the texts out itself); otherwise `run`.
 */
function listingCase(
  adapter: RunStoreFidelityContractAdapter,
  name: string,
  run: () => Promise<void>,
): RunStoreFidelityContractCase {
  if (typeof adapter.store.scanListed !== 'function') {
    return {
      law: 'LISTING_LEAVES_MODEL_TEXT',
      name: `SKIPPED — store has no scanListed: ${name}`,
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    };
  }
  return { law: 'LISTING_LEAVES_MODEL_TEXT', name, run };
}

/** A stand-in for a model call's text: no store reads into it, so any object will do. */
const TCK_MODEL_TEXT = { recorded: true, tck: "a model call's text" };

/**
 * `LISTING_LEAVES_MODEL_TEXT`'s fixture: a run of a workflow of its own whose one evidence entry and
 * one failed drive's entry each carry `model_text`, written by `update` (A0 writes no text itself).
 */
async function runWithTexts(
  adapter: RunStoreFidelityContractAdapter,
  what: string,
): Promise<{ tag: string; runId: string }> {
  const tag = `tck-listing-${what}-${Math.random().toString(36).slice(2)}`;
  const { record: run } = await adapter.store.create({
    workflowId: tag,
    workflowVersion: 1,
    params: {},
  });
  const entry = {
    step_id: 'tck-listed',
    started_at: '2026-01-01T00:00:00.000Z',
    completed_at: '2026-01-01T00:00:01.000Z',
    duration_ms: 1,
    input_summary: {},
    output_summary: { answer: 'kept' },
    status: 'success',
    evidence_hash: `tck-listing-${what}`,
    model_text: TCK_MODEL_TEXT,
  } as unknown as EvidenceSnapshot;
  const failure = {
    at: '2026-01-01T00:00:02.000Z',
    step: adapter.stepName,
    provider: 'tck-provider',
    error_class: 'other',
    message: 'tck',
    elapsed_ms: 1,
    model_text: TCK_MODEL_TEXT,
  } as unknown as DriveFailureRecord;
  await adapter.store.update({
    ...run,
    evidence: [entry],
    drive_failures: { first_failed_at: '2026-01-01T00:00:02.000Z', total: 1, entries: [failure] },
  });
  return { tag, runId: run.id };
}

/** Run `runId` as the store's `scanListed` gives it, from every page of its workflow's runs. */
async function listedRun(
  adapter: RunStoreFidelityContractAdapter,
  tag: string,
  runId: string,
): Promise<ListedSnapshot | undefined> {
  for await (const page of adapter.store.scanListed!({ workflow: tag }, { pageSize: 1000 })) {
    for (const item of page.items)
      if (item.kind === 'run' && item.run.record.id === runId) return item.run;
  }
  return undefined;
}

/** `record` with `model_text` taken out of copies of its entries: what a listing should give. */
function withoutTexts(record: RunRecord): unknown {
  const drop = (entry: object): object => {
    const copy = { ...entry } as Record<string, unknown>;
    delete copy['model_text'];
    return copy;
  };
  const failures = record.drive_failures;
  return {
    ...record,
    evidence: record.evidence.map(drop),
    ...(failures !== undefined
      ? { drive_failures: { ...failures, entries: failures.entries.map(drop) } }
      : {}),
  };
}

/** Whether `record`'s evidence entry and failed drive's entry still carry their `model_text`. */
function holdsTexts(record: RunRecord): boolean {
  const has = (entry: object | undefined): boolean =>
    entry !== undefined && Object.prototype.hasOwnProperty.call(entry, 'model_text');
  return has(record.evidence[0]) && has(record.drive_failures?.entries[0]);
}

/**
 * The purge laws' fixture: a keyed run of a workflow of its own, ended by {@link endRun}, then deleted
 * by the adapter's `purge` (the wiring check has passed, so it is a function).
 */
async function purgedRun(adapter: RunStoreFidelityContractAdapter, what: string) {
  const tag = mintTag(what);
  const { record: run } = await adapter.store.create({
    workflowId: tag,
    workflowVersion: 1,
    params: {},
    idempotencyKey: tag,
  });
  await endRun(adapter.store, run);
  await adapter.purge!(run.id);
  return { tag, runId: run.id };
}

/** A day: a remembered entry's keep time is a whole number of them, 1 to 3,650 (core's rule). */
const MEMORY_DAY_MS = 24 * 60 * 60 * 1000;

/** What the memory laws require of `rowsOfRun`, in each failure message after `<LAW>: run <id>`. */
const MEMORY_ROW_RULE =
  "rowsOfRun must return the one row core's memoryRowsOf derives for each remembered entry";
const MEMORY_PURGE_RULE =
  "after the run's purge, rowsOfRun must still return the one row core's memoryRowsOf derives for each remembered entry";
const MEMORY_IMPORT_NOW_RULE =
  "after an import given now, rowsOfRun must return no row for an entry whose keep time had ended by then, and the one row core's memoryRowsOf derives for each other remembered entry";
const MEMORY_IMPORT_RULE =
  "after an import without now, rowsOfRun must return the one row core's memoryRowsOf derives for each remembered entry";

/**
 * A memory law's case (gap 3, unit 2c). The memory check comes first: a store whose `memory` is
 * undefined or `null` gets the case skipped, by name, whatever else it supports. Only a store with
 * `memory` meets the purge law's skip (no run deleted, {@link purgeCase}), the import law's (no
 * `save` in the adapter) or the reservation law's (no `reserve`).
 */
function memoryCase(
  adapter: RunStoreFidelityContractAdapter,
  law: RunStoreFidelityLaw,
  name: string,
  run: () => Promise<void>,
): RunStoreFidelityContractCase {
  const skipped = (why: string): RunStoreFidelityContractCase => ({
    law,
    name: `SKIPPED — ${why}: ${name}`,
    skipped: true,
    run: async () => {
      // Intentional no-op — see the case name for why.
    },
  });
  if (adapter.store.memory === undefined || adapter.store.memory === null) {
    return skipped('store keeps no memory (memory is null or absent)');
  }
  if (law === 'MEMORY_OUTLIVES_PURGE') return purgeCase(adapter, law, name, run);
  if (law === 'MEMORY_IMPORT_SKIPS_EXPIRED' && adapter.save === undefined) {
    return skipped('the adapter gives no save');
  }
  if (law === 'MEMORY_RESERVED_BY_ONE_RUN' && adapter.store.memory.reserve === undefined) {
    return skipped("the store's memory keeps no reservations (reserve is absent)");
  }
  return { law, name, run };
}

/**
 * A remembered entry's times on the store's own clock: written at its reading, kept `days` whole
 * days. So a store that judges a stamp's expiry by its own clock at the write still owes its row.
 */
function memoryEntryTimes(
  store: RunStore,
  days: number,
): { started_at: string; completed_at: string; expires_at: string } {
  const at = store.clock.now();
  return {
    started_at: at.toISOString(),
    completed_at: at.toISOString(),
    expires_at: new Date(at.getTime() + days * MEMORY_DAY_MS).toISOString(),
  };
}

/** One evidence entry of a memory law, at `times`, with `fields` (a stamp, a kind, a supplier). */
function memoryEntry(
  step: string,
  times: { started_at: string; completed_at: string },
  fields: Partial<EvidenceSnapshot> = {},
): EvidenceSnapshot {
  return {
    step_id: step,
    started_at: times.started_at,
    completed_at: times.completed_at,
    duration_ms: 0,
    input_summary: {},
    output_summary: { offer: 'tck' },
    status: 'success',
    evidence_hash: 'tck-memory',
    ...fields,
  };
}

/** A workflow of agent steps, one after the other, for the renamed-step law. */
const stepsInTurn = (version: number, names: readonly string[]): WorkflowDefinition => ({
  id: 'tck-renamed-steps',
  name: 'tck-renamed-steps',
  version,
  steps: Object.fromEntries(
    names.map((name, i) => [
      name,
      { description: name, execution: 'agent', depends_on: names.slice(Math.max(0, i - 1), i) },
    ]),
  ),
});

/** `pay` finishes, is renamed `pay_refund`, and a later version has another step named `pay`. */
async function assertRenamedStepsKept(store: RunStore): Promise<void> {
  const [first, second, third] = [
    stepsInTurn(1, ['pay', 'receipt']),
    stepsInTurn(2, ['pay_refund', 'receipt']),
    stepsInTurn(3, ['pay_refund', 'pay', 'receipt']),
  ] as const;
  const { record: run } = await store.create({
    workflowId: first.id,
    workflowVersion: 1,
    params: {},
    definition: first,
  });
  const doPay = async (definition: WorkflowDefinition, what: string) => {
    const { record } = await store.claimStep(run.id, 'pay', definition);
    const claimToken = record.claims?.['pay']?.token;
    const entry = memoryEntry('pay', memoryEntryTimes(store, 1));
    await store.settleStep(
      run.id,
      {
        kind: 'settle_step',
        step: 'pay',
        outcome: 'complete',
        ...(claimToken !== undefined ? { claimToken } : {}),
        evidence: [{ ...entry, output_summary: { what } }],
      },
      definition,
    );
  };
  const move = async (definition: WorkflowDefinition, renamed?: Record<string, string>) => {
    const { version } = (await store.get(run.id)).record;
    const delta = { kind: 'move_run', expected_version: version, door: 'realm_run_move' } as const;
    await store.settleStep(run.id, { ...delta, ...(renamed && { renamed }) }, definition);
  };
  await doPay(first, 'the first');
  await move(second, { pay: 'pay_refund' });
  await move(third);
  await doPay(third, 'the second');
  const { record } = await store.get(run.id);
  const read = {
    done: record.completed_steps,
    moves: record.moves?.map(({ renamed, entries_before, failures_before }) =>
      renamed === undefined ? null : { renamed, entries_before, failures_before },
    ),
    stored: record.evidence.map((entry) => entry.step_id),
    today: evidenceToday(record).map((entry) => [entry.step_id, entry.output_summary['what']]),
  };
  const want = {
    done: ['pay_refund', 'pay'],
    moves: [{ renamed: { pay: 'pay_refund' }, entries_before: 1, failures_before: 0 }, null],
    stored: ['pay', 'pay'],
    today: [
      ['pay_refund', 'the first'],
      ['pay', 'the second'],
    ],
  };
  if (!isDeepStrictEqual(read, want)) {
    throw new Error(
      `MOVE_RENAMES_STEPS: a renamed step keeps its result under its new name, its history the old ` +
        `name, and a later step that takes the old name is itself: expected ${JSON.stringify(want)}; ` +
        `read back ${JSON.stringify(read)}`,
    );
  }
}

/** A fresh unkeyed run of a workflow of its own, for one memory case. */
async function memoryRun(adapter: RunStoreFidelityContractAdapter, what: string) {
  const { record } = await adapter.store.create({
    workflowId: mintTag(`memory-${what}`),
    workflowVersion: 1,
    params: {},
  });
  return record;
}

/**
 * The rows a write must add, by core's own rule (`memoryRowsOf`; the kit keeps no copy of it): from
 * the run's whole evidence after the write, as the case wrote it, from `fromSeq`, the count stored
 * before the write. No forget marker or horizon exists before gap 3's unit 6. It first checks the
 * case's own entries: each remembered entry from `fromSeq` gives one row, except those in `expired`,
 * which core skips as `expired`, so a fixture core would refuse fails the case and never passes it
 * with no rows to compare.
 */
function memoryRowsWanted(
  law: RunStoreFidelityLaw,
  run: RunRecord,
  evidence: readonly EvidenceSnapshot[],
  fromSeq: number,
  options: { now?: Date; expired?: number[] } = {},
): MemoryRow[] {
  const { rows, skipped } = memoryRowsOf({
    workflowId: run.workflow_id,
    workflowVersion: run.workflow_version,
    runId: run.id,
    evidence,
    fromSeq,
    forgotten: [],
    horizons: [],
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const expired = options.expired ?? [];
  const remembered = evidence.flatMap((entry, seq) =>
    seq >= fromSeq && entry.remembered !== undefined && !('not_remembered' in entry.remembered)
      ? [seq]
      : [],
  );
  const want = {
    rows: remembered.filter((seq) => !expired.includes(seq)),
    skipped: expired.map((seq) => ({ seq, reason: 'expired' })),
  };
  if (!isDeepStrictEqual({ rows: rows.map((row) => row.seq), skipped }, want)) {
    throw new Error(
      `${law}: run ${run.id}: the case's own entries must give one row from core's memoryRowsOf for each remembered entry from entry ${fromSeq}${expired.length > 0 ? `, but none for the entries it expired (${expired.join(', ')})` : ''}; core derives rows for entries ${JSON.stringify(rows.map((row) => row.seq))} and skips ${JSON.stringify(skipped)}`,
    );
  }
  return rows;
}

/** A row's `seq`, or `undefined` when it has none. */
function seqOfRow(row: unknown): number | undefined {
  const seq: unknown =
    typeof row === 'object' && row !== null ? (row as { seq?: unknown }).seq : undefined;
  return typeof seq === 'number' ? seq : undefined;
}

/**
 * Reads `runId`'s rows through the store's `memory` and throws, in `law`'s words, unless they are
 * `want`, compared as the family compares (`isDeepStrictEqual`: a store's key order does not count).
 * The message names the run, the first entry whose rows differ, the rows read back for it and the
 * rows core derives for it.
 */
async function assertMemoryRows(
  adapter: RunStoreFidelityContractAdapter,
  law: RunStoreFidelityLaw,
  runId: string,
  want: readonly MemoryRow[],
  rule: string,
): Promise<void> {
  const got: unknown = await adapter.store.memory!.rowsOfRun(runId);
  if (!Array.isArray(got)) {
    throw new Error(
      `${law}: run ${runId}: ${rule}; it returned ${got === undefined ? 'undefined' : JSON.stringify(got)}, not a list`,
    );
  }
  if (isDeepStrictEqual(got, want)) return;
  const seqs = [...new Set([...want.map((row) => row.seq), ...got.map(seqOfRow)])].sort(
    (a, b) => (a ?? Infinity) - (b ?? Infinity),
  );
  for (const seq of seqs) {
    const gotAt = got.filter((row) => seqOfRow(row) === seq);
    const wantAt = want.filter((row) => row.seq === seq);
    if (!isDeepStrictEqual(gotAt, wantAt)) {
      throw new Error(
        `${law}: run ${runId}, entry ${seq ?? '(no seq)'}: ${rule}; it returned ${JSON.stringify(gotAt)}, core derives ${JSON.stringify(wantAt)}`,
      );
    }
  }
  throw new Error(
    `${law}: run ${runId}: rowsOfRun must return the run's rows in seq order; it returned entries ${JSON.stringify(got.map(seqOfRow))}, core derives ${JSON.stringify(want.map((row) => row.seq))}`,
  );
}

/** The memory the read law's cases save in and read, unless a case names another. */
const READ_MEMORY = 'offers';

/** When a read law's case starts: the store's own reading, `daysAgo` whole days before it. */
function memoryReadStart(adapter: RunStoreFidelityContractAdapter, daysAgo = 0): Date {
  return new Date(adapter.store.clock.now().getTime() - daysAgo * MEMORY_DAY_MS);
}

/**
 * Writes `entries` to `run` as remembered entries, in order, and gives the rows core's rule derives
 * for them. Each entry is dated `daysAfter` days after `start`, and kept `keptDays` from then.
 */
async function rememberEntries(
  adapter: RunStoreFidelityContractAdapter,
  run: RunRecord,
  start: Date,
  entries: readonly { customer: string; daysAfter?: number; keptDays?: number; as?: string }[],
): Promise<MemoryRow[]> {
  const evidence = entries.map(({ customer, daysAfter = 0, keptDays = 365, as = READ_MEMORY }) => {
    const at = start.getTime() + daysAfter * MEMORY_DAY_MS;
    const written = new Date(at).toISOString();
    return memoryEntry(
      adapter.stepName,
      { started_at: written, completed_at: written },
      {
        remembered: {
          as,
          key: { customer_email: customer },
          expires_at: new Date(at + keptDays * MEMORY_DAY_MS).toISOString(),
        },
      },
    );
  });
  const rows = memoryRowsWanted('MEMORY_READ_BY_KEY', run, evidence, 0);
  await adapter.store.update({ ...run, evidence });
  return rows;
}

/** A read of `customer`'s offers in `run`'s workflow, `days` days after `start`, looking `window` back. */
function readAfter(
  run: RunRecord,
  customer: string,
  start: Date,
  days: number,
  window = 90,
): MemoryKeyRequest {
  const now = new Date(start.getTime() + days * MEMORY_DAY_MS);
  return {
    workflow_id: run.workflow_id,
    asked_by: run.workflow_id,
    memory: READ_MEMORY,
    key_hash: memoryKeyHashOf({ customer_email: customer }),
    since: new Date(now.getTime() - window * MEMORY_DAY_MS),
    now,
    exclude_run_id: 'memory-run-that-is-asking',
    limit: 20,
  };
}

/** Throws, in the read law's words, unless `rowsForKey(request)` is `want`, in that order. */
async function assertRowsForKey(
  adapter: RunStoreFidelityContractAdapter,
  law: RunStoreFidelityLaw,
  what: string,
  request: MemoryKeyRequest,
  want: readonly MemoryRow[],
): Promise<void> {
  const got: unknown = await adapter.store.memory!.rowsForKey(request);
  if (isDeepStrictEqual(got, want)) return;
  const named = (rows: readonly unknown[]): string =>
    JSON.stringify(
      rows.map((row) => {
        const { run_id, seq, at } = (row ?? {}) as Partial<MemoryRow>;
        return { run_id, seq, at };
      }),
    );
  throw new Error(
    `${law}: ${what}: rowsForKey must return ${named(want)}; it returned ${Array.isArray(got) ? named(got) : got === undefined ? 'undefined' : JSON.stringify(got)}`,
  );
}

/**
 * The reservation law's workflow: a person is asked, a yes sends the offer and saves it, and a reply
 * follows the answer, so a no skips the send while the run goes on.
 */
function offerWorkflow(): WorkflowDefinition {
  const step = (depends_on: string[]) => ({
    description: 'Tck.',
    execution: 'agent' as const,
    depends_on,
  });
  return {
    id: mintTag('memory-reserve'),
    name: 'Reservation TCK',
    version: 1,
    steps: {
      ask: step([]),
      send: { ...step(['ask']), when: "ask.choice == 'yes'" },
      reply: step(['ask']),
    },
  };
}

/** One case of the reservation law: runs of one {@link offerWorkflow}, driven through the store. */
function offerRuns(adapter: RunStoreFidelityContractAdapter) {
  const law = 'MEMORY_RESERVED_BY_ONE_RUN';
  const { store } = adapter;
  const def = offerWorkflow();
  const start = store.clock.now().getTime();
  const at = (days: number) => new Date(start + days * MEMORY_DAY_MS);
  const settle = async (runId: string, delta: SettlementDelta): Promise<RunRecord> => {
    const result = await (delta.kind === 'seal_run'
      ? store.settleStep(runId, delta)
      : store.settleStep(runId, delta, def));
    if (result.applied) return result.run;
    throw new Error(
      `${law}: run ${runId}: the case's own ${delta.kind} must apply; it was refused (${result.reason})`,
    );
  };
  const claim = async (runId: string, step: string) => {
    const claimToken = (await store.claimStep(runId, step, def)).record.claims?.[step]?.token;
    return claimToken !== undefined ? { claimToken } : {};
  };
  return {
    at,
    newRun: async (): Promise<string> =>
      (await store.create({ workflowId: def.id, workflowVersion: 1, params: {} })).record.id,
    /** Opens the question in `runId`; the answer it returns settles it. */
    ask: async (runId: string) => {
      const gateId = randomUUID();
      const token = await claim(runId, 'ask');
      const pendingGate = {
        gate_id: gateId,
        step_name: 'ask',
        preview: {},
        choices: ['yes', 'no'],
      };
      await settle(runId, { kind: 'open_gate', step: 'ask', ...token, pendingGate, evidence: [] });
      return async (choice: 'yes' | 'no') => {
        const evidence = [
          memoryEntry('ask', memoryEntryTimes(store, 1), {
            kind: 'gate_response',
            output_summary: { choice },
          }),
        ];
        return settle(runId, { kind: 'settle_gate', gateId, choice, evidence });
      };
    },
    /** Claims `step` of `runId`; what it returns settles it, with `keptDays` as a saved offer. */
    begin: async (runId: string, step: 'send' | 'reply') => {
      const token = await claim(runId, step);
      return async (
        outcome: 'complete' | 'fail' | 'abort',
        saves?: { customer: string; keptDays: number },
      ) => {
        const times = memoryEntryTimes(store, saves?.keptDays ?? 1);
        const { expires_at } = times;
        const remembered =
          saves !== undefined
            ? {
                remembered: {
                  as: READ_MEMORY,
                  key: { customer_email: saves.customer },
                  expires_at,
                },
              }
            : {};
        return settle(runId, {
          kind: 'settle_step',
          step,
          outcome,
          ...token,
          ...(outcome === 'abort' ? { abort: { stepId: step, abortMessage: 'Not sent.' } } : {}),
          evidence: outcome === 'abort' ? [] : [memoryEntry(step, times, remembered)],
        });
      };
    },
    /** Ends `runId` as `realm run abandon` does, its steps left as they are. */
    abandon: async (runId: string) => {
      const { record } = await store.get(runId);
      return settle(runId, {
        kind: 'seal_run',
        arm: 'abandon_requested',
        reason: 'Tck.',
        expected_version: record.version,
        release_claims: true,
      });
    },
    /** Asks for Maria's offers (or `customer`'s) on day `day`, until day `until`. */
    reserve: async (
      run_id: string,
      day: number,
      until: number,
      more: { customer?: string; starting_step?: string } = {},
    ): Promise<MemoryReserveAnswer> => {
      const { customer = 'maria@example.test', ...starting } = more;
      return store.memory!.reserve!({
        workflow_id: def.id,
        asked_by: def.id,
        memory: READ_MEMORY,
        key_hash: memoryKeyHashOf({ customer_email: customer }),
        run_id,
        saving_steps: ['send'],
        since: at(day - 90),
        now: at(day),
        until: at(until),
        ...starting,
      });
    },
    /** Throws, in the law's words, unless `got` is `want`. */
    expectAnswer: (what: string, got: MemoryReserveAnswer, want: MemoryReserveAnswer): void => {
      if (isDeepStrictEqual(got, want)) return;
      throw new Error(
        `${law}: ${what}: reserve must answer ${JSON.stringify(want)}; it answered ${JSON.stringify(got)}`,
      );
    },
    /** Throws unless the case's own run is as the case needs it: `send`'s place, and open or ended. */
    expectRun: (run: RunRecord, send: 'skipped' | 'failed' | 'to come', ended: boolean): void => {
      const is = run.skipped_steps.includes('send')
        ? 'skipped'
        : run.failed_steps.includes('send')
          ? 'failed'
          : 'to come';
      if (is === send && run.terminal_state === ended) return;
      throw new Error(
        `${law}: run ${run.id}: the case needs its send ${send} and the run ${ended ? 'ended' : 'open'}; the send is ${is} and the run ${run.terminal_state ? 'ended' : 'open'}`,
      );
    },
    waiting: (run_id: string, since: number, until: number): MemoryReserveAnswer => ({
      outcome: 'waiting',
      run_id,
      since: at(since).toISOString(),
      until: at(until).toISOString(),
    }),
    reserved: (since: number, until: number): MemoryReserveAnswer => ({
      outcome: 'reserved',
      since: at(since).toISOString(),
      until: at(until).toISOString(),
    }),
  };
}

/**
 * The import law's run and its reading `now`, one reading of the store's own clock taken after the
 * run is created: two remembered entries, both written 30 whole days before `now`, the first kept 30
 * days (its keep time ends exactly at `now`) and the second 31, under a new id, made from an unkeyed
 * run of a workflow of its own (a live record whose key another live run holds is refused at import).
 * Dated from the store's clock, so a store whose import fills a missing `now` from that clock fails
 * the case without `now`, whatever its clock reads.
 */
async function memoryImportRecord(
  adapter: RunStoreFidelityContractAdapter,
  what: string,
): Promise<{ record: RunRecord; now: Date }> {
  const run = await memoryRun(adapter, what);
  const now = adapter.store.clock.now();
  const writtenMs = now.getTime() - 30 * MEMORY_DAY_MS;
  const written = new Date(writtenMs).toISOString();
  const times = { started_at: written, completed_at: written };
  const item = (customer: string, keptDays: number) => ({
    as: 'offers',
    key: { customer_email: customer },
    expires_at: new Date(writtenMs + keptDays * MEMORY_DAY_MS).toISOString(),
  });
  return {
    record: {
      ...run,
      id: randomUUID(),
      evidence: [
        memoryEntry(adapter.stepName, times, { remembered: item('ended@example.test', 30) }),
        memoryEntry(adapter.stepName, times, { remembered: item('kept@example.test', 31) }),
      ],
    },
    now,
  };
}

/** The four branches of `CREATE_REPORTS_CREATED`, as each failure message names its own. */
const CREATED_UNKEYED = 'an unkeyed create';
const CREATED_FRESH = 'a keyed create on a fresh key';
const CREATED_REUSE = 'a keyed create that reuses the live run under its key';
const CREATED_RERUN = "a keyed create with onTerminalMatch 'rerun' over a finished run";

/**
 * `CREATE_REPORTS_CREATED`'s read of a create's result (#616 PR-1a unit 16a correction). A create
 * resolves `{ record, at, created }`; a store that resolves nothing, or a value that is not an
 * object, fails the case in the law's words, naming the branch and which of its creates (`site`)
 * resolved what, never with a bare `TypeError` from reading a field of it.
 */
function createResultOf(branch: string, site: string, result: CreateResult): CreateResult {
  const value: unknown = result;
  if (typeof value !== 'object' || value === null) {
    throw new Error(
      `CREATE_REPORTS_CREATED (${branch}): a create resolves { record, at, created }; the ` +
        `${site} resolved ${value === undefined || value === null ? 'nothing' : `a ${typeof value}`}`,
    );
  }
  return result;
}

/**
 * {@link createResultOf} for a case that reads the run a create made or reused: the result must
 * also carry a `record` that is an object (a missing, `null` or non-object one is reported with
 * the result's own keys, as the shape before #715, `{ run, created }`, is) whose `id` is a string.
 */
function createdRunOf(branch: string, site: string, result: CreateResult): CreateResult {
  const value: { record?: unknown } = createResultOf(branch, site, result);
  if (typeof value.record !== 'object' || value.record === null) {
    const keys = Object.keys(value);
    throw new Error(
      `CREATE_REPORTS_CREATED (${branch}): a create resolves { record, at, created }; the ` +
        `${site} resolved an object with no record ` +
        `(${keys.length === 0 ? 'it has no keys' : `its keys: ${keys.join(', ')}`})`,
    );
  }
  const id: unknown = (value.record as { id?: unknown }).id;
  if (typeof id !== 'string') {
    throw new Error(
      `CREATE_REPORTS_CREATED (${branch}): the run the ${site} returned has no string id; its ` +
        `id's type is ${typeof id}`,
    );
  }
  return result;
}

/**
 * One realistic, minimal-but-valid sample value per {@link LoadBearingRunRecordField} — used by
 * FIDELITY_HONESTY to actually exercise a round-trip. Deliberately real shapes (not `{}` or
 * `null`), since a store that only round-trips empty/degenerate values would not actually prove
 * fidelity for the shapes the engine truly writes.
 *
 * The type annotation is CLOSED over every key of `LoadBearingRunRecordField` — issue #279
 * (increment 1) relies on this: widening that union to add `settled`/`finalizer_ledger` forced a
 * compile error here until both got a sample value, which is deliberate (a store declaring
 * `settleStep` gets these two FIDELITY_HONESTY cases automatically, everywhere
 * `runStoreFidelityContract` already runs — including the byte-untouched CLI contract test file;
 * see that file's own header for why it needs no edit).
 */
const SAMPLE_VALUES: {
  [K in LoadBearingRunRecordField]: NonNullable<RunRecord[K]>;
} = {
  // issue #367: present so the closed-map compile check stays satisfied. The GENERIC loop below
  // deliberately skips this field — see SEALED_BY_ROUNDTRIP for why writing it the generic way
  // would violate the boundary it shares a package with.
  sealed_by: { arm: 'complete' },
  project_code: { hash: 'c0de'.repeat(16), kept: true, node: '22' },
  capability_blocks: {
    'tck-step': {
      requirement: { kind: 'handler', name: 'tck-handler' },
      code: 'ENGINE_HANDLER_NOT_REGISTERED',
      at: '2026-01-01T00:00:00.000Z',
    },
  },
  workflow_context_snapshots: {
    'tck-key': {
      source_path: '/tck/sample.md',
      content: 'hello',
      content_hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      loaded_at: '2026-01-01T00:00:00.000Z',
    },
  },
  workflow_context_added: {
    'tck-later': {
      source_path: '/tck/later.pdf',
      content: '%PDF',
      content_hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      loaded_at: '2026-01-01T00:00:01.000Z',
      not_text: true,
    },
  },
  extension_identity: [
    {
      captured_at: '2026-01-01T00:00:00.000Z',
      modules: [],
      tree: {
        roots: [],
        rules: 'tck-rules',
        file_count: 0,
        total_bytes: 0,
        tree_hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        truncated: false,
      },
      coverage: 'dir_tree_v1',
      // #729 PR-3 (D-12; §0 rule 5): what decides the run's declared values — the manifest's
      // `secrets` block hash beside its whole-file hash, and the secret names — round-trips whole.
      manifest: {
        path: '/tck/realm.yaml',
        content_hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        secrets_block_hash: 'cafebabecafebabecafebabecafebabecafebabecafebabecafebabecafebabe',
      },
      secret_names: ['TCK_SECRET'],
      // #828 unit 1 (PR B): the project's lockfile round-trips whole, in each of its three forms.
      lockfile: {
        files: ['../package-lock.json'],
        sha256: 'feedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedface',
      },
    },
    {
      captured_at: '2026-01-01T00:00:01.000Z',
      modules: [],
      tree: {
        roots: [],
        rules: 'tck-rules',
        file_count: 0,
        total_bytes: 0,
        tree_hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        truncated: false,
      },
      coverage: 'dir_tree_v1',
      lockfile: { absent: 'none_found' },
    },
    {
      captured_at: '2026-01-01T00:00:02.000Z',
      modules: [],
      tree: {
        roots: [],
        rules: 'tck-rules',
        file_count: 0,
        total_bytes: 0,
        tree_hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        truncated: false,
      },
      coverage: 'dir_tree_v1',
      lockfile: { files: ['package-lock.json', 'yarn.lock'], absent: 'unreadable' },
    },
  ],
  validation_rejections: { 'tck-step': 3 },
  defaulted_steps: ['tck-step'],
  // issue #279 (increment 1): sample values for the two settlement fields — dormant data shapes
  // (nothing writes these until PR-B), but real/valid ones per their own RunRecord doc.
  settled: { 'tck-step': { token: 'tck-fidelity-token', outcome: 'complete' } },
  finalizer_ledger: { 'tck-finalizer': { status: 'pending', rank: 0 } },
  definition: {
    hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    origin: 'start',
  },
  // Gap 2, unit (iv-a2-ii): a stored gate whose question read a failure message, its twin beside it.
  pending_gate: {
    gate_id: 'tck-gate',
    step_name: 'tck-step',
    preview: { ok: true },
    choices: ['approve', 'reject'],
    opened_at: '2026-01-01T00:00:00.000Z',
    resolved_message: 'Why: upstream said no',
    resolved_message_shaped: 'Why: ‹string, 16 characters›',
  },
};

/**
 * Builds the contract cases for `adapter`.
 *
 * **FIDELITY_HONESTY** — one case PER FIELD in `adapter.store.persistedRunRecordFields` (a store
 * that declares nothing gets one case, J-5 below: the identity entry a run is created with must
 * not come back, since the store does not list that field; such a store gets the conservative
 * runtime gates instead, and that combination is correct-by-design, not a TCK gap). Each case:
 * `create` a fresh run, `update` it to carry a realistic sample value for that field, `get` it
 * back, and byte-compare (via JSON, since every `LoadBearingRunRecordField` is
 * plain-JSON-serializable data) what was written against what was read. A mismatch means the
 * store's declaration is DISHONEST.
 *
 * **CLAIM_SINGLE_OWNER** — races two concurrent `claimStep(runId, sameStep)` calls against a
 * fresh run; asserts exactly one resolves and the other rejects with
 * `STATE_STEP_ALREADY_CLAIMED`. **Cross-host caveat: this only exercises and asserts the
 * SAME-PROCESS (same-host) guarantee** — for an in-memory store this is same-process by
 * construction; for a lock-based store like `JsonFileStore` it exercises same-host
 * multi-process safety via the real OS-level lock the two concurrent calls contend on, but this
 * TCK run happens within ONE test process, so it does not and cannot exercise true cross-host
 * concurrency. The CROSS-HOST single-owner obligation (stated on `RunStore.claimStep`'s own
 * JSDoc) can only be verified by a store's OWN conformance suite against its real concurrent
 * backend (e.g. a Postgres store's suite exercising genuine multi-connection contention) — do
 * NOT read a green result here as proof of cross-host safety.
 */
/**
 * `CLAIM_KEEPS_DEADLINE_CAUSE`'s three workflows, each with one step, `work`, eligible on a fresh run:
 * an `auto` step without finalizers (a time limit, so no cause), an agent step (`step_not_auto`) and
 * an `auto` step beside a finalizer step (`finalizer_bearing`).
 */
const DEADLINE_CAUSE_SHAPES: ReadonlyArray<{
  shape: string;
  cause: ClaimRecord['deadline_absent'];
  definition: WorkflowDefinition;
}> = [
  {
    shape: 'an auto step of a workflow without finalizers',
    cause: undefined,
    definition: {
      id: 'tck-deadline-auto',
      name: 'tck-deadline-auto',
      version: 1,
      steps: { work: { description: 'Work.', execution: 'auto', depends_on: [] } },
    },
  },
  {
    shape: 'an agent step',
    cause: 'step_not_auto',
    definition: {
      id: 'tck-deadline-agent',
      name: 'tck-deadline-agent',
      version: 1,
      steps: { work: { description: 'Work.', execution: 'agent', depends_on: [] } },
    },
  },
  {
    shape: 'an auto step of a workflow with a finalizer',
    cause: 'finalizer_bearing',
    definition: {
      id: 'tck-deadline-finalizer',
      name: 'tck-deadline-finalizer',
      version: 1,
      steps: {
        work: { description: 'Work.', execution: 'auto', depends_on: [] },
        tidy: { description: 'Tidy.', execution: 'finalizer', depends_on: [] },
      },
    },
  },
];

/** `CLAIM_KEEPS_MODEL_WAIT`: written by one update, gone with the next, the claim's rest unchanged. */
async function assertModelWaitKept(adapter: RunStoreFidelityContractAdapter): Promise<void> {
  const { store, stepName } = adapter;
  const { record: run } = await store.create({
    workflowId: `tck-model-wait-${Math.random().toString(36).slice(2)}`,
    workflowVersion: 1,
    params: {},
  });
  const { record: claimed } = await store.claimStep(run.id, stepName, adapter.definition);
  const claim = claimed.claims?.[stepName];
  if (claim === undefined) {
    throw new Error(`CLAIM_KEEPS_MODEL_WAIT: the store wrote no claim for step '${stepName}'`);
  }
  const model_wait: ClaimModelWait = {
    since: '2026-01-01T00:00:00.000Z',
    until: '2026-01-01T01:00:00.000Z',
    error_class: 'api_status',
    status: 529,
  };
  for (const [where, written] of [
    ['with a wait', { ...claim, model_wait }],
    ['without one', claim],
  ] as const) {
    const { record } = await store.get(run.id);
    await store.update({ ...record, claims: { ...record.claims, [stepName]: written } });
    const read = (await store.get(run.id)).record.claims?.[stepName];
    if (!isDeepStrictEqual(read, written)) {
      throw new Error(
        `CLAIM_KEEPS_MODEL_WAIT (a claim written ${where}): expected ${JSON.stringify(written)}, ` +
          `got ${JSON.stringify(read)}`,
      );
    }
  }
}

/**
 * `CLAIM_KEEPS_DEADLINE_CAUSE`'s one assertion: a claim with a time limit carries a string `deadline`
 * and no `deadline_absent`; one without carries `deadline: null` and the cause; never both.
 */
function assertDeadlineCause(
  record: RunRecord,
  stepName: string,
  shape: string,
  cause: ClaimRecord['deadline_absent'],
  where: string,
): void {
  const claim = record.claims?.[stepName];
  if (claim === undefined) {
    throw new Error(
      `CLAIM_KEEPS_DEADLINE_CAUSE (${where}): the store wrote no claim for step '${stepName}' (${shape})`,
    );
  }
  if (cause === undefined) {
    if (typeof claim.deadline !== 'string') {
      throw new Error(
        `CLAIM_KEEPS_DEADLINE_CAUSE (${where}): the claim on step '${stepName}' (${shape}) has a time ` +
          `limit, so it must carry a string deadline (got ${JSON.stringify(claim.deadline)})`,
      );
    }
    if ('deadline_absent' in claim) {
      throw new Error(
        `CLAIM_KEEPS_DEADLINE_CAUSE (${where}): the claim on step '${stepName}' (${shape}) has a ` +
          `deadline, so it must carry no deadline_absent (got ${JSON.stringify(claim.deadline_absent)})`,
      );
    }
    return;
  }
  if (claim.deadline !== null) {
    throw new Error(
      `CLAIM_KEEPS_DEADLINE_CAUSE (${where}): the claim on step '${stepName}' (${shape}) has no time ` +
        `limit, so its deadline must be null (got ${JSON.stringify(claim.deadline)})`,
    );
  }
  if (claim.deadline_absent !== cause) {
    throw new Error(
      `CLAIM_KEEPS_DEADLINE_CAUSE (${where}): the claim on step '${stepName}' (${shape}) has no time ` +
        `limit and must say why: expected deadline_absent '${cause}', got ` +
        `${claim.deadline_absent === undefined ? 'none' : JSON.stringify(claim.deadline_absent)}`,
    );
  }
}

export function runStoreFidelityContract(
  adapter: RunStoreFidelityContractAdapter,
): RunStoreFidelityContractCase[] {
  const cases: RunStoreFidelityContractCase[] = [];

  const declaredFields =
    adapter.store.persistedRunRecordFields ?? new Set<LoadBearingRunRecordField>();
  for (const field of declaredFields) {
    // issue #367: `sealed_by` cannot ride the generic loop. That loop writes its sample onto a
    // LIVE record, and a live record carrying a seal is an orphan — the store boundary refuses it
    // (STATE_SEAL_ORPHANED), so the case would red for a reason that has nothing to do with
    // fidelity. It gets the dedicated SEALED_BY_ROUNDTRIP case below, which seals the run properly
    // first and then asserts the arm survives byte-for-byte.
    if (field === 'sealed_by') continue;
    cases.push({
      law: 'FIDELITY_HONESTY',
      name: `a store declaring '${field}' actually round-trips it (create → update → get)`,
      run: async () => {
        const { record: run } = await adapter.store.create({
          workflowId: `tck-fidelity-${field}`,
          workflowVersion: 1,
          params: {},
        });
        const sampleValue = SAMPLE_VALUES[field];
        await adapter.store.update({ ...run, [field]: sampleValue });
        const { record: reread } = await adapter.store.get(run.id);
        const actual = (reread as unknown as Record<string, unknown>)[field];
        const wroteJson = JSON.stringify(sampleValue);
        const readJson = JSON.stringify(actual);
        if (readJson !== wroteJson) {
          throw new Error(
            `store declares persistedRunRecordFields includes '${field}' but a round-trip did ` +
              `NOT preserve it — the declared fidelity is DISHONEST (issue #188). wrote: ` +
              `${wroteJson}, read back: ${readJson}`,
          );
        }
      },
    });
  }

  // #729 PR-3 correction 5 (J-5): the identity entry a creator writes WITH the run (its manifest
  // reference at the run's start) is kept by a store that declares `extension_identity`, in the
  // creation write; a store that declares it not kept leaves it absent — never a field it says it
  // does not keep.
  cases.push({
    law: 'FIDELITY_HONESTY',
    name: "create's start entry: kept when the store declares 'extension_identity', absent when it does not",
    run: async () => {
      const entry = { ...SAMPLE_VALUES.extension_identity![0]!, origin: 'start' as const };
      const { record: run } = await adapter.store.create({
        workflowId: 'tck-fidelity-start-identity',
        workflowVersion: 1,
        params: {},
        extensionIdentity: [entry],
      });
      const { record: reread } = await adapter.store.get(run.id);
      const declared = declaredFields.has('extension_identity');
      const want = declared ? JSON.stringify([entry]) : undefined;
      const read = JSON.stringify(reread.extension_identity);
      if (read !== want) {
        throw new Error(
          `store ${declared ? 'declares' : 'does not declare'} persistedRunRecordFields includes ` +
            `'extension_identity', but create's start entry read back as ${read ?? 'absent'} ` +
            `(#729 PR-3 correction 5, J-5). want: ${want ?? 'absent'}`,
        );
      }
    },
  });

  if (declaredFields.has('sealed_by')) {
    cases.push({
      law: 'SEALED_BY_ROUNDTRIP',
      name: 'a store declaring sealed_by round-trips the seal arm through a PROPER terminal write',
      run: async () => {
        const { record: run } = await adapter.store.create({
          workflowId: 'tck-fidelity-sealed-by',
          workflowVersion: 1,
          params: {},
        });
        // A real seal: terminal_state and sealed_by in the same write, exactly as every engine
        // seal site does it.
        await adapter.store.update({
          ...run,
          completed_steps: ['tck-step'],
          terminal_state: true,
          sealed_by: { arm: 'complete', step: 'tck-step' },
          terminal_reason: 'Workflow completed.',
        });
        const { record: reread } = await adapter.store.get(run.id);
        const wrote = JSON.stringify({ arm: 'complete', step: 'tck-step' });
        const read = JSON.stringify(reread.sealed_by);
        if (read !== wrote) {
          throw new Error(
            `store declares persistedRunRecordFields includes 'sealed_by' but a terminal ` +
              `round-trip did NOT preserve it — the run's recorded outcome silently changed ` +
              `(issue #367). wrote: ${wrote}, read back: ${read}`,
          );
        }
      },
    });
  }

  // issue #625 (the holder slice) — CLAIM_NAMES_HOLDER. Active only for a store that keeps claims
  // (`persistsClaims === true`): a store that keeps none has nothing to name a holder ON, and says
  // so by name rather than passing silently. The case follows the fenced trace-buffer contract's
  // skip idiom — `skipped: true`, which a wiring reads, and the name `SKIPPED — <reason>: <name>`,
  // which a person reads — so a wiring run lists it (issue #616 PR-1b B5).
  if (adapter.store.persistsClaims === true) {
    cases.push(
      {
        law: 'CLAIM_NAMES_HOLDER',
        name: 'a claim made with a claimant reads back with that holder and a since — returned and re-read',
        run: async () => {
          const { record: run } = await adapter.store.create({
            workflowId: `tck-holder-${Math.random().toString(36).slice(2)}`,
            workflowVersion: 1,
            params: {},
          });
          const before = Date.now();
          const { record: claimed } = await adapter.store.claimStep(
            run.id,
            adapter.stepName,
            adapter.definition,
            TCK_CLAIMANT,
          );
          const after = Date.now();
          assertClaimNames(
            claimed,
            adapter.stepName,
            TCK_CLAIMANT,
            before,
            after,
            'the returned record',
          );
          assertClaimNames(
            (await adapter.store.get(run.id)).record,
            adapter.stepName,
            TCK_CLAIMANT,
            before,
            after,
            'a re-read of the stored record',
          );
        },
      },
      {
        law: 'CLAIM_NAMES_HOLDER',
        name: 'a claim made WITHOUT a claimant reads back with a since and NO holder',
        run: async () => {
          const { record: run } = await adapter.store.create({
            workflowId: `tck-holder-${Math.random().toString(36).slice(2)}`,
            workflowVersion: 1,
            params: {},
          });
          const before = Date.now();
          await adapter.store.claimStep(run.id, adapter.stepName, adapter.definition);
          const after = Date.now();
          assertClaimNames(
            (await adapter.store.get(run.id)).record,
            adapter.stepName,
            undefined,
            before,
            after,
            'a re-read of the stored record',
          );
        },
      },
    );
  } else {
    cases.push({
      law: 'CLAIM_NAMES_HOLDER',
      name: "SKIPPED — store does not declare 'persistsClaims': claim holder round-trip",
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    });
  }

  // #625 PR-2b, named keys — CLAIM_HOLDER_KEEPS_KEY_SOURCE (framework §5 E1: a widened value set gets
  // a law). A claim taken for a caller that presented one of `realm serve`'s named keys reads back,
  // through core's reader, with how the name is known — `key` — never as a name that cannot be shown.
  if (adapter.store.persistsClaims === true) {
    cases.push({
      law: 'CLAIM_HOLDER_KEEPS_KEY_SOURCE',
      name: "a claim taken for a server key's caller reads back, through core's reader, with by_source 'key'",
      run: async () => {
        const { record: run } = await adapter.store.create({
          workflowId: `tck-key-${Math.random().toString(36).slice(2)}`,
          workflowVersion: 1,
          params: {},
        });
        await adapter.store.claimStep(run.id, adapter.stepName, adapter.definition, KEY_CLAIMANT);
        const claim = (await adapter.store.get(run.id)).record.claims?.[adapter.stepName];
        const read = readAttributed(claim?.holder);
        if (!isDeepStrictEqual(read, KEY_CLAIMANT)) {
          throw new Error(
            `CLAIM_HOLDER_KEEPS_KEY_SOURCE: the claim's holder reads back as ${JSON.stringify(read)}, not ${JSON.stringify(KEY_CLAIMANT)}`,
          );
        }
      },
    });
  } else {
    cases.push({
      law: 'CLAIM_HOLDER_KEEPS_KEY_SOURCE',
      name: "SKIPPED — store does not declare 'persistsClaims': a key holder's round-trip",
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    });
  }

  // issue #625 — EVIDENCE_KEEPS_DRIVER_AND_PROOF. Always active: every store round-trips evidence.
  // F4 (framework §5 E1): and a bare step's entry written with output_source reads back with it.
  cases.push({
    law: 'EVIDENCE_KEEPS_DRIVER_AND_PROOF',
    name: 'an entry written with driven_by, a gate_response entry written with claim_proof and an entry written with output_source read back with all three',
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-evidence-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const base: EvidenceSnapshot = {
        step_id: adapter.stepName,
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 1,
        input_summary: {},
        output_summary: {},
        status: 'success',
        evidence_hash: 'tck-evidence',
      };
      const proof = { proof: 'unverifiable', cause: 'claim_has_no_token' } as const;
      await adapter.store.update({
        ...run,
        evidence: [
          { ...base, driven_by: TCK_CLAIMANT },
          { ...base, kind: 'gate_response', claim_proof: proof },
          { ...base, output_source: 'dependency' },
        ],
      });
      const { record: reread } = await adapter.store.get(run.id);
      const wroteDriver = JSON.stringify(TCK_CLAIMANT);
      const readDriver = JSON.stringify(reread.evidence[0]?.driven_by);
      if (readDriver !== wroteDriver) {
        throw new Error(
          `a store must round-trip an evidence entry's driven_by (issue #625): wrote ${wroteDriver}, ` +
            `read back ${readDriver}`,
        );
      }
      const wroteProof = JSON.stringify(proof);
      const readProof = JSON.stringify(reread.evidence[1]?.claim_proof);
      if (readProof !== wroteProof) {
        throw new Error(
          `a store must round-trip a gate_response entry's claim_proof (issue #625): wrote ` +
            `${wroteProof}, read back ${readProof}`,
        );
      }
      const readSource = reread.evidence[2]?.output_source;
      if (readSource !== 'dependency') {
        throw new Error(
          `a store must round-trip a bare step's entry's output_source (issue #625): wrote ` +
            `"dependency", read back ${JSON.stringify(readSource)}`,
        );
      }
    },
  });

  // issue #729 PR-0 (T-17 (iv), §5 E1 (iv)) — SUPPLIER_ROUND_TRIPS. Always active: every store
  // round-trips evidence. The role is a closed word (`SUPPLIER_ROLES`); an entry with none keeps none —
  // a store never fills the absence (its readers name why: `readSupplier`).
  cases.push({
    law: 'SUPPLIER_ROUND_TRIPS',
    name: 'an entry written with supplied_by reads back with it, and one written without reads back without',
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-supplier-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const base: EvidenceSnapshot = {
        step_id: adapter.stepName,
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 1,
        input_summary: {},
        output_summary: {},
        status: 'success',
        evidence_hash: 'tck-supplier',
      };
      await adapter.store.update({
        ...run,
        evidence: [{ ...base, supplied_by: 'agent' }, { ...base }],
      });
      const { record: reread } = await adapter.store.get(run.id);
      const read = reread.evidence[0]?.supplied_by;
      if (read !== 'agent') {
        throw new Error(
          `a store must round-trip an evidence entry's supplied_by (issue #729 PR-0): wrote "agent", ` +
            `read back ${JSON.stringify(read)}`,
        );
      }
      const second = reread.evidence[1];
      if (second === undefined || 'supplied_by' in second) {
        throw new Error(
          `an evidence entry written without supplied_by must read back without it (issue #729 ` +
            `PR-0): read back ${JSON.stringify(second?.supplied_by)}`,
        );
      }
    },
  });

  // Gap 3, unit 1a — EVIDENCE_KEEPS_REMEMBERED. Always active: every store round-trips evidence. The
  // engine writes the stamp before the write, so a store keeps it as written, both arms, and an entry
  // written without one keeps none.
  cases.push({
    law: 'EVIDENCE_KEEPS_REMEMBERED',
    name: 'an entry written with remembered reads back with it, equal, and one written without reads back without',
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-remembered-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const base: EvidenceSnapshot = {
        step_id: adapter.stepName,
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 1,
        input_summary: {},
        output_summary: { rung: 2 },
        status: 'success',
        evidence_hash: 'tck-remembered',
      };
      const stamps: NonNullable<EvidenceSnapshot['remembered']>[] = [
        {
          as: 'offers',
          key: { customer_email: 'a@example.test', order: '42' },
          value: { rung: 2, note: { lines: ['x', 'y'] } },
          choice: 'approve',
          expires_at: '2026-04-01T00:00:01.000Z',
        },
        { as: 'offers', not_remembered: 'key_absent', key_name: 'customer_email' },
      ];
      await adapter.store.update({
        ...run,
        evidence: [...stamps.map((remembered) => ({ ...base, remembered })), { ...base }],
      });
      const { record: reread } = await adapter.store.get(run.id);
      stamps.forEach((wrote, i) => {
        const read = reread.evidence[i]?.remembered;
        if (!isDeepStrictEqual(read, wrote)) {
          throw new Error(
            `EVIDENCE_KEEPS_REMEMBERED: an evidence entry's remembered reads back as ` +
              `${JSON.stringify(read)}, not ${JSON.stringify(wrote)}`,
          );
        }
      });
      const last = reread.evidence[stamps.length];
      if (last === undefined || 'remembered' in last) {
        throw new Error(
          `EVIDENCE_KEEPS_REMEMBERED: an evidence entry written without remembered reads back with ` +
            `${JSON.stringify(last?.remembered)}`,
        );
      }
    },
  });

  // issue #627 W (§5.8) — EVIDENCE_KEEPS_ANSWER_FACTS. Always active: every store round-trips
  // evidence. Two `gate_response` entries: one with every fact a server door declares (a form's
  // route with what showed it, the program, the client-prompt request, an API-key principal), one
  // with the record's typed absences (a library caller that declared no route; dev mode's principal)
  // — a store keeps an absence as written and never fills one in.
  cases.push({
    law: 'EVIDENCE_KEEPS_ANSWER_FACTS',
    name: 'a gate_response entry written with answer, driven_by, client_prompt_requested and principal reads back with each one, and one written with the typed absences reads back with them',
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-answer-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const base: EvidenceSnapshot = {
        step_id: adapter.stepName,
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 1,
        input_summary: {},
        output_summary: {},
        status: 'success',
        evidence_hash: 'tck-answer',
        kind: 'gate_response',
      };
      const declared = {
        answer: { route: 'mcp_form', shown: { renderer: 'tck-renderer/1' } },
        driven_by: TCK_CLAIMANT,
        client_prompt_requested: true,
        principal: { kind: 'api_key', id: 'tck-key-id' },
      } as const satisfies Partial<EvidenceSnapshot>;
      const absent = {
        answer: { absent: 'route_not_declared' },
        principal: { absent: 'door_authentication_disabled' },
      } as const satisfies Partial<EvidenceSnapshot>;
      await adapter.store.update({
        ...run,
        evidence: [
          { ...base, ...declared },
          { ...base, ...absent },
        ],
      });
      const { record: reread } = await adapter.store.get(run.id);
      const pairs: [string, unknown, unknown][] = [
        ['answer', declared.answer, reread.evidence[0]?.answer],
        ['driven_by', declared.driven_by, reread.evidence[0]?.driven_by],
        [
          'client_prompt_requested',
          declared.client_prompt_requested,
          reread.evidence[0]?.client_prompt_requested,
        ],
        ['principal', declared.principal, reread.evidence[0]?.principal],
        ['answer (a typed absence)', absent.answer, reread.evidence[1]?.answer],
        ['principal (a typed absence)', absent.principal, reread.evidence[1]?.principal],
      ];
      for (const [field, wrote, read] of pairs) {
        if (JSON.stringify(read) !== JSON.stringify(wrote)) {
          throw new Error(
            `a store must round-trip a gate_response entry's ${field} (issue #627): wrote ` +
              `${JSON.stringify(wrote)}, read back ${JSON.stringify(read)}`,
          );
        }
      }
      const second = reread.evidence[1];
      if (second === undefined || 'client_prompt_requested' in second || 'driven_by' in second) {
        throw new Error(
          'a gate_response entry written without client_prompt_requested and driven_by must read ' +
            'back without them (issue #627): a store never fills in an answer fact',
        );
      }
    },
  });

  // #872 (b1) — EVIDENCE_WRITE_ORDER. Always active: every store round-trips evidence. A run's
  // evidence reads back in WRITE order — `get_run_state` pages a run's steps in first-attempt order,
  // its cursor a step's place in that order, so a store that reorders evidence moves the pages.
  cases.push({
    law: 'EVIDENCE_WRITE_ORDER',
    name: "three steps' evidence written in three separate writes (a, b, c) reads back as a, b, c",
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-order-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const entry = (step_id: string): EvidenceSnapshot => ({
        step_id,
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 1,
        input_summary: {},
        output_summary: {},
        status: 'success',
        evidence_hash: `tck-order-${step_id}`,
      });
      let current = run;
      for (const step of ['a', 'b', 'c']) {
        ({ record: current } = await adapter.store.update({
          ...current,
          evidence: [...current.evidence, entry(step)],
        }));
      }
      const read = (await adapter.store.get(run.id)).record.evidence.map((e) => e.step_id);
      if (JSON.stringify(read) !== JSON.stringify(['a', 'b', 'c'])) {
        throw new Error(
          `a store must read a run's evidence back in the order it was written (#872): wrote a, b, c ` +
            `in three writes, read back ${JSON.stringify(read)}`,
        );
      }
    },
  });

  cases.push({
    law: 'CLAIM_SINGLE_OWNER',
    name: 'two concurrent claimStep calls for the same (runId, step) — exactly one succeeds',
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-claim-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const results = await Promise.allSettled([
        adapter.store.claimStep(run.id, adapter.stepName, adapter.definition),
        adapter.store.claimStep(run.id, adapter.stepName, adapter.definition),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (fulfilled.length !== 1) {
        throw new Error(
          `expected exactly ONE of two concurrent claimStep calls for the same (runId, step) to ` +
            `succeed, got ${fulfilled.length} — the single-owner guarantee is violated (breaks ` +
            'the resurrect-race protection, issue #184, and the trace-buffer epoch minting, issue #185).',
        );
      }
      for (const r of rejected) {
        const err: unknown = r.reason;
        if (!(err instanceof WorkflowError) || err.code !== 'STATE_STEP_ALREADY_CLAIMED') {
          const described = err instanceof WorkflowError ? err.code : String(err);
          throw new Error(
            `expected the losing claimStep call to reject with a WorkflowError carrying code ` +
              `STATE_STEP_ALREADY_CLAIMED, got: ${described}${crossCopyNote(err, WorkflowError)}`,
          );
        }
      }
    },
  });

  // issue #600 PR 2 — USAGE_RECORD_ROUNDTRIP. Always active: every store round-trips evidence and
  // drive failures.
  cases.push({
    law: 'USAGE_RECORD_ROUNDTRIP',
    name: "a request record written with every request fact, in a step's evidence and in a failed drive's usage, reads back with each one",
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-usage-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const request: UsageRecord = {
        request_index: 0,
        request_start: '2026-01-01T00:00:00.000Z',
        prompt_tokens: 10,
        ...TCK_REQUEST_FACTS,
      };
      // the request above, then one request per other state of `cache_diagnostics` (index 1, 2, ...)
      const requests: UsageRecord[] = [
        { ...request },
        ...TCK_DIAGNOSTICS_STATES.map((cache_diagnostics, i) => ({
          request_index: i + 1,
          request_start: '2026-01-01T00:00:00.000Z',
          prompt_tokens: 10,
          cache_diagnostics,
        })),
      ];
      const entry: EvidenceSnapshot = {
        step_id: adapter.stepName,
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 1,
        input_summary: {},
        output_summary: {},
        status: 'success',
        evidence_hash: 'tck-usage',
        diagnostics: {
          input_token_estimate: 10,
          precondition_trace: [],
          cache: {
            state: 'engaged',
            basis: 'provider_reported',
            requests: requests.map((r) => ({ ...r })),
          },
        },
      };
      await adapter.store.update({
        ...run,
        evidence: [entry],
        drive_failures: {
          first_failed_at: '2026-01-01T00:00:02.000Z',
          total: 1,
          entries: [
            {
              at: '2026-01-01T00:00:02.000Z',
              step: adapter.stepName,
              provider: 'tck-provider',
              error_class: 'other',
              message: 'tck',
              elapsed_ms: 1,
              usage: requests.map((r) => ({ ...r })),
            },
          ],
        },
      });
      const { record: reread } = await adapter.store.get(run.id);
      const lists: Array<[string, readonly unknown[] | undefined]> = [
        [
          'evidence[0].diagnostics.cache.requests',
          reread.evidence[0]?.diagnostics?.cache?.requests,
        ],
        ['drive_failures.entries[0].usage', reread.drive_failures?.entries[0]?.usage],
      ];
      const places: Array<[string, unknown]> = lists.map(([where, list]) => [
        `${where}[0]`,
        list?.[0],
      ]);
      for (const [where, list] of lists) {
        for (const [i, state] of TCK_DIAGNOSTICS_STATES.entries()) {
          const read = list?.[i + 1];
          const got =
            typeof read === 'object' && read !== null
              ? (read as Record<string, unknown>)['cache_diagnostics']
              : undefined;
          if (!isDeepStrictEqual(got, state)) {
            throw new Error(
              `a store must round-trip a request record's cache_diagnostics in each of its states ` +
                `(caching 3-M B3a): at ${where}[${i + 1}], wrote ${JSON.stringify(state)}, ` +
                `read back ${JSON.stringify(got)}`,
            );
          }
        }
      }
      for (const [where, read] of places) {
        for (const [field, wrote] of Object.entries(TCK_REQUEST_FACTS)) {
          const got =
            typeof read === 'object' && read !== null
              ? (read as Record<string, unknown>)[field]
              : undefined;
          // deep equality: the same answer as before for the scalars, and an object's key order no
          // longer matters (`cache_auto`)
          if (!isDeepStrictEqual(got, wrote)) {
            throw new Error(
              `a store must round-trip a request record's ${field} (issue #600 PR 2): at ${where}, ` +
                `wrote ${JSON.stringify(wrote)}, read back ${JSON.stringify(got)}`,
            );
          }
        }
      }
    },
  });

  // #715 (b) (02 §D.2) — DRIVE_FAILURE_KEEPS_ITS_FENCE. Always active: every store round-trips
  // drive failures.
  cases.push({
    law: 'DRIVE_FAILURE_KEEPS_ITS_FENCE',
    name: "a failed drive's entry reads back with the evidence count and question id it was appended at; one written without them reads back without them",
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-fence-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const base = {
        at: '2026-01-01T00:00:02.000Z',
        step: adapter.stepName,
        provider: 'tck-provider',
        error_class: 'other' as const,
        message: 'tck',
        elapsed_ms: 1,
      };
      await adapter.store.update({
        ...run,
        drive_failures: {
          first_failed_at: base.at,
          total: 2,
          entries: [base, { ...base, evidence_count: 3, gate_id: 'tck-fence-gate' }],
        },
      });
      const { record: reread } = await adapter.store.get(run.id);
      const [legacy, fenced] = reread.drive_failures?.entries ?? [];
      const got = {
        legacy: [
          legacy !== undefined && 'evidence_count' in legacy,
          legacy !== undefined && 'gate_id' in legacy,
        ],
        fenced: [fenced?.evidence_count, fenced?.gate_id],
      };
      if (
        got.legacy[0] !== false ||
        got.legacy[1] !== false ||
        got.fenced[0] !== 3 ||
        got.fenced[1] !== 'tck-fence-gate'
      ) {
        throw new Error(
          `a store must round-trip a failed drive's fence (#715 (b)): read back ${JSON.stringify(got)} — want the legacy entry without evidence_count and gate_id, the other with 3 and 'tck-fence-gate'`,
        );
      }
    },
  });

  // #616 PR-1a unit 16a — CREATE_REPORTS_CREATED. Always active: every store creates runs, keyed
  // ones included. The adapter hands one store to every case, so each case mints its own workflow
  // id and key and asserts only its own fact: (c) and (d) read their first create's run and leave
  // its `created` to (b). Every create's result is read through `createResultOf` / `createdRunOf`,
  // so a store that resolves another shape fails in the law's words (the correction).
  cases.push(
    {
      law: 'CREATE_REPORTS_CREATED',
      name: 'an unkeyed create reports created: true',
      run: async () => {
        const result = createResultOf(
          CREATED_UNKEYED,
          'create',
          await adapter.store.create({
            workflowId: mintCreatedTag(),
            workflowVersion: 1,
            params: {},
          }),
        );
        if (result.created !== true) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_UNKEYED}): a create that makes a new run must report ` +
              `created: true; the store reported ${reportedCreated(result)}`,
          );
        }
      },
    },
    {
      law: 'CREATE_REPORTS_CREATED',
      name: 'a keyed create on a fresh key reports created: true',
      run: async () => {
        const tag = mintCreatedTag();
        const result = createResultOf(
          CREATED_FRESH,
          'create',
          await adapter.store.create({
            workflowId: tag,
            workflowVersion: 1,
            params: {},
            idempotencyKey: tag,
          }),
        );
        if (result.created !== true) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_FRESH}): a create that makes a new run must report ` +
              `created: true; the store reported ${reportedCreated(result)}`,
          );
        }
      },
    },
    {
      law: 'CREATE_REPORTS_CREATED',
      name: 'a second keyed create while the first run is live reuses it: created: false and the same id',
      run: async () => {
        const tag = mintCreatedTag();
        const options = { workflowId: tag, workflowVersion: 1, params: {}, idempotencyKey: tag };
        const { record: live } = createdRunOf(
          CREATED_REUSE,
          'first create',
          await adapter.store.create(options),
        );
        const result = createdRunOf(
          CREATED_REUSE,
          'second create',
          await adapter.store.create(options),
        );
        if (result.created !== false) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_REUSE}): it must report created: false; the store ` +
              `reported ${reportedCreated(result)}`,
          );
        }
        if (result.record.id !== live.id) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_REUSE}): it must return that run (${live.id}); the ` +
              `store returned ${result.record.id} and reported created: false`,
          );
        }
      },
    },
    {
      law: 'CREATE_REPORTS_CREATED',
      name: "a keyed create with onTerminalMatch 'rerun' over a finished run reports created: true and a rerun_of naming that run",
      run: async () => {
        const tag = mintCreatedTag();
        const options = { workflowId: tag, workflowVersion: 1, params: {}, idempotencyKey: tag };
        const { record: first } = createdRunOf(
          CREATED_RERUN,
          'first create',
          await adapter.store.create(options),
        );
        // The holder ends the way the supersede journey of #558 PR-C ends it, through the store's
        // own `get` and `update`.
        const { record: fresh } = await adapter.store.get(first.id);
        await adapter.store.update({
          ...fresh,
          run_phase: 'abandoned',
          terminal_state: true,
          abandoned_at: fresh.updated_at,
          sealed_by: { arm: 'abandon_requested' },
          terminal_reason: 'Abandoned via realm run abandon',
        });
        const result = createdRunOf(
          CREATED_RERUN,
          'rerun create',
          await adapter.store.create({ ...options, onTerminalMatch: 'rerun' }),
        );
        if (result.created !== true) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_RERUN}): a create that makes a new run must report ` +
              `created: true; the store reported ${reportedCreated(result)}`,
          );
        }
        if (result.record.id === first.id) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_RERUN}): a create that replaces a run must make a ` +
              `new run; the store returned the id of the run it replaces (${first.id})`,
          );
        }
        if (result.record.rerun_of !== first.id) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_RERUN}): the new run's rerun_of must name the run ` +
              `it replaces (${first.id}); the store returned ${reportedLink(result.record.rerun_of)}`,
          );
        }
        // The link a rerun writes must be the link `get` returns: the key holder and `inspect`
        // read it from the stored record, not from the create's result.
        const { record: stored } = await adapter.store.get(result.record.id);
        if (stored.rerun_of !== first.id) {
          throw new Error(
            `CREATE_REPORTS_CREATED (${CREATED_RERUN}): the new run's rerun_of, read back by get, ` +
              `must name the run it replaces (${first.id}); get returned ` +
              reportedLink(stored.rerun_of),
          );
        }
      },
    },
  );

  // #616 PR-2c c4-i — the scan, key and purge laws. Each case keeps to a workflow of its own: a
  // wiring may share one store across laws.
  const { store } = adapter;
  const create = async (workflowId: string, idempotencyKey?: string) =>
    (
      await store.create({
        workflowId,
        workflowVersion: 1,
        params: {},
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      })
    ).record;
  cases.push(
    {
      law: 'SCAN_PAGES_EVERY_RECORD_ONCE',
      name: 'a scan of 20 runs in pages of 7 returns each run once, in id order, in pages of 7, 7 and 6; only a full page carries next_after',
      run: async () => {
        const tag = mintTag('scan-pages');
        const ids: string[] = [];
        for (let i = 0; i < 20; i++) ids.push((await create(tag)).id);
        const got = await scanAll(
          store,
          { workflow: tag },
          { pageSize: 7 },
          'SCAN_PAGES_EVERY_RECORD_ONCE',
        );
        const sizes = got.pages.map((p) => p.runs.length).join(', ');
        // Realm mints ASCII UUIDs, so `sort()` is their byte order; no order is pinned for other ids.
        if (got.runs.join() !== [...ids].sort().join() || sizes !== '7, 7, 6') {
          const missing = ids.filter((id) => !got.runs.includes(id)).length;
          throw new Error(
            `SCAN_PAGES_EVERY_RECORD_ONCE: a scan of 20 runs in pages of 7 must return each once, in id order, in pages of 7, 7 and 6; it returned pages of ${sizes}: ${got.runs.length} runs, ${new Set(got.runs).size} of them distinct, ${missing} missing`,
          );
        }
        const short = got.pages.find((p) => p.runs.length < 7 && p.next_after !== undefined);
        if (short !== undefined) {
          throw new Error(
            `SCAN_PAGES_EVERY_RECORD_ONCE: only a full page carries next_after; a page of ${short.runs.length} carried ${short.next_after}`,
          );
        }
      },
    },
    {
      law: 'SCAN_PAGES_EVERY_RECORD_ONCE',
      name: `a scan with a page size of 0, ${SCAN_MAX_PAGE_SIZE + 1} or 2.5 is refused`,
      run: async () => {
        // A store that throws on a bad argument passes this case however it throws; the law pins
        // that the bad input is never served, not how it is refused.
        for (const pageSize of [0, SCAN_MAX_PAGE_SIZE + 1, 2.5]) {
          if (
            !(await refuses(() =>
              store.scan({ workflow: mintTag('scan-refused') }, { pageSize }).next(),
            ))
          ) {
            throw new Error(
              `SCAN_PAGES_EVERY_RECORD_ONCE: a page size must be a whole number from 1 to ${SCAN_MAX_PAGE_SIZE}; the store accepted ${pageSize}`,
            );
          }
        }
      },
    },
    {
      law: 'SCAN_FILTERS_HOLD',
      name: 'each scan filter selects exactly the runs it matches, and a key filter without a workflow is refused',
      run: async () => {
        const a = mintTag('scan-filters');
        const live = await create(a);
        const ended = await create(a, 'k1');
        await endRun(store, ended);
        const keyed = await create(a, 'k2');
        const other = await create(`${a}-other`, 'k1');
        const stored = await Promise.all(
          [live, ended, keyed].map(async (r) => (await store.get(r.id)).record),
        );
        const since = (field: 'created_at' | 'updated_at', at: string) =>
          stored.filter((r) => r[field] >= at).map((r) => r.id);
        const late = '9999-12-31T23:59:59.999Z';
        const table: Array<[ScanFilter, string[]]> = [
          [{ workflow: a }, [live.id, ended.id, keyed.id]],
          [{ workflow: `${a}-other` }, [other.id]],
          [{ workflow: a, terminal: true }, [ended.id]],
          [{ workflow: a, terminal: false }, [live.id, keyed.id]],
          [{ workflow: a, phase: 'completed' }, [ended.id]],
          [{ workflow: a, phase: 'running' }, [live.id, keyed.id]],
          [{ workflow: a, key: 'k1' }, [ended.id]],
          [{ workflow: a, created_since: keyed.created_at }, since('created_at', keyed.created_at)],
          [{ workflow: a, created_since: late }, []],
          [
            { workflow: a, updated_since: stored[1]!.updated_at },
            since('updated_at', stored[1]!.updated_at),
          ],
          [{ workflow: a, updated_since: late }, []],
        ];
        for (const [filter, want] of table) {
          const got = (
            await scanAll(store, filter, { pageSize: 100, projection: 'row' }, 'SCAN_FILTERS_HOLD')
          ).runs;
          if ([...got].sort().join() !== [...want].sort().join()) {
            throw new Error(
              `SCAN_FILTERS_HOLD: the filter ${JSON.stringify(filter)} must select ${want.length} run(s) (${want.join(', ') || 'none'}); the store returned ${got.length} (${got.join(', ') || 'none'})`,
            );
          }
        }
        if (!(await refuses(() => store.scan({ key: 'k1' }, { pageSize: 100 }).next()))) {
          throw new Error(
            'SCAN_FILTERS_HOLD: a key filter without a workflow must be refused (a key belongs to one workflow); the store accepted it',
          );
        }
      },
    },
    {
      law: 'KEY_RESOLVES_THREE_WAYS',
      name: 'a key no run has carried is unseen, with an ISO since; a keyed run holds its key',
      run: async () => {
        const tag = mintTag('key');
        const unseen = await store.resolveKey(tag, tag);
        if (unseen.state !== 'unseen' || !ISO_INSTANT.test(unseen.since)) {
          throw new Error(
            `KEY_RESOLVES_THREE_WAYS: a key no run has carried resolves { state: 'unseen', since: <an ISO instant> }; the store answered ${JSON.stringify(unseen)}`,
          );
        }
        const run = await create(tag, tag);
        const held = await store.resolveKey(tag, tag);
        if (held.state !== 'held' || held.run_id !== run.id) {
          throw new Error(
            `KEY_RESOLVES_THREE_WAYS: a keyed run holds its key, { state: 'held', run_id: '${run.id}' }; the store answered ${JSON.stringify(held)}`,
          );
        }
      },
    },
    purgeCase(
      adapter,
      'KEY_RESOLVES_THREE_WAYS',
      'after the only run carrying a key ended and was purged, the key resolves purged, listing that run and when it was deleted, with since at or before it',
      async () => {
        const { tag, runId } = await purgedRun(adapter, 'key-purged');
        const answer = await store.resolveKey(tag, tag);
        const listed = answer.state === 'purged' ? answer.runs : [];
        const at = listed[0]?.purged_at ?? '';
        if (
          answer.state !== 'purged' ||
          listed.length !== 1 ||
          listed[0]!.run_id !== runId ||
          !ISO_INSTANT.test(at) ||
          !(Date.parse(answer.since) <= Date.parse(at))
        ) {
          throw new Error(
            `KEY_RESOLVES_THREE_WAYS: after its only run (${runId}) ended and was purged, a key resolves { state: 'purged', runs: [{ run_id, purged_at }], since } with since at or before purged_at; the store answered ${JSON.stringify(answer)}`,
          );
        }
      },
    ),
    purgeCase(
      adapter,
      'PURGED_RUNS_SCAN_AS_TOMBSTONES',
      "a purged run scans as { kind: 'purged' } with include_purged, never as { kind: 'run' }, and not at all without it",
      async () => {
        const { tag, runId } = await purgedRun(adapter, 'scan-purged');
        const law = 'PURGED_RUNS_SCAN_AS_TOMBSTONES';
        const kept = await scanAll(
          store,
          { workflow: tag, include_purged: true },
          { pageSize: 100 },
          law,
        );
        const tomb = kept.purged.filter((p) => p.run_id === runId);
        if (
          tomb.length !== 1 ||
          !ISO_INSTANT.test(tomb[0]!.purged_at) ||
          kept.runs.includes(runId)
        ) {
          throw new Error(
            `${law}: a scan with include_purged yields the purged run ${runId} once as { kind: 'purged', run_id, purged_at }, never as a run; it yielded ${tomb.length} tombstone(s) ${JSON.stringify(tomb)} and ${kept.runs.includes(runId) ? 'the run' : 'no run'}`,
          );
        }
        const plain = await scanAll(store, { workflow: tag }, { pageSize: 100 }, law);
        if (plain.runs.includes(runId) || plain.purged.some((p) => p.run_id === runId)) {
          throw new Error(
            `${law}: a scan without include_purged does not yield the purged run ${runId}; it did`,
          );
        }
      },
    ),
    purgeCase(
      adapter,
      'HORIZON_BELOW_TOMBSTONES',
      'tombstonesSince is an ISO instant at or before every purged_at a scan or resolveKey lists',
      async () => {
        const { tag } = await purgedRun(adapter, 'horizon');
        const horizon = await store.tombstonesSince();
        const law = 'HORIZON_BELOW_TOMBSTONES';
        const key = await store.resolveKey(tag, tag);
        const listed = [
          ...(await scanAll(store, { workflow: tag, include_purged: true }, { pageSize: 100 }, law))
            .purged,
          ...(key.state === 'purged' ? key.runs : []),
        ].map((p) => p.purged_at);
        const later = listed.filter((at) => !(Date.parse(horizon) <= Date.parse(at)));
        if (!ISO_INSTANT.test(horizon) || listed.length === 0 || later.length > 0) {
          throw new Error(
            `${law}: tombstonesSince() is an ISO instant at or before every purged_at listed; it returned ${horizon}, and the scan and resolveKey listed ${listed.length === 0 ? 'no tombstone' : listed.join(', ')}`,
          );
        }
      },
    ),
    {
      law: 'PURGE_CAPABILITY_WIRED',
      name: "the store's purgesRuns is true or false and agrees with the adapter: true with a purge, false without one",
      run: async () => checkPurgeWiring(adapter),
    },
  );

  // Gap 1, unit A0 — LISTING_LEAVES_MODEL_TEXT, for a store with `scanListed`.
  cases.push(
    listingCase(
      adapter,
      "a listing gives a run without its model calls' texts, from its evidence and its failed drives, every other value as get reads it; the store keeps them",
      async () => {
        const { tag, runId } = await runWithTexts(adapter, 'values');
        const { record: stored } = await adapter.store.get(runId);
        const listed = await listedRun(adapter, tag, runId);
        const want = JSON.stringify(withoutTexts(stored));
        const got = JSON.stringify(listed?.record);
        if (got !== want || !holdsTexts(stored)) {
          throw new Error(
            `LISTING_LEAVES_MODEL_TEXT: scanListed must give run ${runId} as get reads it, with model_text left out of each evidence entry and each failed drive's entry, and get must still read the texts; scanListed gave ${got ?? 'no such run'}, want ${want}; get ${holdsTexts(stored) ? 'reads' : 'does not read'} the texts`,
          );
        }
      },
    ),
    listingCase(
      adapter,
      "a listing's record written back by update is refused, and the stored texts stay",
      async () => {
        const { tag, runId } = await runWithTexts(adapter, 'write-back');
        const listed = await listedRun(adapter, tag, runId);
        if (listed === undefined) {
          throw new Error(`LISTING_LEAVES_MODEL_TEXT: scanListed did not give run ${runId}`);
        }
        let refusal: unknown;
        try {
          await adapter.store.update(listed.record as unknown as RunRecord);
        } catch (err) {
          refusal = err;
        }
        const { record: after } = await adapter.store.get(runId);
        if (refusal === undefined || !holdsTexts(after)) {
          throw new Error(
            `LISTING_LEAVES_MODEL_TEXT: an update with a listing's record (no model_text) must be refused, and run ${runId} must keep its texts; the update was ${refusal === undefined ? 'accepted' : 'refused'}, and get ${holdsTexts(after) ? 'reads' : 'does not read'} the texts`,
          );
        }
      },
    ),
  );

  // Gap 1, unit A2a — LISTING_LEAVES_MODEL_TEXT's write-back cases for a drive failure's text. Each
  // ring holds five failures with a different text on each, so a rule that compares by position, not
  // by the failure's number, is caught by the append case.
  const writeBack = (
    name: string,
    texted: readonly boolean[],
    next: (stored: RunRecord) => RunRecord,
    want: 'refused' | 'accepted',
  ): RunStoreFidelityContractCase =>
    listingCase(adapter, name, async () => {
      const { runId } = await runWithFailures(adapter, 'write-back', ringOf(adapter, texted));
      const { record: stored } = await adapter.store.get(runId);
      const written = next(stored);
      const refusal = await refusalOf(() => adapter.store.update(written));
      const { record: after } = await adapter.store.get(runId);
      const kept =
        want === 'refused'
          ? isDeepStrictEqual(failureTexts(after), failureTexts(stored))
          : isDeepStrictEqual(failureTexts(after), failureTexts(written));
      if ((refusal === undefined) !== (want === 'accepted') || !kept) {
        throw new Error(
          `LISTING_LEAVES_MODEL_TEXT: ${name}; the update was ${refusal === undefined ? 'accepted' : `refused (${refusal instanceof Error ? refusal.message : String(refusal)})`}, and run ${runId}'s drive-failure texts read ${JSON.stringify(failureTexts(after))}`,
        );
      }
    });
  const ALL = [true, true, true, true, true];
  const ring = (record: RunRecord) => record.drive_failures!;
  cases.push(
    listingCase(
      adapter,
      "a listing's record of a run whose only text is on a drive failure, written back by update, is refused, and the text stays",
      async () => {
        const { tag, runId } = await runWithFailures(adapter, 'only-failure', ringOf(adapter, ALL));
        const { record: stored } = await adapter.store.get(runId);
        const listed = await listedRun(adapter, tag, runId);
        if (listed === undefined) {
          throw new Error(`LISTING_LEAVES_MODEL_TEXT: scanListed did not give run ${runId}`);
        }
        const refusal = await refusalOf(() =>
          adapter.store.update(listed.record as unknown as RunRecord),
        );
        const { record: after } = await adapter.store.get(runId);
        if (
          refusal === undefined ||
          !isDeepStrictEqual(failureTexts(after), failureTexts(stored)) ||
          textKeyCount(stored.evidence) !== 0
        ) {
          throw new Error(
            `LISTING_LEAVES_MODEL_TEXT: an update with a listing's record must be refused when the run's only model_text is on a drive failure, and run ${runId} must keep it; the update was ${refusal === undefined ? 'accepted' : 'refused'}, and its drive-failure texts read ${JSON.stringify(failureTexts(after))}`,
          );
        }
      },
    ),
    writeBack(
      'an update that removes drive_failures, while its failures hold texts, is refused',
      ALL,
      (stored) => {
        const { drive_failures: _removed, ...rest } = stored;
        void _removed;
        return rest as RunRecord;
      },
      'refused',
    ),
    writeBack(
      'an update that cuts the ring at its front with the same total, dropping the oldest failure, which holds a text, is refused',
      ALL,
      (stored) => ({
        ...stored,
        drive_failures: { ...ring(stored), entries: ring(stored).entries.slice(1) },
      }),
      'refused',
    ),
    writeBack(
      "an update that changes one covered drive failure's text is refused",
      ALL,
      (stored) => ({
        ...stored,
        drive_failures: {
          ...ring(stored),
          entries: ring(stored).entries.map((entry, i) =>
            i === 2 ? { ...entry, model_text: failureText(99) } : entry,
          ),
        },
      }),
      'refused',
    ),
    writeBack(
      'an update that appends a failure to a full ring, so the oldest falls off, is accepted, and every kept text stays',
      ALL,
      (stored) => ({
        ...stored,
        drive_failures: {
          ...ring(stored),
          total: ring(stored).total + 1,
          entries: [...ring(stored).entries.slice(1), tckFailure(adapter, 5, failureText(5))],
        },
      }),
      'accepted',
    ),
    writeBack(
      'an update that cuts the ring at its front with the same total, dropping a failure with no text, is accepted',
      [false, true, true, true, true],
      (stored) => ({
        ...stored,
        drive_failures: { ...ring(stored), entries: ring(stored).entries.slice(1) },
      }),
      'accepted',
    ),
  );

  // Gap 1, unit A1 — EVIDENCE_KEEPS_MODEL_TEXT. Always active: every store round-trips evidence.
  cases.push(
    {
      law: 'EVIDENCE_KEEPS_MODEL_TEXT',
      name: "an entry written with its model calls' texts reads back with them exactly: a text cut after a multi-byte character, a text holding U+0000, and a request with no id or reply",
      run: async () => {
        const { got, wrote } = await modelTextRoundTrip(adapter, 'texts', TCK_RECORDED_TEXT);
        if (!isDeepStrictEqual(got, wrote)) {
          throw new Error(
            `EVIDENCE_KEEPS_MODEL_TEXT: an entry's model_text must read back exactly as written; ${describeModelText(got)} read back, ${describeModelText(wrote)} written`,
          );
        }
      },
    },
    {
      law: 'EVIDENCE_KEEPS_MODEL_TEXT',
      name: 'an entry written with the marker that recording was off reads back with it',
      run: async () => {
        const marker: ModelText = { recorded: false, why: 'switched_off' };
        const { got } = await modelTextRoundTrip(adapter, 'marker', marker);
        if (!isDeepStrictEqual(got, marker)) {
          throw new Error(
            `EVIDENCE_KEEPS_MODEL_TEXT: an entry's model_text marker must read back as written; ${JSON.stringify(got)} read back, ${JSON.stringify(marker)} written`,
          );
        }
      },
    },
    {
      law: 'EVIDENCE_KEEPS_MODEL_TEXT',
      name: 'an entry written without model_text reads back without it',
      run: async () => {
        const { entry } = await modelTextRoundTrip(adapter, 'absent', undefined);
        if (entry === undefined || 'model_text' in entry) {
          throw new Error(
            `EVIDENCE_KEEPS_MODEL_TEXT: an entry written without model_text must read back without it; read back ${entry === undefined ? 'no entry' : JSON.stringify(entry.model_text)}`,
          );
        }
      },
    },
  );

  // Gap 1, unit A2a — DRIVE_FAILURE_KEEPS_MODEL_TEXT. The round trip is always active: every store
  // round-trips the drive-failure ring. The listing cases need `scanListed`.
  const failureRoundTrip = async (what: string, modelText: DriveFailureModelText | undefined) => {
    const failure = tckFailure(adapter, 0, modelText);
    const { runId } = await runWithFailures(adapter, `round-trip-${what}`, {
      first_failed_at: failure.at,
      total: 1,
      entries: [failure],
    });
    const { record } = await adapter.store.get(runId);
    return record.drive_failures?.entries[0];
  };
  cases.push(
    {
      law: 'DRIVE_FAILURE_KEEPS_MODEL_TEXT',
      name: "a drive failure written with its model calls' texts reads back with them exactly: dropped_messages, a text cut after a multi-byte character, a text holding U+0000, and a request with no id or reply",
      run: async () => {
        const entry = await failureRoundTrip('texts', TCK_FAILURE_TEXT);
        if (!isDeepStrictEqual(entry?.model_text, TCK_FAILURE_TEXT)) {
          throw new Error(
            `DRIVE_FAILURE_KEEPS_MODEL_TEXT: a drive failure's model_text must read back exactly as written; ${describeModelText(entry?.model_text)} read back, ${describeModelText(TCK_FAILURE_TEXT)} written`,
          );
        }
      },
    },
    {
      law: 'DRIVE_FAILURE_KEEPS_MODEL_TEXT',
      name: 'a drive failure written with the marker that the provider reported no texts reads back with it',
      run: async () => {
        const marker: DriveFailureModelText = { recorded: false, why: 'provider_did_not_report' };
        const entry = await failureRoundTrip('marker', marker);
        if (!isDeepStrictEqual(entry?.model_text, marker)) {
          throw new Error(
            `DRIVE_FAILURE_KEEPS_MODEL_TEXT: a drive failure's model_text marker must read back as written; ${JSON.stringify(entry?.model_text)} read back, ${JSON.stringify(marker)} written`,
          );
        }
      },
    },
    {
      law: 'DRIVE_FAILURE_KEEPS_MODEL_TEXT',
      name: 'a drive failure written without model_text reads back without it',
      run: async () => {
        const entry = await failureRoundTrip('absent', undefined);
        if (entry === undefined || 'model_text' in entry) {
          throw new Error(
            `DRIVE_FAILURE_KEEPS_MODEL_TEXT: a drive failure written without model_text must read back without it; read back ${entry === undefined ? 'no entry' : JSON.stringify(entry.model_text)}`,
          );
        }
      },
    },
    failureListingCase(
      adapter,
      'a listing leaves the texts out of every drive failure of a seven-entry ring, every other value as get reads it',
      async () => {
        const texted = [true, true, true, true, true, true, true];
        const { tag, runId } = await runWithFailures(adapter, 'seven', {
          ...ringOf(adapter, texted),
          total: 9,
        });
        const { record: stored } = await adapter.store.get(runId);
        const listed = await listedRun(adapter, tag, runId);
        const want = JSON.stringify(withoutTexts(stored));
        const got = JSON.stringify(listed?.record);
        if (got !== want || textKeyCount(listed?.record) !== 0 || textKeyCount(stored) !== 7) {
          throw new Error(
            `DRIVE_FAILURE_KEEPS_MODEL_TEXT: scanListed must give run ${runId} as get reads it with model_text left out of all 7 drive failures, and get must still read the 7 texts; the listing holds ${textKeyCount(listed?.record)} texts and get ${textKeyCount(stored)}; scanListed gave ${got ?? 'no such run'}, want ${want}`,
          );
        }
      },
    ),
    failureListingCase(
      adapter,
      'a listing gives a run with no drive failures, and one with an empty ring, exactly as get reads them',
      async () => {
        const rings: Array<[string, RunRecord['drive_failures']]> = [
          ['none', undefined],
          ['empty', { first_failed_at: '2026-01-01T00:00:10.000Z', total: 0, entries: [] }],
        ];
        for (const [what, ring] of rings) {
          const { tag, runId } = await runWithFailures(adapter, what, ring);
          const { record: stored } = await adapter.store.get(runId);
          const listed = await listedRun(adapter, tag, runId);
          const want = JSON.stringify(stored);
          const got = JSON.stringify(listed?.record);
          if (got !== want) {
            throw new Error(
              `DRIVE_FAILURE_KEEPS_MODEL_TEXT: scanListed must give run ${runId} (${what === 'none' ? 'no drive failures' : 'an empty ring'}) exactly as get reads it; scanListed gave ${got ?? 'no such run'}, want ${want}`,
            );
          }
        }
      },
    ),
  );

  // Q1 (#592) unit a — EVIDENCE_KEEPS_FAILURE_WORDS. Always active: every store round-trips evidence.
  // A failed attempt's four words read back exactly as written; an entry written without them reads
  // back without them — a store never makes a word up (an older entry's absence is its reader's cue).
  cases.push({
    law: 'EVIDENCE_KEEPS_FAILURE_WORDS',
    name: 'an entry written with error_code, error_category, agent_action and stop_reason reads back with all four unchanged, and one written without them reads back without them',
    run: async () => {
      const { record: run } = await adapter.store.create({
        workflowId: `tck-failure-words-${Math.random().toString(36).slice(2)}`,
        workflowVersion: 1,
        params: {},
      });
      const base: EvidenceSnapshot = {
        step_id: adapter.stepName,
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:00:01.000Z',
        duration_ms: 1,
        input_summary: {},
        output_summary: {},
        status: 'error',
        error: 'tck failure',
        evidence_hash: 'tck-failure-words',
      };
      const words = {
        error_code: 'STEP_TIMEOUT',
        error_category: 'ENGINE',
        agent_action: 'report_to_user',
        stop_reason: 'total_timeout',
      } as const satisfies Pick<
        EvidenceSnapshot,
        'error_code' | 'error_category' | 'agent_action' | 'stop_reason'
      >;
      await adapter.store.update({
        ...run,
        evidence: [{ ...base, ...words }, { ...base }],
      });
      const { record: reread } = await adapter.store.get(run.id);
      const pick = (e: EvidenceSnapshot | undefined) =>
        Object.fromEntries(
          (['error_code', 'error_category', 'agent_action', 'stop_reason'] as const)
            .filter((k) => e !== undefined && k in e)
            .map((k) => [k, e![k]]),
        );
      const wrote = JSON.stringify(words);
      const read = JSON.stringify(pick(reread.evidence[0]));
      if (read !== wrote) {
        throw new Error(
          `EVIDENCE_KEEPS_FAILURE_WORDS: a store must round-trip a failed entry's four words: wrote ` +
            `${wrote}, read back ${read}`,
        );
      }
      const without = JSON.stringify(pick(reread.evidence[1]));
      if (without !== '{}') {
        throw new Error(
          `EVIDENCE_KEEPS_FAILURE_WORDS: an entry written without the four words must read back ` +
            `without them; read back ${without}`,
        );
      }
    },
  });

  // Gap 2, unit (i-a) — RECORD_KEEPS_MODEL_ATTEMPTS. The round trips are always active: every store
  // round-trips evidence and the drive-failure ring. The listing case needs `scanListed`.
  const wroteAttempts = JSON.stringify(TCK_MODEL_FIELDS);
  cases.push(
    {
      law: 'RECORD_KEEPS_MODEL_ATTEMPTS',
      name: 'an evidence entry and a drive-failure entry written with model_attempts read back from get with it unchanged',
      run: async () => {
        const { runId } = await runWithAttempts(adapter, 'get', true);
        const { record } = await adapter.store.get(runId);
        const read = attemptsOf(record);
        if (read.evidence !== wroteAttempts || read.failure !== wroteAttempts) {
          throw new Error(
            `RECORD_KEEPS_MODEL_ATTEMPTS: get must read model_attempts and model_choice back as written on both entries; wrote ${wroteAttempts}, read back ${read.evidence} (evidence) and ${read.failure} (drive failure)`,
          );
        }
      },
    },
    {
      law: 'RECORD_KEEPS_MODEL_ATTEMPTS',
      name: 'an update that keeps both entries model_attempts unchanged is accepted, and both still read back with it',
      run: async () => {
        const { runId } = await runWithAttempts(adapter, 'update', true);
        const { record } = await adapter.store.get(runId);
        const refusal = await refusalOf(() => adapter.store.update({ ...record }));
        const { record: reread } = await adapter.store.get(runId);
        const read = attemptsOf(reread);
        if (
          refusal !== undefined ||
          read.evidence !== wroteAttempts ||
          read.failure !== wroteAttempts
        ) {
          throw new Error(
            `RECORD_KEEPS_MODEL_ATTEMPTS: an update that keeps model_attempts and model_choice unchanged must be accepted and keep it; ${refusal === undefined ? 'accepted' : `refused (${String(refusal)})`}, then read back ${read.evidence} (evidence) and ${read.failure} (drive failure), wrote ${wroteAttempts}`,
          );
        }
      },
    },
    {
      law: 'RECORD_KEEPS_MODEL_ATTEMPTS',
      name: 'an evidence entry and a drive-failure entry written without model_attempts read back without it, never with a list the store made up',
      run: async () => {
        const { runId } = await runWithAttempts(adapter, 'absent', false);
        const { record } = await adapter.store.get(runId);
        const read = attemptsOf(record);
        if (read.evidence !== 'absent' || read.failure !== 'absent') {
          throw new Error(
            `RECORD_KEEPS_MODEL_ATTEMPTS: entries written without model_attempts and model_choice must read back without them; read back ${read.evidence} (evidence) and ${read.failure} (drive failure)`,
          );
        }
      },
    },
    attemptsListingCase(
      adapter,
      'a listing keeps model_attempts on the evidence entry and the drive-failure entry, as get reads it',
      async () => {
        const { tag, runId } = await runWithAttempts(adapter, 'listing', true);
        const listed = await listedRun(adapter, tag, runId);
        const read = attemptsOf(listed?.record);
        if (read.evidence !== wroteAttempts || read.failure !== wroteAttempts) {
          throw new Error(
            `RECORD_KEEPS_MODEL_ATTEMPTS: scanListed must keep model_attempts and model_choice on both entries; wrote ${wroteAttempts}, listed ${listed === undefined ? 'no such run' : `${read.evidence} (evidence) and ${read.failure} (drive failure)`}`,
          );
        }
      },
    ),
  );

  // Gap 2, unit (ii-a) — EVIDENCE_KEEPS_FAILURE_KIND. The round trips are always active: every store
  // round-trips evidence. The listing case needs `scanListed`.
  const wroteKind = JSON.stringify('permanent');
  const kindListing = (name: string, run: () => Promise<void>): RunStoreFidelityContractCase =>
    typeof adapter.store.scanListed !== 'function'
      ? {
          law: 'EVIDENCE_KEEPS_FAILURE_KIND',
          name: `SKIPPED — store has no scanListed: ${name}`,
          skipped: true,
          run: async () => {
            // Intentional no-op — see the case name for why.
          },
        }
      : { law: 'EVIDENCE_KEEPS_FAILURE_KIND', name, run };
  cases.push(
    {
      law: 'EVIDENCE_KEEPS_FAILURE_KIND',
      name: 'an evidence entry written with diagnostics.failure_kind reads back from get with it unchanged',
      run: async () => {
        const { runId } = await runWithFailureKind(adapter, 'get', true);
        const { record } = await adapter.store.get(runId);
        const read = failureKindOf(record);
        if (read !== wroteKind) {
          throw new Error(
            `EVIDENCE_KEEPS_FAILURE_KIND: get must read diagnostics.failure_kind back as written; wrote ${wroteKind}, read back ${read}`,
          );
        }
      },
    },
    {
      law: 'EVIDENCE_KEEPS_FAILURE_KIND',
      name: 'an update that keeps the entry diagnostics.failure_kind unchanged is accepted, and it still reads back with it',
      run: async () => {
        const { runId } = await runWithFailureKind(adapter, 'update', true);
        const { record } = await adapter.store.get(runId);
        const refusal = await refusalOf(() => adapter.store.update({ ...record }));
        const read = failureKindOf((await adapter.store.get(runId)).record);
        if (refusal !== undefined || read !== wroteKind) {
          throw new Error(
            `EVIDENCE_KEEPS_FAILURE_KIND: an update that keeps diagnostics.failure_kind unchanged must be accepted and keep it; ${refusal === undefined ? 'accepted' : `refused (${String(refusal)})`}, then read back ${read}, wrote ${wroteKind}`,
          );
        }
      },
    },
    {
      law: 'EVIDENCE_KEEPS_FAILURE_KIND',
      name: 'an evidence entry written without diagnostics.failure_kind reads back without it, never with a kind the store made up',
      run: async () => {
        const { runId } = await runWithFailureKind(adapter, 'absent', false);
        const read = failureKindOf((await adapter.store.get(runId)).record);
        if (read !== 'absent') {
          throw new Error(
            `EVIDENCE_KEEPS_FAILURE_KIND: an entry written without diagnostics.failure_kind must read back without it; read back ${read}`,
          );
        }
      },
    },
    kindListing(
      'a listing keeps diagnostics.failure_kind on the evidence entry, as get reads it',
      async () => {
        const { tag, runId } = await runWithFailureKind(adapter, 'listing', true);
        const listed = await listedRun(adapter, tag, runId);
        const read = failureKindOf(listed?.record);
        if (read !== wroteKind) {
          throw new Error(
            `EVIDENCE_KEEPS_FAILURE_KIND: scanListed must keep diagnostics.failure_kind; wrote ${wroteKind}, listed ${listed === undefined ? 'no such run' : read}`,
          );
        }
      },
    ),
  );

  // #828 unit 2c — EVIDENCE_KEEPS_CODE_SOURCE. The round trips are always active: every store
  // round-trips evidence. The listing case needs `scanListed`.
  const codeSourceListing = (
    name: string,
    run: () => Promise<void>,
  ): RunStoreFidelityContractCase =>
    typeof adapter.store.scanListed !== 'function'
      ? {
          law: 'EVIDENCE_KEEPS_CODE_SOURCE',
          name: `SKIPPED — store has no scanListed: ${name}`,
          skipped: true,
          run: async () => {
            // Intentional no-op — see the case name for why.
          },
        }
      : { law: 'EVIDENCE_KEEPS_CODE_SOURCE', name, run };
  cases.push(
    {
      law: 'EVIDENCE_KEEPS_CODE_SOURCE',
      name: 'evidence entries written with code_source, one of each form, read back from get with it field for field',
      run: async () => {
        const { runId } = await runWithCodeSource(adapter, 'get', true);
        const wrong = codeSourceMismatches((await adapter.store.get(runId)).record, true);
        if (wrong.length > 0) {
          throw new Error(
            `EVIDENCE_KEEPS_CODE_SOURCE: get must read each entry's code_source back as written; read back ${wrong.join('; ')}`,
          );
        }
      },
    },
    {
      law: 'EVIDENCE_KEEPS_CODE_SOURCE',
      name: 'an update that keeps the entries code_source unchanged is accepted, and they still read back with it',
      run: async () => {
        const { runId } = await runWithCodeSource(adapter, 'update', true);
        const { record } = await adapter.store.get(runId);
        const refusal = await refusalOf(() => adapter.store.update({ ...record }));
        const wrong = codeSourceMismatches((await adapter.store.get(runId)).record, true);
        if (refusal !== undefined || wrong.length > 0) {
          throw new Error(
            `EVIDENCE_KEEPS_CODE_SOURCE: an update that keeps code_source unchanged must be accepted and keep it; ${refusal === undefined ? 'accepted' : `refused (${String(refusal)})`}, then read back ${wrong.length === 0 ? 'as written' : wrong.join('; ')}`,
          );
        }
      },
    },
    {
      law: 'EVIDENCE_KEEPS_CODE_SOURCE',
      name: 'evidence entries written without code_source read back without it, never with one the store made up',
      run: async () => {
        const { runId } = await runWithCodeSource(adapter, 'absent', false);
        const wrong = codeSourceMismatches((await adapter.store.get(runId)).record, false);
        if (wrong.length > 0) {
          throw new Error(
            `EVIDENCE_KEEPS_CODE_SOURCE: an entry written without code_source must read back without it; read back ${wrong.join('; ')}`,
          );
        }
      },
    },
    codeSourceListing(
      'a listing keeps code_source on each evidence entry, as get reads it',
      async () => {
        const { tag, runId } = await runWithCodeSource(adapter, 'listing', true);
        const listed = await listedRun(adapter, tag, runId);
        const wrong = codeSourceMismatches(listed?.record, true);
        if (wrong.length > 0) {
          throw new Error(
            `EVIDENCE_KEEPS_CODE_SOURCE: scanListed must keep each entry's code_source; listed ${wrong.join('; ')}`,
          );
        }
      },
    ),
  );

  // RECORD_KEEPS_WORKFLOW_VERSION. Active only for a store that declares `definition`.
  const versionCase =
    'a run created with its definition names that text after a claim, a settle and an update, and its entry keeps its own';
  cases.push(
    declaredFields.has('definition')
      ? {
          law: 'RECORD_KEEPS_WORKFLOW_VERSION',
          name: versionCase,
          run: async () => {
            const { store, definition, stepName } = adapter;
            const own = { hash: workflowVersionOf(definition).hash, origin: 'start' };
            // Another text than the run's, as an entry made before the run was held can name.
            const newer = workflowVersionOf({
              ...definition,
              version: definition.version + 1,
            }).hash;
            const check = async (after: string, entries: readonly string[]): Promise<RunRecord> => {
              const { record } = await store.get(run.id);
              const read = [record.definition, record.evidence.map((e) => e.definition_hash)];
              if (!isDeepStrictEqual(read, [own, entries])) {
                throw new Error(
                  `RECORD_KEEPS_WORKFLOW_VERSION: after ${after}, the run must name its text and its entries ` +
                    `theirs: ${JSON.stringify([own, entries])}; read back ${JSON.stringify(read)}`,
                );
              }
              return record;
            };
            const { record: run } = await store.create({
              workflowId: definition.id,
              workflowVersion: definition.version,
              params: {},
              definition,
            });
            await check('the create', []);
            const { record: claimed } = await store.claimStep(run.id, stepName, definition);
            await check('a claim', []);
            const token = claimed.claims?.[stepName]?.token;
            const entry: EvidenceSnapshot = {
              step_id: stepName,
              started_at: '2026-01-01T00:00:00.000Z',
              completed_at: '2026-01-01T00:00:00.000Z',
              duration_ms: 0,
              input_summary: {},
              output_summary: {},
              status: 'success',
              evidence_hash: 'tck-workflow-version',
              definition_hash: newer,
            };
            await store.settleStep(
              run.id,
              {
                kind: 'settle_step',
                step: stepName,
                outcome: 'complete',
                ...(token !== undefined ? { claimToken: token } : {}),
                evidence: [entry],
              },
              definition,
            );
            await store.update({ ...(await check('a settle', [newer])) });
            await check('an update', [newer]);
          },
        }
      : {
          law: 'RECORD_KEEPS_WORKFLOW_VERSION',
          name: `SKIPPED — store does not declare 'definition' in persistedRunRecordFields: ${versionCase}`,
          skipped: true,
          run: async () => {
            // Intentional no-op — see the case name for why.
          },
        },
  );

  const renameCase =
    'a move that renames a step names it anew in the run, never in its history, and a later step takes the old name';
  const keepsMoves = declaredFields.has('definition');
  cases.push({
    law: 'MOVE_RENAMES_STEPS',
    name: keepsMoves
      ? renameCase
      : `SKIPPED — store does not declare 'definition' in persistedRunRecordFields: ${renameCase}`,
    ...(keepsMoves ? {} : { skipped: true }),
    run: async () => {
      if (keepsMoves) await assertRenamedStepsKept(adapter.store);
    },
  });

  // RECORD_KEEPS_PROJECT_CODE. Active only for a store that declares `project_code`.
  const codeCase =
    'a run created with the code it was started with names it, unchanged, after a claim, a settle and an update';
  cases.push(
    declaredFields.has('project_code')
      ? {
          law: 'RECORD_KEEPS_PROJECT_CODE',
          name: codeCase,
          run: async () => {
            const { store, definition, stepName } = adapter;
            for (const code of [
              { hash: 'c0de'.repeat(16), kept: true },
              { kept: false, why: 'tck-a-later-reason' },
            ] as const) {
              const { record: run } = await store.create({
                workflowId: definition.id,
                workflowVersion: definition.version,
                params: {},
                definition,
                projectCode: code,
              });
              const check = async (after: string): Promise<RunRecord> => {
                const { record } = await store.get(run.id);
                if (!isDeepStrictEqual(record.project_code, code)) {
                  throw new Error(
                    `RECORD_KEEPS_PROJECT_CODE: after ${after}, project_code must be ` +
                      `${JSON.stringify(code)}; read back ${JSON.stringify(record.project_code)}`,
                  );
                }
                return record;
              };
              await check('the create');
              const { record: claimed } = await store.claimStep(run.id, stepName, definition);
              await check('a claim');
              const token = claimed.claims?.[stepName]?.token;
              await store.settleStep(
                run.id,
                {
                  kind: 'settle_step',
                  step: stepName,
                  outcome: 'complete',
                  ...(token !== undefined ? { claimToken: token } : {}),
                  evidence: [],
                },
                definition,
              );
              await store.update({ ...(await check('a settle')) });
              await check('an update');
            }
          },
        }
      : {
          law: 'RECORD_KEEPS_PROJECT_CODE',
          name: `SKIPPED — store does not declare 'project_code' in persistedRunRecordFields: ${codeCase}`,
          skipped: true,
          run: async () => {
            // Intentional no-op — see the case name for why.
          },
        },
  );
  if (declaredFields.has('project_code') && declaredFields.has('definition')) {
    cases.push({
      law: 'RECORD_KEEPS_PROJECT_CODE',
      name: 'a move to another version leaves project_code; one that brings other code, or none, writes it, and says so in moves',
      run: async () => {
        const { store, definition } = adapter;
        const newer = { ...definition, version: definition.version + 1 };
        const began = { hash: 'c0de'.repeat(16), kept: true } as const;
        const todays = { hash: 'feed'.repeat(16), kept: true } as const;
        const { record: run } = await store.create({
          workflowId: definition.id,
          workflowVersion: definition.version,
          params: {},
          definition,
          projectCode: began,
        });
        const read: unknown[] = [];
        for (const brings of [undefined, { to: todays }, {}]) {
          const { version } = (await store.get(run.id)).record;
          await store.settleStep(
            run.id,
            {
              kind: 'move_run',
              expected_version: version,
              door: 'realm_run_move',
              ...(brings !== undefined ? { project_code: brings } : {}),
            },
            newer,
          );
          const { record } = await store.get(run.id);
          read.push([record.project_code, record.moves?.at(-1)?.project_code]);
        }
        const want = [
          [began, undefined],
          [todays, { from: began, to: todays }],
          [undefined, { from: todays }],
        ];
        if (!isDeepStrictEqual(read, want)) {
          throw new Error(
            `RECORD_KEEPS_PROJECT_CODE: after three moves (another version; other code; no code), ` +
              `project_code and the move's own project_code must be ${JSON.stringify(want)}; ` +
              `read back ${JSON.stringify(read)}`,
          );
        }
      },
    });
  }

  // RECORD_KEEPS_WORKFLOW_CONTEXT. Active only for a store that declares `workflow_context_added`.
  const keepsTexts = declaredFields.has('workflow_context_added');
  const textsCase =
    'a create writes the texts of its files, and refuseNew stops a new run but not a match';
  cases.push({
    law: 'RECORD_KEEPS_WORKFLOW_CONTEXT',
    name: keepsTexts
      ? textsCase
      : `SKIPPED — store does not declare 'workflow_context_added' in persistedRunRecordFields: ${textsCase}`,
    ...(keepsTexts ? {} : { skipped: true }),
    run: async () => {
      if (!keepsTexts) return;
      const { store, definition } = adapter;
      const texts = SAMPLE_VALUES.workflow_context_snapshots;
      const started = {
        workflowId: definition.id,
        workflowVersion: definition.version,
        params: {},
        definition,
        idempotencyKey: 'tck-texts',
        workflowContext: texts,
      };
      const { record: run } = await store.create(started);
      const { record } = await store.get(run.id);
      if (!isDeepStrictEqual(record.workflow_context_snapshots, texts)) {
        throw new Error(
          `RECORD_KEEPS_WORKFLOW_CONTEXT: after the create, workflow_context_snapshots must be ` +
            `${JSON.stringify(texts)}; read back ${JSON.stringify(record.workflow_context_snapshots)}`,
        );
      }
      const refuseNew = new WorkflowError('tck: no new run', {
        code: 'RESOURCE_FETCH_FAILED',
        category: 'RESOURCE',
        agentAction: 'report_to_user',
        retryable: false,
      });
      const matched = await store.create({ ...started, workflowContext: {}, refuseNew });
      const now = (await store.get(run.id)).record;
      if (matched.created || matched.record.id !== run.id || !isDeepStrictEqual(now, record)) {
        throw new Error(
          'RECORD_KEEPS_WORKFLOW_CONTEXT: a create with refuseNew whose key finds a run must return ' +
            'that run, unchanged',
        );
      }
      const answer: unknown = await store
        .create({ ...started, idempotencyKey: 'tck-texts-other', refuseNew })
        .catch((err: unknown) => err);
      if (answer !== refuseNew) {
        throw new Error(
          'RECORD_KEEPS_WORKFLOW_CONTEXT: a create with refuseNew that would make a new run must ' +
            `throw it; it answered ${JSON.stringify(answer)}`,
        );
      }
      const key = await store.resolveKey(definition.id, 'tck-texts-other');
      if (key.state === 'held') {
        throw new Error('RECORD_KEEPS_WORKFLOW_CONTEXT: a refused create must write no run');
      }
    },
  });

  if (declaredFields.has('definition')) {
    const { store, definition, stepName } = adapter;
    const newer = { ...definition, version: definition.version + 1 };
    const create = (own?: WorkflowDefinition) =>
      store.create({
        workflowId: definition.id,
        workflowVersion: definition.version,
        params: {},
        ...(own !== undefined ? { definition: own } : {}),
      });
    /** Throws unless `write` is refused as another version and leaves run `id` as it was. */
    const mustRefuse = async (id: string, what: string, write: () => Promise<unknown>) => {
      const { record: before } = await store.get(id);
      const said = await write().then(
        () => 'accepted',
        (err: unknown) => (err instanceof WorkflowError ? err.code : String(err)),
      );
      const wrote = !isDeepStrictEqual((await store.get(id)).record, before);
      if (said !== 'STATE_WORKFLOW_VERSION_MISMATCH' || wrote) {
        throw new Error(
          `RECORD_KEEPS_WORKFLOW_VERSION: ${what} that brings another version than the run is held to ` +
            `must be refused with STATE_WORKFLOW_VERSION_MISMATCH and write nothing: ${said}, ` +
            `${wrote ? 'and the record changed' : 'nothing written'}`,
        );
      }
    };
    cases.push(
      {
        law: 'RECORD_KEEPS_WORKFLOW_VERSION',
        name: 'a claim and a settle that bring another version than the run is held to are refused, and nothing is written',
        run: async () => {
          const { record: run } = await create(definition);
          await mustRefuse(run.id, 'a claim', () => store.claimStep(run.id, stepName, newer));
          const { record: claimed } = await store.claimStep(run.id, stepName, definition);
          const token = claimed.claims?.[stepName]?.token;
          await mustRefuse(run.id, 'a settle', () =>
            store.settleStep(
              run.id,
              {
                kind: 'settle_step',
                step: stepName,
                outcome: 'complete',
                ...(token !== undefined ? { claimToken: token } : {}),
                evidence: [],
              },
              newer,
            ),
          );
        },
      },
      {
        law: 'RECORD_KEEPS_WORKFLOW_VERSION',
        name: 'a move brings the run to another version and is kept in `moves`; one judged at another version of the record writes nothing',
        run: async () => {
          const { record: judged } = await create(definition);
          const { record: run } = await store.update({ ...judged });
          const move = (expected_version: number) =>
            store.settleStep(
              run.id,
              { kind: 'move_run', expected_version, door: 'realm_run_move' },
              newer,
            );
          const late = await move(judged.version).then(
            () => 'accepted',
            (err: unknown) => (err instanceof WorkflowError ? err.code : String(err)),
          );
          const { record: after } = await store.get(run.id);
          if (late !== 'STATE_SNAPSHOT_MISMATCH' || !isDeepStrictEqual(after, run)) {
            throw new Error(
              `RECORD_KEEPS_WORKFLOW_VERSION: a move judged at another version of the record must be ` +
                `refused with STATE_SNAPSHOT_MISMATCH and write nothing: ${late}, ` +
                `${isDeepStrictEqual(after, run) ? 'nothing written' : 'and the record changed'}`,
            );
          }
          await move(run.version);
          const { definition: held, moves } = (await store.get(run.id)).record;
          const at = held?.at;
          const to = workflowVersionOf(newer).hash;
          const from = workflowVersionOf(definition).hash;
          const want = [{ from, to, at, door: 'realm_run_move' }];
          if (
            typeof at !== 'string' ||
            !isDeepStrictEqual(held, { hash: to, origin: 'move', at }) ||
            !isDeepStrictEqual(moves, want)
          ) {
            throw new Error(
              `RECORD_KEEPS_WORKFLOW_VERSION: a move must hold the run to the version it brings, origin ` +
                `'move', and add its entry to moves; read back ${JSON.stringify({ definition: held, moves })}`,
            );
          }
        },
      },
      {
        law: 'RECORD_KEEPS_WORKFLOW_VERSION',
        name: 'a run created without a definition is held to the version its first claim brings',
        run: async () => {
          const { record: run } = await create();
          await store.claimStep(run.id, stepName, newer);
          const { definition: held } = (await store.get(run.id)).record;
          const { hash } = workflowVersionOf(newer);
          if (held?.hash !== hash || held.origin !== 'first_use' || typeof held.at !== 'string') {
            throw new Error(
              `RECORD_KEEPS_WORKFLOW_VERSION: the first claim must hold the run to the version it brings, ` +
                `{ hash: '${hash}', origin: 'first_use', at }; read back ${JSON.stringify(held)}`,
            );
          }
        },
      },
    );
  }

  // Q1 (#592), unit f2 — CLAIM_KEEPS_DEADLINE_CAUSE. Active only for a store that keeps claims, as
  // CLAIM_NAMES_HOLDER is; a store that keeps none is told so by a skipped case.
  if (adapter.store.persistsClaims === true) {
    for (const { shape, cause, definition } of DEADLINE_CAUSE_SHAPES) {
      cases.push({
        law: 'CLAIM_KEEPS_DEADLINE_CAUSE',
        name:
          cause === undefined
            ? `a claim on ${shape} carries a string deadline and no deadline_absent — returned and re-read`
            : `a claim on ${shape} carries deadline null and deadline_absent '${cause}' — returned and re-read`,
        run: async () => {
          const { record: run } = await adapter.store.create({
            workflowId: `${definition.id}-${Math.random().toString(36).slice(2)}`,
            workflowVersion: 1,
            params: {},
          });
          const { record: claimed } = await adapter.store.claimStep(run.id, 'work', definition);
          assertDeadlineCause(claimed, 'work', shape, cause, 'the returned record');
          assertDeadlineCause(
            (await adapter.store.get(run.id)).record,
            'work',
            shape,
            cause,
            'a re-read of the stored record',
          );
        },
      });
    }
  } else {
    cases.push({
      law: 'CLAIM_KEEPS_DEADLINE_CAUSE',
      name: "SKIPPED — store does not declare 'persistsClaims': a claim's deadline cause",
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    });
  }

  if (adapter.store.persistsClaims === true) {
    cases.push({
      law: 'CLAIM_KEEPS_MODEL_WAIT',
      name: 'a claim keeps the wait for its model that an update writes, and loses it with the next',
      run: () => assertModelWaitKept(adapter),
    });
  } else {
    cases.push({
      law: 'CLAIM_KEEPS_MODEL_WAIT',
      name: "SKIPPED — store does not declare 'persistsClaims': a claim's wait for its model",
      skipped: true,
      run: async () => {
        // Intentional no-op — see the case name for why.
      },
    });
  }

  cases.push({
    law: 'STORE_RELEASE_LINE_TRUE',
    name: "the store's declared release line is the line of its own refusal (get of a missing run)",
    run: () =>
      storeReleaseLineLaw(adapter.store, () =>
        adapter.store.get('store-release-line-true-missing-run'),
      ),
  });

  // Gap 3, unit 2c — the memory laws, for a store that keeps memory (`RunStore.memory`); every case
  // is skipped for a store with none (`memoryCase`). The rows a store must hold are core's
  // `memoryRowsOf`'s, from the entries as the case wrote them, never from what the store reads back.
  const offer = (customer: string, expiresAt: string, extra: { choice?: string } = {}) => ({
    as: 'offers',
    key: { customer_email: customer },
    expires_at: expiresAt,
    ...extra,
  });
  const ROW = 'MEMORY_ROW_PER_STAMP';
  cases.push(
    memoryCase(
      adapter,
      ROW,
      'a run written by update gets one row per remembered entry, the row core derives, in seq order, and none for an entry with a not-remembered stamp or none',
      async () => {
        const run = await memoryRun(adapter, 'update');
        const times = memoryEntryTimes(adapter.store, 30);
        const evidence = [
          memoryEntry(adapter.stepName, times, {
            remembered: {
              ...offer('a@example.test', times.expires_at),
              key: { customer_email: 'a@example.test', order: '42' },
              value: { rung: 2, note: { lines: ['x', 'y'] } },
            },
          }),
          memoryEntry(adapter.stepName, times, {
            remembered: { as: 'offers', not_remembered: 'key_absent', key_name: 'customer_email' },
          }),
          memoryEntry(adapter.stepName, times),
          memoryEntry(adapter.stepName, times, {
            output_summary: { rung: 3 },
            remembered: offer('b@example.test', times.expires_at),
          }),
        ];
        const want = memoryRowsWanted(ROW, run, evidence, 0);
        await adapter.store.update({ ...run, evidence });
        await assertMemoryRows(adapter, ROW, run.id, want, MEMORY_ROW_RULE);
      },
    ),
    memoryCase(
      adapter,
      ROW,
      'rowsOfRun gives [] for a run with no remembered entry and for a run id the store never held',
      async () => {
        const run = await memoryRun(adapter, 'none');
        const times = memoryEntryTimes(adapter.store, 30);
        const evidence = [
          memoryEntry(adapter.stepName, times, {
            remembered: { as: 'offers', not_remembered: 'key_absent', key_name: 'customer_email' },
          }),
          memoryEntry(adapter.stepName, times),
        ];
        const want = memoryRowsWanted(ROW, run, evidence, 0);
        await adapter.store.update({ ...run, evidence });
        await assertMemoryRows(adapter, ROW, run.id, want, MEMORY_ROW_RULE);
        await assertMemoryRows(adapter, ROW, mintTag('memory-never-held'), [], MEMORY_ROW_RULE);
      },
    ),
    memoryCase(
      adapter,
      ROW,
      "a gate answer's row, written after the entry its question opened on, names that entry's supplier",
      async () => {
        const run = await memoryRun(adapter, 'gated');
        const times = memoryEntryTimes(adapter.store, 30);
        const supplier = 'agent';
        const opened = [memoryEntry(adapter.stepName, times, { supplied_by: supplier })];
        const before = memoryRowsWanted(ROW, run, opened, 0);
        const { record: written } = await adapter.store.update({ ...run, evidence: opened });
        const answered = [
          ...opened,
          memoryEntry(adapter.stepName, times, {
            kind: 'gate_response',
            output_summary: { choice: 'approve' },
            remembered: offer('c@example.test', times.expires_at, { choice: 'approve' }),
          }),
        ];
        const added = memoryRowsWanted(ROW, run, answered, opened.length);
        // The oracle's row for the answer must carry the supplier this case wrote on the entry the
        // question opened on, compared with that written value (core's own test pins the rule).
        // Should core's rule change, the case fails here and never silently stops catching a
        // store that loses the supplier.
        const answer = added[0];
        if (answer?.supplied_by !== supplier) {
          throw new Error(
            `${ROW}: run ${run.id}, entry ${opened.length}: core's memoryRowsOf must give the gate answer's row the supplier the case wrote on the entry its question opened on ('${supplier}'), so the case can catch a store that loses it; core gives ${answer?.supplied_by === undefined ? 'none' : JSON.stringify(answer.supplied_by)}`,
          );
        }
        await adapter.store.update({ ...written, evidence: answered });
        await assertMemoryRows(adapter, ROW, run.id, [...before, ...added], MEMORY_ROW_RULE);
      },
    ),
    memoryCase(
      adapter,
      ROW,
      "a second write of the same run adds only its new entry's row, and the earlier rows read back unchanged",
      async () => {
        const run = await memoryRun(adapter, 'second-write');
        const times = memoryEntryTimes(adapter.store, 30);
        const first = [
          memoryEntry(adapter.stepName, times, {
            remembered: { ...offer('d@example.test', times.expires_at), value: { rung: 1 } },
          }),
        ];
        const earlier = memoryRowsWanted(ROW, run, first, 0);
        const { record: written } = await adapter.store.update({ ...run, evidence: first });
        await assertMemoryRows(adapter, ROW, run.id, earlier, MEMORY_ROW_RULE);
        // The new entry remembers the same memory and key with a new value: core gives each entry
        // its own row, so a store that keeps one row per memory and key fails here.
        const second = [
          ...first,
          memoryEntry(adapter.stepName, times, {
            remembered: { ...offer('d@example.test', times.expires_at), value: { rung: 2 } },
          }),
        ];
        const added = memoryRowsWanted(ROW, run, second, first.length);
        await adapter.store.update({ ...written, evidence: second });
        await assertMemoryRows(adapter, ROW, run.id, [...earlier, ...added], MEMORY_ROW_RULE);
      },
    ),
    memoryCase(
      adapter,
      ROW,
      "a step claimed and settled through settleStep gets its remembered entry's row, after the rows the run already held",
      async () => {
        const run = await memoryRun(adapter, 'settle');
        const times = memoryEntryTimes(adapter.store, 30);
        const stored = [
          memoryEntry('tck-earlier', times, {
            remembered: offer('f@example.test', times.expires_at),
          }),
        ];
        const earlier = memoryRowsWanted(ROW, run, stored, 0);
        await adapter.store.update({ ...run, evidence: stored });
        const { record: claimed } = await adapter.store.claimStep(
          run.id,
          adapter.stepName,
          adapter.definition,
        );
        const token = claimed.claims?.[adapter.stepName]?.token;
        const settled = memoryEntry(adapter.stepName, times, {
          remembered: offer('g@example.test', times.expires_at),
        });
        const delta: SettlementDelta = {
          kind: 'settle_step',
          step: adapter.stepName,
          outcome: 'complete',
          ...(token !== undefined ? { claimToken: token } : {}),
          evidence: [settled],
        };
        const result = await adapter.store.settleStep(run.id, delta, adapter.definition);
        if (!result.applied) {
          throw new Error(
            `${ROW}: run ${run.id}: the settle of step '${adapter.stepName}' must apply, so that it writes its entry; it was refused (${result.reason})`,
          );
        }
        const added = memoryRowsWanted(ROW, run, [...stored, settled], stored.length);
        await assertMemoryRows(adapter, ROW, run.id, [...earlier, ...added], MEMORY_ROW_RULE);
      },
    ),
    memoryCase(
      adapter,
      ROW,
      'a row names, in saved_by, the workflow whose run saved it: a run written by update, and an imported run when the adapter gives save',
      async () => {
        const run = await memoryRun(adapter, 'saved-by');
        const times = memoryEntryTimes(adapter.store, 30);
        const evidence = [
          memoryEntry(adapter.stepName, times, {
            remembered: offer('i@example.test', times.expires_at),
          }),
        ];
        await adapter.store.update({ ...run, evidence });
        const saved = [run];
        if (adapter.save !== undefined) {
          const { record, now } = await memoryImportRecord(adapter, 'saved-by-import');
          await adapter.save(record, now);
          saved.push(record);
        }
        for (const { id, workflow_id } of saved) {
          // The workflow is the case's own, not core's word for it: rowsOfRun is compared with it.
          const by = (await adapter.store.memory!.rowsOfRun(id)).map((row) => row.saved_by);
          if (by.length === 0 || by.some((saver) => saver !== workflow_id)) {
            throw new Error(
              `${ROW}: run ${id}: its row must name the workflow whose run saved it, '${workflow_id}', in saved_by; rowsOfRun returned ${JSON.stringify(by)}`,
            );
          }
        }
      },
    ),
    memoryCase(
      adapter,
      'MEMORY_OUTLIVES_PURGE',
      "an ended run's memory rows still read back after the adapter's purge deleted the run",
      async () => {
        const run = await memoryRun(adapter, 'purge');
        const times = memoryEntryTimes(adapter.store, 30);
        const evidence = [
          memoryEntry('tck-step', times, { remembered: offer('h@example.test', times.expires_at) }),
        ];
        const want = memoryRowsWanted('MEMORY_OUTLIVES_PURGE', run, evidence, 0);
        const { record: written } = await adapter.store.update({ ...run, evidence });
        await endRun(adapter.store, written);
        await adapter.purge!(run.id);
        await assertRowsForKey(
          adapter,
          'MEMORY_OUTLIVES_PURGE',
          `run ${run.id}: after the run's purge its row must still be read by key`,
          readAfter(run, 'h@example.test', new Date(times.completed_at), 1),
          want,
        );
        await assertMemoryRows(adapter, 'MEMORY_OUTLIVES_PURGE', run.id, want, MEMORY_PURGE_RULE);
      },
    ),
    memoryCase(
      adapter,
      'MEMORY_IMPORT_SKIPS_EXPIRED',
      'an import given now writes no row for an entry whose keep time had ended by then, and one for the entry kept after it',
      async () => {
        const { record, now } = await memoryImportRecord(adapter, 'import-now');
        const want = memoryRowsWanted('MEMORY_IMPORT_SKIPS_EXPIRED', record, record.evidence, 0, {
          now,
          expired: [0],
        });
        await adapter.save!(record, now);
        await assertMemoryRows(
          adapter,
          'MEMORY_IMPORT_SKIPS_EXPIRED',
          record.id,
          want,
          MEMORY_IMPORT_NOW_RULE,
        );
      },
    ),
    memoryCase(
      adapter,
      'MEMORY_IMPORT_SKIPS_EXPIRED',
      'an import without now writes a row for every remembered entry',
      async () => {
        // The same dates as the case given now: an import that fills the missing now from the
        // store's clock skips the first entry here.
        const { record } = await memoryImportRecord(adapter, 'import');
        const want = memoryRowsWanted('MEMORY_IMPORT_SKIPS_EXPIRED', record, record.evidence, 0);
        await adapter.save!(record);
        await assertMemoryRows(
          adapter,
          'MEMORY_IMPORT_SKIPS_EXPIRED',
          record.id,
          want,
          MEMORY_IMPORT_RULE,
        );
      },
    ),
  );

  // Gap 3, unit 3 — the read by key. The reading `now` is each case's own, so no case waits.
  const READ = 'MEMORY_READ_BY_KEY';
  cases.push(
    memoryCase(
      adapter,
      READ,
      "rowsForKey leaves out a row written before the window's start: kept 365 days, it is read 89 days later with a 90-day window and not 91 days later",
      async () => {
        const run = await memoryRun(adapter, 'window');
        const start = memoryReadStart(adapter);
        const want = await rememberEntries(adapter, run, start, [
          { customer: 'maria@example.test' },
        ]);
        const read = (days: number) => readAfter(run, 'maria@example.test', start, days);
        await assertRowsForKey(adapter, READ, 'read 89 days later, 90-day window', read(89), want);
        await assertRowsForKey(
          adapter,
          READ,
          "read with the window starting at the row's at",
          read(90),
          want,
        );
        await assertRowsForKey(adapter, READ, 'read 91 days later, 90-day window', read(91), []);
      },
    ),
    memoryCase(
      adapter,
      READ,
      "rowsForKey leaves out a row whose expires_at is not after the caller's now, and the row stays stored",
      async () => {
        const run = await memoryRun(adapter, 'keep');
        // Written 40 days ago and kept 30: past its time by the store's clock, so a store that
        // judges by its own clock, not the caller's now, fails the read 29 days after the write.
        const start = memoryReadStart(adapter, 40);
        const want = await rememberEntries(adapter, run, start, [
          { customer: 'maria@example.test', keptDays: 30 },
        ]);
        const read = (days: number) => readAfter(run, 'maria@example.test', start, days);
        await assertRowsForKey(adapter, READ, 'read 29 days later, kept 30', read(29), want);
        await assertRowsForKey(adapter, READ, 'read at the moment its time ends', read(30), []);
        await assertRowsForKey(adapter, READ, 'read 31 days later, kept 30', read(31), []);
        await assertMemoryRows(adapter, READ, run.id, want, MEMORY_ROW_RULE);
      },
    ),
    memoryCase(
      adapter,
      READ,
      "rowsForKey returns only the asked workflow's, memory's and key's rows, and none of the run left out",
      async () => {
        const first = await memoryRun(adapter, 'scope');
        const elsewhere = await memoryRun(adapter, 'scope-other-workflow');
        const { record: asking } = await adapter.store.create({
          workflowId: first.workflow_id,
          workflowVersion: 1,
          params: {},
        });
        const start = memoryReadStart(adapter);
        const marias = await rememberEntries(adapter, first, start, [
          { customer: 'maria@example.test' },
          { customer: 'dan@example.test' },
          { customer: 'maria@example.test', as: 'refunds' },
        ]);
        await rememberEntries(adapter, elsewhere, start, [{ customer: 'maria@example.test' }]);
        await rememberEntries(adapter, asking, start, [{ customer: 'maria@example.test' }]);
        const read = (customer: string) => ({
          ...readAfter(first, customer, start, 1),
          exclude_run_id: asking.id,
        });
        await assertRowsForKey(adapter, READ, "Maria's offers", read('maria@example.test'), [
          marias[0]!,
        ]);
        await assertRowsForKey(adapter, READ, "Dan's offers", read('dan@example.test'), [
          marias[1]!,
        ]);
        await assertRowsForKey(
          adapter,
          READ,
          'a key nothing was saved under',
          read('eve@example.test'),
          [],
        );
      },
    ),
    memoryCase(
      adapter,
      READ,
      'rowsForKey returns rows newest first, equal times by run id then seq, and at most limit',
      async () => {
        const one = await memoryRun(adapter, 'order');
        const { record: two } = await adapter.store.create({
          workflowId: one.workflow_id,
          workflowVersion: 1,
          params: {},
        });
        const [low, high] = one.id < two.id ? [one, two] : [two, one];
        const start = memoryReadStart(adapter);
        const maria = { customer: 'maria@example.test' };
        // Written in the opposite of the order they must come back in: the higher run id first, and
        // in the lower run the older entry before the two newer ones.
        const highRows = await rememberEntries(adapter, high, start, [{ ...maria, daysAfter: 2 }]);
        const lowRows = await rememberEntries(adapter, low, start, [
          maria,
          { ...maria, daysAfter: 2 },
          { ...maria, daysAfter: 2 },
        ]);
        const want = [lowRows[1]!, lowRows[2]!, highRows[0]!, lowRows[0]!];
        const read = readAfter(one, 'maria@example.test', start, 3);
        await assertRowsForKey(adapter, READ, 'all of the offers', read, want);
        await assertRowsForKey(
          adapter,
          READ,
          'a limit of 1',
          { ...read, limit: 1 },
          want.slice(0, 1),
        );
      },
    ),
    memoryCase(
      adapter,
      'MEMORY_PRIVATE_TO_WORKFLOW',
      "a read of one workflow's memory asked by another is refused, naming both; asked by its owner it returns the row",
      async () => {
        const law = 'MEMORY_PRIVATE_TO_WORKFLOW';
        const run = await memoryRun(adapter, 'support');
        const start = memoryReadStart(adapter);
        const want = await rememberEntries(adapter, run, start, [
          { customer: 'maria@example.test' },
        ]);
        const own = readAfter(run, 'maria@example.test', start, 1);
        await assertRowsForKey(adapter, law, 'asked by its owner', own, want);
        const asking = `${run.workflow_id}-refunds`;
        const answer = await adapter.store.memory!.rowsForKey({ ...own, asked_by: asking }).then(
          (rows) => `it returned ${JSON.stringify(rows)}`,
          (err: unknown) => err,
        );
        const { code, message } = (answer ?? {}) as { code?: unknown; message?: unknown };
        const named = (id: string): boolean => String(message).includes(`'${id}'`);
        if (code === 'STATE_MEMORY_NOT_SHARED' && named(asking) && named(run.workflow_id)) return;
        throw new Error(
          `${law}: asked by '${asking}' for the memory of '${run.workflow_id}', rowsForKey must reject with STATE_MEMORY_NOT_SHARED and name both; ${typeof answer === 'string' ? answer : `it rejected with ${String(code)}: ${String(message)}`}`,
        );
      },
    ),
  );

  // Gap 3, the reservation. Each case's days are its own, passed as `now`, so no case waits. The runs
  // are real ones: their steps are claimed and settled through the store.
  const RESERVED = 'MEMORY_RESERVED_BY_ONE_RUN';
  cases.push(
    memoryCase(
      adapter,
      RESERVED,
      'two runs that ask for one customer at the same moment: one holds the key, the other is told to wait and for which run; another customer is not held',
      async () => {
        const t = offerRuns(adapter);
        const ids = [await t.newRun(), await t.newRun()];
        const answers = await Promise.all(ids.map((id) => t.reserve(id, 0, 7)));
        const first = answers[0]!.outcome === 'reserved' ? 0 : 1;
        t.expectAnswer('the run that got it', answers[first]!, t.reserved(0, 7));
        t.expectAnswer('the other run', answers[1 - first]!, t.waiting(ids[first]!, 0, 7));
        const dan = await t.reserve(await t.newRun(), 0, 7, { customer: 'dan@example.test' });
        t.expectAnswer("Dan's run", dan, t.reserved(0, 7));
      },
    ),
    memoryCase(
      adapter,
      RESERVED,
      'a question still open holds the key; a no, which skips the send, frees it while the run goes on',
      async () => {
        const t = offerRuns(adapter);
        const [first, next] = [await t.newRun(), await t.newRun()];
        const answer = await t.ask(first);
        t.expectAnswer('the first run', await t.reserve(first, 0, 7), t.reserved(0, 7));
        const asked = await t.reserve(next, 1, 8);
        t.expectAnswer('while the question is open', asked, t.waiting(first, 0, 7));
        t.expectRun(await answer('no'), 'skipped', false);
        t.expectAnswer('after the no', await t.reserve(next, 1, 8), t.reserved(1, 8));
      },
    ),
    memoryCase(
      adapter,
      RESERVED,
      'a run that ended before its send started holds nothing',
      async () => {
        const t = offerRuns(adapter);
        const [first, next] = [await t.newRun(), await t.newRun()];
        t.expectAnswer('the first run', await t.reserve(first, 0, 7), t.reserved(0, 7));
        t.expectRun(await t.abandon(first), 'to come', true);
        t.expectAnswer('after its end', await t.reserve(next, 1, 8), t.reserved(1, 8));
      },
    ),
    memoryCase(
      adapter,
      RESERVED,
      'the saved offer takes the place of the reservation: made while the offer counts, free once its keep time is over, though the time asked for is not',
      async () => {
        const t = offerRuns(adapter);
        const [first, next] = [await t.newRun(), await t.newRun()];
        await (
          await t.ask(first)
        )('yes');
        const settleSend = await t.begin(first, 'send');
        const started = await t.reserve(first, 0, 7, { starting_step: 'send' });
        t.expectAnswer('the first run', started, t.reserved(0, 7));
        await settleSend('complete', { customer: 'maria@example.test', keptDays: 2 });
        const at = (await adapter.store.memory!.rowsOfRun(first))[0]!.at;
        const made = { outcome: 'made', run_id: first, at } as const;
        t.expectAnswer('after the save', await t.reserve(next, 1, 8), made);
        t.expectAnswer('past the keep time', await t.reserve(next, 3, 10), t.reserved(3, 10));
      },
    ),
    memoryCase(
      adapter,
      RESERVED,
      'at its limit a reservation has ended: another run gets the key, and the first, about to send, is told to wait',
      async () => {
        const t = offerRuns(adapter);
        const [first, next] = [await t.newRun(), await t.newRun()];
        await (
          await t.ask(first)
        )('yes');
        t.expectAnswer('the first run', await t.reserve(first, 0, 7), t.reserved(0, 7));
        t.expectAnswer('at the limit', await t.reserve(next, 7, 14), t.reserved(7, 14));
        const late = await t.reserve(first, 8, 15, { starting_step: 'send' });
        t.expectAnswer('the first run, about to send', late, t.waiting(next, 7, 14));
      },
    ),
    memoryCase(
      adapter,
      RESERVED,
      'a send that started and failed holds the key after its run has ended, until the limit',
      async () => {
        const t = offerRuns(adapter);
        const [first, next] = [await t.newRun(), await t.newRun()];
        await (
          await t.ask(first)
        )('yes');
        await (
          await t.begin(first, 'reply')
        )('complete');
        const settleSend = await t.begin(first, 'send');
        await t.reserve(first, 0, 7, { starting_step: 'send' });
        t.expectRun(await settleSend('fail'), 'failed', true);
        t.expectAnswer('after its end', await t.reserve(next, 6, 13), t.waiting(first, 0, 7));
        t.expectAnswer('at the limit', await t.reserve(next, 7, 14), t.reserved(7, 14));
      },
    ),
    memoryCase(
      adapter,
      RESERVED,
      'a send whose handler answered abort frees the key at its only start, and not after a second one',
      async () => {
        const t = offerRuns(adapter);
        // What the next run is told after the first one's send started `starts` times, then aborted.
        const afterAbort = async (starts: number, customer: string) => {
          const [first, next] = [await t.newRun(), await t.newRun()];
          await (
            await t.ask(first)
          )('yes');
          const settleSend = await t.begin(first, 'send');
          for (let day = 0; day < starts; day += 1) {
            await t.reserve(first, day, day + 7, { customer, starting_step: 'send' });
          }
          t.expectRun(await settleSend('abort'), 'skipped', true);
          return { first, answer: await t.reserve(next, 3, 10, { customer }) };
        };
        const once = await afterAbort(1, 'maria@example.test');
        t.expectAnswer('one start, then abort', once.answer, t.reserved(3, 10));
        const twice = await afterAbort(2, 'dan@example.test');
        t.expectAnswer('two starts, then abort', twice.answer, t.waiting(twice.first, 0, 8));
      },
    ),
  );

  return cases;
}
