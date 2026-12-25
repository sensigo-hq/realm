// home-memory.ts — what the operator of a SQLite home does with its saved memory (gap 3): the list, and
// the purge by age, dry run and real. Package-internal: `openRealmHome`'s handle carries them as
// `listMemory`, `previewMemoryPurge` and `purgeMemory`; the package's entry exports the types only.
//
// The purge selects first, by one rule in one read ({@link selectedBy}), which the preview counts and
// the purge deletes. The rows go in batches of {@link MEMORY_BATCH_ROWS}, each ONE write transaction,
// so another process's write lands between two batches; a purge stopped halfway is finished by the next
// one. A saved row never changes, so a selected row is still selected when its batch runs, or gone.
//
// A purge by age overrides the keep time an entry was saved with, so each of its batches also writes the
// horizon of every memory it deletes from: an import of an older export then derives no row the purge
// deleted. An expired entry needs none: an import skips it by its own keep time.
//
// After the batches the deleted text leaves the disk as a purged run's does: `home-purge.ts`'s own steps.
// They run also when nothing was selected: the same purge, run again once the program that kept the log
// busy is done, clears the text the first one left there.
import type { RealmDb } from './connection.js';
import type { DatabaseLike } from './driver.js';
import { resetLog, returnFreePages, type PurgeCheckpoint, type PurgeVacuum } from './home-purge.js';
import { reservationsOf } from './memory-store.js';

/** How many entries one batch deletes, in one write transaction. */
export const MEMORY_BATCH_ROWS = 500;

/** One memory of one workflow, counted: never a key's text, its hash or a saved value. */
export interface MemorySummary {
  readonly workflow_id: string;
  readonly memory: string;
  /**
   * The names of the key's parts, sorted; more than one set when the workflow's key changed. Empty for
   * a memory with a reservation and no entry: a reservation keeps only the key's hash.
   */
  readonly key_parts: readonly (readonly string[])[];
  readonly entries: number;
  /** How many different keys the entries are saved under. */
  readonly keys: number;
  /** The entries whose keep time had ended at the list's one reading of the clock. */
  readonly expired: number;
  /** How many keys a run's reservation still holds: another run that asked would be told `waiting`. */
  readonly held: number;
  /** The oldest and the newest entry's time (ISO 8601, UTC); absent when there is no entry. */
  readonly oldest?: string;
  readonly newest?: string;
}

/**
 * Which entries a memory purge deletes, judged at one reading of the home's clock: `expired`, those whose
 * keep time has ended; `older_than`, one workflow's that are at least `ms` old, whatever their keep time.
 */
export type MemoryPurgeRule =
  | { readonly kind: 'expired'; readonly workflow_id?: string }
  | { readonly kind: 'older_than'; readonly workflow_id: string; readonly ms: number };

/** The entries of one memory that a purge deletes, or deleted. */
export interface MemoryPurgeCount {
  readonly workflow_id: string;
  readonly memory: string;
  readonly entries: number;
  /** Those among them still inside their keep time (always 0 for `expired`). */
  readonly within_keep_time: number;
}

/** What a memory purge did. */
export interface MemoryPurgeReport {
  /** What it deleted, per workflow and memory, sorted by both. */
  readonly deleted: readonly MemoryPurgeCount[];
  /** The free pages' return and the log's reset, as `PurgeReport` has them; absent when stopped before the first delete. */
  readonly vacuum?: PurgeVacuum;
  readonly checkpoint?: PurgeCheckpoint;
  /** The error that stopped the purge before its last batch; the batches before it stand. */
  readonly stopped?: { readonly error: unknown };
}

/** One entry a rule selected. */
interface Selected {
  readonly run_id: string;
  readonly seq: number;
  readonly workflow_id: string;
  readonly memory: string;
  readonly within: boolean;
}

/** Times compare as their stored text, as the memory store's own reads do. */
const LIST = `SELECT workflow_id, memory, COUNT(*) AS entries, COUNT(DISTINCT key_hash) AS keys, SUM(expires_at <= ?) AS expired, MIN(at) AS oldest, MAX(at) AS newest FROM memory GROUP BY workflow_id, memory ORDER BY workflow_id, memory`;

/** Each memory's sets of key part names, as a JSON array: a stored key's names are in sorted order. */
const KEY_PARTS = `SELECT DISTINCT workflow_id, memory, (SELECT json_group_array(part.key) FROM json_each(memory.key) AS part) AS parts FROM memory ORDER BY 1, 2, json_array_length(parts), 3`;

/** Every memory of the home with an entry or a held key, counted at one reading of its clock. */
export function listMemory(db: RealmDb): Promise<MemorySummary[]> {
  return db.snapshot((tx, reading) => {
    const parts = tx.prepare(KEY_PARTS).all();
    const holds = reservationsOf(tx, reading).filter((r) => r.holds);
    const heldIn = (workflow_id: string, memory: string): number =>
      holds.filter((r) => r.workflow_id === workflow_id && r.memory === memory).length;
    const saved = tx
      .prepare(LIST)
      .all(reading.toISOString())
      .map((row) => ({
        workflow_id: String(row['workflow_id']),
        memory: String(row['memory']),
        key_parts: parts
          .filter((p) => p['workflow_id'] === row['workflow_id'] && p['memory'] === row['memory'])
          .map((p) => JSON.parse(String(p['parts'])) as string[]),
        entries: Number(row['entries']),
        keys: Number(row['keys']),
        expired: Number(row['expired']),
        held: heldIn(String(row['workflow_id']), String(row['memory'])),
        oldest: String(row['oldest']),
        newest: String(row['newest']),
      }));
    const all: MemorySummary[] = [...saved];
    for (const { workflow_id, memory } of holds) {
      if (all.some((m) => m.workflow_id === workflow_id && m.memory === memory)) continue;
      const held = heldIn(workflow_id, memory);
      all.push({ workflow_id, memory, key_parts: [], entries: 0, keys: 0, expired: 0, held });
    }
    const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
    return all.sort((a, b) => order(a.workflow_id, b.workflow_id) || order(a.memory, b.memory));
  });
}

