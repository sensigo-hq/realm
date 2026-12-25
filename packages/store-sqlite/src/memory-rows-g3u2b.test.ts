// memory-rows-g3u2b.test.ts — gap 3 (memory across runs), unit 2b (prompt gap3-u2b-memory-sqlite.md):
// the SQLite store keeps memory. Real homes in a temp folder, opened on a test clock; steps run by the
// engine's own door (`executeStep`, `submitHumanResponse`), a stamp written by `update` as the store
// kit writes one, a run purged by the home's purge; what is stored read back through the port
// (`runStore.memory.rowsOfRun`) and, for what the port cannot show, by a second connection. Checks 1,
// 2, 3, 5, 6, 7 and 9 of the prompt; the import, check 4, and the step back, check 8, are the CLI's
// cells (`memory-import-g3u2b.test.ts`, `migrate-memory-g3u2b.test.ts`). Fake values only; no model
// calls (an agent's answer is the test's own input).
//
// Every assertion names (a) the change that turns it red and (b) what it prints on failure.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ExtensionRegistry,
  executeStep,
  loadWorkflowFromString,
  memoryKeyHashOf,
  submitHumanResponse,
  type Clock,
  type EvidenceSnapshot,
  type RunRecord,
  type StepHandler,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseLike } from './driver.js';
import { openRealmHome } from './index.js';
import type { RealmHome } from './open-realm-home.js';
import { openForeignConnection } from './test-support/foreign-connection.js';

/** The instant the cells' clock stands at: every entry's `completed_at`. */
const T = '2030-05-06T07:08:09.000Z';
const DAY_MS = 24 * 60 * 60 * 1000;
const plusDays = (at: string, days: number): string =>
  new Date(Date.parse(at) + days * DAY_MS).toISOString();

