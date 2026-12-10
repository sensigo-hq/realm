// memory-laws-g3u2c.test.ts — gap 3 (memory across runs), unit 2c, check 8: the store kit's memory
// laws pass a store that keeps memory rows as core derives them, and fail one that keeps them wrong.
// The store is a test-only double over InMemoryStore: a `memory` port whose rows come from core's
// `memoryRowsOf` on update, settle and import. It is not the in-memory store's port (unit 7). Three
// wrong doubles each break one law: rows derived from 0 again at every write (a doubled row), a row
// for an entry that remembered nothing, and an import that ignores the importer's `now`. Realm's own
// store runs the laws in store-sqlite's contract-fidelity-616.test.ts; the purge law fails there.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure.
import { describe, expect, it } from 'vitest';
import { memoryRowsOf } from '@sensigo/realm';
import type {
  MemoryRow,
  MemoryStore,
  RunRecord,
  SettlementDelta,
  Snapshot,
  StoreSettlement,
  WorkflowDefinition,
} from '@sensigo/realm';
import { InMemoryStore } from './in-memory-store.js';
import {
  runStoreFidelityContract,
  type RunStoreFidelityContractAdapter,
} from './run-store-fidelity-contract.js';

const wf: WorkflowDefinition = {
  id: 'tck-memory',
  name: 'tck-memory',
  version: 1,
  steps: { s: { description: 'S.', execution: 'agent', depends_on: [] } },
};

/** How a double keeps its rows wrong, if it does. */
type Flaw = 'none' | 'derives_from_0' | 'row_for_not_remembered' | 'ignores_now';

/** InMemoryStore with a memory port: each write keeps the rows core derives from its new entries. */
class MemoryDouble extends InMemoryStore {
  readonly memory: MemoryStore;
  private readonly kept = new Map<string, MemoryRow[]>();
  /** Each run's evidence count after its last write: the next write's `fromSeq`. */
  private readonly counted = new Map<string, number>();

  constructor(private readonly flaw: Flaw = 'none') {
    super();
    this.memory = { rowsOfRun: async (runId) => [...(this.kept.get(runId) ?? [])] };
  }

  private keep(record: RunRecord, fromSeq: number, now?: Date): void {
    const from = this.flaw === 'derives_from_0' ? 0 : fromSeq;
    const { rows } = memoryRowsOf({
      workflowId: record.workflow_id,
      workflowVersion: record.workflow_version,
      runId: record.id,
      evidence: record.evidence,
      fromSeq: from,
      forgotten: [],
      horizons: [],
      ...(now !== undefined && this.flaw !== 'ignores_now' ? { now } : {}),
    });
    const madeUp: MemoryRow[] =
      this.flaw === 'row_for_not_remembered'
        ? record.evidence.flatMap((entry, seq) =>
            seq >= from && entry.remembered !== undefined && 'not_remembered' in entry.remembered
              ? [
                  {
                    run_id: record.id,
                    seq,
                    workflow_id: record.workflow_id,
                    workflow_version: record.workflow_version,
                    step: entry.step_id,
                    memory: entry.remembered.as,
                    key: {},
                    key_hash: 'made-up',
                    at: entry.completed_at,
                    expires_at: entry.completed_at,
                    value: {},
                  },
                ]
              : [],
          )
        : [];
    const all = [...(this.kept.get(record.id) ?? []), ...rows, ...madeUp];
    this.kept.set(
      record.id,
      all.sort((a, b) => a.seq - b.seq),
    );
    this.counted.set(record.id, record.evidence.length);
  }

  override async update(record: RunRecord): Promise<Snapshot> {
    const from = this.counted.get(record.id) ?? 0;
    const written = await super.update(record);
    this.keep(written.record, from);
    return written;
  }

  override async settleStep(
    runId: string,
    delta: SettlementDelta,
    definition?: WorkflowDefinition,
  ): Promise<StoreSettlement> {
    const from = this.counted.get(runId) ?? 0;
    const settled = await super.settleStep(runId, delta, definition);
    if (settled.applied) this.keep(settled.run, from);
    return settled;
  }

  /** The double's import: a run it does not hold, written whole with its rows from entry 0. */
  async save(record: RunRecord, now?: Date): Promise<'imported' | 'unchanged'> {
    if (this.counted.has(record.id)) return 'unchanged';
    this.seed(record);
    this.keep(record, 0, now);
    return 'imported';
  }
}

