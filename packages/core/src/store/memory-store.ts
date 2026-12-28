// memory-store.ts — gap 3 (memory across runs), unit 2a: the memory row, declared in core.
//
// Memory lives in its own table, written in the same transaction as the run's evidence. Every store
// derives that table's rows the same way: core declares the row, the port a store implements, and
// ONE pure function, `memoryRowsOf`, that each store calls inside its write transaction (the
// callback store's pattern, `callbackRowOf`). A second write path kept in step by hand would leave a
// store's memory silently empty. The SQLite store implements the port (gap 3 unit 2b), as does the
// testing package's `InMemoryStore` (unit 3), and the store kit's memory laws check it (units 2c and
// 3). A step with `recall:` reads the rows (`engine/recall.ts`).
//
// `memoryRowsOf` checks every stamp again, whatever wrote it: an imported run's entries are not
// checked strictly at import, and a masked export keeps mask markers in a key, so a masked key would
// let two customers share a row. It reads only its arguments: no clock, no store, no environment.
import { isStoredInstant, parseStamp } from '../engine/instants.js';
import { REMEMBER_KEY_PART_MAX_BYTES, REMEMBER_VALUE_MAX_BYTES } from '../engine/remember-stamp.js';
import { markersIn } from '../utils/redaction.js';
import { WorkflowError } from '../types/workflow-error.js';
import { NAME_PATTERN, REMEMBER_KEEP_DAYS_MAX } from '../workflow/remember-block.js';
import type { RunRecord } from '../types/run-record.js';
import { hashParams } from './params-hash.js';
import { evidenceToday } from '../engine/step-name.js';
import type { RunMove } from '../types/run-record.js';

/**
 * One memory row: what one evidence entry remembered for later runs, as a store keeps it.
 *
 * @remarks
 * A store must write a run's rows in the same transaction as the run's evidence, and never change
 * one. The row holds the value and the supplier itself, read from the run's evidence when the row
 * is derived (a gate answer's supplier from the entry its question opened on), so it needs no
 * other part of the run. Times are ISO 8601 in `toISOString()`'s form.
 * @beta
 */
export interface MemoryRow {
  /** The run whose entry remembered it. */
  readonly run_id: string;
  /** The entry's place in the run's evidence, from 0; with `run_id`, the row's identity. */
  readonly seq: number;
  /** The workflow that owns the memory: today always the run's own. */
  readonly workflow_id: string;
  /** The run's workflow version. */
  readonly workflow_version: number;
  /** The step that remembered it: the entry's `step_id`. */
  readonly step: string;
  /** The memory's name: the stamp's `as`. */
  readonly memory: string;
  /** The key's named parts as text, in name order. */
  readonly key: Readonly<Record<string, string>>;
  /** The sha256 hex of the key's canonical JSON: two keys with the same parts hash alike. */
  readonly key_hash: string;
  /** When the entry was written: its `completed_at`. */
  readonly at: string;
  /** When the row stops counting: `at` plus the step's `keep_days`. */
  readonly expires_at: string;
  /** A gated step's choice, on the row its answer wrote. */
  readonly choice?: string;
  /**
   * Who supplied the writing entry's output (`agent`), as stored; for a gate answer, the supplier of
   * the entry its question opened on. A later Realm may write another word.
   */
  readonly supplied_by?: string;
  /** The workflow whose run saved it. Today it is always `workflow_id`. */
  readonly saved_by: string;
  /** What is remembered: the stamp's `value`, or the entry's own output when the stamp has none. */
  readonly value: Readonly<Record<string, unknown>>;
}

/**
 * What `MemoryStore.rowsForKey` is asked for: the rows earlier runs of a workflow saved in one memory
 * under one key.
 * @beta
 */
export interface MemoryKeyRequest {
  /** The workflow whose memory is read: the rows' `workflow_id`. */
  readonly workflow_id: string;
  /** The workflow whose run is asking. A store refuses one that is not `workflow_id`. */
  readonly asked_by: string;
  /** The memory's name: a row's `memory`. */
  readonly memory: string;
  /** The key's hash, as a row holds it in `key_hash`. */
  readonly key_hash: string;
  /** The window's start: only rows with `at` at or after it. */
  readonly since: Date;
  /** The caller's reading of now: only rows with `expires_at` after it. */
  readonly now: Date;
  /** A run whose rows are left out: the run that is asking. */
  readonly exclude_run_id: string;
  /** The most rows to return. Ask for one more than you need to learn that there are more. */
  readonly limit: number;
}

