// workflow-version-law.test.ts — the store kit's RECORD_KEEPS_WORKFLOW_VERSION law: a store that lists
// `definition` keeps the text a run was created from, and each entry's own, through a create, a claim, a
// settle and an update. Green against InMemoryStore (the SQLite store runs the law in store-sqlite's
// contract-fidelity-616.test.ts); red against a store that drops either.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure.
import { describe, expect, it } from 'vitest';
import type { RunRecord, Snapshot, WorkflowDefinition } from '@sensigo/realm';
import { InMemoryStore } from './in-memory-store.js';
import { runStoreFidelityContract } from './run-store-fidelity-contract.js';

const wf: WorkflowDefinition = {
  id: 'tck-workflow-version',
  name: 'tck-workflow-version',
  version: 1,
  steps: { s: { description: 'S.', execution: 'agent', depends_on: [] } },
};

/** What the law's one case says of `store`: `kept`, or its message. */
async function lawOn(store: InMemoryStore): Promise<string> {
  const cases = runStoreFidelityContract({ store, definition: wf, stepName: 's' }).filter(
    (c) => c.law === 'RECORD_KEEPS_WORKFLOW_VERSION',
  );
  expect(
    cases.map((c) => c.skipped),
    'fixture: one case, not skipped',
  ).toEqual([undefined]);
  return cases[0]!.run().then(
    () => 'kept',
    (err: Error) => err.message,
  );
}

/** A store whose every read of a run goes through `edit`: a store that maps records onto columns. */
class Maps extends InMemoryStore {
  constructor(private readonly edit: (record: RunRecord) => RunRecord) {
    super();
  }
  override async get(runId: string): Promise<Snapshot> {
    const read = await super.get(runId);
    return { ...read, record: this.edit(read.record) };
  }
}

describe('RECORD_KEEPS_WORKFLOW_VERSION', () => {
  it('passes for InMemoryStore; rejects a store without a column for the run field, and one without the entry field', async () => {
    const noRunField = new Maps(({ definition: _gone, ...record }) => record);
    const noEntryField = new Maps((record) => ({
      ...record,
      evidence: record.evidence.map(({ definition_hash: _gone, ...entry }) => entry),
    }));
    const said = [];
    for (const store of [new InMemoryStore(), noRunField, noEntryField])
      said.push((await lawOn(store)).split(',')[0]);
    // (a) red when the law does not read the run's field, or an entry's; (b) prints what it said of
    //     each store.
    expect(said).toEqual([
      'kept',
      'RECORD_KEEPS_WORKFLOW_VERSION: after the create',
      'RECORD_KEEPS_WORKFLOW_VERSION: after a settle',
    ]);
  });
});
