// failure-view.ts — Q1 (#592) unit b: a run's failures, read from the record, composed ONCE in
// core and shown by both read surfaces: `get_run_state`'s `failures[]` and `realm run inspect`'s
// lines under `Failed:`. One derivation, two carriers.
//
// For each name in `failed_steps`, the step's LAST evidence entry carrying a string `error` — the
// pick `failureMessagesFromEvidence` makes for `terminal_reason` — its words read through unit a's
// `readFailureWords` (never off the entry by hand), its message bounded by `capText`, the same cap
// `terminal_reason` goes through.
//
// TOTALITY, as `composeStepViews`: no record a store can hand this function makes it throw. A
// malformed `evidence` or `failed_steps`, an entry that is not an object, a word that is not a
// string: each degrades to an absence, never an exception.
import type { StepCodeSource } from '../types/code-source.js';
import type { EvidenceSnapshot, RunRecord, StepDiagnostics } from '../types/run-record.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { capText } from '../utils/redaction.js';
import { codeDefinitionFor, codeSourceOf, type CodeSourceAbsentCause } from './code-source.js';
import { readFailureWords, type FailureWordField } from './ways.js';
import { evidenceToday } from './step-name.js';

/**
 * A failed step, as its last failed evidence entry records it (or, from
 * {@link composeFailureOfEntry}, one error entry). With the words: the error `code`, its
 * `category`, why Realm stopped retrying (`stop_reason`), the entry's action word (`agent_action`)
 * and the failure's kind (`failure_kind`: `transient` or `permanent`, on the entry of a failed model
 * request of a step with `on_model_failure`), each as recorded and absent when the
 * entry lacks it; a word outside its list is kept and named in `unknown`. Without them: `absent` says why — `written_before_failure_words`
 * (an entry an older Realm wrote, with its message) or `entry_not_found` (no failed entry on the
 * record). `message` is the entry's error text, bounded at 500 characters as `terminal_reason` is.
 * #828 unit 3a-ii: a failure read from an entry carries `code_source`, which code Realm chose for
 * that attempt as `codeSourceOf` reads the entry (an attempt's view carries the same).
 */
export type FailureView =
  | {
      step: string;
      code: string;
      category?: string;
      stop_reason?: string;
      agent_action?: string;
      failure_kind?: string;
      attempt?: number;
      message: string;
      unknown?: Array<'code' | 'category' | 'stop_reason' | 'agent_action' | 'failure_kind'>;
      code_source: FailureCodeSource;
    }
  | {
      step: string;
      absent: 'written_before_failure_words';
      message: string;
      attempt?: number;
      code_source: FailureCodeSource;
    }
  | { step: string; absent: 'entry_not_found' };

/** #828 unit 3a-ii: `codeSourceOf`'s result, as a failure read from an entry carries it. */
type FailureCodeSource = { source: StepCodeSource } | { absent_cause: CodeSourceAbsentCause };

/** The words of a failure's `unknown`: the type the list below is checked against. */
type FailureUnknownField = NonNullable<Extract<FailureView, { code: string }>['unknown']>[number];
/**
 * Every field a failure's `unknown` can name: the stored words it could not read, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d1b).
 */
export const FAILURE_UNKNOWN_WORDS = [
  'code',
  'category',
  'stop_reason',
  'agent_action',
  // gap 2, unit (ii-b1): the failure's kind, read as the other words are
  'failure_kind',
] as const satisfies readonly FailureUnknownField[];
type MissingFailureUnknownWords = Exclude<
  FailureUnknownField,
  (typeof FAILURE_UNKNOWN_WORDS)[number]
>;
const _everyFailureUnknownWordsListed: [MissingFailureUnknownWords] extends [never]
  ? true
  : MissingFailureUnknownWords = true;
void _everyFailureUnknownWordsListed;

/** The words of a failure's `absent`: the type the list below is checked against. */
type FailureAbsentCause = Extract<FailureView, { absent: string }>['absent'];
/**
 * Every reason a failure's words can be absent, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d1b).
 */
export const FAILURE_ABSENT_CAUSES = [
  'written_before_failure_words',
  'entry_not_found',
] as const satisfies readonly FailureAbsentCause[];
type MissingFailureAbsentCauses = Exclude<
  FailureAbsentCause,
  (typeof FAILURE_ABSENT_CAUSES)[number]
>;
const _everyFailureAbsentCausesListed: [MissingFailureAbsentCauses] extends [never]
  ? true
  : MissingFailureAbsentCauses = true;
void _everyFailureAbsentCausesListed;

/** The view's key for each of the reader's word fields. */
const VIEW_KEY = {
  error_code: 'code',
  error_category: 'category',
  stop_reason: 'stop_reason',
  agent_action: 'agent_action',
} as const satisfies Record<FailureWordField, string>;

const stringOr = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** Gap 2, unit (ii-b1): the kinds a failure-path entry records (`StepDiagnostics.failure_kind`). */
const FAILURE_KINDS = ['transient', 'permanent'] as const satisfies readonly NonNullable<
  StepDiagnostics['failure_kind']
>[];
type MissingKind = Exclude<
  NonNullable<StepDiagnostics['failure_kind']>,
  (typeof FAILURE_KINDS)[number]
>;
const _everyKindListed: [MissingKind] extends [never] ? true : MissingKind = true;
void _everyKindListed;

/** The entry's `diagnostics.failure_kind` when it is a string, else `undefined`. */
function failureKindOf(entry: Record<string, unknown>): string | undefined {
  const diagnostics = entry['diagnostics'];
  if (typeof diagnostics !== 'object' || diagnostics === null) return undefined;
  return stringOr((diagnostics as Record<string, unknown>)['failure_kind']);
}

