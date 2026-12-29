// store-schema-versions.ts — issue #616 (PR-1a unit 6c; design D4 r3 §2 "Schema evolution"): every
// schema version of the SQLite store this Realm knows, and the step that brings a file to each one. Data
// only, like the schema constant: the store package's ladder runs a step's statements over an open
// connection, and the open (unit 7b) compares a file at a known version with that version's schema.
//
// Version 1 IS `REALM_STORE_SCHEMA`, the same array and never a copy of its text: the schema 0.49.0
// published, frozen, its hash pinned by `store-schema-versions.test.ts`. A schema change folds into
// the newest version while that version is in no release, and the first change after a release opens
// the next version: its whole schema (the version before's statements, then the new ones) and the
// statements that move a file to it from the version before. #597 D1c-1 adds version 2: the
// `outbound` table. Callback B1a and gap 3 unit 2b add version 3: the `callbacks` and `callback_keys`
// tables, and the memory tables (`memory`, `memory_forgotten`, `memory_horizons`).
// Gap 3's reservation folds the table `memory_reservations` into version 3 too. CP-3b adds version 4:
// `workflow_checks`.
import { REALM_STORE_SCHEMA } from './store-schema.js';

/** One schema version: what a file at it holds, and how a file reaches it from the version before. */
export interface StoreSchemaVersion {
  /** The schema a file at this version holds: one statement per element, as `sqlite_master` stores it. */
  readonly schema: readonly string[];
  /**
   * The statements that move a file from the version before to this one, run in order in one
   * transaction. Empty for version 1: a file is created at version 1, never upgraded to it.
   */
  readonly upgrade: readonly string[];
  /**
   * #616 R2: the statements that move a file from this version back to the one before, run in order in
   * one transaction (`realm db migrate --to`). Absent: the step to this version cannot be undone, and
   * `cannotUndo` says why. Above version 1, a version has exactly one of the two.
   */
  readonly downgrade?: readonly string[];
  /**
   * #616 R2: what the step back drops, said after it (only with `downgrade`), one item per feature it
   * drops, in order (gap 3 unit 2b: a list, so each feature has its own count). `count` is a query read
   * on the file before the step whose one value is the number `words` names as `{count}`; `none` is
   * said instead when that number is 0. `names`, when there is one, is a query for what `words` names
   * as `{names}`: one id a row, up to ten said.
   */
  readonly loses?: readonly {
    readonly words: string;
    readonly count: string;
    readonly names?: string;
    readonly none?: string;
  }[];
  /** #616 R2: why the step to this version cannot be undone, as a clause. Only without `downgrade`. */
  readonly cannotUndo?: string;
  /**
   * #616 R2: the npm range of the Realm releases that write exactly this format, for the install line a
   * step back prints. Closed below the newest version (`0.49`, `>=0.50.0 <0.52.0`), open at the newest
   * (`>=0.50.0`): the release that adds a version closes the one before.
   */
  readonly writtenBy?: string;
}

/** The versions a Realm knows, by the `user_version` a file at each one carries. */
export type StoreSchemaVersions = ReadonlyMap<number, StoreSchemaVersion>;

// ---- outbound (#597 D1c-1; design D1 rev 5 §2): what a sender leased and sent of a run's open
// question, one row per run and key, kept beside the run record and never in it, and deleted with its
// run. The key is the run and the entry, so its rows are small and found by run: WITHOUT ROWID, as
// `webhook_dedup` is. No CHECK on `status` or `type`: a CHECK would freeze the words, and widening it
// later would rebuild the table; core's `leaseOutbound`/`markOutbound` write only their own words ----
const OUTBOUND_TABLE = `CREATE TABLE outbound (
  run_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  type TEXT NOT NULL,
  occurrence INTEGER,
  of_max INTEGER,
  status TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  lease_deadline TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  last_at TEXT,
  last_outcome TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, entry_key)
) WITHOUT ROWID`;

