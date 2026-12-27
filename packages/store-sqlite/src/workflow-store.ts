// workflow-store.ts — issue #616 PR-1b B3: THE WORKFLOW REGISTRY ON SQLITE. `SqliteWorkflowStore`
// implements core's `WorkflowRegistrar` (`register`, `get`, `list`, and since #616 PR-2c c5a and c5b
// its optional members: the diagnostic listing `listWithDiagnostics`, by workflow id, and the capped
// read `getCapped`; since CP-3b the verdict record, `recordCheck` and `listChecks`, in
// `workflow_checks`) on the home's database, in the
// three tables core's schema constant declares (`workflow_versions`, `workflow_registrations`,
// `workflows`; their guards are the design):
//   - each distinct definition text is stored once, under the lowercase hex sha256 of its UTF-8
//     bytes. The text is `JSON.stringify(definition)`, keys in their own order: key order is meaning
//     in Realm (finalizers run in declaration order; an output schema's property order steers the
//     model), so the same keys in another order are another text. A run keeps the text it was created
//     from here too (`keepVersion`), registered or not;
//   - one pointer per workflow names its current text, and every move of the pointer is recorded,
//     in order, as a registration row (the history #493 reads; nothing here reads it);
//   - an identical re-register writes nothing.
// One `immediate` write does a register; one `snapshot` does a read. The store reads no clock: every
// time it stores is the reading the primitive hands the write's body. No error is caught and dropped
// in a write. The package's entry does not export the class: a host reaches it as `workflowStore` on
// the home (`openRealmHome`).
import {
  brandClass,
  classifyRegisteredCopy,
  legacyCopyError,
  newerCopyError,
  storedCopyFaultError,
  unreadableById,
  workflowNotFoundError,
  WorkflowError,
  workflowVersionHash,
  type CappedRead,
  type RealmWorkflowRegistrar,
  type RecordedWorkflowCheck,
  type WorkflowCheck,
  type UnreadableIdEntry,
  type WorkflowDefinition,
  type WorkflowVersion,
  type WorkflowVersionPlace,
} from '@sensigo/realm';
import { REALM_STORE_SQLITE_BRAND } from './brand.js';
import type { RealmDb } from './connection.js';
import type { DatabaseLike } from './driver.js';
import { holderKept, textToStore } from './workflow-holder.js';

/** The pointer of one workflow with the version it names, matched on hash AND id. */
const CURRENT_COPY = `SELECT w.id AS id, v.definition AS definition
FROM workflows w LEFT JOIN workflow_versions v ON v.hash = w.current_hash AND v.id = w.id`;
const POINTER = 'SELECT current_hash FROM workflows WHERE id = ?';
/** #616 PR-2c c5b: the pointer of one workflow with its current copy's size in UTF-8 bytes (NULL when
 *  no version sits under the pointer's hash). `octet_length` reads no content. */
const CURRENT_SIZE = `SELECT octet_length(v.definition) AS bytes
FROM workflows w LEFT JOIN workflow_versions v ON v.hash = w.current_hash AND v.id = w.id WHERE w.id = ?`;
const VERSION_TEXT = 'SELECT definition FROM workflow_versions WHERE hash = ?';
const NEWEST_REGISTRATION =
  'SELECT seq, hash, registered_at FROM workflow_registrations WHERE id = ? ORDER BY seq DESC LIMIT 1';
const REGISTRATION_AT =
  'SELECT hash, registered_at FROM workflow_registrations WHERE id = ? AND seq = ?';
const VERSION_OF = 'SELECT definition FROM workflow_versions WHERE hash = ? AND id = ?';
const HAS_VERSION = 'SELECT 1 FROM workflow_versions WHERE hash = ? AND id = ?';
const KEPT_AT = 'SELECT first_registered_at AS at FROM workflow_versions WHERE hash = ? AND id = ?';
const REGISTRATIONS_OF =
  'SELECT seq + 1 AS number, registered_at FROM workflow_registrations WHERE id = ? AND hash = ? ORDER BY seq';
const VERSION_SIZE =
  'SELECT octet_length(definition) AS bytes FROM workflow_versions WHERE hash = ? AND id = ?';
const INSERT_VERSION =
  'INSERT INTO workflow_versions (hash, id, definition, first_registered_at) VALUES (?, ?, ?, ?)';
const INSERT_REGISTRATION =
  'INSERT INTO workflow_registrations (id, seq, hash, registered_at) VALUES (?, ?, ?, ?)';
