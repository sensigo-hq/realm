// run-version.ts — a stored run held to no version of its workflow, for the cells that need one.
import type { RunStore } from '@sensigo/realm';

/** Leaves run `runId` held to no version, as Realm 0.51.0 left it: it follows the registered copy. */
export async function letGoOfVersion(
  store: Pick<RunStore, 'get' | 'update'>,
  runId: string,
): Promise<void> {
  const { definition: _held, ...record } = (await store.get(runId)).record;
  await store.update(record);
}
