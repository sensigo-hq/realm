// run-rows.ts — issue #616 PR-1a unit 10 (design D4 r3 §3 "Stored text", "Tables", "SQLite's JSON
// limits"; SEAMS S4 and S15): a run record as the store keeps it, and back. Package-internal: the store
// class (units 12 onward) and PR-1b's stores call these; the package's entry exports none of them.
//
// A record is kept as three kinds of rows, one per life cycle: the `runs` row holds the record's core
// document, which changes on every step; `evidence` holds one row per entry, which only grows;
// `run_blobs` holds each write-once field. The keys moved out stay in the core document as
// placeholders AT THEIR OWN POSITIONS, so the read puts each piece back where it was and the record's
// key order is exactly what was written:
//   - `"evidence": {"$realm_rows": <n>}`, with n rows at `seq` 0 … n-1 (the entry's index);
//   - `"<field>": {"$realm_blob": "<field>"}` for each `WRITE_ONCE_RUN_FIELDS` member the record holds;
//   - `"run_phase": {"$realm_derived": "run_phase"}`: the stored text never carries a phase. The read
//     substitutes the derivation's answer; the plain `run_phase` column is an index only.
// Each stored piece is exactly what `JSON.stringify(record)` holds at that place: an entry that JSON
// cannot hold (`undefined`, a function) is `null` there, and a field whose value JSON leaves out is
// left out (no placeholder, no blob).
//
// The reader runs inside a transaction the caller holds and begins, commits or locks nothing. The
// insert is all or nothing by its own savepoint: inside the caller's `BEGIN IMMEDIATE` it takes no
// lock of its own and a failed call leaves none of its rows in that transaction; with no transaction
// open its savepoint is the transaction, holds the write lock for the call and commits the run whole.
// The update's writer (`writeRunUpdate`, unit 12b) runs inside the caller's `BEGIN IMMEDIATE` and
// refuses before its first write. None reads a clock. The limits are checked before the caller's
// `BEGIN`, and so is the split of an update's record (`splitRunRecord`): ONE function makes every
// stored piece, for the insert and the update alike, so an entry's stored text and hash cannot differ
// between the two. A settle (unit 13a) writes through the same writer: `prepareSettlementWrite` makes
// its core document with that split's own code, and appends its new entries without reading the
// stored ones when the transform kept every stored piece as the very object it was given.
//
// A key's holder (unit 15a): `keyHashOf` is the one function that hashes an idempotency key, for the
// insert and the lookup alike, and `findKeyHolder` derives which of a key's runs holds it from the
// runs' own rows, in the caller's transaction (no key table, no pointer).
//
// Memory (gap 3 unit 2b): the insert and the update's writer are the one place evidence enters the
// store, so each also writes the memory rows core derives from its new entries (`memory-store.ts`),
// inside its own savepoint after the entries: an entry and its row land together or not at all.
//
// A run's deletion (unit 14): `storedBytesOfRun` measures what the store keeps of a run, for the
// stat and the delete alike, and `deleteRunRows` deletes a run's rows in the caller's `BEGIN
// IMMEDIATE`, all or nothing by its own savepoint, stamped with the caller's instant through
// `write_clock`, which the schema's tombstone trigger reads.
import { createHash } from 'node:crypto';
import {
  deriveRunPhase,
  pickCanonical,
  runPhaseDerivationFingerprint,
  WorkflowError,
  WRITE_ONCE_RUN_FIELDS,
  type KeyHolderFields,
  type RunRecord,
  type SettlementDelta,
} from '@sensigo/realm';
import { guardRefusalError } from './connection.js';
import type { DatabaseLike } from './driver.js';
import { evidenceEntrySha256 } from './evidence-hash.js';
import { storeMemoryRows } from './memory-store.js';

/** SQLite's JSON nesting limit: a document nested 1,000 deep is valid, 1,001 is "malformed JSON". */
export const RUN_RECORD_MAX_DEPTH = 1000;

/** SQLite's `SQLITE_MAX_LENGTH`: the most bytes one stored value can hold. */
export const RUN_RECORD_MAX_BYTES = 1_000_000_000;

const ROWS = '$realm_rows';
const BLOB = '$realm_blob';
const DERIVED = '$realm_derived';
const WRITE_ONCE: ReadonlySet<string> = new Set(WRITE_ONCE_RUN_FIELDS);

/** The record's own JSON value at a key, as an untyped object (the split walks every key). */
type JsonObject = Record<string, unknown>;

/**
 * A run's core document as the `runs` row keeps it: the record's keys in its own order, with the
 * placeholders of the module comment in place of its evidence, its write-once fields and its phase.
 */
export type CoreDocument = Record<string, unknown>;

/** One evidence entry as the store keeps it: its stored text, and that text's sha256. */
export interface StoredEntry {
  readonly text: string;
  readonly sha256: string;
}