const adapterOf = (store: MemoryDouble, withSave = true): RunStoreFidelityContractAdapter => ({
  store,
  definition: wf,
  stepName: 's',
  ...(withSave ? { save: (record: RunRecord, now?: Date) => store.save(record, now) } : {}),
});

/** Runs every memory case; returns the skipped cases' names and each failing case's message. */
async function memoryRun(adapter: RunStoreFidelityContractAdapter) {
  const cases = runStoreFidelityContract(adapter).filter((c) => c.law.startsWith('MEMORY_'));
  // (a) red when the contract registers no memory case; (b) prints the count.
  expect(cases.length, 'fixture: the contract registers the memory cases').toBe(8);
  const failed: string[] = [];
  for (const c of cases.filter((c) => c.skipped !== true)) {
    try {
      await c.run();
    } catch (err) {
      failed.push((err as Error).message);
    }
  }
  return { skipped: cases.filter((c) => c.skipped === true).map((c) => c.name), failed };
}

const PURGE_SKIP =
  "SKIPPED — store does not delete runs (purgesRuns: false): an ended run's memory rows still read back after the adapter's purge deleted the run";

describe('gap 3, unit 2c — the store kit’s memory laws', () => {
  it('pass a store that keeps the rows core derives; its purge case is skipped, as it deletes no run', async () => {
    // (a) red when a law fails a store that keeps memory as core derives it (the kit compares
    //     another rule's rows, or its fixture is one core skips), or the purge case runs on a store
    //     that deletes no run; (b) prints each failure and the skipped names.
    expect(await memoryRun(adapterOf(new MemoryDouble()))).toEqual({
      skipped: [PURGE_SKIP],
      failed: [],
    });
  });

  it('skip the import law’s two cases, by name, for an adapter with no save', async () => {
    // (a) red when the import cases run without a save, or are skipped under another reason;
    //     (b) prints the skipped names.
    expect((await memoryRun(adapterOf(new MemoryDouble(), false))).skipped).toEqual([
      PURGE_SKIP,
      'SKIPPED — the adapter gives no save: an import given now writes no row for an entry whose keep time had ended by then, and one for the entry kept after it',
      'SKIPPED — the adapter gives no save: an import without now writes a row for every remembered entry',
    ]);
  });

  it('REJECT a store that derives a write’s rows from entry 0 again, doubling the earlier rows (Behaviour 8’s message)', async () => {
    const { failed } = await memoryRun(adapterOf(new MemoryDouble('derives_from_0')));
    // (a) red when the law stops comparing the rows a later write leaves (the second write and the
    //     settle each double entry 0's row); (b) prints the messages. The message names the law, the
    //     run, the entry, the rows read back and the rows core derives.
    expect(failed).toHaveLength(2);
    for (const message of failed) {
      expect(message).toMatch(
        /^MEMORY_ROW_PER_STAMP: run [^ ,]+, entry 0: rowsOfRun must return the one row core's memoryRowsOf derives for each remembered entry; it returned \[\{"run_id".*\},\{"run_id".*\}\], core derives \[\{"run_id".*\}\]$/,
      );
    }
  });

  it('REJECT a store that keeps a row for an entry that remembered nothing', async () => {
    const { failed } = await memoryRun(adapterOf(new MemoryDouble('row_for_not_remembered')));
    // (a) red when the law compares only the rows core derives, not every row read back (the
    //     update case's entry 1 and the empty case's entry 0); (b) prints the messages.
    expect(failed).toHaveLength(2);
    expect(failed[0]).toMatch(/^MEMORY_ROW_PER_STAMP: run [^ ,]+, entry 1: .* core derives \[\]$/);
    expect(failed[1]).toMatch(/^MEMORY_ROW_PER_STAMP: run [^ ,]+, entry 0: .* core derives \[\]$/);
  });

  it('REJECT a store whose import ignores the importer’s now', async () => {
    const { failed } = await memoryRun(adapterOf(new MemoryDouble('ignores_now')));
    // (a) red when the import law does not give save a now, or does not compare the rows it left;
    //     (b) prints the message.
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(
      /^MEMORY_IMPORT_SKIPS_EXPIRED: run [^ ,]+, entry 0: after an import given now, rowsOfRun must return no row for an entry whose keep time had ended by then, .*; it returned \[\{"run_id".*\}\], core derives \[\]$/,
    );
  });
});