/** Version 2's schema: version 1's statements, then the `outbound` table. Not exported from core. */
const REALM_STORE_SCHEMA_V2: readonly string[] = [...REALM_STORE_SCHEMA, OUTBOUND_TABLE];

// ---- callbacks (callback B1a; R1.3): one row per run created with a callback, kept beside the run
// record and never in it (owner, 9f6cd777), deleted with its run. The fields of core's `CallbackRow`;
// a delivered or failed row keeps `claim_token` and clears `url` and `body`. `last_status` has
// INTEGER affinity: a bound number arrives as REAL, which a TEXT column would keep as "200.0", while
// INTEGER keeps 200 and keeps a word such as 'timeout'. No CHECK on `status`: the closed words live
// once in core. The partial index serves `due`, which reads only pending rows ----
const CALLBACKS_TABLE = `CREATE TABLE callbacks (
  run_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  host TEXT NOT NULL,
  webhook_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  next_attempt_at TEXT NOT NULL,
  first_attempt_at TEXT,
  finished_at TEXT,
  last_attempt_at TEXT,
  last_status INTEGER,
  url TEXT,
  body TEXT,
  claim_token TEXT,
  PRIMARY KEY (run_id)
) WITHOUT ROWID`;

const CALLBACKS_DUE_INDEX = `CREATE INDEX callbacks_due ON callbacks (next_attempt_at) WHERE status = 'pending'`;

// ---- callback_keys (callback B1a): the signing keys, per workflow, host and slot (`current` or
// `previous`), sealed: `sealed` holds what the store's sealer made of the key's text, never the text;
// `key_fp` is the key's fingerprint and `master_fp` the master key's that sealed it. No run id: a
// run's purge never touches it. `expires_at` is set on a `previous` only ----
const CALLBACK_KEYS_TABLE = `CREATE TABLE callback_keys (
  workflow_id TEXT NOT NULL,
  host TEXT NOT NULL,
  slot TEXT NOT NULL,
  sealed BLOB NOT NULL,
  key_fp TEXT NOT NULL,
  master_fp TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  PRIMARY KEY (workflow_id, host, slot)
) WITHOUT ROWID`;

// ---- memory (gap 3 unit 2b; owner 73eb38fd: "the memory should live in it's own table"): one row per
// evidence entry that remembered something for later runs, the fields of core's `MemoryRow`, derived
// only by core's `memoryRowsOf` and written in the same transaction as the entry. Kept beside the run
// record and never in it, and kept when the run is purged: memory outlives runs. `key` is the key's
// canonical JSON (names sorted), `value` the remembered value's JSON; `choice` and `supplied_by` are
// NULL when the row has none; `saved_by` is the workflow whose run saved it. A row is written once and
// never changed: the two triggers refuse a second row at a run's `seq` (an INSERT OR REPLACE included,
// before its delete runs) and any UPDATE. The index serves a later run's read of one memory and key,
// newest first (unit 3) ----
const MEMORY_TABLE = `CREATE TABLE memory (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  step TEXT NOT NULL,
  memory TEXT NOT NULL,
  key TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  choice TEXT,
  supplied_by TEXT,
  saved_by TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
) WITHOUT ROWID`;

const MEMORY_BY_KEY_INDEX = `CREATE INDEX memory_by_key ON memory (workflow_id, memory, key_hash, at DESC)`;

const MEMORY_INSERT_ONCE = `CREATE TRIGGER memory_insert_once BEFORE INSERT ON memory
WHEN EXISTS (SELECT 1 FROM memory WHERE run_id = new.run_id AND seq = new.seq)
BEGIN SELECT RAISE(ABORT, 'realm.db: memory rows are written once'); END`;

const MEMORY_NO_UPDATE = `CREATE TRIGGER memory_no_update BEFORE UPDATE ON memory
BEGIN SELECT RAISE(ABORT, 'realm.db: memory rows are written once'); END`;