/** One write-once field as the store keeps it: its name, and its stored text. */
export interface StoredField {
  readonly name: string;
  readonly text: string;
}

/** A run record split into the pieces the store keeps (see {@link splitRunRecord}). */
export interface SplitRunRecord {
  readonly core: CoreDocument;
  /** Every evidence entry, by index: entry `seq` is at `entries[seq]`. */
  readonly entries: readonly StoredEntry[];
  /** Every write-once field the record holds a value for that JSON keeps. */
  readonly fields: readonly StoredField[];
  /**
   * Gap 3 unit 2b: the record's evidence as given, entry `seq` at `evidence[seq]`: the objects the
   * write's memory rows are derived from (core's `memoryRowsOf` reads objects, never stored text).
   */
  readonly evidence: readonly unknown[];
}

/** Whether `value` is a placeholder: an object whose one key is `marker`, holding `expected`. */
function isPlaceholder(
  value: unknown,
  marker: string,
  expected: (held: unknown) => boolean,
): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === marker && expected((value as JsonObject)[marker]);
}

/**
 * Whether a stored record's `evidence` is the placeholder the writer makes: `{"$realm_rows": n}` with
 * n a safe integer, 0 or more. The read and `realm db check` (#616 PR-2c c8b1) judge it alike.
 */
export function isEvidencePlaceholder(value: unknown): boolean {
  return isPlaceholder(value, ROWS, (n) => Number.isSafeInteger(n) && (n as number) >= 0);
}

/**
 * Whether a stored record's value at a write-once field `name` is the placeholder the writer makes:
 * `{"$realm_blob": "<name>"}`. The read and `realm db check` (#616 PR-2c c8b1) judge it alike.
 */
export function isFieldPlaceholder(value: unknown, name: string): boolean {
  return isPlaceholder(value, BLOB, (held) => held === name);
}

/**
 * How deep `value` is nested, counting each object and array on the deepest path (a scalar is 0, the
 * record itself 1), as SQLite counts JSON nesting. Iterative, so a record nested far deeper than the
 * limit cannot overflow the stack; it stops as soon as a path reaches `stopAt`, which also ends the
 * walk of a record that refers to itself.
 */
function nestingDepth(value: unknown, stopAt: number): number {
  if (typeof value !== 'object' || value === null) return 0;
  let deepest = 0;
  const pending: Array<{ node: object; depth: number }> = [{ node: value, depth: 1 }];
  while (pending.length > 0) {
    const { node, depth } = pending.pop()!;
    if (depth > deepest) {
      deepest = depth;
      if (deepest >= stopAt) return deepest;
    }
    for (const child of Object.values(node)) {
      if (typeof child === 'object' && child !== null)
        pending.push({ node: child, depth: depth + 1 });
    }
  }
  return deepest;
}

function limitExceeded(limit: string, max: number, actual: number, shown: string): WorkflowError {
  return new WorkflowError(
    `This run record is too large for the store: its ${limit} is ${shown}, and the most the store accepts is ${max}. Nothing was written.`,
    {
      code: 'STATE_STORE_LIMIT_EXCEEDED',
      category: 'STATE',
      agentAction: 'report_to_user',
      retryable: false,
      details: { limit, max, actual },
    },
  );
}

/**
 * The limits a record must fit before the store writes it, checked BEFORE the caller's `BEGIN`: a
 * record nested deeper than SQLite's JSON limit, or longer than `maxBytes` (SQLite's own length limit
 * by default; a test lowers it), is refused with `STATE_STORE_LIMIT_EXCEEDED` and never truncated.
 * Both are measured on the whole record: its nesting, and the UTF-8 length of `JSON.stringify(record)`.
 * The depth is walked first, because `JSON.stringify` overflows the stack on a record nested far
 * deeper than the limit. The walk stops at the first level over the limit, so a depth refusal's
 * `actual` is that level (1,001): the depth is at least this. The SQL layer alone cannot name the
 * limit: a record too deep reaches the caller as SQLite's "malformed JSON" from a generated column.
 * A settle measures its delta the same way (unit 13a): the settled record exists only after the
 * transform, inside the write lock, so the delta that grows it is what is measured before `BEGIN`.
 * Pure: it reads nothing but the value it is given.
 */
export function assertRunRecordWithinLimits(
  record: RunRecord | SettlementDelta,
  maxBytes: number = RUN_RECORD_MAX_BYTES,
): void {
  const depth = nestingDepth(record, RUN_RECORD_MAX_DEPTH + 1);
  if (depth > RUN_RECORD_MAX_DEPTH) {
    // The walk stops at the first path deeper than the limit, so the sentence says only that.
    throw limitExceeded(
      'nesting depth',
      RUN_RECORD_MAX_DEPTH,
      depth,
      `more than ${RUN_RECORD_MAX_DEPTH}`,
    );
  }
  const bytes = Buffer.byteLength(JSON.stringify(record), 'utf8');
  if (bytes > maxBytes) throw limitExceeded('size in bytes', maxBytes, bytes, String(bytes));
}

