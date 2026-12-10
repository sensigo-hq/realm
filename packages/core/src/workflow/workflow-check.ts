// workflow-check.ts — CP-3b: the verdict a Realm's rules gave a registered copy, recorded beside the
// copy (never in its text).

/**
 * A context check `realm workflow validate --registered` cannot run for a copy that never recorded
 * the path it needs (a copy `create_workflow` made, or one registered before v0.14).
 * @public
 */
export type WorkflowCheckNotRun = 'agent_profile_resolution' | 'project_extensions';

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