const INSERT_POINTER = 'INSERT INTO workflows (id, current_hash, registered_at) VALUES (?, ?, ?)';
const MOVE_POINTER = 'UPDATE workflows SET current_hash = ?, registered_at = ? WHERE id = ?';
const CHECK_COLUMNS = 'realm, verdict, findings, not_run, checked_at';
const NEWEST_CHECK = `SELECT ${CHECK_COLUMNS} FROM workflow_checks WHERE hash = ? ORDER BY rowid DESC LIMIT 1`;
const CHECK_AT = `SELECT hash, ${CHECK_COLUMNS} FROM workflow_checks WHERE rowid = ?`;
const INSERT_CHECK = `INSERT INTO workflow_checks (hash, ${CHECK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`;
const CURRENT_CHECKS = `SELECT w.id AS id, ${CHECK_COLUMNS}
FROM workflows w JOIN workflow_checks c ON c.hash = w.current_hash ORDER BY w.id, c.rowid`;

/** A `workflow_checks` row as read: its lists still JSON text. */
interface CheckRow {
  readonly realm: string;
  readonly verdict: 'pass' | 'fail';
  readonly findings: string;
  readonly not_run: string;
  readonly checked_at: string;
}

function checkOf(row: CheckRow): RecordedWorkflowCheck {
  return {
    realm: row.realm,
    verdict: row.verdict,
    findings: JSON.parse(row.findings) as string[],
    not_run: JSON.parse(row.not_run) as RecordedWorkflowCheck['not_run'],
    checked_at: row.checked_at,
  };
}

/**
 * What a register's body did: nothing, or a write: the text and its hash, whether it added the version,
 * and the history row it appended (its number and time), if any.
 */
type Registered =
  | { readonly wrote: false }
  | {
      readonly wrote: true;
      readonly hash: string;
      readonly text: string;
      readonly versionAdded: boolean;
      readonly appended: { readonly seq: number; readonly at: string } | undefined;
    };

/** The newest registration row of a workflow. */
interface Registration {
  readonly seq: number;
  readonly hash: string;
  readonly registered_at: string;
}

/**
 * The refusal of a pointer whose version is missing or is not JSON text. Only a writer that removed
 * the file's guards can leave one; a read never answers "not found" for it, and a listing never
 * leaves it out. Code, category, action and retry as `storedCopyFaultError`'s.
 */
function damagedPointerError(workflowId: string): WorkflowError {
  return new WorkflowError(
    `The registered copy of workflow '${workflowId}' is missing from the store or is not JSON: ` +
      'something other than Realm changed the database. Register the workflow again from its ' +
      'source; if this message comes back, restore the database from a backup.',
    {
      code: 'RESOURCE_FORMAT_INVALID',
      category: 'RESOURCE',
      agentAction: 'stop',
      retryable: false,
      details: { workflowId },
    },
  );
}

/**
 * Judges a current copy as read: a definition, or `'skip'` for a copy an older or a later Realm
 * registered (the listing leaves those out), or a throw. `definition` is what the read returned for
 * the version the pointer names: `null` when no version of that workflow has that hash, otherwise
 * the stored value (text, unless a writer that is not Realm stored something else).
 */
function judge(
  workflowId: string,
  definition: unknown,
  older: 'throw' | 'skip',
): WorkflowDefinition | 'skip' {
  if (typeof definition !== 'string') throw damagedPointerError(workflowId);
  let parsed: unknown;
  try {
    parsed = JSON.parse(definition);
  } catch {
    throw damagedPointerError(workflowId);
  }
  // B2's one judge, the JSON registry's: a copy is read the same way by both registries.
  const copy = classifyRegisteredCopy(parsed);
  switch (copy.verdict) {
    case 'readable':
      return copy.definition;
    case 'damaged':
      throw storedCopyFaultError(workflowId, copy.fault);
    case 'legacy':
      if (older === 'skip') return 'skip';
      throw legacyCopyError(workflowId);
    case 'newer':
      if (older === 'skip') return 'skip';
      throw newerCopyError(workflowId, copy.schema_version);
  }
}

/**
 * Keeps `version` as a text of workflow `id`, in the caller's write: true when it was added, false when
 * it was there. A version stored under this hash whose text differs is refused (only a writer that
 * removed the file's guards can leave one). It registers nothing: a run started from a file never
 * registered keeps its text this way, and the workflow is in no list.
 */