/**
 * Refuses a request from a workflow that does not own the memory it asks for
 * (`STATE_MEMORY_NOT_SHARED`). Every store's `rowsForKey` and `reserve` call it before they read.
 * @beta
 */
export function refuseUnsharedMemory(
  request: Pick<MemoryKeyRequest, 'workflow_id' | 'asked_by'>,
): void {
  const { workflow_id: owner, asked_by: asking } = request;
  if (asking === owner) return;
  throw new WorkflowError(
    `Workflow '${asking}' may not read the memory of workflow '${owner}': a workflow's memory is private to it.`,
    {
      code: 'STATE_MEMORY_NOT_SHARED',
      category: 'STATE',
      agentAction: 'stop',
      retryable: false,
      details: { workflow_id: owner, asked_by: asking },
    },
  );
}

/**
 * What `MemoryStore.reserve` is asked for: the right of one run to save in one memory under one key.
 * @beta
 */
export interface MemoryReserveRequest {
  /** The workflow whose memory it is. */
  readonly workflow_id: string;
  /** The workflow whose run is asking. A store refuses one that is not `workflow_id`. */
  readonly asked_by: string;
  /** The memory's name. */
  readonly memory: string;
  /** The key's hash. A store keeps the hash, never the key's text. */
  readonly key_hash: string;
  /** The run that is asking. */
  readonly run_id: string;
  /** Every step of the run's workflow that saves this memory. */
  readonly saving_steps: readonly string[];
  /** The window's start: an entry another run saved at or after it answers `made`. */
  readonly since: Date;
  /** The caller's reading of now. */
  readonly now: Date;
  /** When the reservation ends. At that moment it has ended, for its own run too. */
  readonly until: Date;
  /** The saving step that is about to start, when one is. Each ask with it counts one start. */
  readonly starting_step?: string;
}

/**
 * What `MemoryStore.reserve` answers. `made`: run `run_id` saved an entry under the key, at `at` (the
 * newest one inside the window and its keep time). `waiting`: run `run_id` holds the key. `reserved`:
 * the asking run holds it. Times are ISO 8601 in `toISOString()`'s form.
 * @beta
 */
export type MemoryReserveAnswer =
  | { readonly outcome: 'made'; readonly run_id: string; readonly at: string }
  | {
      readonly outcome: 'waiting';
      readonly run_id: string;
      readonly since: string;
      readonly until: string;
    }
  | { readonly outcome: 'reserved'; readonly since: string; readonly until: string };

/**
 * A reservation as a store keeps it: one per workflow, memory and key hash.
 * @beta
 */
export interface MemoryReservation {
  /** The run that holds it. */
  readonly run_id: string;
  /** The steps of the holder's workflow that save this memory. */
  readonly saving_steps: readonly string[];
  /** The saving step that started last, once one has. */
  readonly started_step?: string;
  /** How many starts of a saving step it has seen. */
  readonly starts: number;
  /** When the holder first got it. */
  readonly since: string;
  /** When it ends. */
  readonly until: string;
}

/**
 * What a store read, inside its write transaction, for one `reserve`.
 * @beta
 */
export interface MemoryReservationFound {
  /** The first row `rowsForKey` gives for the request, the asking run left out; absent for none. */
  readonly made?: Pick<MemoryRow, 'run_id' | 'at'>;
  /** The reservation stored under the key; absent for none. */
  readonly held?: MemoryReservation;
  /** The run that holds `held`, as stored; absent when no run has its id. */
  readonly holder?: Pick<
    RunRecord,
    'terminal_state' | 'completed_steps' | 'failed_steps' | 'skipped_steps' | 'skip_details'
  >;
}

/**
 * Whether another run's reservation still holds its key. Once its saving step has started, it does
 * until `until`, whatever became of the run: the message may have gone out. The one exception is a
 * handler that answered `abort` (it says it sent nothing) at the only start; after a second start an
 * earlier try may have sent. Before any start, it holds while its run is open with a saving step
 * still to come.
 */