/**
 * The key's hash a `runs` row carries, and the one a key's holder is looked up by: the sha256, in
 * lowercase hex, of the workflow id, one zero byte and the idempotency key, as UTF-8. An empty key is
 * a key. Unit 13's `save` calls it too: its name and signature are fixed.
 */
export function keyHashOf(workflowId: string, key: string): string {
  return createHash('sha256')
    .update(workflowId, 'utf8')
    .update('\0', 'utf8')
    .update(key, 'utf8')
    .digest('hex');
}

/** The key hash `record`'s row carries: NULL when the record has no key (absent or null). */
function keyHashOfRecord(record: RunRecord): string | null {
  const key: unknown = record.idempotency_key;
  if (key === undefined || key === null) return null;
  return keyHashOf(record.workflow_id, key as string);
}

/** A key's rows, over `runs_by_key` (exported so the read-cold cells plan it, unit c3). */
export const KEY_ROWS =
  'SELECT id, terminal_state, created_at, rerun_of FROM runs WHERE workflow_id = ? AND key_hash = ?';

/**
 * The run that holds `workflowId`'s idempotency key `key`, or `undefined` when no run carries it,
 * read in the caller's transaction (a call with none open is refused with a plain error): ONE select
 * of the key's rows through the `runs_by_key` index. The plan is a `SEARCH … USING INDEX`, not a
 * covering one (SQLite 3.53.4 `EXPLAIN QUERY PLAN`), so each row's table row is visited; the record
 * text is not decoded. Then the candidates:
 *   - a FINISHED run that another run of the key names in `rerun_of` does not hold the key: it was
 *     superseded (a live run is never dropped, DELTAS row 27). A rerun stamped before its holder (the
 *     clock more than five seconds behind the holder's stamp) would otherwise give the key back to
 *     the replaced run once the rerun finishes;
 *   - a run naming itself in `rerun_of` drops nothing;
 *   - when that would drop every run, every run is a candidate: a key with rows always has a holder.
 * Then core's `pickCanonical` decides (one live run → it; several → the newest live; none → the
 * newest). Unit 13's `save` calls it too: its name and signature are fixed.
 */
export function findKeyHolder(
  db: DatabaseLike,
  workflowId: string,
  key: string,
): KeyHolderFields | undefined {
  if (!db.isTransaction) {
    throw new Error(
      "findKeyHolder reads a key's runs in one snapshot, so it needs a transaction open on its connection, and none is open.",
    );
  }
  const rows = db.prepare(KEY_ROWS).all(workflowId, keyHashOf(workflowId, key));
  if (rows.length === 0) return undefined;
  const runs: KeyHolderFields[] = [];
  /** The runs the key's runs name in `rerun_of`, other than themselves. */
  const supersedes = new Set<string>();
  for (const row of rows) {
    const id = String(row['id']);
    const rerunOf: unknown = row['rerun_of'];
    if (typeof rerunOf === 'string' && rerunOf !== id) supersedes.add(rerunOf);
    // eslint-disable-next-line no-restricted-syntax -- a read of the stored column for the key holder; reaches no store
    runs.push({
      id,
      created_at: String(row['created_at']),
      terminal_state: row['terminal_state'] === 1,
    });
  }
  const held = runs.filter((run) => !(run.terminal_state && supersedes.has(run.id)));
  return pickCanonical(held.length > 0 ? held : runs).canonical;
}

const INSERT_RUN =
  'INSERT INTO runs (id, record, run_phase, phase_version, key_hash) VALUES (?, ?, ?, ?, ?)';
const INSERT_EVIDENCE =
  'INSERT INTO evidence (run_id, seq, entry, entry_sha256) VALUES (?, ?, ?, ?)';
const INSERT_BLOB = 'INSERT INTO run_blobs (run_id, name, value) VALUES (?, ?, ?)';
/** The writer's own savepoint (SEAMS, "unit 10 review (PR #993)", the amendment). */
const SAVEPOINT = 'realm_insert_run';

/**
 * Splits `record` into the pieces the store keeps: its core document (its keys in its own order,
 * placeholders in place; a record with no phase gets the phase's placeholder last), each evidence
 * entry's stored text and that text's sha256, and each write-once field's stored text. The ONE split:
 * {@link insertRunRecord} writes what it returns, and an update makes it before its `BEGIN`, so the
 * texts and hashes are never made while the write lock is held for an update. An entry JSON cannot
 * hold (`undefined`, a function, a hole) is stored as `null`; a write-once field whose value JSON
 * leaves out of the record is left out here too (no placeholder, no text). A record whose evidence is
 * not an array is refused with a plain error naming the run. Pure: it reads nothing but the record.
 */
