// steps-to-come.ts — which steps of a run can still run: what `realm run move` compares, and the steps
// whose models `realm agent` works out for a run that has begun; and what a printed `realm agent`
// command asks a person to fill in for them.
import {
  heldVersionHash,
  propagateSkips,
  workflowVersionOf,
  type RunRecord,
  type WorkflowDefinition,
} from '@sensigo/realm';

/**
 * The steps of `definition` that can still run: not finished, not skipped, not the open question. A
 * failed run's are the ones a resume would leave, so its failed steps count and its skips are worked
 * out. `after`: the same run after a move, whose skips count.
 */
export function stillToCome(
  definition: WorkflowDefinition,
  before: RunRecord,
  after: RunRecord = before,
): string[] {
  const skipped = before.terminal_state
    ? propagateSkips({ ...before, failed_steps: [], skipped_steps: [] }, definition).skipped
    : after.skipped_steps;
  const done = new Set([
    ...before.completed_steps,
    ...(before.terminal_state ? [] : before.failed_steps),
    ...skipped,
    ...(before.pending_gate !== undefined ? [before.pending_gate.step_name] : []),
  ]);
  return Object.keys(definition.steps).filter((step) => !done.has(step));
}

/** The agent steps of `definition`: the ones that are sent to a model. */
export const agentStepsOf = (definition: Pick<WorkflowDefinition, 'steps'>): string[] =>
  Object.keys(definition.steps).filter((name) => definition.steps[name]!.execution === 'agent');

/** What a printed `realm agent` command has a person fill in, where the drive's own flags are not known. */
export const DRIVE_PLACEHOLDERS = '--provider <provider> --model <model>';

/**
 * {@link DRIVE_PLACEHOLDERS} for `run`, without `--model` when the run needs none: a model filled in
 * there would win over the workflow's `defaults.model`. `definition` is the run's workflow as it was
 * read; one of another version than the run is held to says nothing about it.
 */
export function drivePlaceholders(
  definition: WorkflowDefinition | undefined,
  run: RunRecord,
): string {
  if (definition === undefined) return DRIVE_PLACEHOLDERS;
  const unnamed =
    definition.defaults?.model !== undefined
      ? []
      : agentStepsOf(definition).filter((name) => definition.steps[name]!.model === undefined);
  if (unnamed.length > 0) {
    const toCome = new Set(stillToCome(definition, run));
    if (unnamed.some((name) => toCome.has(name))) return DRIVE_PLACEHOLDERS;
  }
  const held = heldVersionHash(run);
  return held === undefined || held === workflowVersionOf(definition).hash
    ? '--provider <provider>'
    : DRIVE_PLACEHOLDERS;
}