function holds(held: MemoryReservation, holder: MemoryReservationFound['holder']): boolean {
  if (held.started_step !== undefined) {
    const aborted = holder?.skip_details?.[held.started_step]?.kind === 'handler_abort';
    return !(aborted && held.starts === 1);
  }
  if (holder === undefined || holder.terminal_state) return false;
  const settled = [...holder.completed_steps, ...holder.failed_steps, ...holder.skipped_steps];
  return held.saving_steps.some((step) => !settled.includes(step));
}

/**
 * The one rule of `MemoryStore.reserve`: the answer, and the reservation to store under the key when
 * something is to be written. Every store calls it inside its write transaction with what it read
 * there, so no store decides by itself which run holds a key. Pure: it reads only its arguments.
 * @beta
 */
export function reservationDecision(
  request: MemoryReserveRequest,
  found: MemoryReservationFound,
): { readonly answer: MemoryReserveAnswer; readonly write?: MemoryReservation } {
  const { run_id, starting_step } = request;
  const { made, held, holder } = found;
  if (made !== undefined) {
    return { answer: { outcome: 'made', run_id: made.run_id, at: made.at } };
  }
  const now = request.now.toISOString();
  const current = held !== undefined && now < held.until ? held : undefined;
  if (current !== undefined && current.run_id !== run_id && holds(current, holder)) {
    const { since, until } = current;
    return { answer: { outcome: 'waiting', run_id: current.run_id, since, until } };
  }
  const own = current?.run_id === run_id ? current : undefined;
  if (own !== undefined && starting_step === undefined) {
    return { answer: { outcome: 'reserved', since: own.since, until: own.until } };
  }
  const write: MemoryReservation = {
    run_id,
    saving_steps: own?.saving_steps ?? request.saving_steps,
    ...(starting_step !== undefined ? { started_step: starting_step } : {}),
    starts: (own?.starts ?? 0) + (starting_step !== undefined ? 1 : 0),
    since: own?.since ?? now,
    until: request.until.toISOString(),
  };
  return { answer: { outcome: 'reserved', since: write.since, until: write.until }, write };
}

/**
 * A store's memory: the rows it derived from its runs' `remembered` stamps.
 * @beta
 */
export interface MemoryStore {
  /** One run's memory rows, in `seq` order; `[]` for a run with none. It reads no clock. */
  rowsOfRun(runId: string): Promise<MemoryRow[]>;

  /**
   * The rows of one workflow, memory and key hash, newest first: `at` descending, and for equal `at`
   * by `run_id`, then `seq`, both ascending. A row comes back only when its `workflow_id`, `memory`
   * and `key_hash` are the request's, its `at` is at or after `since`, its `expires_at` is after
   * `now`, and its run is not `exclude_run_id`. At most `limit` rows, and no count.
   *
   * @remarks
   * A request whose `asked_by` is not its `workflow_id` is refused through `refuseUnsharedMemory`,
   * never answered `[]`. `[]` when nothing matches. When the store cannot be read it rejects with its own error, never
   * answers `[]`. It reads no clock: `now` is the caller's. A row past its time is left out, not
   * deleted.
   */
  rowsForKey(request: MemoryKeyRequest): Promise<MemoryRow[]>;

  /**
   * Asks for the right to be the one run that saves in a memory under a key, and answers whether an
   * earlier run already did, another run holds the right, or this run holds it now.
   *
   * @remarks
   * Optional: a store without it keeps no reservations. In one write transaction the store reads what
   * it holds under the key and writes what `reservationDecision` returns, so of two runs that ask at
   * the same moment one is told `reserved`. A write also deletes every reservation past its `until`.
   * A saved entry of the holder under the key deletes its reservation in the entry's transaction;
   * a run's purge leaves it. Refused through `refuseUnsharedMemory`, as `rowsForKey` is. It reads no
   * clock: `now` is the caller's.
   */
  reserve?(request: MemoryReserveRequest): Promise<MemoryReserveAnswer>;
}

/**
 * A forget marker: `memory`'s rows under `key_hash` written at or before `forgotten_at` are never
 * derived again.
 * @internal
 */
export interface MemoryForgetMarker {
  readonly memory: string;
  readonly key_hash: string;
  readonly forgotten_at: string;
}

/**
 * A memory's horizon: its rows written at or before `through` are never derived again.
 * @internal
 */
export interface MemoryHorizon {
  readonly memory: string;
  readonly through: string;
}

