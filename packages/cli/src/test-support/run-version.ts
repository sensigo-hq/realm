// run-version.ts — the version of its workflow a stored run is held to, for the cells that act on a run
// as another program does, or that need a run held to none.
import { getWorkflowForRun, type WorkflowDefinition } from '@sensigo/realm';
import type { CliHome } from '../lib/home.js';

/** The version run `runId` is held to, as any other program reads it. */
export async function versionOfRun(
  home: Pick<CliHome, 'runStore' | 'workflowStore'>,
  runId: string,
): Promise<WorkflowDefinition> {
  const { record } = await home.runStore.get(runId);
  return getWorkflowForRun(home.workflowStore, record, { retryVerb: 'retry', verb: 'retry' });
}

/** Leaves run `runId` held to no version, as Realm 0.51.0 left it: it follows the registered copy. */
export async function letGoOfVersion(
  store: Pick<CliHome['runStore'], 'get' | 'update'>,
  runId: string,
): Promise<void> {
  const { definition: _held, ...record } = (await store.get(runId)).record;
  await store.update(record);
}
