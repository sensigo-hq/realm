// steps-to-come.ts — which steps of a run can still run: what `realm run move` compares, and the steps
// whose models `realm agent` works out for a run that has begun.
import { propagateSkips, type RunRecord, type WorkflowDefinition } from '@sensigo/realm';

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
