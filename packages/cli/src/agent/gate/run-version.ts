// run-version.ts — what the hosts of an open question (the Slack listener, the deadline timer) need of a
// run that is moved to another version of its workflow while they wait.
import type { ExtensionRegistry, PendingGate, RunRecord, WorkflowDefinition } from '@sensigo/realm';

/** The version of its workflow that `run` is held to, with that version's handlers. */
export type ReadRunVersion = (
  run: RunRecord,
) => Promise<{ definition: WorkflowDefinition; registry?: ExtensionRegistry }>;

/**
 * Where the result of the question `gate` is kept on `run`, found by the question's id: the name its
 * step has there, or the step's name when the question has no result.
 */
export const settledStepOf = (run: RunRecord, gate: PendingGate): string =>
  Object.entries(run.settled ?? {}).find(([, entry]) => entry.token === gate.gate_id)?.[0] ??
  gate.step_name;
