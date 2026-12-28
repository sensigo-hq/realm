// run-version.ts — what the hosts of an open question (the Slack listener, the deadline timer) need of a
// run that is moved to another version of its workflow while they wait.
import type { ExtensionRegistry, RunRecord, WorkflowDefinition } from '@sensigo/realm';

/** The version of its workflow that `run` is held to, with that version's handlers. */
export type ReadRunVersion = (
  run: RunRecord,
) => Promise<{ definition: WorkflowDefinition; registry?: ExtensionRegistry }>;