export function splitRunRecord(record: RunRecord): SplitRunRecord {
  const { core, fields, evidence } = splitCore(record);
  return { core, entries: storedEntries(evidence, 0), fields, evidence };
}

/**
 * {@link splitRunRecord} without the entries: the core document, the write-once fields, and the
 * record's evidence array as it is. The one code that makes a core document, for the insert, the
 * update and the settle alike.
 */
function splitCore(record: RunRecord): {
  core: CoreDocument;
  fields: StoredField[];
  evidence: readonly unknown[];
} {
  const source = record as unknown as JsonObject;
  const evidence: unknown = source['evidence'];
  if (!Array.isArray(evidence)) {
    throw new Error(`Run ${String(record.id)} is not a run record: its evidence is not an array.`);
  }
  const core: CoreDocument = {};
  const fields: StoredField[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (key === 'evidence') {
      core[key] = { [ROWS]: evidence.length };
    } else if (key === 'run_phase') {
      core[key] = { [DERIVED]: 'run_phase' };
    } else if (WRITE_ONCE.has(key)) {
      const text = JSON.stringify(value);
      // A value JSON leaves out of the record (undefined, a function) leaves the field out here too.
      if (text === undefined) continue;
      core[key] = { [BLOB]: key };
      fields.push({ name: key, text });
    } else {
      core[key] = value;
    }
  }
  // An imported record with no phase gets the placeholder too (design §3): the read derives it.
  if (!Object.hasOwn(core, 'run_phase')) core['run_phase'] = { [DERIVED]: 'run_phase' };
  return { core, fields, evidence };
}

/**
 * The stored text and its sha256 of every entry of `evidence` from index `from` on: the ONE text rule
 * (an entry JSON cannot hold is `null`) and the package's one evidence hash. By index, not `map`: a
 * hole in the array is an entry too, which JSON holds as null.
 */
function storedEntries(evidence: readonly unknown[], from: number): StoredEntry[] {
  const entries: StoredEntry[] = [];
  for (let seq = from; seq < evidence.length; seq++) {
    const text = JSON.stringify(evidence[seq]) ?? 'null';
    entries.push({ text, sha256: evidenceEntrySha256(text) });
  }
  return entries;
}

/**
 * Writes `record` in its stored form: the `runs` row (the core document, placeholders in place, with
 * the derived phase and the derivation's fingerprint in the index columns, and the key's hash), one
 * `evidence` row per entry with the sha256 of its stored text, and one `run_blobs` row per write-once
 * field, all as {@link splitRunRecord} makes them, then the memory rows core derives from its
 * entries (gap 3 unit 2b, `storeMemoryRows`, from `seq` 0; `now` is `save`'s caller's reading, so an
 * entry already past its keep time gives no row; a create has no entries and writes none).
 * Synchronous; every stamp is the record's own, and it throws what SQLite and the file's guards
 * throw, unmapped. The caller checks {@link assertRunRecordWithinLimits} before its `BEGIN`.
 *
 * All or nothing, by its own savepoint around the INSERTs: a throw leaves nothing of this call behind,
 * whether the caller then rolls back, swallows the throw or goes on, and the caller's earlier work in
 * the transaction is as it was. Inside the caller's `BEGIN IMMEDIATE` it takes no lock of its own;
 * with no transaction open the savepoint is the transaction, holds the write lock for the call and
 * commits the run whole. When SQLite has rolled the whole transaction back by itself (a full disk, an
 * I/O error) there is no savepoint left, so the cleanup is skipped and the caller's own `ROLLBACK`
 * has nothing to do: the caller asks `isTransaction` first, or treats "no transaction is active" as
 * done, as `RealmDb` does.
 */
export function insertRunRecord(db: DatabaseLike, record: RunRecord, now?: Date): void {
  const { core, entries, fields, evidence } = splitRunRecord(record);

  // SQLite uses the most recent savepoint of a name, so a caller's own of the same name is no clash.
  db.exec(`SAVEPOINT ${SAVEPOINT}`);
  try {
    db.prepare(INSERT_RUN).run(
      record.id,
      JSON.stringify(core),
      deriveRunPhase(record),
      runPhaseDerivationFingerprint(),
      keyHashOfRecord(record),
    );
    const insertEntry = db.prepare(INSERT_EVIDENCE);
    entries.forEach((entry, seq) => insertEntry.run(record.id, seq, entry.text, entry.sha256));
    if (fields.length > 0) {
      const insertBlob = db.prepare(INSERT_BLOB);
      for (const field of fields) insertBlob.run(record.id, field.name, field.text);
    }
    storeMemoryRows(db, {
      runId: record.id,
      workflowId: record.workflow_id,
      workflowVersion: record.workflow_version,
      evidence,
      moves: record.moves,
      fromSeq: 0,
      ...(now !== undefined ? { now } : {}),
    });
    // Inside the guarded region: with no transaction open this RELEASE is the commit, and a failing
    // one is cleaned up like any other failure, so the connection is not left in a transaction.
    db.exec(`RELEASE ${SAVEPOINT}`);
  } catch (err) {
    // A transaction SQLite rolled back by itself (a full disk, an I/O error) has no savepoint left.
    if (db.isTransaction) {
      db.exec(`ROLLBACK TO ${SAVEPOINT}`);
      db.exec(`RELEASE ${SAVEPOINT}`);
    }
    throw err;
  }
}

