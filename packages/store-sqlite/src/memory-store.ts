// memory-store.ts — gap 3 (memory across runs), unit 2b: the memory tables of a SQLite home (store
// format 3), and the rows store over them, core's `MemoryStore` (`SqliteMemoryStore`, the run store's
// `memory`). Package-internal: the package's entry does not export it.
//
// Memory lives in its own table, written in the same transaction as the run's evidence (owner,
// 73eb38fd). Evidence enters the store at one place, the evidence INSERT of `run-rows.ts`, used by
// `insertRunRecord` (create, `save`) and `writeRunUpdate` (update, settle); each calls
// `storeMemoryRows` inside its own savepoint, after the entries, so a write's entries and their rows
// land together or not at all. The store re-implements none of the rule: core's pure `memoryRowsOf`
// derives every row, and this module writes what it returns with a plain INSERT (the table's
// triggers refuse a second row at a run's `seq` and any change). A run's purge leaves its rows:
// memory outlives runs. The forget markers and horizons are read here; `realm memory purge` writes horizons
// (`home-memory.ts`) and `realm memory forget` writes markers (`home-forget.ts`).
// `reserve` keeps which run may save under a key (`memory_reservations`), by core's one rule.
import {
  brandClass,
  canonicalJson,
  memoryRowsOf,
  refuseUnsharedMemory,
  reservationDecision,
  type MemoryForgetMarker,
  type MemoryHorizon,
  type MemoryKeyRequest,
  type MemoryReservation,
  type MemoryReserveAnswer,
  type MemoryReserveRequest,
  type MemoryRow,
  type MemoryStore,
  type RunRecord,
} from '@sensigo/realm';
import { REALM_STORE_SQLITE_BRAND } from './brand.js';
import type { RealmDb } from './connection.js';
import type { DatabaseLike } from './driver.js';

/** The `memory` table's columns, in the order a row is written: core's `MemoryRow` fields. */
const COLUMNS = [
  'run_id',
  'seq',
  'workflow_id',
  'workflow_version',
  'step',
  'memory',
  'key',
  'key_hash',
  'at',
  'expires_at',
  'choice',
  'supplied_by',
  'saved_by',
  'value',
] as const;

/** A plain INSERT, never `OR IGNORE` or `OR REPLACE`: a second row at a run's `seq` is an error. */
const INSERT_ROW = `INSERT INTO memory (${COLUMNS.join(', ')}) VALUES (?${', ?'.repeat(COLUMNS.length - 1)})`;

const SELECT_RUN = `SELECT ${COLUMNS.join(', ')} FROM memory WHERE run_id = ? ORDER BY seq`;

/** `MemoryStore.rowsForKey`'s read, which `memory_by_key` serves. Times compare as their stored text. */
const SELECT_KEY = `SELECT ${COLUMNS.join(', ')} FROM memory WHERE workflow_id = ? AND memory = ? AND key_hash = ? AND at >= ? AND expires_at > ? AND run_id <> ? ORDER BY at DESC, run_id, seq LIMIT ?`;

const SELECT_FORGOTTEN =
  'SELECT memory, key_hash, forgotten_at FROM memory_forgotten WHERE workflow_id = ?';

const SELECT_HORIZONS = 'SELECT memory, through FROM memory_horizons WHERE workflow_id = ?';

/** A reservation's place: the table's primary key. */
const HERE = 'workflow_id = ? AND memory = ? AND key_hash = ?';

const RESERVATION = 'run_id, saving_steps, started_step, starts, since, until';

const SELECT_RESERVATION = `SELECT ${RESERVATION} FROM memory_reservations WHERE ${HERE}`;

/** One row per key: a new holder's row takes the place of one that no longer holds it. */
const PUT_RESERVATION =
  'INSERT OR REPLACE INTO memory_reservations (workflow_id, memory, key_hash, run_id, saving_steps, started_step, starts, since, until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';

const DELETE_PAST_RESERVATIONS = 'DELETE FROM memory_reservations WHERE until <= ?';

const DELETE_HOLDERS_RESERVATION = `DELETE FROM memory_reservations WHERE ${HERE} AND run_id = ?`;

/** What a write of a run's evidence gives the row writer: the run, its evidence, and where it grew. */
export interface MemoryWrite {
  readonly runId: string;
  readonly workflowId: string;
  readonly workflowVersion: number;
  /** The run's whole evidence after the write, entry `seq` at `evidence[seq]`. */
  readonly evidence: readonly unknown[];
  /** The run's own: a renamed step's earlier entries keep its old name. */
  readonly moves: RunRecord['moves'];
  /** The number of entries stored before the write: rows are derived from this `seq` on. */
  readonly fromSeq: number;
  /** A reading the caller took (`save`'s caller, the import), so an entry past its time gives none. */
  readonly now?: Date;
}