export function keepVersion(
  db: DatabaseLike,
  id: string,
  { hash, text }: WorkflowVersion,
  at: string,
): boolean {
  const stored = db.prepare(VERSION_TEXT).get(hash) as { definition: unknown } | undefined;
  if (stored !== undefined && stored.definition !== text) throw damagedPointerError(id);
  if (stored === undefined) db.prepare(INSERT_VERSION).run(hash, id, text, at);
  return stored === undefined;
}

/** Whether the store has the text of workflow `id` stored under `hash`, in the caller's read. */
export function hasVersion(db: DatabaseLike, id: string, hash: string): boolean {
  return db.prepare(HAS_VERSION).get(hash, id) !== undefined;
}

/** The stored text of the workflow's current copy, or `undefined` when nothing is registered. */
function currentText(db: DatabaseLike, id: string): unknown {
  const row = db.prepare(`${CURRENT_COPY} WHERE w.id = ?`).get(id) as
    { definition: unknown } | undefined;
  return row?.definition;
}

/** Core's registrar on a Realm home's database (see the module comment). */
export class SqliteWorkflowStore implements RealmWorkflowRegistrar {
  readonly #db: RealmDb;

  constructor(db: RealmDb) {
    this.#db = db;
  }

  /**
   * Registers `definition` as its workflow's current text. Nothing is written when the pointer
   * already names this text. Otherwise, in one write and in this order (the pointer's guard reads
   * the other two): the version, when this text is new; a history row, when the workflow's newest
   * one names another text; the pointer, inserted or moved. A version stored under this text's hash
   * whose text differs is refused (only a writer that removed the file's guards can leave one).
   *
   * An id a named project holds is refused (`STATE_WORKFLOW_HELD`) to any folder but the one its
   * current copy came from, whose registration keeps the holder (`workflow-holder.ts`). The text and
   * its hash are worked out in the write, so nothing can change between that read and this write.
   */
  async register(definition: WorkflowDefinition): Promise<void> {
    const id = definition.id;
    await this.#db.immediate(
      (db, reading): Registered => {
        const text = textToStore(definition, currentText(db, id));
        const hash = workflowVersionHash(text);
        const pointer = db.prepare(POINTER).get(id) as { current_hash: unknown } | undefined;
        const at = reading.toISOString();
        const versionAdded = keepVersion(db, id, { hash, text }, at);
        if (!versionAdded && pointer?.current_hash === hash) return { wrote: false };
        const newest = db.prepare(NEWEST_REGISTRATION).get(id) as Registration | undefined;
        let appended: { seq: number; at: string } | undefined;
        if (newest?.hash !== hash) {
          appended = { seq: newest === undefined ? 0 : newest.seq + 1, at };
          db.prepare(INSERT_REGISTRATION).run(id, appended.seq, hash, at);
        }
        // The pointer's time is its newest history row's: this write's, when it appended one.
        const since = appended?.at ?? (newest as Registration).registered_at;
        if (pointer === undefined) db.prepare(INSERT_POINTER).run(id, hash, since);
        else db.prepare(MOVE_POINTER).run(hash, since, id);
        return { wrote: true, hash, text, versionAdded, appended };
      },
      (db, registered) => landed(db, id, registered),
    );
  }

  /** Core's `WorkflowRegistrar.checkHolder`: the same rule `register` applies, asked on its own. */
  async checkHolder(definition: Pick<WorkflowDefinition, 'id' | 'source_dir'>): Promise<void> {
    holderKept(await this.#db.snapshot((db) => currentText(db, definition.id)), definition);
  }

  /** The workflow's current definition, read in one snapshot. */
  async get(workflowId: string): Promise<WorkflowDefinition> {
    const row = await this.#db.snapshot(
      (db) =>
        db.prepare(`${CURRENT_COPY} WHERE w.id = ?`).get(workflowId) as
          { definition: unknown } | undefined,
    );
    if (row === undefined) throw workflowNotFoundError(workflowId);
    return judge(workflowId, row.definition, 'throw') as WorkflowDefinition;
  }

  /** The text of `workflowId` stored under `hash`, judged as `get` judges the current copy. */
  async getVersion(workflowId: string, hash: string): Promise<WorkflowDefinition | undefined> {
    const row = await this.#db.snapshot(
      (db) => db.prepare(VERSION_OF).get(hash, workflowId) as { definition: unknown } | undefined,
    );
    if (row === undefined) return undefined;
    return judge(workflowId, row.definition, 'throw') as WorkflowDefinition;
  }

  /** The text of `workflowId` under `hash` in that workflow's list of registrations, in one snapshot. */
  async describeVersion(
    workflowId: string,
    hash: string,
  ): Promise<WorkflowVersionPlace | undefined> {
    return this.#db.snapshot((db) => {
      const kept = db.prepare(KEPT_AT).get(hash, workflowId) as { at: string } | undefined;
      if (kept === undefined) return undefined;
      const rows = db.prepare(REGISTRATIONS_OF).all(workflowId, hash) as unknown as Array<{
        number: number;
        registered_at: string;
      }>;
      const last = db.prepare(NEWEST_REGISTRATION).get(workflowId) as Registration | undefined;
      return {
        kept_at: kept.at,
        registrations: rows.map((row) => ({ ...row })),
        ...(last !== undefined ? { newest: { number: last.seq + 1, hash: last.hash } } : {}),
      };
    });
  }

  /**
   * #616 PR-2c c5b: the current copy read under a size cap, in one snapshot. The stored text's size
   * in UTF-8 bytes is read first; a copy over `capBytes` answers that size and its text is never
   * read. Otherwise the text is read and judged exactly as `get` judges it, refusals included (a
   * damaged pointer's size is a byte count, 0 or NULL, and it answers as `get` does). With `hash`, the
   * text stored under it is read instead, when the store has it.
   */
  async getCapped(workflowId: string, capBytes: number, hash?: string): Promise<CappedRead> {
    const read = await this.#db.snapshot((db) => {
      const held = hash !== undefined ? db.prepare(VERSION_SIZE).get(hash, workflowId) : undefined;
      const sized = (held ?? db.prepare(CURRENT_SIZE).get(workflowId)) as
        { bytes: unknown } | undefined;
      if (sized === undefined) return { found: false as const };
      if (typeof sized.bytes === 'number' && sized.bytes > capBytes) {
        return { found: true as const, over: sized.bytes };
      }
      const row = (
        held !== undefined
          ? db.prepare(VERSION_OF).get(hash, workflowId)
          : db.prepare(`${CURRENT_COPY} WHERE w.id = ?`).get(workflowId)
      ) as { definition: unknown };
      return { found: true as const, definition: row.definition };
    });
    if (!read.found) throw workflowNotFoundError(workflowId);
    if ('over' in read) return { over: { bytes: read.over } };
    return { definition: judge(workflowId, read.definition, 'throw') as WorkflowDefinition };
  }

  /**
   * Every workflow's current definition, ordered by id, read in one snapshot. A copy an older or a
   * later Realm registered is left out, as the JSON registry's `list()` leaves it out; a damaged
   * copy or a damaged pointer throws (never skipped), and a read that fails rejects (never `[]`).
   */
  async list(): Promise<WorkflowDefinition[]> {
    const rows = await this.#db.snapshot(
      (db) =>
        db.prepare(`${CURRENT_COPY} ORDER BY w.id`).all() as Array<{
          id: string;
          definition: unknown;
        }>,
    );
    const definitions: WorkflowDefinition[] = [];
    for (const row of rows) {
      const copy = judge(row.id, row.definition, 'skip');
      if (copy !== 'skip') definitions.push(copy);
    }
    return definitions;
  }

  /**
   * #616 PR-2c c5a: everything `list()` returns, plus each current copy it cannot read, named by its
   * workflow's id (the id arm of core's `RegistryListing`), read in the one snapshot `list()` reads.
   * Each row is judged on its own, in id order, as `get` judges it: one bad row is its own entry and
   * never fails the listing. A read that fails rejects with the read's error, as `list()` does.
   * `mismatched` is always empty: register keys the row by the definition's own id.
   */
  async listWithDiagnostics(): Promise<{
    workflows: WorkflowDefinition[];
    unreadable: UnreadableIdEntry[];
    mismatched: [];
  }> {
    const rows = await this.#db.snapshot(
      (db) =>
        db.prepare(`${CURRENT_COPY} ORDER BY w.id`).all() as Array<{
          id: string;
          definition: unknown;
        }>,
    );
    const workflows: WorkflowDefinition[] = [];
    const unreadable: UnreadableIdEntry[] = [];
    for (const row of rows) {
      try {
        workflows.push(judge(row.id, row.definition, 'throw') as WorkflowDefinition);
      } catch (err) {
        const entry = err instanceof WorkflowError ? unreadableById(row.id, err) : undefined;
        if (entry === undefined) throw err;
        unreadable.push(entry);
      }
    }
    return { workflows, unreadable, mismatched: [] };
  }

  /**
   * CP-3b: records `check` beside the workflow's current copy, in one write: nothing when the
   * pointer's text's newest record already says the same; otherwise a new row. Resolves to the record
   * that stands. A register between the caller's judgment and this write lands the row on the newer
   * text (accepted).
   */
  async recordCheck(workflowId: string, check: WorkflowCheck): Promise<RecordedWorkflowCheck> {
    const findings = JSON.stringify(check.findings);
    const notRun = JSON.stringify(check.not_run);
    const done = await this.#db.immediate(
      (db, reading) => {
        const pointer = db.prepare(POINTER).get(workflowId) as { current_hash: string } | undefined;
        if (pointer === undefined) throw workflowNotFoundError(workflowId);
        const newest = db.prepare(NEWEST_CHECK).get(pointer.current_hash) as CheckRow | undefined;
        if (
          newest?.realm === check.realm &&
          newest.verdict === check.verdict &&
          newest.findings === findings &&
          newest.not_run === notRun
        ) {
          return { row: newest, seq: undefined };
        }
        const row = { ...check, findings, not_run: notRun, checked_at: reading.toISOString() };
        const at = db
          .prepare(INSERT_CHECK)
          .run(pointer.current_hash, row.realm, row.verdict, findings, notRun, row.checked_at);
        return { row, seq: Number(at.lastInsertRowid), hash: pointer.current_hash };
      },
      // The COMMIT outcome check: the row this write inserted is in the file, as written.
      (db, done) => {
        if (done.seq === undefined) return true;
        const row = db.prepare(CHECK_AT).get(done.seq) as (CheckRow & { hash: string }) | undefined;
        return (
          row?.hash === done.hash &&
          row.realm === done.row.realm &&
          row.verdict === done.row.verdict &&
          row.findings === done.row.findings &&
          row.not_run === done.row.not_run &&
          row.checked_at === done.row.checked_at
        );
      },
    );
    return checkOf(done.row);
  }

  /** CP-3b: every workflow's current copy's records, by workflow id, oldest first, in one snapshot. */
  async listChecks(): Promise<ReadonlyMap<string, readonly RecordedWorkflowCheck[]>> {
    const rows = await this.#db.snapshot(
      (db) => db.prepare(CURRENT_CHECKS).all() as unknown as Array<CheckRow & { id: string }>,
    );
    const byId = new Map<string, RecordedWorkflowCheck[]>();
    for (const row of rows) {
      const list = byId.get(row.id) ?? [];
      list.push(checkOf(row));
      byId.set(row.id, list);
    }
    return byId;
  }
}