/**
 * What an update writes of a run's evidence and write-once fields ({@link writeRunUpdate}):
 *   - `unchanged`: none of it; the core document carries the stored placeholders as they are (a
 *     claim, which changes only the core document);
 *   - `prepared`: the pieces of the incoming record, made by {@link splitRunRecord} before `BEGIN`
 *     (an update): compared with the stored ones, and the new ones written;
 *   - `appended`: only the entries from index `from` on, `from` being the stored count, and nothing
 *     of the stored ones or of the write-once fields (a settle whose transform kept them all:
 *     {@link prepareSettlementWrite}): the new entries are written and nothing stored is read.
 * The two that write entries carry the run's whole evidence after the write as objects (gap 3 unit
 * 2b): the memory rows of the new entries are derived from them.
 */
export type EvidenceWrite =
  | { readonly unchanged: true }
  | { readonly prepared: Pick<SplitRunRecord, 'entries' | 'fields' | 'evidence'> }
  | {
      readonly appended: {
        readonly from: number;
        readonly entries: readonly StoredEntry[];
        readonly evidence: readonly unknown[];
      };
    };

/** What a settle writes: the settled record's core document, and its evidence write. */
export interface SettlementWrite {
  readonly core: CoreDocument;
  readonly evidence: EvidenceWrite;
}

/**
 * A settle's write (unit 13a), made inside its write lock from `fresh`, the run as the settle read it
 * in that transaction, and `updated`, the record core's transform made of it. The core document is
 * {@link splitRunRecord}'s own (the transform's key order). The evidence write is `appended` when all
 * three hold, by reference:
 *   (i) every entry `fresh` and `updated` both hold is the very object it was;
 *   (ii) `updated` holds at least as many entries as `fresh` (none was dropped);
 *   (iii) every `WRITE_ONCE_RUN_FIELDS` member of `updated` is the very value of `fresh`'s (or absent
 *       from both).
 * So the stored entries and the write-once values are the ones read, and only the entries beyond the
 * stored count are made: their texts and hashes by the same rule as the split's. When any of the
 * three fails it is the content path, `prepared`, the whole split of `updated`: the writer then
 * refuses a changed or dropped entry and a changed or removed write-once value, and writes a
 * content-equal rebuild as the identical rows. Reference identity cannot see an entry changed in
 * place; core's transforms never change their input (none of 1,351 applied outcomes in core's suites,
 * AUDIT-13A §3), and `TRANSFORM_FIDELITY`, which `contract-settlement-616.test.ts` runs against this
 * store, would show it. Pure: it reads nothing but the two records.
 */
export function prepareSettlementWrite(fresh: RunRecord, updated: RunRecord): SettlementWrite {
  const { core, fields, evidence } = splitCore(updated);
  const stored: readonly unknown[] = fresh.evidence;
  const shared = Math.min(stored.length, evidence.length);
  let kept = evidence.length >= stored.length; // (ii)
  for (let seq = 0; kept && seq < shared; seq++) kept = evidence[seq] === stored[seq]; // (i)
  const before = fresh as unknown as JsonObject;
  const after = updated as unknown as JsonObject;
  for (const name of WRITE_ONCE_RUN_FIELDS) kept &&= after[name] === before[name]; // (iii)
  if (kept) {
    return {
      core,
      evidence: {
        appended: {
          from: stored.length,
          entries: storedEntries(evidence, stored.length),
          evidence,
        },
      },
    };
  }
  return {
    core,
    evidence: { prepared: { entries: storedEntries(evidence, 0), fields, evidence } },
  };
}

const UPDATE_RUN = 'UPDATE runs SET record = ?, run_phase = ?, phase_version = ? WHERE id = ?';
/** The update writer's own savepoint (MA 3, 2026-11-07: every multi-row writer is atomic itself). */
const UPDATE_SAVEPOINT = 'realm_update_run';

