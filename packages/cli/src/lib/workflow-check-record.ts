// CP-3b — the record of which version's rules a registered copy passed or failed, as the CLI
// writes it. `register` and `watch` record their own acceptance through `recordAcceptance`, the one
// helper; `validate --registered` records its whole judgment and prints the lines composed here.
// The record never changes a verdict, a stored copy or an exit code: a member that throws costs one
// line on standard error and nothing else.
import {
  VERSION,
  type RealmWorkflowRegistrar,
  type RecordedWorkflowCheck,
  type WorkflowCheckNotRun,
} from '@sensigo/realm';

/** Why `validate --registered` recorded nothing: a closed set a script keys on. */
export type CheckSkipped =
  'path_gone' | 'extensions_failed' | 'extensions_overridden' | 'store_error';

/** What `validate --registered` did with its judgment: the row on record, or why none; and the line
 *  that says so (on standard error for the record failure). */
export type RecordOutcome =
  | { readonly check: RecordedWorkflowCheck; readonly line: string }
  | {
      readonly check: null;
      readonly skipped: CheckSkipped;
      readonly line: string;
      readonly stderr?: true;
    };

type Recorder = Pick<RealmWorkflowRegistrar, 'recordCheck'>;

/**
 * The record-failure line, shared by `register`, `watch` and `validate --registered`. The reason is
 * the store's own message, one trailing period dropped so the sentence ends once.
 */
export function renderRecordFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const reason = message.endsWith('.') ? message.slice(0, -1) : message;
  return `Could not record this check beside the copy: ${reason}. Nothing else changes.`;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The `Recorded for this copy:` line, from the row on record (written now or already standing). */
export function renderRecordedLine(c: RecordedWorkflowCheck): string {
  const cannotRun =
    c.not_run.length > 0
      ? count(c.not_run.length, 'check cannot', 'checks cannot') + ' run for this copy'
      : undefined;
  if (c.verdict === 'pass') {
    const tail = cannotRun !== undefined ? ` (${cannotRun})` : '';
    return `Recorded for this copy: passes realm ${c.realm}'s rules${tail}.`;
  }
  const above = count(c.findings.length, 'finding', 'findings') + ' above';
  const qualifier = cannotRun !== undefined ? `${above}; ${cannotRun}` : above;
  return `Recorded for this copy: fails realm ${c.realm}'s rules (${qualifier}); it keeps running as registered until you register it again.`;
}

/** The `Not recorded for this copy:` outcome: the judgment was not whole. `gone` counts the checks
 *  that did not run because a recorded path no longer exists. */
export function notRecorded(
  skipped: Exclude<CheckSkipped, 'store_error'>,
  gone = 0,
): RecordOutcome {
  const reason =
    skipped === 'path_gone'
      ? count(gone, 'check', 'checks') + ' did not run'
      : skipped === 'extensions_failed'
        ? 'its extensions could not be loaded'
        : "--extensions-module replaced the workflow's extensions";
  return { check: null, skipped, line: `Not recorded for this copy: ${reason}.` };
}

/** Records a whole judgment by this Realm's version beside the copy (nothing new when the newest row
 *  already says the same), and composes its line; a member that throws gives `store_error`. */
export async function recordJudgment(
  store: Recorder,
  workflowId: string,
  verdict: 'pass' | 'fail',
  findings: readonly string[],
  notRun: readonly WorkflowCheckNotRun[],
): Promise<RecordOutcome> {
  try {
    const check = await store.recordCheck(workflowId, {
      realm: VERSION,
      verdict,
      findings,
      not_run: notRun,
    });
    return { check, line: renderRecordedLine(check) };
  } catch (err) {
    return { check: null, skipped: 'store_error', line: renderRecordFailure(err), stderr: true };
  }
}

/** Prints an outcome's line on its channel. */
export function printRecordOutcome(o: RecordOutcome): void {
  if (o.check === null && o.stderr === true) console.error(o.line);
  else console.log(o.line);
}

/**
 * Records a `pass` by this Realm's version for the copy `register` or `watch` has just stored:
 * their acceptance (`loadWorkflowForAdmission` + `rejectOnErrorSeverity`, no `--strict`) is the
 * whole judgment, every context check run against the file's own folder. Called after the store
 * write; the store attaches the row to the pointer's current text. A failure prints the
 * record-failure line, `prefix` first (`watch`'s `[<timestamp>] `), and is otherwise ignored.
 */
export async function recordAcceptance(
  store: Recorder,
  workflowId: string,
  prefix = '',
): Promise<void> {
  const outcome = await recordJudgment(store, workflowId, 'pass', [], []);
  if (outcome.check === null) console.error(`${prefix}${outcome.line}`);
}