/**
 * Why `memoryRowsOf` derived no row for an entry: its item cannot be read, its key was forgotten,
 * it was written before its memory's horizon, or its time had passed by `now`.
 * @internal
 */
export type MemoryRowSkipReason = 'invalid' | 'forgotten' | 'before_horizon' | 'expired';

/**
 * What `memoryRowsOf` reads. `evidence` is the run's whole evidence after the write, each entry's
 * `seq` its place in it; rows are derived only from `fromSeq` on (the count stored before the write,
 * 0 at an import). `now` is a reading the caller took; without it, no row is judged expired.
 * @internal
 */
export interface MemoryRowsInput {
  readonly workflowId: string;
  readonly workflowVersion: number;
  readonly runId: string;
  readonly evidence: readonly unknown[];
  /** The run's own: a step renamed between a question and its answer is one step. */
  readonly moves?: readonly RunMove[] | undefined;
  readonly fromSeq: number;
  readonly forgotten: readonly MemoryForgetMarker[];
  readonly horizons: readonly MemoryHorizon[];
  readonly now?: Date;
}

/**
 * The rows `memoryRowsOf` derived, and each remembered entry it derived none for, in entry order.
 * @internal
 */
export interface MemoryRowsResult {
  readonly rows: MemoryRow[];
  readonly skipped: { readonly seq: number; readonly reason: MemoryRowSkipReason }[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NAME = new RegExp(NAME_PATTERN);

/** A stored instant's milliseconds (core's one stamp parser); only called on a checked instant. */
const msOf = (stamp: string): number => parseStamp(stamp) ?? Number.NaN;

type Fields = Readonly<Record<string, unknown>>;

/** A plain object, or `undefined` for anything else (`null`, an array, a class's instance). */
function fieldsOf(value: unknown): Fields | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null ? (value as Fields) : undefined;
}

/** An object's own field, never an inherited one. */
function own(fields: Fields, name: string): unknown {
  return Object.hasOwn(fields, name) ? fields[name] : undefined;
}

/**
 * The key's hash, as a row and a forget marker hold it: the sha256 hex of its canonical JSON, names
 * sorted. `{ customer_id: '123' }` and `{ order_id: '123' }` hash apart; parts compare byte for byte.
 * @internal
 */
export function memoryKeyHashOf(key: Readonly<Record<string, string>>): string {
  return hashParams(key);
}

/** A key part the stamp could have kept: text, not blank, no mask marker, at most 1 KB in UTF-8. */
function isKeyPart(part: unknown): part is string {
  return (
    typeof part === 'string' &&
    part.trim() !== '' &&
    markersIn(part).length === 0 &&
    Buffer.byteLength(part, 'utf8') <= REMEMBER_KEY_PART_MAX_BYTES
  );
}

/**
 * The supplier of the entry at `seq`: its own `supplied_by`; for a gate answer, which never carries
 * one, that of the step's last earlier entry that is not a gate answer, the entry its question
 * opened on (the stamp's own lookup for a defaulted answer).
 */
function supplierOf(input: MemoryRowsInput, seq: number, entry: Fields): unknown {
  if (own(entry, 'kind') !== 'gate_response') return own(entry, 'supplied_by');
  const evidence = evidenceToday(input);
  const step = own(fieldsOf(evidence[seq])!, 'step_id');
  for (let i = seq - 1; i >= 0; i -= 1) {
    const prior = fieldsOf(evidence[i]);
    if (prior === undefined || own(prior, 'step_id') !== step) continue;
    if (own(prior, 'kind') === 'gate_response') continue;
    return own(prior, 'supplied_by');
  }
  return undefined;
}

/** The row a remembered item gives, or `undefined` when any part of it cannot be read. */
function readableRow(
  input: MemoryRowsInput,
  seq: number,
  entry: Fields,
  item: Fields,
): MemoryRow | undefined {
  const as = own(item, 'as');
  const parts = fieldsOf(own(item, 'key'));
  const choice = own(item, 'choice');
  const step = own(entry, 'step_id');
  const at = own(entry, 'completed_at');
  const expiresAt = own(item, 'expires_at');
  const declared = own(item, 'value');
  const value = fieldsOf(declared !== undefined ? declared : own(entry, 'output_summary'));
  const supplier = supplierOf(input, seq, entry);
  if (typeof as !== 'string' || !NAME.test(as) || parts === undefined) return undefined;
  const names = Object.keys(parts).sort();
  if (names.length === 0) return undefined;
  if (!names.every((name) => NAME.test(name) && isKeyPart(parts[name]))) return undefined;
  if (choice !== undefined && typeof choice !== 'string') return undefined;
  if (typeof step !== 'string' || !isStoredInstant(at) || !isStoredInstant(expiresAt)) {
    return undefined;
  }
  // The stamp's own rule: `expires_at` is `completed_at` plus a whole `keep_days`, 1 to 3,650.
  const days = (msOf(expiresAt) - msOf(at)) / DAY_MS;
  if (!Number.isInteger(days) || days < 1 || days > REMEMBER_KEEP_DAYS_MAX) return undefined;
  if (value === undefined) return undefined;
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > REMEMBER_VALUE_MAX_BYTES) return undefined;
  if (supplier !== undefined && typeof supplier !== 'string') return undefined;
  const key = Object.fromEntries(names.map((name) => [name, parts[name] as string]));
  return {
    run_id: input.runId,
    seq,
    workflow_id: input.workflowId,
    workflow_version: input.workflowVersion,
    step,
    memory: as,
    key,
    key_hash: memoryKeyHashOf(key),
    at,
    expires_at: expiresAt,
    ...(choice !== undefined ? { choice } : {}),
    ...(supplier !== undefined ? { supplied_by: supplier } : {}),
    saved_by: input.workflowId,
    value,
  };
}