/**
 * Writes the next state of the stored run `runId` inside the caller's `BEGIN IMMEDIATE`, the caller
 * having read the run's row in that transaction: `nextCore` is the new core document, placeholders in
 * place, and `evidence` says what else is written ({@link EvidenceWrite}). The one writer of a run's
 * later states: `update` and `claimStep` call it, and so do unit 13's settle, seal and save.
 *
 * For `prepared` it first reads the stored `entry_sha256` sequence and the stored write-once fields,
 * and refuses, before its first write, an update that would change or remove what is stored: fewer
 * entries than stored, or an entry whose hash differs from the stored one at its position, is
 * `STATE_EVIDENCE_REWRITTEN`; a stored write-once field the incoming record changes or leaves out is
 * `STATE_WRITE_ONCE_REWRITTEN` (with the guards' own sentences: the file's guards stay the backstop
 * for a writer outside Realm). For `unchanged` and `appended` it reads nothing.
 *
 * Then, all or nothing by its own savepoint (as {@link insertRunRecord}): it `UPDATE`s the `runs` row
 * (the core document, and the phase index re-stamped: {@link deriveRunPhase} of `nextCore`, whose
 * every input is a key of the core document, and the derivation's fingerprint), and for `prepared`
 * inserts the entries beyond the stored count and every write-once field not yet stored; for
 * `appended`, the entries it carries, from its `from` on. Then (gap 3 unit 2b) the memory rows core
 * derives from the new entries (`storeMemoryRows`: the run's evidence the write carries, from the
 * stored count on; the workflow and its version from `nextCore`). Returns the
 * core document's text as it wrote it: the write's own check compares the stored text with it.
 * Synchronous; reads no clock; throws what SQLite and the file's guards throw, unmapped.
 */
export function writeRunUpdate(
  db: DatabaseLike,
  runId: string,
  nextCore: CoreDocument,
  evidence: EvidenceWrite,
): string {
  let newEntries: readonly StoredEntry[] = [];
  let firstNewSeq = 0;
  let newFields: readonly StoredField[] = [];
  let objects: readonly unknown[] = [];
  if ('prepared' in evidence) {
    const { entries, fields } = evidence.prepared;
    objects = evidence.prepared.evidence;
    const stored = db
      .prepare('SELECT entry_sha256 FROM evidence WHERE run_id = ? ORDER BY seq')
      .all(runId)
      .map((row) => String(row['entry_sha256']));
    if (
      entries.length < stored.length ||
      stored.some((hash, seq) => entries[seq]!.sha256 !== hash)
    ) {
      throw guardRefusalError('STATE_EVIDENCE_REWRITTEN');
    }
    const storedFields = db
      .prepare('SELECT name, value FROM run_blobs WHERE run_id = ?')
      .all(runId)
      .map((row) => ({ name: String(row['name']), text: String(row['value']) }));
    const incoming = new Map(fields.map((field) => [field.name, field.text]));
    if (storedFields.some((field) => incoming.get(field.name) !== field.text)) {
      throw guardRefusalError('STATE_WRITE_ONCE_REWRITTEN');
    }
    const storedNames = new Set(storedFields.map((field) => field.name));
    newEntries = entries.slice(stored.length);
    firstNewSeq = stored.length;
    newFields = fields.filter((field) => !storedNames.has(field.name));
  } else if ('appended' in evidence) {
    newEntries = evidence.appended.entries;
    firstNewSeq = evidence.appended.from;
    objects = evidence.appended.evidence;
  }
  const text = JSON.stringify(nextCore);

  // SQLite uses the most recent savepoint of a name, so a caller's own of the same name is no clash.
  db.exec(`SAVEPOINT ${UPDATE_SAVEPOINT}`);
  try {
    db.prepare(UPDATE_RUN).run(
      text,
      deriveRunPhase(nextCore as unknown as RunRecord),
      runPhaseDerivationFingerprint(),
      runId,
    );
    if (newEntries.length > 0) {
      const insertEntry = db.prepare(INSERT_EVIDENCE);
      newEntries.forEach((entry, index) =>
        insertEntry.run(runId, firstNewSeq + index, entry.text, entry.sha256),
      );
    }
    if (newFields.length > 0) {
      const insertBlob = db.prepare(INSERT_BLOB);
      for (const field of newFields) insertBlob.run(runId, field.name, field.text);
    }
    if (newEntries.length > 0) {
      storeMemoryRows(db, {
        runId,
        workflowId: nextCore['workflow_id'] as string,
        workflowVersion: nextCore['workflow_version'] as number,
        evidence: objects,
        moves: nextCore['moves'] as RunRecord['moves'],
        fromSeq: firstNewSeq,
      });
    }
    db.exec(`RELEASE ${UPDATE_SAVEPOINT}`);
  } catch (err) {
    // A transaction SQLite rolled back by itself (a full disk, an I/O error) has no savepoint left.
    if (db.isTransaction) {
      db.exec(`ROLLBACK TO ${UPDATE_SAVEPOINT}`);
      db.exec(`RELEASE ${UPDATE_SAVEPOINT}`);
    }
    throw err;
  }
  return text;
}

