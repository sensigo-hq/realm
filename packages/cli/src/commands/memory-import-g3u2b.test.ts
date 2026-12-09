// memory-import-g3u2b.test.ts — gap 3 (memory across runs), unit 2b, check 4: an import writes the
// memory rows of the run it brings in, through the importer's own core (`importFile`, what `realm run
// import` runs per file) into a REAL scratch store opened on a test clock. The export is the one
// `realm run export` writes (its own `buildExportBundle`, over an in-memory store seeded with the
// run), holding three remembered entries: one whose keep time has passed by the home's clock, one
// still kept, and one whose key a forget marker (inserted by hand: unit 6's commands write them)
// covers. Fake values only.
//
// Every assertion names (a) the change that turns it red and (b) what it prints on failure.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryKeyHashOf, type Clock, type EvidenceSnapshot, type RunRecord } from '@sensigo/realm';
import { openRealmHome, type RealmHome } from '@sensigo/realm-store-sqlite';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { InMemoryStore } from '@sensigo/realm-testing';
import { afterEach, describe, expect, it } from 'vitest';
import { buildExportBundle } from './export.js';
import { importFile, importLine } from './run-import-core.js';

const roots: string[] = [];
const homes: RealmHome[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) home.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A clock that stands at `iso`. */
const standing = (iso: string): Clock => ({ now: () => new Date(iso), at: () => () => undefined });

/** A scratch folder with a `runs/` folder for the file, and a real store home opened on `clock`. */
async function scratch(clock: Clock): Promise<{ root: string; home: RealmHome }> {
  const root = mkdtempSync(join(tmpdir(), 'realm-g3u2b-import-'));
  roots.push(root);
  mkdirSync(join(root, 'runs'));
  const home = await openRealmHome({ home: join(root, '.realm'), clock });
  homes.push(home);
  return { root, home };
}

/** One remembered entry of `record_offer` for `email`, written at `at`, kept `days` days. */
function remembered(email: string, at: string, days: number): EvidenceSnapshot {
  return {
    step_id: 'record_offer',
    started_at: at,
    completed_at: at,
    duration_ms: 1,
    input_summary: {},
    output_summary: { offer: email },
    status: 'success',
    evidence_hash: `g3u2b-${email}`,
    remembered: {
      as: 'offers',
      key: { customer_email: email },
      expires_at: new Date(Date.parse(at) + days * 24 * 60 * 60 * 1000).toISOString(),
    },
  };
}

/**
 * The run another home exported: finished, three remembered entries. `short@` is kept one day (to
 * 2026-11-02T10:01Z), `kept@` thirty, `forgotten@` thirty under a marker of 2026-11-05.
 */
const RUN: RunRecord = {
  id: 'run-g3u2b-import',
  workflow_id: 'wf-import-g3u2b',
  workflow_version: 1,
  completed_steps: ['record_offer'],
  in_progress_steps: [],
  failed_steps: [],
  skipped_steps: [],
  run_phase: 'completed',
  version: 4,
  params: {},
  evidence: [
    remembered('short@example.com', '2026-11-01T10:01:00.000Z', 1),
    remembered('kept@example.com', '2026-11-01T10:02:00.000Z', 30),
    remembered('forgotten@example.com', '2026-11-01T10:03:00.000Z', 30),
  ],
  created_at: '2026-11-01T10:00:00.000Z',
  updated_at: '2026-11-01T10:10:00.000Z',
  terminal_state: true,
  terminal_reason: 'All steps completed',
  sealed_by: { arm: 'complete', step: 'record_offer' },
};

/** The export bundle `realm run export` writes for `RUN`, as a file under `<root>/runs/`. */
async function exported(root: string): Promise<string> {
  const store = new InMemoryStore();
  store.seed(RUN);
  const { bundle } = await buildExportBundle(
    RUN.id,
    {
      runStore: store,
      failedAttemptStore: { read: async () => ({ records: [], capped: false }) },
      traceBufferStore: { readAllForRun: async () => ({}), listSealedForRun: async () => [] },
    },
    new Date('2026-11-01T10:10:00.000Z'),
  );
  const path = join(root, 'runs', 'run.json');
  writeFileSync(path, JSON.stringify(bundle, null, 2));
  return path;
}

/** Inserts the forget marker of `forgotten@` into the home's file, by hand. */
async function forget(root: string): Promise<void> {
  const c = await openForeignConnection(join(root, '.realm'));
  try {
    c.prepare(
      'INSERT INTO memory_forgotten (workflow_id, memory, key_hash, forgotten_at) VALUES (?, ?, ?, ?)',
    ).run(
      RUN.workflow_id,
      'offers',
      memoryKeyHashOf({ customer_email: 'forgotten@example.com' }),
      '2026-11-05T00:00:00.000Z',
    );
  } finally {
    c.close();
  }
}

/** Imports the export into a home on `clock`; its line, and the emails its memory rows hold. */
async function importOn(clock: Clock): Promise<{ line: string; rows: string[] }> {
  const { root, home } = await scratch(clock);
  await forget(root);
  const result = await importFile(await exported(root), home);
  const line = result.kind === 'word' ? importLine(result) : `STOP ${result.stop}`;
  const rows = (await home.runStore.memory.rowsOfRun(RUN.id)).map(
    (r) => `${r.seq} ${r.key['customer_email']}`,
  );
  return { line, rows };
}

describe('gap 3 (2b), check 4 — an import writes the rows of the entries still kept and not forgotten', () => {
  it("on a home whose clock is past one entry's keep time: one row; on a home whose clock is before every one: two", async () => {
    const past = await importOn(standing('2026-11-10T00:00:00.000Z'));
    const before = await importOn(standing('2026-11-01T12:00:00.000Z'));
    // (a) red when the import gives `save` no reading (the first home then keeps the expired
    //     entry: two rows), or when a forgotten key is written back (a row for seq 2); (b) prints
    //     each import's line and its rows' seq and email.
    expect({ past, before }).toEqual({
      past: { line: expect.stringContaining('imported') as unknown, rows: ['1 kept@example.com'] },
      before: {
        line: expect.stringContaining('imported') as unknown,
        rows: ['0 short@example.com', '1 kept@example.com'],
      },
    });
  });
});