/**
 * A register's content check, run by the COMMIT outcome protocol after an error at COMMIT: whether
 * this write's own rows are in the file. When it appended a history row: that row, found by its
 * number, names `hash` with this write's time, and the version `hash` holds `text` under `id`. When
 * it added the version and appended no row: the version. When it wrote nothing: true.
 *
 * Its answer is definite (never "cannot tell", so a write is never fenced for want of one), and stays
 * so only while these three hold, which a later change must not break:
 *   (1) the rows it reads are append-only on every Realm path (the file's guards G5 and G7; no Realm
 *       deletion or purge removes them), so another writer since cannot have changed them;
 *   (2) it never reads the pointer, which moves on every register: a write that landed and was then
 *       superseded by another writer's register is still answered "landed". The one exception is a
 *       write whose only change was the pointer, which happens only after a writer that is not
 *       Realm appended a history row without moving the pointer, or removed the file's guards (its
 *       newest history row already named `hash`): the pointer is all it wrote;
 *   (3) a register that wrote nothing answers true without reading.
 */
function landed(db: DatabaseLike, id: string, registered: Registered): boolean {
  if (!registered.wrote) return true;
  const { hash, text } = registered;
  const version = (): boolean => {
    const stored = db.prepare(VERSION_OF).get(hash, id) as { definition: unknown } | undefined;
    return stored?.definition === text;
  };
  if (registered.appended !== undefined) {
    const row = db.prepare(REGISTRATION_AT).get(id, registered.appended.seq) as
      { hash: unknown; registered_at: unknown } | undefined;
    return row?.hash === hash && row.registered_at === registered.appended.at && version();
  }
  if (registered.versionAdded) return version();
  const pointer = db.prepare(POINTER).get(id) as { current_hash: unknown } | undefined;
  return pointer?.current_hash === hash;
}

brandClass(
  SqliteWorkflowStore,
  Symbol.for('@sensigo/realm-store-sqlite/SqliteWorkflowStore'),
  REALM_STORE_SQLITE_BRAND,
);
