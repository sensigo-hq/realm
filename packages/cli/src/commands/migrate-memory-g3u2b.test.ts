// migrate-memory-g3u2b.test.ts — gap 3 (memory across runs), unit 2b, check 8, on the BUILT CLI:
// `realm db migrate --to 2` on a version-3 file that holds memory. The file is made by the store
// package's own open: one run whose two remembered entries the store wrote as two memory rows (by
// `update`, as the store kit writes stamps), one forget marker inserted by hand (unit 6's commands
// write them), one undelivered callback row (a raw insert, as the callback cells plant one), and one
// reservation the store wrote. The
// step back says what each feature loses, each with its own count, on the 3→2 line; the run's
// entries stay; a migrate forward again creates the memory tables empty. The home is
// `<scratch>/.realm` with HOME set to the scratch folder, so its backups folder is never shared.
// Fake values only.
//
// Every assertion names (a) the change that turns it red and (b) what it prints on failure.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryKeyHashOf, type EvidenceSnapshot } from '@sensigo/realm';
import { openRealmHome } from '@sensigo/realm-store-sqlite';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_CLI = join(HERE, '..', '..', 'dist', 'index.js');

let root = '';
let base = '';
let home = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'realm-g3u2b-cli-'));
  base = mkdtempSync(join(tmpdir(), 'realm-g3u2b-cwd-'));
  home = join(root, '.realm');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(base, { recursive: true, force: true });
});

