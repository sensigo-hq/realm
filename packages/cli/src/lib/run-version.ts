// run-version.ts: which version of its workflow a run is on, in the words a person reads.
import {
  scanListedRuns,
  shellWord,
  workflowVersionOf,
  type RunStore,
  type WorkflowRegistrar,
} from '@sensigo/realm';
import { writerCtx } from '../output/writer.js';

/** The hash of the workflow's newest version; `undefined` when none can be read. */
export async function newestVersionHash(
  registry: Pick<WorkflowRegistrar, 'get'>,
  workflowId: string,
): Promise<string | undefined> {
  return registry
    .get(workflowId)
    .then((definition) => workflowVersionOf(definition).hash)
    .catch(() => undefined);
}

/**
 * The open runs a registration leaves on an earlier version: how many, and the line that says so.
 * `undefined` when there are none, when the newest version is still `before`, and when they cannot be
 * counted: the registration itself succeeded.
 */
export async function runsLeftBehind(
  runs: RunStore,
  registry: Pick<WorkflowRegistrar, 'get' | 'getVersion'>,
  workflowId: string,
  before: string | undefined,
): Promise<{ count: number; line: string } | undefined> {
  try {
    const newest = await newestVersionHash(registry, workflowId);
    if (newest === undefined || newest === before) return undefined;
    const kept = new Map<string, boolean>();
    let count = 0;
    let latest = '';
    let now = new Date(0);
    const open = { workflow: workflowId, terminal: false };
    for await (const page of scanListedRuns(runs, open, { pageSize: 1000 })) {
      now = page.read_at;
      for (const item of page.items) {
        if (item.kind !== 'run') continue;
        const run = item.run.record;
        const held = run.definition?.hash;
        if (held === undefined || held === newest) continue;
        if (!kept.has(held)) {
          kept.set(held, (await registry.getVersion?.(workflowId, held)) !== undefined);
        }
        if (kept.get(held) !== true) continue;
        count += 1;
        if (run.updated_at > latest) latest = run.updated_at;
      }
    }
    if (count === 0) return undefined;
    const day = (when: Date): string =>
      when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const changed = day(new Date(latest)) === day(now) ? 'today' : `on ${day(new Date(latest))}`;
    const who =
      count === 1
        ? `1 open run stays on an earlier version, changed ${changed}. See what moving it`
        : `${count} open runs stay on an earlier version, the latest changed ${changed}. See what moving them`;
    const move = writerCtx().cmd(`realm run move --workflow ${shellWord(workflowId)}`);
    return { count, line: `${who} would change: ${move}` };
  } catch {
    return undefined;
  }
}