/** Whether a marker's or a horizon's time is before `at`; one that is not a stored instant never
 *  is, so it covers every row of its memory (it fails closed). */
function before(mark: unknown, at: string): boolean {
  return isStoredInstant(mark) && msOf(mark) < msOf(at);
}

/** One entry's row, the reason it gives none, or `undefined` when it remembered nothing. */
function judged(input: MemoryRowsInput, seq: number): MemoryRow | MemoryRowSkipReason | undefined {
  const entry = fieldsOf(input.evidence[seq]);
  if (entry === undefined) return 'invalid';
  const stamp = own(entry, 'remembered');
  if (stamp === undefined) return undefined;
  const item = fieldsOf(stamp);
  if (item !== undefined && Object.hasOwn(item, 'not_remembered')) return undefined;
  const row = item === undefined ? undefined : readableRow(input, seq, entry, item);
  if (row === undefined) return 'invalid';
  const { memory, key_hash, at } = row;
  if (
    input.forgotten.some(
      (m) => m.memory === memory && m.key_hash === key_hash && !before(m.forgotten_at, at),
    )
  ) {
    return 'forgotten';
  }
  if (input.horizons.some((h) => h.memory === memory && !before(h.through, at))) {
    return 'before_horizon';
  }
  if (input.now !== undefined && msOf(row.expires_at) <= input.now.getTime()) return 'expired';
  return row;
}

/**
 * The memory rows a write's new evidence entries give, and why each remembered entry that gives none
 * was skipped. Every store calls it inside the transaction that writes the entries.
 *
 * @remarks
 * Each entry is judged by the first rule that holds: not an object, skipped `invalid`; no
 * `remembered`, or a stamp that remembered nothing, nothing; an item that cannot be read (a name, a
 * key part, a time, the value, the supplier), `invalid`; its memory and key forgotten at or after
 * its time, `forgotten`; its memory's horizon at or after its time, `before_horizon`; `now` given
 * and its `expires_at` at or before it, `expired`. Otherwise one row. Two entries with the same
 * memory and key give two rows. It never throws, whatever `evidence` holds.
 * @internal
 */
export function memoryRowsOf(input: MemoryRowsInput): MemoryRowsResult {
  const rows: MemoryRow[] = [];
  const skipped: { seq: number; reason: MemoryRowSkipReason }[] = [];
  for (let seq = input.fromSeq; seq < input.evidence.length; seq += 1) {
    let outcome: MemoryRow | MemoryRowSkipReason | undefined;
    try {
      outcome = judged(input, seq);
    } catch {
      outcome = 'invalid';
    }
    if (typeof outcome === 'string') skipped.push({ seq, reason: outcome });
    else if (outcome !== undefined) rows.push(outcome);
  }
  return { rows, skipped };
}