/** Runs the built `realm` with HOME set to the scratch root; a run that hangs is killed (a red). */
function realm(args: string[]): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [DIST_CLI, ...args], {
    cwd: base,
    env: { PATH: process.env['PATH'] ?? '', HOME: root, REALM_NO_NUDGE: '1' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** One remembered entry of step `record_offer`, as the engine stamps one, for `email`. */
function remembered(email: string, minute: number): EvidenceSnapshot {
  const at = `2030-01-01T00:0${minute}:00.000Z`;
  return {
    step_id: 'record_offer',
    started_at: at,
    completed_at: at,
    duration_ms: 1,
    input_summary: {},
    output_summary: { rung: minute },
    status: 'success',
    evidence_hash: `g3u2b-${minute}`,
    remembered: {
      as: 'offers',
      key: { customer_email: email },
      expires_at: `2030-01-31T00:0${minute}:00.000Z`,
    },
  };
}

/** The file: one run with two remembered entries, one forget marker, one undelivered callback, one reservation. */
async function homeWithMemory(): Promise<string> {
  const h = await openRealmHome({ home });
  const { record } = await h.runStore.create({
    workflowId: 'offers-g3u2b',
    workflowVersion: 1,
    params: {},
  });
  await h.runStore.update({
    ...record,
    evidence: [remembered('jane@example.com', 1), remembered('ali@example.com', 2)],
  });
  const rows = (await h.runStore.memory.rowsOfRun(record.id)).length;
  await h.runStore.memory.reserve({
    workflow_id: 'offers-g3u2b',
    asked_by: 'offers-g3u2b',
    memory: 'offers',
    key_hash: memoryKeyHashOf({ customer_email: 'dan@example.com' }),
    run_id: record.id,
    saving_steps: ['record_offer'],
    since: new Date('2030-01-01T00:00:00.000Z'),
    now: new Date('2030-02-01T00:00:00.000Z'),
    until: new Date('2030-02-08T00:00:00.000Z'),
  });
  h.close();
  expect(rows).toBe(2);
  const c = await openForeignConnection(home);
  try {
    c.prepare(
      'INSERT INTO memory_forgotten (workflow_id, memory, key_hash, forgotten_at) VALUES (?, ?, ?, ?)',
    ).run(
      'offers-g3u2b',
      'offers',
      memoryKeyHashOf({ customer_email: 'old@example.com' }),
      '2030-02-01T00:00:00.000Z',
    );
    c.prepare(
      'INSERT INTO callbacks (run_id, workflow_id, host, webhook_id, status, attempts, created_at, ' +
        "next_attempt_at, url, body) VALUES (?, 'offers-g3u2b', 'hooks.example:443', 'webhook-g3u2b', " +
        "'pending', 0, '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', NULL, NULL)",
    ).run(record.id);
  } finally {
    c.close();
  }
  return record.id;
}

/** What a second connection reads of the file: its tables and counts. */
async function readFile(runId: string): Promise<Record<string, unknown>> {
  const c = await openForeignConnection(home);
  try {
    const has = (name: string): boolean =>
      c.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name) !== undefined;
    const count = (sql: string, ...params: unknown[]): number =>
      Number(Object.values(c.prepare(sql).get(...params) ?? {})[0]);
    return {
      entries: count('SELECT count(*) FROM evidence WHERE run_id = ?', runId),
      memory: has('memory') ? count('SELECT count(*) FROM memory') : 'no table',
      forgotten: has('memory_forgotten')
        ? count('SELECT count(*) FROM memory_forgotten')
        : 'no table',
      horizons: has('memory_horizons') ? count('SELECT count(*) FROM memory_horizons') : 'no table',
      reservations: has('memory_reservations')
        ? count('SELECT count(*) FROM memory_reservations')
        : 'no table',
    };
  } finally {
    c.close();
  }
}

const CALLBACKS_1 =
  'The callbacks and callback_keys tables were dropped: 1 undelivered callback(s) and signing key(s), counted together, are no longer in the file.';
const MEMORY_2 =
  "The memory tables were dropped: 2 remembered value(s) that later runs could recall are no longer in the file. The runs' own evidence is kept. Migrating forward again starts memory empty.";
const FORGOTTEN_1 =
  "1 record(s) of what was forgotten are no longer in the file: an import made after this can bring a forgotten customer's memory back.";
const RESERVATION_1 =
  'The memory_reservations table was dropped: 1 reservation(s) held by runs are no longer in the file.';

describe('gap 3 (2b), check 8 — the step back to 2 drops the memory tables and says what each feature loses', () => {
  it('migrate --to 2: the four loss sentences on the 3→2 line, each with its own count; the entries kept; migrate again: the tables back, empty', async () => {
    const runId = await homeWithMemory();
    const back = realm(['db', 'migrate', '--to', '2', '--no-backup']);
    // CP-3b: the file is at version 4, so version 4's step back prints its own line first; this
    // check reads version 3's.
    const stepped = back.stdout
      .split('\n')
      .filter((l) => l.startsWith('Stepped ') && l.includes('from schema version 3 to 2'));
    const afterBack = await readFile(runId);
    const forward = realm(['db', 'migrate', '--no-backup']);
    const afterForward = await readFile(runId);
    // (a) red when the step back gives one count for every feature (the callbacks' count read for
    //     memory too), says the sentences in another order or on other lines, drops the runs'
    //     entries, leaves a memory table behind, or when the step forward does not create them
    //     empty; (b) prints both commands' exit codes and stderr, the Stepped line, and the file
    //     read after each.
    expect({
      back: { code: back.code, stderr: back.stderr },
      stepped: stepped.map((l) => l.slice(l.indexOf("version 2's.") + "version 2's. ".length)),
      afterBack,
      forward: { code: forward.code, stderr: forward.stderr },
      afterForward,
    }).toEqual({
      back: { code: 0, stderr: '' },
      stepped: [`${CALLBACKS_1} ${MEMORY_2} ${FORGOTTEN_1} ${RESERVATION_1}`],
      afterBack: {
        entries: 2,
        memory: 'no table',
        forgotten: 'no table',
        horizons: 'no table',
        reservations: 'no table',
      },
      forward: { code: 0, stderr: '' },
      afterForward: { entries: 2, memory: 0, forgotten: 0, horizons: 0, reservations: 0 },
    });
  }, 60_000); // two cold starts of the built CLI
});
