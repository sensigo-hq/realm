// workflow-version-law.test.ts — the store kit's RECORD_KEEPS_WORKFLOW_VERSION law: a store that lists
// `definition` keeps the text a run was created from, and each entry's own, through a create, a claim, a
// settle and an update, refuses another version, moves a run only by `move_run`, and holds a run at its
// first claim. Green against InMemoryStore (the SQLite store runs the law in store-sqlite's
// contract-fidelity-616.test.ts); red against a store that drops a field or accepts any version.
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

/** What the law's cases say of `store`, in turn: `kept`, or the message. */
async function lawOn(store: InMemoryStore): Promise<string[]> {
  const cases = runStoreFidelityContract({ store, definition: wf, stepName: 's' }).filter(
    (c) => c.law === 'RECORD_KEEPS_WORKFLOW_VERSION',
  );
  expect(
    cases.map((c) => c.skipped),
    'fixture: four cases, none skipped',
  ).toEqual([undefined, undefined, undefined, undefined]);
  const said: string[] = [];
  for (const c of cases)
    said.push(
      await c.run().then(
        () => 'kept',
        (err: Error) => err.message,
      ),
    );
  return said;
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
      said.push((await lawOn(store))[0]!.split(',')[0]);
    // (a) red when the law does not read the run's field, or an entry's; (b) prints what it said of
    //     each store.
    expect(said).toEqual([
      'kept',
      'RECORD_KEEPS_WORKFLOW_VERSION: after the create',
      'RECORD_KEEPS_WORKFLOW_VERSION: after a settle',
    ]);
  });

  it('rejects a store that accepts another version, at a claim and at a settle, and one that holds no run at its first claim', async () => {
    /** Lets every claim, and every settle when `settles`, bring any version: the run is not held. */
    class AcceptsAny extends InMemoryStore {
      constructor(private readonly settles: boolean) {
        super();
      }
      private async letGo(runId: string): Promise<void> {
        const { definition: _held, ...record } = (await this.get(runId)).record;
        await this.update(record);
      }
      override async claimStep(
        ...args: Parameters<InMemoryStore['claimStep']>
      ): ReturnType<InMemoryStore['claimStep']> {
        if (!this.settles) await this.letGo(args[0]);
        return super.claimStep(...args);
      }
      override async settleStep(
        ...args: Parameters<InMemoryStore['settleStep']>
      ): ReturnType<InMemoryStore['settleStep']> {
        if (this.settles) await this.letGo(args[0]);
        return super.settleStep(...args);
      }
    }
    const holdsNone = new Maps(({ definition, ...record }) =>
      definition === undefined || definition.origin === 'first_use'
        ? record
        : { ...record, definition },
    );
    const refusal = (what: string) =>
      `RECORD_KEEPS_WORKFLOW_VERSION: ${what} that brings another version than the run is held to must be refused with STATE_WORKFLOW_VERSION_MISMATCH and write nothing: accepted, and the record changed`;
    // (a) red when the law does not compare a claim's version, or a settle's, or does not read the
    //     field a first claim writes; (b) prints what it said of each store.
    expect([
      (await lawOn(new InMemoryStore())).slice(1),
      (await lawOn(new AcceptsAny(false)))[1],
      (await lawOn(new AcceptsAny(true)))[1],
      (await lawOn(holdsNone))[3]!.replace(/hash: '[0-9a-f]{64}'/, "hash: '…'"),
    ]).toEqual([
      ['kept', 'kept', 'kept'],
      refusal('a claim'),
      refusal('a settle'),
      "RECORD_KEEPS_WORKFLOW_VERSION: the first claim must hold the run to the version it brings, { hash: '…', origin: 'first_use', at }; read back undefined",
    ]);
  });

  it('rejects a store that writes a move judged at another version of the record, and one that does not keep `moves`', async () => {
    /** Moves a run at whichever version it is now. */
    class MovesLate extends InMemoryStore {
      override async settleStep(
        ...[runId, delta, definition]: Parameters<InMemoryStore['settleStep']>
      ): ReturnType<InMemoryStore['settleStep']> {
        const { record } = await this.get(runId);
        const now =
          delta.kind === 'move_run' ? { ...delta, expected_version: record.version } : delta;
        return super.settleStep(runId, now, definition);
      }
    }
    const noMoves = new Maps(({ moves: _gone, ...record }) => record);
    const said = [];
    for (const store of [new MovesLate(), noMoves])
      said.push((await lawOn(store))[2]!.replace(/; read back .*"origin":"move".*/, '; no moves'));
    // (a) red when the law makes no late move, or does not read `moves` back; (b) prints what it said
    //     of each store.
    expect(said).toEqual([
      'RECORD_KEEPS_WORKFLOW_VERSION: a move judged at another version of the record must be refused with STATE_SNAPSHOT_MISMATCH and write nothing: accepted, and the record changed',
      "RECORD_KEEPS_WORKFLOW_VERSION: a move must hold the run to the version it brings, origin 'move', and add its entry to moves; no moves",
    ]);
  });
});