const dirs: string[] = [];
const handles: RealmHome[] = [];
const connections: DatabaseLike[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
  for (const h of handles.splice(0)) h.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A clock that stands at `T`. */
const clock: Clock = { now: () => new Date(T), at: () => () => undefined };

/** A new home on the test clock: its folder and its handle. */
async function open(): Promise<{ home: string; handle: RealmHome }> {
  const dir = mkdtempSync(join(tmpdir(), 'realm-g3u2b-'));
  dirs.push(dir);
  const home = join(dir, '.realm');
  const handle = await openRealmHome({ home, clock });
  handles.push(handle);
  return { home, handle };
}

/** Another connection on the home's file: the reader of what is stored, or another writer. */
async function foreign(home: string): Promise<DatabaseLike> {
  const c = await openForeignConnection(home);
  connections.push(c);
  return c;
}

const dispatcher = async () => ({});

/** `normalize_email` gives the key (a customer's email), `record_offer` the output. */
function offerRegistry(): ExtensionRegistry {
  const registry = new ExtensionRegistry();
  registry.register('handler', 'norm', {
    id: 'norm',
    execute: async () => ({ data: { email: 'jane@example.com' } }),
  } as StepHandler);
  registry.register('handler', 'offer', {
    id: 'offer',
    execute: async () => ({ data: { rung: 2 } }),
  } as StepHandler);
  return registry;
}

/** The handler offer case: `record_offer` remembers the offer under the customer's email. */
const OFFERS = loadWorkflowFromString(`id: offers-g3u2b
name: Offers
version: 1
steps:
  normalize_email:
    description: Normalise the customer's email.
    execution: auto
    handler: norm
  record_offer:
    description: Record the offer made.
    execution: auto
    handler: offer
    depends_on: [normalize_email]
    remember:
      as: offers
      key: { customer_email: context.resources.normalize_email.email }
      keep_days: 90
`);

/** The same two steps, each remembering: two settles of one run, each writing a row. */
const BOTH_REMEMBER = loadWorkflowFromString(`id: emails-g3u2b
name: Emails
version: 1
steps:
  normalize_email:
    description: Normalise the customer's email.
    execution: auto
    handler: norm
    remember:
      as: emails
      key: { customer_email: context.resources.normalize_email.email }
      keep_days: 30
  record_offer:
    description: Record the offer made.
    execution: auto
    handler: offer
    depends_on: [normalize_email]
    remember:
      as: offers
      key: { customer_email: context.resources.normalize_email.email }
      keep_days: 90
`);

/** An agent step behind a gate that remembers its route: the answer entry writes the row. */
const ROUTES = loadWorkflowFromString(`id: routes-g3u2b
name: Routes
version: 1
steps:
  classify:
    description: Route the ticket.
    execution: agent
    output_schema: { type: object, required: [route], properties: { route: { type: string } } }
    trust: human_confirmed
    gate:
      choices: [approve, reject]
    remember:
      as: routes
      key: { route: context.resources.classify.route }
      keep_days: 30
`);

/** Runs the steps of `def` in order on a new run of the home's store; returns the run's id. */
async function runSteps(handle: RealmHome, def: WorkflowDefinition): Promise<string> {
  const { record } = await handle.runStore.create({
    workflowId: def.id,
    workflowVersion: 1,
    params: {},
  });
  const base = { runId: record.id, input: {}, dispatcher, registry: offerRegistry() };
  for (const command of Object.keys(def.steps)) {
    await executeStep(handle.runStore, def, { ...base, command });
  }
  return record.id;
}

const lastOf = (r: RunRecord, step: string): EvidenceSnapshot =>
  r.evidence.filter((e) => e.step_id === step).at(-1)!;

/** The memory rows of every run in the file, as a second connection counts them. */
const memoryCount = (c: DatabaseLike): number =>
  Number(c.prepare('SELECT count(*) AS n FROM memory').get()?.['n']);

describe('gap 3 (2b), check 1 — a step that remembers: its entry and its one row, in one write', () => {
  it('a handler writer settled through the store: one row, read back field for field, with no choice and no supplier', async () => {
    const { handle } = await open();
    const runId = await runSteps(handle, OFFERS);
    const stored = (await handle.runStore.get(runId)).record;
    const entry = lastOf(stored, 'record_offer');
    const rows = await handle.runStore.memory.rowsOfRun(runId);
    // (a) red when the settle's write leaves the rows out (writeRunUpdate without storeMemoryRows:
    //     no row), or a NULL `choice`/`supplied_by` reads back as a key; (b) prints the rows read.
    expect(rows).toEqual([
      {
        run_id: runId,
        seq: stored.evidence.indexOf(entry),
        workflow_id: 'offers-g3u2b',
        workflow_version: 1,
        step: 'record_offer',
        memory: 'offers',
        key: { customer_email: 'jane@example.com' },
        key_hash: memoryKeyHashOf({ customer_email: 'jane@example.com' }),
        at: T,
        expires_at: plusDays(T, 90),
        saved_by: 'offers-g3u2b',
        value: { rung: 2 },
      },
    ]);
    // (a) red when an absent field is read back as a key (`toEqual` above ignores an `undefined`
    //     one); (b) prints the keys the row has.
    expect(Object.keys(rows[0]!)).not.toContain('choice');
    expect(Object.keys(rows[0]!)).not.toContain('supplied_by');
  });
});

describe('gap 3 (2b), check 2 — a gate answer that remembers: the supplier of the entry it opened on', () => {
  it("a gated agent writer's answer: the row's supplied_by is 'agent', with the choice", async () => {
    const { handle } = await open();
    const { record } = await handle.runStore.create({
      workflowId: ROUTES.id,
      workflowVersion: 1,
      params: {},
    });
    const opened = await executeStep(handle.runStore, ROUTES, {
      runId: record.id,
      command: 'classify',
      input: { route: 'billing' },
      dispatcher: async (_step, input) => ({ ...input }),
    });
    expect(opened.status).toBe('confirm_required');
    const gate = (await handle.runStore.get(record.id)).record.pending_gate!;
    await submitHumanResponse(handle.runStore, ROUTES, {
      runId: record.id,
      gateId: gate.gate_id,
      choice: 'approve',
    });
    const stored = (await handle.runStore.get(record.id)).record;
    const answer = lastOf(stored, 'classify');
    expect(answer.kind).toBe('gate_response');
    // (a) red when the write passes only its new entries as the run's evidence (the answer's
    //     supplier is then looked for in nothing, and the row has none); (b) prints the rows.
    expect(
      (await handle.runStore.memory.rowsOfRun(record.id)).map((r) => ({
        seq: r.seq,
        choice: r.choice,
        supplied_by: r.supplied_by,
      })),
    ).toEqual([{ seq: stored.evidence.indexOf(answer), choice: 'approve', supplied_by: 'agent' }]);
  });
});

describe('gap 3 (2b), check 3 — update with a stamped entry, as the store kit writes stamps', () => {
  it('an entry written by `update` with a remembered stamp gets its row', async () => {
    const { handle } = await open();
    const { record } = await handle.runStore.create({
      workflowId: 'kit-g3u2b',
      workflowVersion: 3,
      params: {},
    });
    const entry: EvidenceSnapshot = {
      step_id: 'record_offer',
      started_at: '2026-01-01T00:00:00.000Z',
      completed_at: '2026-01-01T00:00:01.000Z',
      duration_ms: 1,
      input_summary: {},
      output_summary: { rung: 2 },
      status: 'success',
      evidence_hash: 'g3u2b-update',
      remembered: {
        as: 'offers',
        key: { customer_email: 'a@example.test', order: '42' },
        value: { rung: 2 },
        choice: 'approve',
        expires_at: '2026-04-01T00:00:01.000Z',
      },
    };
    await handle.runStore.update({ ...record, evidence: [entry] });
    // (a) red when only the settle's path writes rows (an update's `prepared` write leaves them
    //     out); (b) prints the rows.
    expect(await handle.runStore.memory.rowsOfRun(record.id)).toEqual([
      {
        run_id: record.id,
        seq: 0,
        workflow_id: 'kit-g3u2b',
        workflow_version: 3,
        step: 'record_offer',
        memory: 'offers',
        key: { customer_email: 'a@example.test', order: '42' },
        key_hash: memoryKeyHashOf({ customer_email: 'a@example.test', order: '42' }),
        at: '2026-01-01T00:00:01.000Z',
        expires_at: '2026-04-01T00:00:01.000Z',
        choice: 'approve',
        saved_by: 'kit-g3u2b',
        value: { rung: 2 },
      },
    ]);
  });
});

describe('gap 3 (2b), check 5 — a write whose transaction fails: neither the entry nor a row', () => {
  it('a trigger another connection adds on `memory` refuses the row: the settle fails, and the entry is not stored either', async () => {
    const { home, handle } = await open();
    const { record } = await handle.runStore.create({
      workflowId: OFFERS.id,
      workflowVersion: 1,
      params: {},
    });
    const base = { runId: record.id, input: {}, dispatcher, registry: offerRegistry() };
    await executeStep(handle.runStore, OFFERS, { ...base, command: 'normalize_email' });
    const c = await foreign(home);
    c.exec(
      'CREATE TRIGGER g3u2b_refuse_memory BEFORE INSERT ON memory ' +
        "BEGIN SELECT RAISE(ABORT, 'the test refuses every memory row'); END",
    );
    let refused: string;
    try {
      const reply = await executeStep(handle.runStore, OFFERS, {
        ...base,
        command: 'record_offer',
      });
      // The engine's answer to a store write that failed: an error reply, the step not applied.
      refused = `${reply.status} ${String((reply as unknown as Record<string, unknown>)['error_code'])}`;
    } catch (err) {
      refused = (err as Error).message;
    }
    const stored = (await handle.runStore.get(record.id)).record;
    // (a) red when the rows are written in a transaction of their own after the evidence commits
    //     (the entry then stays without its row) or the refusal is swallowed; (b) prints how the
    //     step ended, the stored steps and entries, and the memory rows.
    expect({
      refused,
      offerEntries: stored.evidence.filter((e) => e.step_id === 'record_offer').length,
      completed: stored.completed_steps,
      rows: memoryCount(c),
    }).toEqual({
      refused: 'error ENGINE_STORE_FAILED',
      offerEntries: 0,
      completed: ['normalize_email'],
      rows: 0,
    });
  });
});

describe('gap 3 (2b), check 6 — two writes of one run: each derives only its own new entries', () => {
  it('two settles of one run, each remembering: both applied, and two rows at the two entries', async () => {
    const { handle } = await open();
    const runId = await runSteps(handle, BOTH_REMEMBER);
    const stored = (await handle.runStore.get(runId)).record;
    const seqOf = (step: string): number => stored.evidence.indexOf(lastOf(stored, step));
    // (a) red when every write derives from seq 0 (the second settle re-derives the first row,
    //     the insert-once trigger refuses it, and the step is not applied); (b) prints the steps
    //     completed and each row's seq and memory.
    expect({
      completed: stored.completed_steps,
      rows: (await handle.runStore.memory.rowsOfRun(runId)).map((r) => [r.seq, r.memory]),
    }).toEqual({
      completed: ['normalize_email', 'record_offer'],
      rows: [
        [seqOf('normalize_email'), 'emails'],
        [seqOf('record_offer'), 'offers'],
      ],
    });
  });
});

describe("gap 3 (2b), check 7 — a run's purge leaves its memory rows", () => {
  it('rowsOfRun before and after the purge: the same rows', async () => {
    const { handle } = await open();
    const runId = await runSteps(handle, OFFERS);
    const ended = (await handle.runStore.get(runId)).record;
    expect(ended.terminal_state).toBe(true);
    const before = await handle.runStore.memory.rowsOfRun(runId);
    const report = await handle.purge([{ runId, version: ended.version }]);
    // (a) red when the purge deletes the run's memory rows with its other rows; (b) prints the
    //     purge's outcome and the rows before and after.
    expect({
      outcome: report.runs.map((o) => o.outcome),
      before: before.length,
      after: await handle.runStore.memory.rowsOfRun(runId),
    }).toEqual({ outcome: ['purged'], before: 1, after: before });
  });
});

describe('gap 3 (2b), check 9 — a memory row is written once and never changed', () => {
  it('an UPDATE of a row and an INSERT OR REPLACE at its (run_id, seq) are both refused, and the row stays', async () => {
    const { home, handle } = await open();
    const runId = await runSteps(handle, OFFERS);
    const [row] = await handle.runStore.memory.rowsOfRun(runId);
    const c = await foreign(home);
    const attempt = (sql: string, ...params: unknown[]): string => {
      try {
        c.prepare(sql).run(...params);
        return 'written';
      } catch (err) {
        return (err as Error).message;
      }
    };
    const refusals = [
      attempt('UPDATE memory SET value = \'{"rung":9}\' WHERE run_id = ?', runId),
      attempt(
        'INSERT OR REPLACE INTO memory (run_id, seq, workflow_id, workflow_version, step, memory, ' +
          'key, key_hash, at, expires_at, choice, supplied_by, saved_by, value) ' +
          'VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)',
        runId,
        row!.seq,
        row!.workflow_id,
        row!.step,
        row!.memory,
        '{"customer_email":"jane@example.com"}',
        row!.key_hash,
        row!.at,
        row!.expires_at,
        row!.saved_by,
        '{"rung":9}',
      ),
    ];
    // (a) red when the insert-once trigger is left out (the REPLACE then deletes and rewrites the
    //     row) or the no-update trigger is (the UPDATE lands); (b) prints both answers and the row.
    expect({ refusals, row: await handle.runStore.memory.rowsOfRun(runId) }).toEqual({
      refusals: [
        'realm.db: memory rows are written once',
        'realm.db: memory rows are written once',
      ],
      row: [row],
    });
  });
});