// ---- memory_forgotten and memory_horizons (gap 3 unit 2b): the record of what was forgotten, per
// workflow: a forget marker keeps a memory's key hash, never the key's text, and a horizon a memory's
// cut-off time. `memoryRowsOf` derives no row they cover, so an import never writes a forgotten row
// back. Created empty here and read by the row writer; `realm memory purge` writes horizons,
// and `realm memory forget` markers ----
const MEMORY_FORGOTTEN_TABLE = `CREATE TABLE memory_forgotten (
  workflow_id TEXT NOT NULL,
  memory TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  forgotten_at TEXT NOT NULL,
  PRIMARY KEY (workflow_id, memory, key_hash, forgotten_at)
) WITHOUT ROWID`;

const MEMORY_HORIZONS_TABLE = `CREATE TABLE memory_horizons (
  workflow_id TEXT NOT NULL,
  memory TEXT NOT NULL,
  through TEXT NOT NULL,
  PRIMARY KEY (workflow_id, memory, through)
) WITHOUT ROWID`;

// ---- memory_reservations (gap 3, the reservation): which run holds a memory's key while it is about
// to save there, core's `MemoryReservation`, one row per workflow, memory and key hash; it never holds
// the key's text. `saving_steps` is a JSON list. It names a run and points to none: a purge leaves it,
// and a holder that is gone is judged by core's `reservationDecision` ----
const MEMORY_RESERVATIONS_TABLE = `CREATE TABLE memory_reservations (
  workflow_id TEXT NOT NULL,
  memory TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  run_id TEXT NOT NULL,
  saving_steps TEXT NOT NULL,
  started_step TEXT,
  starts INTEGER NOT NULL,
  since TEXT NOT NULL,
  until TEXT NOT NULL,
  PRIMARY KEY (workflow_id, memory, key_hash)
) WITHOUT ROWID`;

/**
 * Version 3's statements on top of version 2's: the two callback tables and the index `due` reads,
 * then the memory tables, the index a recall reads, the memory table's two triggers and the
 * reservations.
 */
const V3_STATEMENTS: readonly string[] = [
  CALLBACKS_TABLE,
  CALLBACKS_DUE_INDEX,
  CALLBACK_KEYS_TABLE,
  MEMORY_TABLE,
  MEMORY_BY_KEY_INDEX,
  MEMORY_INSERT_ONCE,
  MEMORY_NO_UPDATE,
  MEMORY_FORGOTTEN_TABLE,
  MEMORY_HORIZONS_TABLE,
  MEMORY_RESERVATIONS_TABLE,
];

/**
 * Version 3's schema: version 2's statements, then the callback tables and the memory tables. Not
 * exported from core.
 */
const REALM_STORE_SCHEMA_V3: readonly string[] = [...REALM_STORE_SCHEMA_V2, ...V3_STATEMENTS];

// ---- workflow_checks (CP-3b): one row per verdict a Realm's rules gave a stored workflow text, beside
// `workflow_versions` and never in it: the text's hash, the judging Realm's version, `pass` or
// `fail`, the refusal's lines and the context checks that could not run (JSON arrays), and the time.
// Append-only; the newest row is the highest row number. A rowid table guarded as
// `workflow_versions` is: an insert at a taken row number is refused, as a REPLACE there would
// delete a row without firing the delete guard ----
const WORKFLOW_CHECKS_TABLE = `CREATE TABLE workflow_checks (
  hash TEXT NOT NULL,
  realm TEXT NOT NULL,
  verdict TEXT NOT NULL,
  findings TEXT NOT NULL,
  not_run TEXT NOT NULL,
  checked_at TEXT NOT NULL
)`;