/** How many saved entries `runIds` saved are still there. It reads no key and no value. */
export function countMemoryOfRuns(db: RealmDb, runIds: readonly string[]): Promise<number> {
  return db.snapshot(
    (tx) => {
      const count = tx.prepare('SELECT COUNT(*) AS n FROM memory WHERE run_id = ?');
      return runIds.reduce((sum, id) => sum + Number(count.get(id)?.['n']), 0);
    },
    { takesReading: false },
  );
}

/** The entries `rule` selects at `now`, by workflow and memory, and an age rule's cut-off time. */
function selectedBy(
  db: DatabaseLike,
  rule: MemoryPurgeRule,
  now: Date,
): { readonly rows: Selected[]; readonly through?: string } {
  const at = now.toISOString();
  const through =
    rule.kind === 'older_than'
      ? new Date(Math.max(0, now.getTime() - rule.ms)).toISOString()
      : undefined;
  const where = through === undefined ? 'expires_at <= ?' : 'at <= ?';
  const only = rule.workflow_id === undefined ? '' : ' AND workflow_id = ?';
  const rows = db
    .prepare(
      `SELECT run_id, seq, workflow_id, memory, expires_at > ? AS still_kept FROM memory WHERE ${where}${only} ORDER BY workflow_id, memory`,
    )
    .all(at, through ?? at, ...(rule.workflow_id === undefined ? [] : [rule.workflow_id]))
    .map((row) => ({
      run_id: String(row['run_id']),
      seq: Number(row['seq']),
      workflow_id: String(row['workflow_id']),
      memory: String(row['memory']),
      within: Number(row['still_kept']) === 1,
    }));
  return { rows, ...(through === undefined ? {} : { through }) };
}

/** `rows` counted per workflow and memory, in the order they come in. */
function counted(rows: readonly Selected[]): MemoryPurgeCount[] {
  const counts = new Map<string, MemoryPurgeCount>();
  for (const { workflow_id, memory, within } of rows) {
    const pair = JSON.stringify([workflow_id, memory]);
    const so = counts.get(pair) ?? { workflow_id, memory, entries: 0, within_keep_time: 0 };
    counts.set(pair, {
      ...so,
      entries: so.entries + 1,
      within_keep_time: so.within_keep_time + (within ? 1 : 0),
    });
  }
  return [...counts.values()];
}

/** What {@link purgeMemory} would delete now. Writes nothing. */
export function previewMemoryPurge(
  db: RealmDb,
  rule: MemoryPurgeRule,
): Promise<MemoryPurgeCount[]> {
  return db.snapshot((tx, reading) => counted(selectedBy(tx, rule, reading).rows));
}

/** Deletes the entries `rule` selects (see the module comment), and reports what it really deleted. */
export async function purgeMemory(db: RealmDb, rule: MemoryPurgeRule): Promise<MemoryPurgeReport> {
  const { rows, through } = await db.snapshot((tx, reading) => selectedBy(tx, rule, reading));
  const deleted: Selected[] = [];
  let stopped: MemoryPurgeReport['stopped'];
  for (let first = 0; first < rows.length; first += MEMORY_BATCH_ROWS) {
    const batch = rows.slice(first, first + MEMORY_BATCH_ROWS);
    try {
      deleted.push(...(await deleteBatch(db, batch, through)));
    } catch (error) {
      stopped = { error };
      break;
    }
  }
  const after = stopped === undefined ? {} : { stopped };
  if (stopped !== undefined && deleted.length === 0) return { deleted: [], stopped };
  const vacuum = await returnFreePages(db);
  const checkpoint = await resetLog(db);
  return { deleted: counted(deleted), vacuum, checkpoint, ...after };
}

/** One batch in one write transaction: the entries it deleted (one already gone is left out). */
function deleteBatch(
  db: RealmDb,
  batch: readonly Selected[],
  through: string | undefined,
): Promise<Selected[]> {
  return db.immediate(
    (tx) => {
      const remove = tx.prepare('DELETE FROM memory WHERE run_id = ? AND seq = ?');
      const gone = batch.filter((row) => Number(remove.run(row.run_id, row.seq).changes) === 1);
      if (through !== undefined) {
        const cover = tx.prepare(
          'INSERT OR IGNORE INTO memory_horizons (workflow_id, memory, through) VALUES (?, ?, ?)',
        );
        for (const { workflow_id, memory } of counted(batch)) {
          cover.run(workflow_id, memory, through);
        }
      }
      return gone;
    },
    // Landed when none of the batch's entries is there: its horizons were written with their deletion.
    (tx) => {
      const read = tx.prepare('SELECT 1 FROM memory WHERE run_id = ? AND seq = ?');
      return batch.every((row) => read.get(row.run_id, row.seq) === undefined);
    },
    { takesReading: false },
  );
}
