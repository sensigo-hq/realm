// project-code-law.test.ts — the store kit's RECORD_KEEPS_PROJECT_CODE law: a store that lists
// `project_code` keeps the code a run was started with through a create, a claim, a settle and an
// update, and has what a move brings. Green against InMemoryStore (the SQLite store runs the law in store-sqlite's
// contract-fidelity-616.test.ts); red against a store that writes its own columns and forgets it.
//
// The assertion carries (a) the change that turns it red and (b) what it prints on failure.
import { describe, expect, it } from 'vitest';
import type { Snapshot, WorkflowDefinition } from '@sensigo/realm';
import { InMemoryStore } from './in-memory-store.js';
import { runStoreFidelityContract } from './run-store-fidelity-contract.js';

const wf: WorkflowDefinition = {
  id: 'tck-project-code',
  name: 'tck-project-code',
  version: 1,
  steps: { s: { description: 'S.', execution: 'agent', depends_on: [] } },
};

/** What the law says of `store`: `kept`, or the message. */
async function lawOn(store: InMemoryStore): Promise<string> {
  const cases = runStoreFidelityContract({ store, definition: wf, stepName: 's' }).filter(
    (c) => c.law === 'RECORD_KEEPS_PROJECT_CODE',
  );
  expect(
    cases.map((c) => c.skipped),
    'fixture: two cases, none skipped',
  ).toEqual([undefined, undefined]);
  for (const { run } of cases) {
    const said = await run().then(
      () => 'kept',
      (err: Error) => err.message,
    );
    if (said !== 'kept') return said;
  }
  return 'kept';
}

/** A store whose table has no column for the field: every read comes back without it. */
class NoColumn extends InMemoryStore {
  override async get(runId: string): Promise<Snapshot> {
    const read = await super.get(runId);
    const { project_code: _gone, ...record } = read.record;
    return { ...read, record };
  }
}
/** A store that writes the row again at a claim, from the fields it knew before. */
class DropsAtClaim extends InMemoryStore {
  override async claimStep(
    ...args: Parameters<InMemoryStore['claimStep']>
  ): ReturnType<InMemoryStore['claimStep']> {
    const claimed = await super.claimStep(...args);
    const { project_code: _gone, ...record } = claimed.record;
    await this.update(record);
    return claimed;
  }
}
/** A store that writes the version a move brings, and not its code. */
class ForgetsAtMove extends InMemoryStore {
  override async settleStep(
    ...args: Parameters<InMemoryStore['settleStep']>
  ): ReturnType<InMemoryStore['settleStep']> {
    const { project_code } = (await this.get(args[0])).record;
    const settled = await super.settleStep(...args);
    if (args[1].kind === 'move_run' && project_code !== undefined)
      await this.update({ ...(await this.get(args[0])).record, project_code });
    return settled;
  }
}

describe('RECORD_KEEPS_PROJECT_CODE', () => {
  it('passes for InMemoryStore; rejects a store without a column for the field, one that drops it at a claim, and one that leaves it at a move', async () => {
    const said = [];
    for (const store of [
      new InMemoryStore(),
      new NoColumn(),
      new DropsAtClaim(),
      new ForgetsAtMove(),
    ])
      said.push((await lawOn(store)).split(',')[0]);
    // (a) red when the law does not read the field back after the create, the claim or a move;
    // (b) prints what it said of each store.
    expect(said).toEqual([
      'kept',
      'RECORD_KEEPS_PROJECT_CODE: after the create',
      'RECORD_KEEPS_PROJECT_CODE: after a claim',
      'RECORD_KEEPS_PROJECT_CODE: after three moves (another version; other code; no code)',
    ]);
  });
});
