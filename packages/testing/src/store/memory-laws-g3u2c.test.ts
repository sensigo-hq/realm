// memory-laws-g3u2c.test.ts — gap 3 (memory across runs), unit 2c, check 8: the store kit's memory
// laws pass a store that keeps memory rows as core derives them, and fail one that keeps them wrong.
// The store is a test-only double over InMemoryStore: a `memory` port whose rows come from core's
// `memoryRowsOf` on update, settle and import. It replaces the in-memory store's own port (unit 3). Six
// wrong doubles each break one law: rows derived from 0 again at every write (a doubled row), a row
// for an entry that remembered nothing, an import that ignores the importer's `now`, one row per
// memory and key kept newest or kept first (correction 1), and an import that fills a missing `now`
// from its own clock (correction 1). Realm's own store runs the laws in store-sqlite's
// contract-fidelity-616.test.ts, where no case may be skipped; the purge law's break is shown on that
// store, as this double deletes no run.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure.
import { describe, expect, it } from 'vitest';
import { memoryRowsOf, refuseUnsharedMemory } from '@sensigo/realm';
import type {
  Clock,
  MemoryRow,
  MemoryStore,
  RunRecord,
  SettlementDelta,
  Snapshot,
  StoreSettlement,
  WorkflowDefinition,
} from '@sensigo/realm';
import { settableClock } from '../clock/settable-clock.js';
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
type Flaw =
  | 'none'
  | 'derives_from_0'
  | 'row_for_not_remembered'
  | 'ignores_now'
  | 'keeps_newest_per_key'
  | 'keeps_first_per_key'
  | 'fills_now_from_clock';

/** A run's rows with one per memory and key: the newest (highest seq) or the first, in seq order. */
function onePerKey(rows: readonly MemoryRow[], newest: boolean): MemoryRow[] {
  const byKey = new Map<string, MemoryRow>();
  for (const row of rows) {
    const id = `${row.memory}\u0000${row.key_hash}`;
    if (newest || !byKey.has(id)) byKey.set(id, row);
  }
  return [...byKey.values()].sort((a, b) => a.seq - b.seq);
}

/** InMemoryStore with a memory port: each write keeps the rows core derives from its new entries. */
class MemoryDouble extends InMemoryStore {
  readonly memory: MemoryStore;
  private readonly kept = new Map<string, MemoryRow[]>();
  /** Each run's evidence count after its last write: the next write's `fromSeq`. */
  private readonly counted = new Map<string, number>();

  constructor(
    private readonly flaw: Flaw = 'none',
    clock?: Clock,
  ) {
    super(clock !== undefined ? { clock } : undefined);
    this.memory = {
      rowsOfRun: async (runId) => [...(this.kept.get(runId) ?? [])],
      rowsForKey: async (request) => {
        refuseUnsharedMemory(request);
        return [...this.kept.values()]
          .flat()
          .filter(
            (row) =>
              row.workflow_id === request.workflow_id &&
              row.memory === request.memory &&
              row.key_hash === request.key_hash &&
              row.at >= request.since.toISOString() &&
              row.expires_at > request.now.toISOString() &&
              row.run_id !== request.exclude_run_id,
          )
          .sort(
            (a, b) => b.at.localeCompare(a.at) || a.run_id.localeCompare(b.run_id) || a.seq - b.seq,
          )
          .slice(0, request.limit);
      },
    };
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
                    saved_by: record.workflow_id,
                    value: {},
                  },
                ]
              : [],
          )
        : [];
    const all = [...(this.kept.get(record.id) ?? []), ...rows, ...madeUp].sort(
      (a, b) => a.seq - b.seq,
    );
    this.kept.set(
      record.id,
      this.flaw === 'keeps_newest_per_key' || this.flaw === 'keeps_first_per_key'
        ? onePerKey(all, this.flaw === 'keeps_newest_per_key')
        : all,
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
    this.keep(
      record,
      0,
      now ?? (this.flaw === 'fills_now_from_clock' ? this.clock.now() : undefined),
    );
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
  const cases = runStoreFidelityContract(adapter).filter(
    // The reservation law is skipped for this double: its memory has no `reserve`.
    (c) => c.law.startsWith('MEMORY_') && c.law !== 'MEMORY_RESERVED_BY_ONE_RUN',
  );
  // (a) red when the contract registers no memory case; (b) prints the count.
  expect(cases.length, 'fixture: the contract registers the memory cases').toBe(14);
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

  it('REJECT a store that keeps one row per memory and key in a run, the newest (correction 1)', async () => {
    const { failed } = await memoryRun(adapterOf(new MemoryDouble('keeps_newest_per_key')));
    // (a) red when no case writes two entries with the same memory and key in one run (the
    //     second-write case's new entry given a key of its own again); (b) prints the message: the
    //     first write's row is gone.
    // Unit 3: the read law's order case writes one key several times in a run, so it fails too.
    expect(failed).toHaveLength(2);
    expect(failed[1]).toMatch(/^MEMORY_READ_BY_KEY: all of the offers: rowsForKey must return /);
    expect(failed[0]).toMatch(
      /^MEMORY_ROW_PER_STAMP: run [^ ,]+, entry 0: rowsOfRun must return the one row core's memoryRowsOf derives for each remembered entry; it returned \[\], core derives \[\{"run_id".*\}\]$/,
    );
  });

  it('REJECT a store that keeps one row per memory and key in a run, the first (correction 1)', async () => {
    const { failed } = await memoryRun(adapterOf(new MemoryDouble('keeps_first_per_key')));
    // (a) red as the test above; (b) prints the message: the second write's row is missing.
    // Unit 3: the read law's order case writes one key several times in a run, so it fails too.
    expect(failed).toHaveLength(2);
    expect(failed[1]).toMatch(/^MEMORY_READ_BY_KEY: all of the offers: rowsForKey must return /);
    expect(failed[0]).toMatch(
      /^MEMORY_ROW_PER_STAMP: run [^ ,]+, entry 1: rowsOfRun must return the one row core's memoryRowsOf derives for each remembered entry; it returned \[\], core derives \[\{"run_id".*\}\]$/,
    );
  });

  it('REJECT a store whose import fills a missing now from its own clock, frozen before any fixed date (correction 1)', async () => {
    const frozen = '2026-01-01T00:00:00.000Z';
    // (a) red when the import law's entries are dated by constants, not from the store's clock
    //     (the double then keeps both rows without now); (b) prints the message.
    const { failed } = await memoryRun(
      adapterOf(new MemoryDouble('fills_now_from_clock', settableClock(frozen))),
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(
      /^MEMORY_IMPORT_SKIPS_EXPIRED: run [^ ,]+, entry 0: after an import without now, rowsOfRun must return the one row core's memoryRowsOf derives for each remembered entry; it returned \[\], core derives \[\{"run_id".*\}\]$/,
    );
    // (a) red when the frozen clock alone fails a correct store (the failure above would then not
    //     be the flaw's); (b) prints each failure.
    expect(
      (await memoryRun(adapterOf(new MemoryDouble('none', settableClock(frozen))))).failed,
    ).toEqual([]);
  });
});