/** Whether an entry from `fromSeq` on carries a `remembered` stamp of its own. */
function carriesStamp(evidence: readonly unknown[], fromSeq: number): boolean {
  for (let seq = fromSeq; seq < evidence.length; seq += 1) {
    const entry = evidence[seq];
    if (typeof entry === 'object' && entry !== null && Object.hasOwn(entry, 'remembered')) {
      return true;
    }
  }
  return false;
}

/**
 * Writes the memory rows core's `memoryRowsOf` derives from a write's new entries, in the caller's
 * transaction (inside the writer's own savepoint): the run's workflow's forget markers and horizons
 * are read, and only when a new entry carries `remembered`, so a write that remembers nothing reads
 * nothing more. A row the run saves under a key it holds a reservation of deletes the reservation:
 * from then on the row counts. Synchronous; reads no clock; throws what SQLite and the table's triggers throw.
 */
export function storeMemoryRows(db: DatabaseLike, write: MemoryWrite): void {
  if (!carriesStamp(write.evidence, write.fromSeq)) return;
  const forgotten: MemoryForgetMarker[] = db
    .prepare(SELECT_FORGOTTEN)
    .all(write.workflowId)
    .map((row) => ({
      memory: String(row['memory']),
      key_hash: String(row['key_hash']),
      forgotten_at: String(row['forgotten_at']),
    }));
  const horizons: MemoryHorizon[] = db
    .prepare(SELECT_HORIZONS)
    .all(write.workflowId)
    .map((row) => ({ memory: String(row['memory']), through: String(row['through']) }));
  const { rows } = memoryRowsOf({ ...write, forgotten, horizons });
  if (rows.length === 0) return;
  const insert = db.prepare(INSERT_ROW);
  const release = db.prepare(DELETE_HOLDERS_RESERVATION);
  for (const row of rows) {
    release.run(row.workflow_id, row.memory, row.key_hash, row.run_id);
    insert.run(
      row.run_id,
      row.seq,
      row.workflow_id,
      row.workflow_version,
      row.step,
      row.memory,
      canonicalJson(row.key),
      row.key_hash,
      row.at,
      row.expires_at,
      row.choice ?? null,
      row.supplied_by ?? null,
      row.saved_by,
      JSON.stringify(row.value),
    );
  }
}

/** A stored row as core's `MemoryRow`: the key and the value parsed, a NULL column left out. */
function rowOf(row: Readonly<Record<string, unknown>>): MemoryRow {
  const choice = row['choice'];
  const suppliedBy = row['supplied_by'];
  return {
    run_id: String(row['run_id']),
    seq: Number(row['seq']),
    workflow_id: String(row['workflow_id']),
    workflow_version: Number(row['workflow_version']),
    step: String(row['step']),
    memory: String(row['memory']),
    key: JSON.parse(String(row['key'])) as Record<string, string>,
    key_hash: String(row['key_hash']),
    at: String(row['at']),
    expires_at: String(row['expires_at']),
    ...(choice !== null && choice !== undefined ? { choice: String(choice) } : {}),
    ...(suppliedBy !== null && suppliedBy !== undefined ? { supplied_by: String(suppliedBy) } : {}),
    saved_by: String(row['saved_by']),
    value: JSON.parse(String(row['value'])) as Record<string, unknown>,
  };
}

/** The reservation stored under a request's key, or `undefined`. */
function reservationAt(
  db: DatabaseLike,
  key: Pick<MemoryReserveRequest, 'workflow_id' | 'memory' | 'key_hash'>,
): MemoryReservation | undefined {
  const row = db.prepare(SELECT_RESERVATION).get(key.workflow_id, key.memory, key.key_hash);
  return row === undefined ? undefined : reservationOf(row);
}

/** A stored row as core's `MemoryReservation`. */
function reservationOf(row: Readonly<Record<string, unknown>>): MemoryReservation {
  const started = row['started_step'];
  return {
    run_id: String(row['run_id']),
    saving_steps: JSON.parse(String(row['saving_steps'])) as string[],
    ...(started !== null && started !== undefined ? { started_step: String(started) } : {}),
    starts: Number(row['starts']),
    since: String(row['since']),
    until: String(row['until']),
  };
}

/** The run that holds a reservation, as stored, or `undefined` when no run has its id. */
function holderOf(db: DatabaseLike, held: MemoryReservation): RunRecord | undefined {
  const row = db.prepare('SELECT record FROM runs WHERE id = ?').get(held.run_id);
  return row === undefined ? undefined : (JSON.parse(String(row['record'])) as RunRecord);
}