/**
 * One view per name in `failed_steps`, in the list's order (a name appears once: resume is the one
 * remover, and a failed step can be neither claimed nor reclaimed). A word that is not a string is
 * read as absent; so is an `attempt` that is not a number.
 *
 * Gap 2, unit (iv-b1): `message` makes each view's message from the entry's error text as recorded
 * (default `capText`); `get_run_state` under the failure-text setting `hidden` passes the shape, so
 * its length is the record's, never the 500-character cut's.
 *
 * #828 unit 3a-ii: `definition` is the run's workflow, when the caller has it; the code reader gets
 * it only when it is the run's own version (`codeDefinitionFor`), as in `composeStepViews`.
 */
export function composeFailures(
  run: RunRecord,
  options: { message?: (text: string) => string; definition?: WorkflowDefinition } = {},
): FailureView[] {
  const messageOf = options.message ?? capText;
  const codeDefinition = codeDefinitionFor(run, options.definition);
  const failed: unknown = run.failed_steps;
  const names = Array.isArray(failed)
    ? failed.filter((name): name is string => typeof name === 'string')
    : [];
  if (names.length === 0) return [];

  const lastFailed = lastFailedEntries(run);
  return names.map((step): FailureView => {
    const entry = lastFailed.get(step);
    if (entry === undefined) return { step, absent: 'entry_not_found' };
    return composeFailureOfEntry(step, entry, {
      message: messageOf,
      ...(codeDefinition !== undefined ? { definition: codeDefinition } : {}),
    });
  });
}

/**
 * #828 unit 3a-i: the entry each failure is read from — for each step, its LAST evidence entry whose
 * `error` is a string, the pick {@link composeFailures} makes. Exported so a reader that shows more of
 * that entry (inspect's `; code:` clause) reads the very entry the view was composed from, never one
 * found by step and attempt (an older entry has no `attempt`, and attempts count from 1 again after a
 * resume). Total, as the composer: an `evidence` that is not a list, or an entry that is not an
 * object, gives no entry.
 */
export function lastFailedEntries(
  run: RunRecord,
): ReadonlyMap<string, Readonly<Record<string, unknown>>> {
  const evidence: unknown = evidenceToday(run);
  const lastFailed = new Map<string, Readonly<Record<string, unknown>>>();
  for (const raw of Array.isArray(evidence) ? evidence : []) {
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const step = entry['step_id'];
    if (typeof step === 'string' && typeof entry['error'] === 'string') lastFailed.set(step, entry);
  }
  return lastFailed;
}

/**
 * Gap 2, unit (iii): the per-entry half of {@link composeFailures} — one error entry's view, for a
 * reader that has the entry itself: inspect's line under the error attempt of a step that took its
 * default answer after its model request failed (the step is completed, so the composer, which
 * walks `failed_steps`, never reaches it). `entry` is an evidence entry whose `error` is a string,
 * read as the composer reads a stored one: a word that is not a string is read as absent.
 *
 * #828 unit 3a-ii: `definition` is given to the code reader as it is, so the caller passes one the
 * version rule has already gated (`codeDefinitionFor`), or none: this function has no run.
 */
export function composeFailureOfEntry(
  step: string,
  stored: EvidenceSnapshot | Readonly<Record<string, unknown>>,
  options: {
    message?: (text: string) => string;
    definition?: Pick<WorkflowDefinition, 'steps' | 'services'>;
  } = {},
): FailureView {
  const entry = stored as Readonly<Record<string, unknown>>;
  const messageOf = options.message ?? capText;
  const message = messageOf(entry['error'] as string);
  const attempt = typeof entry['attempt'] === 'number' ? entry['attempt'] : undefined;
  const codeSource = codeSourceOf(stored as EvidenceSnapshot, options.definition);
  // The recorded words, as strings: a newer Realm's word is outside our lists, which is what the
  // reader exists to name, so the record's words are read as the entry's fields' type here.
  const recorded = {
    error_code: stringOr(entry['error_code']),
    error_category: stringOr(entry['error_category']),
    agent_action: stringOr(entry['agent_action']),
    stop_reason: stringOr(entry['stop_reason']),
  } as Pick<EvidenceSnapshot, FailureWordField>;
  const read = readFailureWords(recorded);
  if ('absent' in read) {
    return {
      step,
      absent: read.absent,
      message,
      ...(attempt !== undefined ? { attempt } : {}),
      code_source: codeSource,
    };
  }
  const { words } = read;
  // Gap 2, unit (ii-b1): the kind, read as the other words are — kept as recorded, and named in
  // `unknown` when it is outside its list.
  const kind = failureKindOf(entry);
  const unknown: NonNullable<Extract<FailureView, { code: string }>['unknown']> = [
    ...words.unknown.map((f) => VIEW_KEY[f]),
    ...(kind !== undefined && !(FAILURE_KINDS as readonly string[]).includes(kind)
      ? (['failure_kind'] as const)
      : []),
  ];
  return {
    step,
    code: words.error_code,
    ...(words.error_category !== undefined ? { category: words.error_category } : {}),
    ...(words.stop_reason !== undefined ? { stop_reason: words.stop_reason } : {}),
    ...(words.agent_action !== undefined ? { agent_action: words.agent_action } : {}),
    ...(kind !== undefined ? { failure_kind: kind } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
    message,
    ...(unknown.length > 0 ? { unknown } : {}),
    code_source: codeSource,
  };
}