/**
 * Gap 1, unit A0, then A2a: a run's core document as a listing reads it, each drive-failure entry's
 * `model_text` removed at every position of the ring, whatever its length (another writer's ring
 * may be longer than Realm's own). Each entry is taken whole (`record -> fullkey`, JSON whatever its
 * type), the key removed from it, and the entries put back in their order in the ring's own place.
 * The `json_type` guard keeps a run with no ring as it is stored: without it, `json_set` would add
 * `drive_failures: { entries: [] }` to a run that never failed.
 *
 * The rebuilt entries reach `json_set` through `json()`. SQLite takes a value as JSON only when it
 * comes straight from a JSON function (sqlite.org/json1.html §4.11), and from SQLite 3.54.1 a
 * subquery's result no longer counts as one, so without `json()` the entries were put back as one
 * quoted string. The `json()` sits around the subquery: inside it, the mark is lost the same way.
 */
const LISTED_CORE =
  "SELECT CASE WHEN json_type(record, '$.drive_failures.entries') = 'array' " +
  "THEN json_set(record, '$.drive_failures.entries', " +
  "json((SELECT json_group_array(json_remove(record -> fullkey, '$.model_text') ORDER BY key) " +
  "FROM json_each(record, '$.drive_failures.entries')))) " +
  'ELSE record END AS record FROM runs WHERE id = ?';

/** Gap 1, unit A0: a run's evidence rows as a listing reads them, each entry's `model_text` removed. */
const LISTED_EVIDENCE =
  "SELECT seq, json_remove(entry, '$.model_text') AS entry FROM evidence WHERE run_id = ? ORDER BY seq";

/** The stored run cannot be read back: its record and its rows disagree. */
function disagreement(runId: string, what: string): Error {
  return new Error(`The stored run ${runId} cannot be read back: ${what}.`);
}

/**
 * Reads the run `runId` as `get()` returns it, or `null` when no run has that id: the `runs` row, its
 * evidence `ORDER BY seq` and its blobs, in the caller's ONE snapshot: the caller holds the
 * transaction, and a call with none open is refused with a plain error. It first asserts that every
 * placeholder has its rows or blob and every row or blob has its placeholder, throwing a plain error
 * naming the run when they disagree (a store whose guards a foreign writer dropped can hold that);
 * then puts each piece back where its placeholder is, so the key order is the written one, and sets
 * the phase to {@link deriveRunPhase}'s answer, never the stored column.
 *
 * Gap 1, unit A0: with `listed`, as a listing reads it: SQLite removes `model_text` from each
 * evidence row and from each of the drive-failure ring's entries in the SELECTs, so the texts are
 * never read (`json_remove` on a missing key changes nothing, and keeps every other value). The read
 * checks no entry hash, so the removal is safe; `update` refuses such a record (it changes an evidence
 * entry, or drops a drive failure's text: gap 1, unit A2a).
 */
export function readRunInTransaction(
  db: DatabaseLike,
  runId: string,
  listed = false,
): RunRecord | null {
  // Three reads outside a transaction are three snapshots: a write between them could pass unseen.
  if (!db.isTransaction) {
    throw new Error(
      'readRunInTransaction reads a run in one snapshot, so it needs a transaction open on its connection, and none is open.',
    );
  }
  const row = db.prepare(listed ? LISTED_CORE : 'SELECT record FROM runs WHERE id = ?').get(runId);
  if (row === undefined) return null;
  const core = JSON.parse(String(row['record'])) as JsonObject;
  const entries = db
    .prepare(
      listed ? LISTED_EVIDENCE : 'SELECT seq, entry FROM evidence WHERE run_id = ? ORDER BY seq',
    )
    .all(runId);
  const blobs = db.prepare('SELECT name, value FROM run_blobs WHERE run_id = ?').all(runId);

  if (isEvidencePlaceholder(core['evidence'])) {
    const count = (core['evidence'] as JsonObject)[ROWS] as number;
    if (entries.length !== count) {
      throw disagreement(
        runId,
        `its record holds ${count} evidence entries and the store has ${entries.length} evidence rows`,
      );
    }
    entries.forEach((entry, index) => {
      if (Number(entry['seq']) !== index) {
        throw disagreement(runId, `evidence row ${index} has seq ${String(entry['seq'])}`);
      }
    });
    core['evidence'] = entries.map((entry) => JSON.parse(String(entry['entry'])) as unknown);
  } else if (entries.length > 0) {
    throw disagreement(
      runId,
      `the store has ${entries.length} evidence rows and its record no evidence placeholder`,
    );
  }

  const stored = new Map(blobs.map((blob) => [String(blob['name']), String(blob['value'])]));
  for (const name of stored.keys()) {
    if (!WRITE_ONCE.has(name) || !isFieldPlaceholder(core[name], name)) {
      throw disagreement(
        runId,
        `the store holds field ${name} and its record no placeholder for it`,
      );
    }
  }
  for (const name of WRITE_ONCE) {
    if (!isFieldPlaceholder(core[name], name)) continue;
    const value = stored.get(name);
    if (value === undefined) {
      throw disagreement(
        runId,
        `its record has a placeholder for field ${name} and the store no value`,
      );
    }
    core[name] = JSON.parse(value) as unknown;
  }

  // Assigned in place: the key keeps its position. The derivation reads only fields the core holds.
  const run = core as unknown as RunRecord;
  run.run_phase = deriveRunPhase(run);
  return run;
}

