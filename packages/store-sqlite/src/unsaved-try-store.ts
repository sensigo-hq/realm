// unsaved-try-store.ts: the `unsaved_tries` table of a SQLite home (store format 4,
// `store-schema-versions.ts`) and the store over it, core's `UnsavedTryStore` (the run store's
// `unsavedTries`). Package-internal: the package's entry does not export the class. The home's purge
// deletes a run's rows through this file's one deleter, and so does the store's own `deleteAllForRun`.
//
// A run's STORED SIZE is the sum, over its rows, of the UTF-8 byte length of every column but `run_id`:
// what the purge reports. A save is one write transaction with its one raw reading; it never writes the
// run. `clear`, `read` and the purge pair take no reading.
import { isDeepStrictEqual } from 'node:util';
import {
  brandClass,
  triesToDrop,
  type ArtifactDeletionReport,
  type UnsavedTry,
  type UnsavedTryRequest,
  type UnsavedTryResult,
  type UnsavedTryStore,
} from '@sensigo/realm';
import {
  deleteFailure,
  isOwnStatementFailure,
  type RowsDeleted,
} from './artifact-delete-failure.js';
import { REALM_STORE_SQLITE_BRAND } from './brand.js';
import type { RealmDb } from './connection.js';
import type { DatabaseLike } from './driver.js';

/** The store's name in a delete failure. */
const STORE = 'SqliteUnsavedTryStore';

/** The table, as a delete failure names its artifact. */
export const ARTIFACT = 'unsaved_tries';