/**
 * The stored reservations a condition selects (all of them without one), each with its run and whether
 * it still holds at `now`: whether another run that asked would be told `waiting`. Core's
 * `reservationDecision` is asked exactly that, with no saved entry in the question: an entry under the
 * key would answer `made` and hide the run that holds it. Reads only.
 */
export function reservationsOf(
  db: DatabaseLike,
  now: Date,
  only: { readonly where: string; readonly values: readonly string[] } = { where: '1', values: [] },
): { workflow_id: string; memory: string; run_id: string; holds: boolean }[] {
  return db
    .prepare(
      `SELECT workflow_id, memory, ${RESERVATION} FROM memory_reservations WHERE ${only.where}`,
    )
    .all(...only.values)
    .map((row) => {
      const workflow_id = String(row['workflow_id']);
      const memory = String(row['memory']);
      const held = reservationOf(row);
      const holder = holderOf(db, held);
      const { answer } = reservationDecision(
        {
          ...{ workflow_id, asked_by: workflow_id, memory, key_hash: '' },
          // No run has this id, so the question is another run's.
          ...{ run_id: '', saving_steps: [], since: now, now, until: now },
        },
        { held, ...(holder === undefined ? {} : { holder }) },
      );
      return { workflow_id, memory, run_id: held.run_id, holds: answer.outcome === 'waiting' };
    });
}

/** Core's memory store on a SQLite home (see the module comment): the run store's `memory`. */
export class SqliteMemoryStore implements MemoryStore {
  readonly #db: RealmDb;

  /** Package-internal: the run store builds the one memory store of a handle. */
  constructor(db: RealmDb) {
    this.#db = db;
  }

  /**
   * Run `runId`'s memory rows, in `seq` order, read with no reading: `[]` for a run that remembered
   * nothing or that no run has the id of. A purged run's rows are still here: memory outlives runs.
   */
  async rowsOfRun(runId: string): Promise<MemoryRow[]> {
    return this.#db.snapshot((db) => db.prepare(SELECT_RUN).all(runId).map(rowOf), {
      takesReading: false,
    });
  }

  /** `MemoryStore.rowsForKey`, in one read snapshot; the store takes no reading of its own. */
  async rowsForKey(request: MemoryKeyRequest): Promise<MemoryRow[]> {
    refuseUnsharedMemory(request);
    return this.#db.snapshot(
      (db) =>
        db
          .prepare(SELECT_KEY)
          .all(
            request.workflow_id,
            request.memory,
            request.key_hash,
            request.since.toISOString(),
            request.now.toISOString(),
            request.exclude_run_id,
            request.limit,
          )
          .map(rowOf),
      { takesReading: false },
    );
  }

  /**
   * `MemoryStore.reserve`, whole in one write transaction (`BEGIN IMMEDIATE`): everything it judges is
   * read after the write lock, so of two processes that ask at the same moment the second reads what
   * the first wrote. The store takes no reading of its own.
   */
  async reserve(request: MemoryReserveRequest): Promise<MemoryReserveAnswer> {
    refuseUnsharedMemory(request);
    const { workflow_id, memory, key_hash, run_id } = request;
    const now = request.now.toISOString();
    const { answer } = await this.#db.immediate(
      (db) => {
        const made = db
          .prepare(SELECT_KEY)
          .get(workflow_id, memory, key_hash, request.since.toISOString(), now, run_id, 1);
        const held = reservationAt(db, request);
        const holder = held === undefined ? undefined : holderOf(db, held);
        const decision = reservationDecision(request, {
          ...(made !== undefined ? { made: rowOf(made) } : {}),
          ...(held !== undefined ? { held } : {}),
          ...(holder !== undefined ? { holder } : {}),
        });
        const { write } = decision;
        if (write !== undefined) {
          db.prepare(DELETE_PAST_RESERVATIONS).run(now);
          db.prepare(PUT_RESERVATION).run(
            workflow_id,
            memory,
            key_hash,
            write.run_id,
            JSON.stringify(write.saving_steps),
            write.started_step ?? null,
            write.starts,
            write.since,
            write.until,
          );
        }
        return decision;
      },
      // After an error at the COMMIT: the write is there when the stored reservation is the one written.
      (db, { write }) =>
        write === undefined ||
        canonicalJson(reservationAt(db, request) ?? null) === canonicalJson(write),
      { takesReading: false },
    );
    return answer;
  }
}

brandClass(
  SqliteMemoryStore,
  Symbol.for('@sensigo/realm-store-sqlite/SqliteMemoryStore'),
  REALM_STORE_SQLITE_BRAND,
);
