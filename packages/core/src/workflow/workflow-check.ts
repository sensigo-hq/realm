// workflow-check.ts — CP-3b: the verdict a Realm's rules gave a registered copy, recorded beside the
// copy (never in its text), and the copy's standing under the installed version.

/**
 * A context check `realm workflow validate --registered` cannot run for a copy that never recorded
 * the path it needs (a copy `create_workflow` made, or one registered before v0.14).
 * @public
 */
export type WorkflowCheckNotRun = 'agent_profile_resolution' | 'input_texts' | 'project_extensions';

/**
 * One verdict on a registered copy, by the rules of one Realm version.
 * @public
 */
export interface WorkflowCheck {
  /** The version of Realm whose rules judged the copy. */
  readonly realm: string;
  readonly verdict: 'pass' | 'fail';
  /** The refusal's lines, as `realm workflow validate --json` lists them in `errors`; empty on a pass. */
  readonly findings: readonly string[];
  /** The context checks that cannot run for the copy; empty when all ran or the loader refused first. */
  readonly not_run: readonly WorkflowCheckNotRun[];
}

/**
 * A verdict as a registry recorded it.
 * @public
 */
export interface RecordedWorkflowCheck extends WorkflowCheck {
  /** When it was recorded. */
  readonly checked_at: string;
}

/**
 * A copy's standing under one Realm version: `passes` or `fails` by the newest verdict of a version
 * with its major and minor (a patch release changes no rule), `unchecked` when only other versions
 * judged it, `no_record` when none did.
 * @internal
 */
export type WorkflowCheckStanding = 'passes' | 'fails' | 'unchecked' | 'no_record';

/**
 * What the listings show of a copy's record (`check`): the standing and the verdict it rests on.
 * @internal
 */
export type WorkflowCheckEntry =
  | ({ readonly standing: Exclude<WorkflowCheckStanding, 'no_record'> } & RecordedWorkflowCheck)
  | {
      readonly standing: 'no_record';
      readonly realm: null;
      readonly verdict: null;
      readonly findings: null;
      readonly not_run: null;
      readonly checked_at: null;
    };

function majorMinor(version: string): string {
  const m = /^(\d+)\.(\d+)/.exec(version);
  return m === null ? version : `${m[1]}.${m[2]}`;
}

/**
 * A copy's `check` under the `installed` version, from its records oldest first: the newest of the
 * installed major.minor decides; else the newest of any version, as `unchecked`.
 * @internal
 */
export function workflowCheckEntry(
  records: readonly RecordedWorkflowCheck[],
  installed: string,
): WorkflowCheckEntry {
  const line = majorMinor(installed);
  let own: RecordedWorkflowCheck | undefined;
  for (const r of records) if (majorMinor(r.realm) === line) own = r;
  const row = own ?? records.at(-1);
  if (row === undefined) {
    return {
      standing: 'no_record',
      realm: null,
      verdict: null,
      findings: null,
      not_run: null,
      checked_at: null,
    };
  }
  const standing = own === undefined ? 'unchecked' : own.verdict === 'pass' ? 'passes' : 'fails';
  return {
    standing,
    realm: row.realm,
    verdict: row.verdict,
    findings: row.findings,
    not_run: row.not_run,
    checked_at: row.checked_at,
  };
}