// ---- unsaved_tries: one row per try of an agent step whose result is not on the record yet, beside the
// run record and never in it, deleted with its run: core's `UnsavedTry`, with `tools` (an array) and
// `model_text` (an object, or NULL) as JSON. A row is replaced whole while its try goes on, and its texts
// can be long, so it is a rowid table. The guards keep its JSON readable, on an insert and on an
// update ----
const UNSAVED_TRIES_TABLE = `CREATE TABLE unsaved_tries (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  try_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  tools TEXT NOT NULL,
  model_text TEXT,
  PRIMARY KEY (run_id, step_id, try_id)
)`;

/** The guard of `unsaved_tries`, on `event`. */
const unsavedTriesGuard = (
  event: 'insert' | 'update',
): string => `CREATE TRIGGER unsaved_tries_${event}_valid BEFORE ${event.toUpperCase()} ON unsaved_tries
WHEN CASE
    WHEN json_valid(new.tools) IS NOT 1 THEN 1
    WHEN json_type(new.tools) IS NOT 'array' THEN 1
    WHEN new.model_text IS NULL THEN 0
    WHEN json_valid(new.model_text) IS NOT 1 THEN 1
    WHEN json_type(new.model_text) IS NOT 'object' THEN 1
    ELSE 0
  END
BEGIN SELECT RAISE(ABORT, 'realm.db: a try must list its tool calls and keep its texts as JSON'); END`;

/** The runs that can still go on: not ended, or ended as failed or abandoned (`realm run resume`). */
const CAN_GO_ON = "(terminal_state IS NOT 1 OR run_phase IN ('failed', 'abandoned'))";

/** The step to version 4 holds each run that can still go on to its workflow's current version, one
 *  write each (`updated_at` stays: nothing ran); one whose version says `open_runs: follow` is marked
 *  so instead. A run of a workflow never registered is held at the first write a program makes on it. */
const HOLD_OPEN_RUNS = `UPDATE runs SET record = json_set(record,
  '$.definition', json_patch(json_object(
    'hash', (SELECT current_hash FROM workflows WHERE id = runs.workflow_id),
    'origin', 'upgrade',
    'at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CASE WHEN EXISTS (SELECT 1 FROM workflows w JOIN workflow_versions v ON v.hash = w.current_hash
      WHERE w.id = runs.workflow_id AND json_valid(v.definition)
        AND json_extract(v.definition, '$.open_runs') = 'follow')
    THEN '{"follows":true}' ELSE '{}' END),
  '$.version', json_extract(record, '$.version') + 1)
WHERE ${CAN_GO_ON} AND json_type(record, '$.definition') IS NULL
  AND EXISTS (SELECT 1 FROM workflows WHERE id = runs.workflow_id)`;

/** The step back lets them go: a Realm that writes version 3 follows the newest registered version. A
 *  run that follows it already was never held, and keeps its mark. */
const HELD_TO_ONE = `json_type(record, '$.definition') IS NOT NULL
  AND json_extract(record, '$.definition.follows') IS NOT 1`;
const HELD_AND_CAN_GO_ON = `${CAN_GO_ON} AND ${HELD_TO_ONE}`;
const HAD_ITS_OWN_CODE = `${CAN_GO_ON} AND json_extract(record, '$.project_code.kept') IS 1
  AND json_extract(record, '$.definition.follows') IS NOT 1`;

/** The registered workflows whose newest version hands a step the text or the place of a `workflow_context` file. */
const HANDS_OVER_A_TEXT = `FROM workflows w JOIN workflow_versions v ON v.hash = w.current_hash
WHERE json_valid(v.definition) AND EXISTS (
  SELECT 1 FROM json_each(v.definition, '$.steps') AS step, json_tree(step.value, '$.input_map') AS leaf
  WHERE leaf.type = 'text' AND trim(leaf.atom) GLOB 'workflow.context.*'
    AND instr(leaf.fullkey, '$literal') = 0)`;
// A program that was looked at again adds an entry too: it has no text.
const READ_A_FILE_LATER = `${CAN_GO_ON} AND EXISTS (
  SELECT 1 FROM json_each(record, '$.workflow_context_added') AS text
  WHERE json_type(text.value, '$.program') IS NULL)`;