/** A run's stored size (see the module comment); 0 for no rows. */
function storedSize(db: DatabaseLike, runId: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(octet_length(step_id) + octet_length(try_id) + octet_length(started_at) +
        octet_length(saved_at) + octet_length(tools) + COALESCE(octet_length(model_text), 0)), 0) AS size
       FROM unsaved_tries WHERE run_id = ?`,
    )
    .get(runId);
  return Number(row?.['size'] ?? 0);
}

/**
 * Deletes run `runId`'s rows in the caller's write transaction (the home's purge calls it) and measures
 * them first; its check is true when the run has none left. Synchronous; reads no clock; throws what
 * SQLite throws, unmapped.
 */
export function deleteUnsavedTryRowsOfRun(db: DatabaseLike, runId: string): RowsDeleted {
  const bytes = storedSize(db, runId);
  db.prepare('DELETE FROM unsaved_tries WHERE run_id = ?').run(runId);
  return {
    bytes,
    gone: (check) =>
      check.prepare('SELECT 1 FROM unsaved_tries WHERE run_id = ?').get(runId) === undefined,
  };
}

const COLUMNS = 'run_id, step_id, try_id, started_at, saved_at, tools, model_text';

/** Inserts a try; a stored one keeps its `started_at` and gets the rest replaced. */
const UPSERT =
  `INSERT INTO unsaved_tries (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?) ` +
  'ON CONFLICT (run_id, step_id, try_id) DO UPDATE SET ' +
  'saved_at = excluded.saved_at, tools = excluded.tools, model_text = excluded.model_text';

const OF_ONE_TRY = 'WHERE run_id = ? AND step_id = ? AND try_id = ?';

/** A row as core's `UnsavedTry`; a NULL `model_text` is left out. */
function tryOf(row: Readonly<Record<string, unknown>>): UnsavedTry {
  const text = row['model_text'];
  return {
    run_id: String(row['run_id']),
    step_id: String(row['step_id']),
    try_id: String(row['try_id']),
    started_at: String(row['started_at']),
    saved_at: String(row['saved_at']),
    tools: JSON.parse(String(row['tools'])) as UnsavedTry['tools'],
    ...(text === null
      ? {}
      : { model_text: JSON.parse(String(text)) as NonNullable<UnsavedTry['model_text']> }),
  };
}

/** Core's store of unsaved tries on a SQLite home (see the module comment). */
export class SqliteUnsavedTryStore implements UnsavedTryStore {
  readonly #db: RealmDb;

  /** Package-internal: the run store builds the one store of a handle over the home's primitive. */
  constructor(db: RealmDb) {
    this.#db = db;
  }

  /** Core's `UnsavedTryStore.save`, in one write transaction with its one raw reading. */
  async save(request: UnsavedTryRequest): Promise<UnsavedTryResult> {
    const { run_id, step_id, try_id } = request;
    const tools = JSON.stringify(request.tools);
    const text = request.model_text === undefined ? null : JSON.stringify(request.model_text);
    const written = await this.#db.immediate(
      (db, reading): readonly unknown[] | undefined => {
        if (db.prepare('SELECT 1 FROM runs WHERE id = ?').get(run_id) === undefined)
          return undefined;
        const at = reading.toISOString();
        db.prepare(UPSERT).run(run_id, step_id, try_id, at, at, tools, text);
        const kept = db
          .prepare(
            'SELECT try_id, started_at, json_array_length(tools) AS calls FROM unsaved_tries WHERE run_id = ? AND step_id = ?',
          )
          .all(run_id, step_id)
          .map((row) => ({
            try_id: String(row['try_id']),
            started_at: String(row['started_at']),
            calls: Number(row['calls']),
          }));
        for (const dropped of triesToDrop(kept, try_id))
          db.prepare(`DELETE FROM unsaved_tries ${OF_ONE_TRY}`).run(run_id, step_id, dropped);
        return [at, tools, text];
      },
      // Landed when the row holds what this save wrote (nothing written: nothing to check).
      (db, done) => {
        if (done === undefined) return true;
        const row = db
          .prepare(`SELECT saved_at, tools, model_text FROM unsaved_tries ${OF_ONE_TRY}`)
          .get(run_id, step_id, try_id);
        return row !== undefined && isDeepStrictEqual(Object.values(row), done);
      },
    );
    return written === undefined ? { saved: false, reason: 'run_not_found' } : { saved: true };
  }

  /** Core's `UnsavedTryStore.clear`, in one write that takes no reading. */
  async clear(runId: string, stepId: string, tryId: string): Promise<void> {
    await this.#db.immediate(
      (db) => {
        db.prepare(`DELETE FROM unsaved_tries ${OF_ONE_TRY}`).run(runId, stepId, tryId);
      },
      (db) =>
        db.prepare(`SELECT 1 FROM unsaved_tries ${OF_ONE_TRY}`).get(runId, stepId, tryId) ===
        undefined,
      { takesReading: false },
    );
  }

  /** Core's `UnsavedTryStore.read`, in one read that takes no reading; ids in byte order. */
  async read(runId: string): Promise<UnsavedTry[]> {
    return this.#db.snapshot(
      (db) =>
        db
          .prepare(
            `SELECT ${COLUMNS} FROM unsaved_tries WHERE run_id = ? ORDER BY started_at, step_id, try_id`,
          )
          .all(runId)
          .map(tryOf),
      { takesReading: false },
    );
  }

  /**
   * Deletes the run's rows in one write that takes no reading, and reports their stored size.
   * `dirEntries` and `expectVersion` are accepted and ignored. A failure of its own statements, or of
   * its COMMIT, rejects with core's `ENGINE_ARTIFACT_DELETE_FAILED` naming this store and the artifact
   * `unsaved_tries`; the primitive's own refusals pass through unchanged.
   */
  async deleteAllForRun(
    runId: string,
    _dirEntries?: readonly string[],
    _options?: { expectVersion?: number },
  ): Promise<ArtifactDeletionReport> {
    let ownStatementFailed = false;
    try {
      const deleted = await this.#db.immediate(
        (db): RowsDeleted => {
          ownStatementFailed = false;
          try {
            return deleteUnsavedTryRowsOfRun(db, runId);
          } catch (err) {
            // A busy answer is the primitive's to wait for and retry, not this delete's failure.
            ownStatementFailed = isOwnStatementFailure(err);
            throw err;
          }
        },
        (db, result) => result.gone(db),
        { takesReading: false },
      );
      return { bytes_deleted: deleted.bytes };
    } catch (err) {
      throw deleteFailure(err, ownStatementFailed, { runId, store: STORE, artifact: ARTIFACT });
    }
  }

  /** The run's stored size, in one read that takes no reading: what a delete of it then reports. */
  async statAllForRun(runId: string, _dirEntries?: readonly string[]): Promise<{ bytes: number }> {
    return this.#db.snapshot((db) => ({ bytes: storedSize(db, runId) }), { takesReading: false });
  }
}

brandClass(
  SqliteUnsavedTryStore,
  Symbol.for('@sensigo/realm-store-sqlite/SqliteUnsavedTryStore'),
  REALM_STORE_SQLITE_BRAND,
);
