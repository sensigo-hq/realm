// home-forget.ts — forgetting one key of a SQLite home's saved memory (gap 3): a customer asks a shop
// to forget her, and the operator types her key once. Package-internal: `openRealmHome`'s handle
// carries it as `previewMemoryForget` and `forgetMemory`; the package's entry exports the types only.
//
// What matches is one rule ({@link matchedBy}): the workflow, the hash of exactly the key parts given,
// and the memory when one is named. The preview reads by it; the forget reads by it and deletes with
// the same condition, in ONE write transaction, at one reading of the home's clock. There it also
// writes a forget marker, with that reading, for each memory it deleted from, so an import of an older
// export derives no row under the key again. A key that matches nothing leaves no marker.
//
// It deletes no run. It names the ones that saved the entries and are still stored: they hold the key
// too. Then the text leaves the disk by `home-purge.ts`'s own steps, also when nothing matched, so the
// same command run again clears what a busy log kept.
import { memoryKeyHashOf } from '@sensigo/realm';
import type { RealmDb } from './connection.js';
import type { DatabaseLike } from './driver.js';
import { resetLog, returnFreePages, type PurgeCheckpoint, type PurgeVacuum } from './home-purge.js';
import { reservationsOf } from './memory-store.js';

/** Which saved memory to forget: one workflow's, under exactly this key. */
export interface MemoryForgetRequest {
  readonly workflow_id: string;
  /** Only this memory; every memory of the workflow when left out. */
  readonly memory?: string;
  /** The key's parts by name, each text compared exactly. */
  readonly key: Readonly<Record<string, string>>;
}

/** What one memory holds, or held, under the key. */
export interface MemoryForgetMatch {
  readonly memory: string;
  readonly entries: number;
  /**
   * The run whose reservation still holds the key. Absent when no reservation is stored, or when the
   * stored one no longer holds: a match with no entry and no `held_by` is such a one.
   */
  readonly held_by?: string;
}

/** What a forget deletes, or deleted. */
export interface MemoryForgetFound {
  /** Per memory, sorted by name; empty when nothing is saved or reserved under the key. */
  readonly matched: readonly MemoryForgetMatch[];
  /** The runs that saved the entries and are still stored, sorted. */
  readonly runs: readonly string[];
  /** How many runs that saved the entries are no longer stored. */
  readonly runs_gone: number;
}

/** What a forget did. */
export interface MemoryForgetReport extends MemoryForgetFound {
  /** The free pages' return and the log's reset, as `PurgeReport` has them. */
  readonly vacuum: PurgeVacuum;
  readonly checkpoint: PurgeCheckpoint;
}

/** The rule: the condition that `memory` and `memory_reservations` are read and deleted with. */
function matchedBy(request: MemoryForgetRequest): { where: string; values: string[] } {
  const { workflow_id, memory, key } = request;
  return {
    where: `workflow_id = ? AND key_hash = ?${memory === undefined ? '' : ' AND memory = ?'}`,
    values: [workflow_id, memoryKeyHashOf(key), ...(memory === undefined ? [] : [memory])],
  };
}

/** What the request matches at `now`. */
function find(db: DatabaseLike, request: MemoryForgetRequest, now: Date): MemoryForgetFound {
  const { where, values } = matchedBy(request);
  const found = new Map<string, MemoryForgetMatch>();
  const savers = new Set<string>();
  for (const row of db.prepare(`SELECT memory, run_id FROM memory WHERE ${where}`).all(...values)) {
    const memory = String(row['memory']);
    found.set(memory, { memory, entries: (found.get(memory)?.entries ?? 0) + 1 });
    savers.add(String(row['run_id']));
  }
  for (const { memory, run_id, holds } of reservationsOf(db, now, { where, values })) {
    found.set(memory, {
      memory,
      entries: found.get(memory)?.entries ?? 0,
      ...(holds ? { held_by: run_id } : {}),
    });
  }
  const stored = db.prepare('SELECT 1 FROM runs WHERE id = ?');
  const runs = [...savers].filter((id) => stored.get(id) !== undefined).sort();
  return {
    matched: [...found.values()].sort((a, b) => (a.memory < b.memory ? -1 : 1)),
    runs,
    runs_gone: savers.size - runs.length,
  };
}

/** What {@link forgetMemory} would delete now. Writes nothing. */
export function previewMemoryForget(
  db: RealmDb,
  request: MemoryForgetRequest,
): Promise<MemoryForgetFound> {
  return db.snapshot((tx, reading) => find(tx, request, reading));
}

/** Forgets the key (see the module comment), and reports what it deleted. */
export async function forgetMemory(
  db: RealmDb,
  request: MemoryForgetRequest,
): Promise<MemoryForgetReport> {
  const { where, values } = matchedBy(request);
  const { found } = await db.immediate(
    (tx, reading) => {
      const found = find(tx, request, reading);
      tx.prepare(`DELETE FROM memory WHERE ${where}`).run(...values);
      tx.prepare(`DELETE FROM memory_reservations WHERE ${where}`).run(...values);
      const at = reading.toISOString();
      const mark = tx.prepare(
        'INSERT OR IGNORE INTO memory_forgotten (workflow_id, memory, key_hash, forgotten_at) VALUES (?, ?, ?, ?)',
      );
      for (const { memory } of found.matched) {
        mark.run(request.workflow_id, memory, memoryKeyHashOf(request.key), at);
      }
      return { found, at };
    },
    // After an error at the COMMIT: it landed when each memory's marker is there. With no match there
    // was nothing to write.
    (tx, { found, at }) => {
      const read = tx.prepare(
        'SELECT 1 FROM memory_forgotten WHERE workflow_id = ? AND memory = ? AND key_hash = ? AND forgotten_at = ?',
      );
      return found.matched.every(
        ({ memory }) =>
          read.get(request.workflow_id, memory, memoryKeyHashOf(request.key), at) !== undefined,
      );
    },
  );
  const vacuum = await returnFreePages(db);
  const checkpoint = await resetLog(db);
  return { ...found, vacuum, checkpoint };
}