/** The runs that go on with a result under a name its step no longer has: an entry made before a move
 *  that renamed its step. That Realm looks for the result under the new name. */
const HAS_A_RENAMED_RESULT = `${CAN_GO_ON} AND EXISTS (
  SELECT 1 FROM json_each(record, '$.moves') AS move, json_each(move.value, '$.renamed') AS pair,
    evidence AS entry
  WHERE entry.run_id = runs.id AND entry.seq < json_extract(move.value, '$.entries_before')
    AND json_extract(entry.entry, '$.step_id') = pair.key)`;

/** The workflows whose newest version names a model or an effort, on a step or for all the others. */
const NAMES_A_MODEL = `workflows w JOIN workflow_versions v ON v.hash = w.current_hash
WHERE json_valid(v.definition) AND (json_extract(v.definition, '$.defaults.model') IS NOT NULL
  OR EXISTS (SELECT 1 FROM json_each(v.definition, '$.steps') AS step
    WHERE json_extract(step.value, '$.model') IS NOT NULL
      OR json_extract(step.value, '$.effort') IS NOT NULL))`;

/** The workflows whose newest version names a program of the machine. */
const NAMES_A_PROGRAM = `workflows w JOIN workflow_versions v ON v.hash = w.current_hash
WHERE json_valid(v.definition) AND EXISTS (
  SELECT 1 FROM json_each(v.definition, '$.workflow_context') AS entry
  WHERE json_type(entry.value, '$.source.program') IS NOT NULL)`;

/** It also forgets which project code such a run was started with: that Realm goes on with today's.
 *  One write for each run that loses either. */
const LET_OPEN_RUNS_GO = `UPDATE runs SET record = json_set(
  CASE WHEN ${HELD_TO_ONE}
    THEN json_remove(record, '$.definition', '$.project_code')
    ELSE json_remove(record, '$.project_code') END,
  '$.version', json_extract(record, '$.version') + 1)
WHERE ${CAN_GO_ON} AND ((${HELD_TO_ONE}) OR json_type(record, '$.project_code') IS NOT NULL)`;

/** Version 4's statements on top of version 3's: each table with its index and its guards. */
const V4_STATEMENTS: readonly string[] = [
  WORKFLOW_CHECKS_TABLE,
  `CREATE INDEX workflow_checks_by_hash ON workflow_checks (hash)`,
  `CREATE TRIGGER workflow_checks_insert_valid BEFORE INSERT ON workflow_checks
WHEN CASE
    WHEN NOT EXISTS (SELECT 1 FROM workflow_versions WHERE hash = new.hash) THEN 1
    WHEN json_valid(new.findings) IS NOT 1 OR json_valid(new.not_run) IS NOT 1 THEN 1
    WHEN json_type(new.findings) IS NOT 'array' OR json_type(new.not_run) IS NOT 'array' THEN 1
    ELSE 0
  END
BEGIN SELECT RAISE(ABORT, 'realm.db: a check must name a stored workflow version and list its findings'); END`,
  `CREATE TRIGGER workflow_checks_insert_once BEFORE INSERT ON workflow_checks
WHEN EXISTS (SELECT 1 FROM workflow_checks WHERE rowid = new.rowid)
BEGIN SELECT RAISE(ABORT, 'realm.db: a recorded check cannot change'); END`,
  `CREATE TRIGGER workflow_checks_no_update BEFORE UPDATE ON workflow_checks
BEGIN SELECT RAISE(ABORT, 'realm.db: a recorded check cannot change'); END`,
  `CREATE TRIGGER workflow_checks_no_delete BEFORE DELETE ON workflow_checks
BEGIN SELECT RAISE(ABORT, 'realm.db: a recorded check cannot change'); END`,
  `CREATE TRIGGER workflow_checks_rowid_positive AFTER INSERT ON workflow_checks
WHEN new.rowid < 1
BEGIN SELECT RAISE(ABORT, 'realm.db: a row number must be 1 or more'); END`,
  UNSAVED_TRIES_TABLE,
  unsavedTriesGuard('insert'),
  unsavedTriesGuard('update'),
];

