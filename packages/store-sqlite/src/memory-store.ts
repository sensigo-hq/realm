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
// (`home-memory.ts`), and the forget command, not built yet, will write markers.
import {
  brandClass,
  canonicalJson,
  memoryRowsOf,
  refuseUnsharedMemory,
  type MemoryForgetMarker,
  type MemoryHorizon,
  type MemoryKeyRequest,
  type MemoryRow,
  type MemoryStore,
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

/** What a write of a run's evidence gives the row writer: the run, its evidence, and where it grew. */
export interface MemoryWrite {
  readonly runId: string;
  readonly workflowId: string;
  readonly workflowVersion: number;
  /** The run's whole evidence after the write, entry `seq` at `evidence[seq]`. */
  readonly evidence: readonly unknown[];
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
 * nothing more. Synchronous; reads no clock; throws what SQLite and the table's triggers throw.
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
  for (const row of rows) {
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
}

brandClass(
  SqliteMemoryStore,
  Symbol.for('@sensigo/realm-store-sqlite/SqliteMemoryStore'),
  REALM_STORE_SQLITE_BRAND,
);