const STORED_BYTES = `SELECT
  (SELECT COALESCE(SUM(octet_length(record)), 0) FROM runs WHERE id = ?)
  + (SELECT COALESCE(SUM(octet_length(entry)), 0) FROM evidence WHERE run_id = ?)
  + (SELECT COALESCE(SUM(octet_length(value)), 0) FROM run_blobs WHERE run_id = ?) AS bytes`;

/**
 * What the store keeps of run `runId`, in bytes (unit 14; MA 2's D2): the UTF-8 bytes (`octet_length`)
 * of its `runs` record, of each of its `evidence` entries and of each of its `run_blobs` values, in ONE
 * SQL expression, in the caller's transaction; `0` for an id with no rows. Hashes, names and index
 * bytes are not counted: core's `PerRunArtifactStore` lets the store define the figure, and it is a
 * floor. The stat and the delete both call it, so the preview equals the receipt (the interface's L6).
 */
export function storedBytesOfRun(db: DatabaseLike, runId: string): number {
  const row = db.prepare(STORED_BYTES).get(runId, runId, runId);
  return Number(row?.['bytes'] ?? 0);
}

const SET_WRITE_CLOCK =
  'INSERT INTO write_clock (one, at) VALUES (1, ?) ON CONFLICT(one) DO UPDATE SET at = excluded.at';
const DELETE_RUN = 'DELETE FROM runs WHERE id = ?';
const DELETE_EVIDENCE = 'DELETE FROM evidence WHERE run_id = ?';
const DELETE_BLOBS = 'DELETE FROM run_blobs WHERE run_id = ?';
const CLEAR_WRITE_CLOCK = 'UPDATE write_clock SET at = NULL';
/** The deletion's own savepoint (MA 3, 2026-11-07: every multi-row writer is atomic itself). */
const DELETE_SAVEPOINT = 'realm_delete_run';

/**
 * Deletes the stored run `runId` inside the caller's `BEGIN IMMEDIATE`, stamped `at` (the caller's
 * one reading, as ISO text): `write_clock` is set to `at`; the `runs` row is deleted, so the schema's
 * tombstone trigger writes `purged_ids` and `purged_runs` stamped from `write_clock`; then its
 * `evidence` and `run_blobs` rows (their guards refuse while the run row exists, so the run row goes
 * first); then `write_clock` is set back to NULL, so no later write by another connection is stamped
 * `at`. Only these four tables: the other stores' rows of the run are their own stores' to delete. The
 * caller has read the run and judged it deletable. Synchronous; reads no clock; throws what SQLite and
 * the file's guards throw, unmapped.
 *
 * All or nothing by its own savepoint, as {@link insertRunRecord} (MA 3, 2026-11-07: every multi-row
 * writer makes its write atomic itself, whatever its callers do today; purge's batches will hold
 * several deletions in one transaction): a throw leaves none of this call's writes in the caller's
 * transaction, `write_clock`'s stamp included, and the caller's earlier work as it was.
 */
export function deleteRunRows(db: DatabaseLike, runId: string, at: string): void {
  // SQLite uses the most recent savepoint of a name, so a caller's own of the same name is no clash.
  db.exec(`SAVEPOINT ${DELETE_SAVEPOINT}`);
  try {
    db.prepare(SET_WRITE_CLOCK).run(at);
    db.prepare(DELETE_RUN).run(runId);
    db.prepare(DELETE_EVIDENCE).run(runId);
    db.prepare(DELETE_BLOBS).run(runId);
    // Inside the savepoint: a deletion rolled back leaves no stamp either.
    db.prepare(CLEAR_WRITE_CLOCK).run();
    db.exec(`RELEASE ${DELETE_SAVEPOINT}`);
  } catch (err) {
    // A transaction SQLite rolled back by itself (a full disk, an I/O error) has no savepoint left.
    if (db.isTransaction) {
      db.exec(`ROLLBACK TO ${DELETE_SAVEPOINT}`);
      db.exec(`RELEASE ${DELETE_SAVEPOINT}`);
    }
    throw err;
  }
}