/** This Realm's versions of the store's schema. */
export const REALM_STORE_VERSIONS: StoreSchemaVersions = new Map([
  [1, { schema: REALM_STORE_SCHEMA, upgrade: [], writtenBy: '0.49' }],
  // #597 D1c-1: the first real step, one statement in the ladder's one transaction. #616 R2: its step
  // back drops the table, and with it the record of the reminders and escalations sent.
  [
    2,
    {
      schema: REALM_STORE_SCHEMA_V2,
      upgrade: [OUTBOUND_TABLE],
      downgrade: ['DROP TABLE outbound'],
      loses: [
        {
          words:
            'The outbound table was dropped: the record of {count} reminder(s) and escalation(s) sent is no longer in the file.',
          count: "SELECT COUNT(*) FROM outbound WHERE status = 'sent'",
          none: 'The outbound table was dropped; it held no record of a reminder or escalation sent.',
        },
      ],
      // Callback B1a: closed by version 3, which 0.51.0 ships.
      writtenBy: '>=0.50.0 <0.51.0',
    },
  ],
  // Callback B1a: the callback tables, created empty: a migrate needs no master key. Gap 3 unit 2b:
  // the memory tables, folded into this version while it is in no release (MA 3, v3's owner), created
  // empty too and never filled from the runs' entries. The step back drops the callback tables, and
  // with them every undelivered callback (a failed one too) and every signing key, and the memory
  // tables (their index and triggers with them), and with them every remembered value and every
  // record of what was forgotten; the runs' own evidence stays. Each feature's loss has its own count.
  [
    3,
    {
      schema: REALM_STORE_SCHEMA_V3,
      upgrade: V3_STATEMENTS,
      downgrade: [
        'DROP TABLE memory_reservations',
        'DROP TABLE memory_horizons',
        'DROP TABLE memory_forgotten',
        'DROP TABLE memory',
        'DROP TABLE callback_keys',
        'DROP TABLE callbacks',
      ],
      loses: [
        {
          words:
            'The callbacks and callback_keys tables were dropped: {count} undelivered callback(s) and signing key(s), counted together, are no longer in the file.',
          count:
            "SELECT (SELECT COUNT(*) FROM callbacks WHERE status <> 'delivered') + (SELECT COUNT(*) FROM callback_keys)",
          none: 'The callbacks and callback_keys tables were dropped; they held no undelivered callback and no signing key.',
        },
        {
          words:
            "The memory tables were dropped: {count} remembered value(s) that later runs could recall are no longer in the file. The runs' own evidence is kept. Migrating forward again starts memory empty.",
          count: 'SELECT COUNT(*) FROM memory',
          none: 'The memory tables were dropped; they held no remembered value.',
        },
        {
          words:
            "{count} record(s) of what was forgotten are no longer in the file: an import made after this can bring a forgotten customer's memory back.",
          count:
            'SELECT (SELECT COUNT(*) FROM memory_forgotten) + (SELECT COUNT(*) FROM memory_horizons)',
          none: 'They held no record of what was forgotten.',
        },
        {
          words:
            'The memory_reservations table was dropped: {count} reservation(s) held by runs are no longer in the file.',
          count: 'SELECT COUNT(*) FROM memory_reservations',
          none: 'The memory_reservations table was dropped; no run held a reservation.',
        },
      ],
      // CP-3b: closed by version 4.
      writtenBy: '>=0.51.0 <0.52.0',
    },
  ],
  // CP-3b: the verdict record, created empty (no backfill), and the tries not on the record yet,
  // created empty too. The step back drops both with their guards.
  [
    4,
    {
      schema: [...REALM_STORE_SCHEMA_V3, ...V4_STATEMENTS],
      upgrade: [...V4_STATEMENTS, HOLD_OPEN_RUNS],
      downgrade: ['DROP TABLE workflow_checks', 'DROP TABLE unsaved_tries', LET_OPEN_RUNS_GO],
      loses: [
        {
          words:
            "{count} workflow(s) hand a step a file or a folder (`workflow.context.<name>.raw` or `.path` in `input_map`): {names}. Version 0.51.0 hands the step nothing in its place, and the step can run without it: a letter can go out empty. Don't start or continue their runs on it.",
          count: `SELECT COUNT(*) ${HANDS_OVER_A_TEXT}`,
          names: `SELECT w.id ${HANDS_OVER_A_TEXT} ORDER BY w.id`,
          none: 'No workflow hands a step a file or a folder.',
        },
        {
          words:
            "{count} run(s) that can still go on read a file after they had started: {names}. Version 0.51.0 doesn't look at that text: a prompt that uses it goes out with `{{ workflow.context.<name>.raw }}` in it.",
          count: `SELECT COUNT(*) FROM runs WHERE ${READ_A_FILE_LATER}`,
          names: `SELECT id FROM runs WHERE ${READ_A_FILE_LATER} ORDER BY id`,
          none: 'No run that can still go on read a file after it had started.',
        },
        {
          words:
            "{count} run(s) that can still go on were moved with a renamed step: {names}. Version 0.51.0 doesn't find that step's result, because it looks for it under the new name, and goes on without it: a later step's text can go out with a gap. To finish them first, run `realm db migrate`, finish them, then step back again.",
          count: `SELECT COUNT(*) FROM runs WHERE ${HAS_A_RENAMED_RESULT}`,
          names: `SELECT id FROM runs WHERE ${HAS_A_RENAMED_RESULT} ORDER BY id`,
          none: 'No run that can still go on was moved with a renamed step.',
        },
        {
          words:
            "{count} workflow(s) name a model for their steps: {names}. Version 0.51.0 doesn't read it: every agent step runs on the one --model given at the start, and a start without --model is refused.",
          count: `SELECT COUNT(*) FROM ${NAMES_A_MODEL}`,
          names: `SELECT w.id FROM ${NAMES_A_MODEL} ORDER BY w.id`,
          none: 'No workflow names a model for its steps.',
        },
        {
          words:
            '{count} workflow(s) name a program of the machine: {names}. Version 0.51.0 runs them, and says nothing when the program is another one now or is not there. It refuses to register a workflow.yaml that names one.',
          count: `SELECT COUNT(*) FROM ${NAMES_A_PROGRAM}`,
          names: `SELECT w.id FROM ${NAMES_A_PROGRAM} ORDER BY w.id`,
          none: 'No workflow names a program of the machine.',
        },
        {
          words:
            "The workflow_checks table was dropped: the record of {count} check(s) of registered copies against a version's rules is no longer in the file.",
          count: 'SELECT COUNT(*) FROM workflow_checks',
          none: 'The workflow_checks table was dropped; it held no record of a check.',
        },
        {
          words:
            '{count} run(s) that can still go on are no longer held to their workflow version: they follow the newest registered one again.',
          count: `SELECT COUNT(*) FROM runs WHERE ${HELD_AND_CAN_GO_ON}`,
          none: 'No run was held to a workflow version.',
        },
        {
          words:
            "{count} run(s) that can still go on had their own copy of the project's code: they go on with the code that is in the project's folder now.",
          count: `SELECT COUNT(*) FROM runs WHERE ${HAD_ITS_OWN_CODE}`,
          none: "No run that can still go on had its own copy of the project's code.",
        },
        {
          words:
            'The unsaved_tries table was dropped: what {count} cut try(s) of an agent step had already done is no longer in the file.',
          count: 'SELECT COUNT(*) FROM unsaved_tries',
          none: 'The unsaved_tries table was dropped; it held no cut try.',
        },
      ],
      writtenBy: '>=0.52.0',
    },
  ],
]);
