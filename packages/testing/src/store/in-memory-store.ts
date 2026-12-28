// InMemoryStore — in-memory implementation of RunStore for use in tests.
import {
  WorkflowError,
  findEligibleSteps,
  deriveRunPhase,
  decideIdempotencyPolicy,
  claimDeadlineOf,
  isStepSettledOrInFlight,
  applySettlement,
  assertSealIntegrity,
  brandClass,
  systemClock,
  takeReading,
  takeRawReading,
  floorAtRecord,
  floorAtHolder,
  leaseFactsOf,
  NO_LEASE_FACTS,
  parseStamp,
  writtenSnapshot,
  listedSnapshotOf,
  driveFailureTextLoss,
  SCAN_MAX_PAGE_SIZE,
  type Clock,
  type CreateResult,
  type KeyAnswer,
  type ListedScanPage,
  type RunRow,
  type ScanFilter,
  type ScanOptions,
  type ScanPage,
  type Snapshot,
  type StoreSettlement,
  type RunStore,
  type SealedBy,
  type StampSealResult,
  type RunRecord,
  type CreateRunOptions,
  type WorkflowDefinition,
  type LoadBearingRunRecordField,
  type SettlementDelta,
  type Attributed,
  type LeaseHold,
  type LeasePort,
  type OutboundLedger,
  checkOutboundRequest,
  leaseOutbound,
  openQuestionOf,
  markOutbound,
  memoryRowsOf,
  reservationDecision,
  refuseUnsharedMemory,
  type MemoryKeyRequest,
  type MemoryReservation,
  type MemoryReserveAnswer,
  type MemoryReserveRequest,
  type MemoryRow,
  type MemoryStore,
  type ArtifactDeletionReport,
  type OutboundEntry,
  type OutboundEntryView,
  type OutboundLeaseRequest,
  type OutboundMarkRequest,
  type OutboundResult,
  triesToDrop,
  type UnsavedTry,
  type UnsavedTryRequest,
  type UnsavedTryResult,
  type UnsavedTryStore,
  type PendingGate,
  type CallbackClaimRequest,
  type CallbackClaimResult,
  type CallbackExpiredItem,
  type CallbackFreezeResult,
  type CallbackItem,
  type CallbackMarkRequest,
  type CallbackMarkResult,
  type CallbackRow,
  type CallbackStore,
  type CallbackView,
  callbackRowOf,
  callbackViewOf,
  checkCallbackRequest,
  claimCallback,
  countWaitingCallbacks,
  createdFrom,
  holdWorkflowVersion,
  dueCallbacks,
  runDefinitionOf,
  expireOverdueCallbacks,
  freezeCallbackBody,
  markCallback,
  type CallbackKeyDecision,
  type CallbackKeyDeleteResult,
  type CallbackKeyEndResult,
  type CallbackKeyListing,
  type CallbackKeyMakeResult,
  type CallbackKeyPair,
  type CallbackKeyReplaceResult,
  type CallbackKeyRotateRequest,
  type CallbackKeyRotateResult,
  type CallbackKeySlot,
  type CallbackKeySlotName,
  type CallbackKeyStore,
  callbackKeyListingAt,
  callbackKeyPairAt,
  checkCallbackKeyRequest,
  decideCallbackKeyEndPrevious,
  decideCallbackKeyMake,
  decideCallbackKeyReplace,
  decideCallbackKeyRotate,
} from '@sensigo/realm';
import { REALM_TESTING_BRAND } from '../brand.js';

/**
 * #729 CW-2a: every lease hold an `InMemoryStore` with leases has been given in a `claimStep` call. A
 * hold names at most one claim, so a second call with it throws before any write — across every
 * store of this module, so a hold cannot be spent once on each of two stores.
 */
const SPENT_HOLDS = new WeakSet<LeaseHold>();

/** #729 CW-2a: marks `hold` used by this call, or throws when an earlier call used it. */
function spendHold(hold: LeaseHold, runId: string, stepName: string): void {
  if (SPENT_HOLDS.has(hold)) {
    throw new WorkflowError(
      `Lease '${hold.id}' was already given to a claimStep call; a lease names at most one claim. ` +
        `Step '${stepName}' of run '${runId}' was not claimed, and nothing was written.`,
      {
        code: 'ENGINE_INTERNAL',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
        details: { runId, stepName, lease_id: hold.id },
      },
    );
  }
  SPENT_HOLDS.add(hold);
}

/**
 * The tombstone horizon of a store that never deletes a run (#616 PR-2c c4-i; the design owner,
 * 2026-11-10): it has forgotten nothing, so its `since` is the epoch, a constant that reads no clock.
 */
const NOTHING_FORGOTTEN_SINCE = '1970-01-01T00:00:00.000Z';

/** Whether `record` holds every field `filter` gives (a `phase` is the one derived from the record). */
function matchesScan(record: RunRecord, filter: ScanFilter): boolean {
  return (
    (filter.workflow === undefined || record.workflow_id === filter.workflow) &&
    (filter.key === undefined || record.idempotency_key === filter.key) &&
    (filter.terminal === undefined || record.terminal_state === filter.terminal) &&
    (filter.created_since === undefined || record.created_at >= filter.created_since) &&
    (filter.updated_since === undefined || record.updated_at >= filter.updated_since) &&
    (filter.phase === undefined || deriveRunPhase(record) === filter.phase)
  );
}

/** A run as a scan's `'row'` projection gives it: its facts, with the phase derived from it. */
function rowOf(record: RunRecord): RunRow {
  // eslint-disable-next-line no-restricted-syntax -- a read of the record's field for a scan's row; it reaches no store and carries no seal
  return {
    id: record.id,
    workflow_id: record.workflow_id,
    run_phase: deriveRunPhase(record),
    terminal_state: record.terminal_state === true,
    sealed_by_arm: record.sealed_by?.arm ?? null,
    created_at: record.created_at,
    updated_at: record.updated_at,
    idempotency_key: record.idempotency_key ?? null,
    rerun_of: record.rerun_of ?? null,
    run_version: record.version,
    pending_gate: record.pending_gate?.gate_id ?? null,
    completed_steps: [...record.completed_steps],
    in_progress_steps: [...record.in_progress_steps],
    failed_steps: [...record.failed_steps],
  };
}

// #597 D1a: the outbound ledger this store keeps (its `outbound` member). Rows live in a map per run;
// the rules are core's (`checkOutboundRequest`, `leaseOutbound`, `markOutbound`). Exported from this
// module only, not from the package: a test reaches it as `new InMemoryStore().outbound`.

/** A row's bytes: the UTF-8 length of each of its text fields (numbers are not counted). */
function bytesOf(row: OutboundEntry): number {
  let bytes = 0;
  for (const value of Object.values(row))
    if (typeof value === 'string') bytes += Buffer.byteLength(value, 'utf8');
  return bytes;
}

/** The order rows are read in: `created_at`, then `entry_key` (code-unit order, as SQLite's BINARY). */
function byCreatedThenKey(a: OutboundEntry, b: OutboundEntry): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.entry_key < b.entry_key ? -1 : a.entry_key > b.entry_key ? 1 : 0;
}

/**
 * The in-memory outbound ledger. `lease` and `mark` check the request, take ONE raw reading of the
 * store's clock, then read the run's open question (`openGateOf`: none on a sealed run, as core's
 * `openQuestionOf` reads it) and its rows and write the row core
 * returns, all in one synchronous stretch: no `await` comes between the read and the write, so two
 * concurrent calls cannot both decide on the same rows. `read`, `statAllForRun` and `deleteAllForRun`
 * take no reading. Nothing it does writes to the run.
 */
export class InMemoryOutboundLedger implements OutboundLedger {
  private readonly rows = new Map<string, Map<string, OutboundEntry>>();

  constructor(
    private readonly clock: Clock,
    private readonly openGateOf: (runId: string) => PendingGate | undefined,
  ) {}

  private rowsOf(runId: string): OutboundEntry[] {
    return [...(this.rows.get(runId)?.values() ?? [])];
  }

  private put(runId: string, row: OutboundEntry): void {
    let run = this.rows.get(runId);
    if (run === undefined) this.rows.set(runId, (run = new Map()));
    run.set(row.entry_key, row);
  }

  async lease(runId: string, request: OutboundLeaseRequest): Promise<OutboundResult> {
    checkOutboundRequest('lease', request);
    const at = takeRawReading(this.clock);
    const { result, write } = leaseOutbound(
      this.openGateOf(runId),
      this.rowsOf(runId),
      request,
      at,
    );
    if (write !== undefined) this.put(runId, write);
    return result;
  }

  async mark(runId: string, request: OutboundMarkRequest): Promise<OutboundResult> {
    checkOutboundRequest('mark', request);
    const at = takeRawReading(this.clock);
    const { result, write } = markOutbound(this.rowsOf(runId), request, at);
    if (write !== undefined) this.put(runId, write);
    return result;
  }

  async read(runId: string): Promise<OutboundEntryView[]> {
    return this.rowsOf(runId)
      .sort(byCreatedThenKey)
      .map(({ lease_token: _token, ...view }) => view);
  }

  async statAllForRun(runId: string): Promise<{ bytes: number }> {
    return { bytes: this.rowsOf(runId).reduce((sum, row) => sum + bytesOf(row), 0) };
  }

  /** Deletes the run's rows; an absent run is zero, never an error. */
  async deleteAllForRun(runId: string): Promise<ArtifactDeletionReport> {
    const bytes = this.rowsOf(runId).reduce((sum, row) => sum + bytesOf(row), 0);
    this.rows.delete(runId);
    return { bytes_deleted: bytes };
  }
}

/** A try's bytes: the UTF-8 length of its ids, its times and its JSON texts, but the run's id. */
function tryBytes(row: UnsavedTry): number {
  const texts = [
    row.step_id,
    row.try_id,
    row.started_at,
    row.saved_at,
    JSON.stringify(row.tools),
    row.model_text === undefined ? '' : JSON.stringify(row.model_text),
  ];
  return texts.reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0);
}

/**
 * The in-memory unsaved tries (an `InMemoryStore`'s `unsavedTries` member): a run's rows in one list. A
 * save looks for the run, takes its one raw reading and writes in one synchronous stretch. It keeps and
 * gives back copies, as JSON keeps them.
 */
export class InMemoryUnsavedTryStore implements UnsavedTryStore {
  private readonly rows = new Map<string, UnsavedTry[]>();

  constructor(
    private readonly clock: Clock,
    private readonly hasRun: (runId: string) => boolean,
  ) {}

  private rowsOf(runId: string): UnsavedTry[] {
    return this.rows.get(runId) ?? [];
  }

  async save(request: UnsavedTryRequest): Promise<UnsavedTryResult> {
    const at = takeRawReading(this.clock).toISOString();
    const { run_id, step_id, try_id, tools, model_text } = request;
    if (!this.hasRun(run_id)) return { saved: false, reason: 'run_not_found' };
    const isThis = (r: UnsavedTry): boolean => r.step_id === step_id && r.try_id === try_id;
    const rows = this.rowsOf(run_id);
    const started_at = rows.find(isThis)?.started_at ?? at;
    const row = JSON.stringify({
      ...{ run_id, step_id, try_id, started_at, saved_at: at, tools },
      ...(model_text === undefined ? {} : { model_text }),
    });
    const now = [...rows.filter((r) => !isThis(r)), JSON.parse(row) as UnsavedTry];
    const ofStep = now
      .filter((r) => r.step_id === step_id)
      .map((r) => ({ try_id: r.try_id, started_at: r.started_at, calls: r.tools.length }));
    const dropped = triesToDrop(ofStep, try_id);
    this.rows.set(
      run_id,
      now.filter((r) => r.step_id !== step_id || !dropped.includes(r.try_id)),
    );
    return { saved: true };
  }

  async clear(runId: string, stepId: string, tryId: string): Promise<void> {
    this.rows.set(
      runId,
      this.rowsOf(runId).filter((r) => r.step_id !== stepId || r.try_id !== tryId),
    );
  }

  /** A move that renamed steps: run `runId`'s tries are of the steps' new names. */
  rename(runId: string, nameNow: (step: string) => string): void {
    const renamed = this.rowsOf(runId).map((r) => ({ ...r, step_id: nameNow(r.step_id) }));
    this.rows.set(runId, renamed);
  }

  async read(runId: string): Promise<UnsavedTry[]> {
    const order = (r: UnsavedTry): string[] => [r.started_at, r.step_id, r.try_id];
    const rows = JSON.parse(JSON.stringify(this.rowsOf(runId))) as UnsavedTry[];
    return rows.sort((a, b) => {
      const [left, right] = [order(a), order(b)];
      const i = left.findIndex((value, at) => value !== right[at]);
      return i < 0 ? 0 : left[i]! < right[i]! ? -1 : 1;
    });
  }

  async statAllForRun(runId: string): Promise<{ bytes: number }> {
    return { bytes: this.rowsOf(runId).reduce((sum, row) => sum + tryBytes(row), 0) };
  }

  /** Deletes the run's rows; an absent run is zero, never an error. */
  async deleteAllForRun(runId: string): Promise<ArtifactDeletionReport> {
    const { bytes } = await this.statAllForRun(runId);
    this.rows.delete(runId);
    return { bytes_deleted: bytes };
  }
}

/** R1.3 callback A1b: the run facts `due` and a claim need: finished, and when it last changed. */
type CallbackRunFacts = { readonly finished: boolean; readonly updatedAt: string };

/** A callback row's bytes: the UTF-8 length of the address and body it holds. */
function callbackBytes(row: CallbackRow | undefined): number {
  if (row === undefined) return 0;
  return Buffer.byteLength(row.url ?? '', 'utf8') + Buffer.byteLength(row.body ?? '', 'utf8');
}

/**
 * R1.3 callback A2: the in-memory signing keys (a callback store's `keys`). One map entry per slot, as
 * a table keeps one row per slot: a decider's writes are applied one slot at a time, all inside the
 * method's one synchronous stretch (check, reading, read the pair, decide, write). Kept in their own
 * map, never in a callback row or a run. Exported from this module only, not from the package.
 */
export class InMemoryCallbackKeys implements CallbackKeyStore {
  private readonly slots = new Map<string, CallbackKeySlot>();

  constructor(private readonly clock: Clock) {}

  /** The map key of one slot: the three parts, so no part can run into another. */
  private static at(workflowId: string, host: string, slot: CallbackKeySlotName): string {
    return JSON.stringify([workflowId, host, slot]);
  }

  private pairOf(workflowId: string, host: string): CallbackKeyPair {
    const current = this.slots.get(InMemoryCallbackKeys.at(workflowId, host, 'current'));
    const previous = this.slots.get(InMemoryCallbackKeys.at(workflowId, host, 'previous'));
    return {
      ...(current !== undefined ? { current } : {}),
      ...(previous !== undefined ? { previous } : {}),
    };
  }

  /** Applies a decision's writes in order, one slot each, and answers its result. */
  private apply<R>(workflowId: string, host: string, decision: CallbackKeyDecision<R>): R {
    for (const write of decision.writes) {
      if ('set' in write)
        this.slots.set(InMemoryCallbackKeys.at(workflowId, host, write.set.slot), write.set);
      else this.slots.delete(InMemoryCallbackKeys.at(workflowId, host, write.drop));
    }
    return decision.result;
  }

  async read(workflowId: string, host: string): Promise<CallbackKeyPair> {
    checkCallbackKeyRequest({ kind: 'pair', workflowId, host });
    const at = takeRawReading(this.clock);
    return callbackKeyPairAt(this.pairOf(workflowId, host), at);
  }

  async make(workflowId: string, host: string, candidate: string): Promise<CallbackKeyMakeResult> {
    checkCallbackKeyRequest({ kind: 'candidate', workflowId, host, candidate });
    const at = takeRawReading(this.clock);
    const decision = decideCallbackKeyMake(this.pairOf(workflowId, host), candidate, at);
    return this.apply(workflowId, host, decision);
  }

  async rotate(
    workflowId: string,
    host: string,
    request: CallbackKeyRotateRequest,
  ): Promise<CallbackKeyRotateResult> {
    checkCallbackKeyRequest({ kind: 'rotate', workflowId, host, request });
    const at = takeRawReading(this.clock);
    const decision = decideCallbackKeyRotate(this.pairOf(workflowId, host), request, at);
    return this.apply(workflowId, host, decision);
  }

  async endPrevious(workflowId: string, host: string): Promise<CallbackKeyEndResult> {
    checkCallbackKeyRequest({ kind: 'pair', workflowId, host });
    const at = takeRawReading(this.clock);
    const decision = decideCallbackKeyEndPrevious(this.pairOf(workflowId, host), at);
    return this.apply(workflowId, host, decision);
  }

  async replace(
    workflowId: string,
    host: string,
    candidate: string,
  ): Promise<CallbackKeyReplaceResult> {
    checkCallbackKeyRequest({ kind: 'candidate', workflowId, host, candidate });
    const at = takeRawReading(this.clock);
    const decision = decideCallbackKeyReplace(this.pairOf(workflowId, host), candidate, at);
    return this.apply(workflowId, host, decision);
  }

  async delete(workflowId: string, host: string): Promise<CallbackKeyDeleteResult> {
    checkCallbackKeyRequest({ kind: 'pair', workflowId, host });
    const current = InMemoryCallbackKeys.at(workflowId, host, 'current');
    const had = this.slots.has(current);
    this.slots.delete(current);
    this.slots.delete(InMemoryCallbackKeys.at(workflowId, host, 'previous'));
    return { had_current: had };
  }

  /**
   * Callback K2a-1: every pair with a live slot (core's `callbackKeyListingAt`) at one reading, in
   * UTF-8 byte order (`Buffer.compare`; a JS string comparison is UTF-16 order, which differs).
   */
  async list(): Promise<readonly CallbackKeyListing[]> {
    const at = takeRawReading(this.clock);
    const pairs = new Map<string, readonly [workflowId: string, host: string]>();
    for (const key of this.slots.keys()) {
      const [workflowId, host] = JSON.parse(key) as [string, string, string];
      pairs.set(JSON.stringify([workflowId, host]), [workflowId, host]);
    }
    const bytes = (text: string): Buffer => Buffer.from(text, 'utf8');
    const listing: CallbackKeyListing[] = [];
    for (const [workflowId, host] of [...pairs.values()].sort(
      (a, b) =>
        Buffer.compare(bytes(a[0]), bytes(b[0])) || Buffer.compare(bytes(a[1]), bytes(b[1])),
    )) {
      const entry = callbackKeyListingAt(workflowId, host, this.pairOf(workflowId, host), at);
      if (entry !== undefined) listing.push(entry);
    }
    return listing;
  }

  /**
   * A test double for what a sealing store reports when it cannot unseal a slot: the slot becomes
   * `unreadable` under `masterFp`, keeping its `created_at` and `expires_at`. Throws on a slot that
   * does not exist. Takes no reading.
   */
  makeUnreadable(
    workflowId: string,
    host: string,
    slot: CallbackKeySlotName,
    masterFp: string,
  ): void {
    const at = InMemoryCallbackKeys.at(workflowId, host, slot);
    const held = this.slots.get(at);
    if (held === undefined) throw new Error(`makeUnreadable: the pair has no ${slot} key.`);
    this.slots.set(at, {
      slot,
      state: 'unreadable',
      master_fp: masterFp,
      created_at: held.created_at,
      ...(held.expires_at !== undefined ? { expires_at: held.expires_at } : {}),
    });
  }
}

/**
 * R1.3 callback A1a and A1b: the in-memory callback store (an `InMemoryStore`'s `callbacks` member).
 * `create` writes a new run's row through `register`, in the same synchronous stretch as the run.
 * The sender's methods check the request, take their reading when they take one, read the row and
 * the run and write the row core returns, all in one synchronous stretch. Exported from this module
 * only, not from the package.
 */
export class InMemoryCallbackStore implements CallbackStore {
  private readonly rows = new Map<string, CallbackRow>();
  /** R1.3 callback A2: the signing keys, in their own map; a run's purge leaves them. */
  readonly keys: InMemoryCallbackKeys;

  constructor(
    private readonly clock: Clock,
    private readonly runOf: (runId: string) => CallbackRunFacts | undefined,
  ) {
    this.keys = new InMemoryCallbackKeys(clock);
  }

  /** Whether any row holds `webhookId`. */
  holds(webhookId: string): boolean {
    return [...this.rows.values()].some((row) => row.webhook_id === webhookId);
  }

  /** Writes a new run's row: called inside `create`'s step only. */
  register(row: CallbackRow): void {
    this.rows.set(row.run_id, row);
  }

  async read(runId: string): Promise<CallbackView | undefined> {
    const row = this.rows.get(runId);
    return row === undefined ? undefined : callbackViewOf(row);
  }

  async countPending(): Promise<number> {
    return [...this.rows.values()].filter((row) => row.status === 'pending').length;
  }

  async countWaiting(): Promise<number> {
    return countWaitingCallbacks(
      [...this.rows.values()],
      (id) => this.runOf(id)?.finished === true,
    );
  }

  async due(limit: number): Promise<CallbackItem[]> {
    checkCallbackRequest({ kind: 'due', limit });
    const at = takeRawReading(this.clock);
    const finished = (runId: string): boolean => this.runOf(runId)?.finished === true;
    return dueCallbacks([...this.rows.values()], finished, at, limit);
  }

  async expireOverdue(limit: number): Promise<CallbackExpiredItem[]> {
    checkCallbackRequest({ kind: 'due', limit });
    const at = takeRawReading(this.clock);
    const { expired, writes } = expireOverdueCallbacks(
      [...this.rows.values()],
      (id) => this.runOf(id),
      at,
      limit,
    );
    for (const row of writes) this.rows.set(row.run_id, row);
    return expired;
  }

  async claim(runId: string, request: CallbackClaimRequest): Promise<CallbackClaimResult> {
    checkCallbackRequest({ kind: 'claim', token: request.token });
    const at = takeRawReading(this.clock);
    const { result, write } = claimCallback(this.rows.get(runId), this.runOf(runId), request, at);
    if (write !== undefined) this.rows.set(runId, write);
    return result;
  }

  async freezeBody(runId: string, token: string, body: string): Promise<CallbackFreezeResult> {
    checkCallbackRequest({ kind: 'freeze', token, body });
    const { result, write } = freezeCallbackBody(this.rows.get(runId), token, body);
    if (write !== undefined) this.rows.set(runId, write);
    return result;
  }

  async mark(
    runId: string,
    token: string,
    result: CallbackMarkRequest,
  ): Promise<CallbackMarkResult> {
    checkCallbackRequest({ kind: 'mark', token, result });
    const at = result.kind === 'retry' ? takeRawReading(this.clock) : undefined;
    const marked = markCallback(this.rows.get(runId), token, result, at);
    if (marked.write !== undefined) this.rows.set(runId, marked.write);
    return marked.result;
  }

  async statAllForRun(runId: string): Promise<{ bytes: number }> {
    return { bytes: callbackBytes(this.rows.get(runId)) };
  }

  /** Deletes the run's row; a run without one is zero, never an error. */
  async deleteAllForRun(runId: string): Promise<ArtifactDeletionReport> {
    const bytes = callbackBytes(this.rows.get(runId));
    this.rows.delete(runId);
    return { bytes_deleted: bytes };
  }
}

/** A row as text and back: what the SQLite store keeps of it, and never an object a caller holds. */
function copyOfRow(row: MemoryRow): MemoryRow {
  return JSON.parse(JSON.stringify(row)) as MemoryRow;
}

/** Newest first; for equal `at`, `run_id` then `seq`, both ascending (`MemoryStore.rowsForKey`). */
function byNewestThenRun(a: MemoryRow, b: MemoryRow): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  if (a.run_id !== b.run_id) return a.run_id < b.run_id ? -1 : 1;
  return a.seq - b.seq;
}

/** Where a reservation is kept: its workflow, memory and key hash. */
function reservationKeyOf(at: Pick<MemoryRow, 'workflow_id' | 'memory' | 'key_hash'>): string {
  return JSON.stringify([at.workflow_id, at.memory, at.key_hash]);
}

/** An earlier run, as far as its memory goes: its id, its workflow, and its evidence. */
export interface EarlierRun {
  readonly id: string;
  readonly workflow_id: string;
  readonly workflow_version: number;
  readonly evidence: readonly unknown[];
  readonly moves?: RunRecord['moves'];
}

/**
 * Gap 3: the in-memory memory store (an `InMemoryStore`'s `memory` member). The rows are core's
 * `memoryRowsOf`'s, written by `add` in the same synchronous stretch as the evidence, once per run and
 * `seq`. It has no forget markers or horizons, and nothing removes a row. `runOf` finds the
 * run that holds a reservation. Exported from this module
 * only, not from the package.
 */
export class InMemoryMemoryStore implements MemoryStore {
  private readonly rows = new Map<string, MemoryRow>();
  /** The reservations, one per workflow, memory and key hash. */
  private readonly reservations = new Map<string, MemoryReservation>();

  constructor(private readonly runOf: (runId: string) => RunRecord | undefined) {}

  /** Writes the rows of the entries `run` holds past those of `before`, the run as it was stored. */
  add(run: EarlierRun, before: Pick<EarlierRun, 'evidence'>): void {
    const { rows } = memoryRowsOf({
      workflowId: run.workflow_id,
      workflowVersion: run.workflow_version,
      runId: run.id,
      evidence: Array.isArray(run.evidence) ? run.evidence : [],
      moves: run.moves,
      fromSeq: Array.isArray(before.evidence) ? before.evidence.length : 0,
      forgotten: [],
      horizons: [],
    });
    for (const row of rows) {
      const at = JSON.stringify([row.run_id, row.seq]);
      if (!this.rows.has(at)) this.rows.set(at, copyOfRow(row));
      // The holder's saved row ends its reservation: from then on the row counts.
      const key = reservationKeyOf(row);
      if (this.reservations.get(key)?.run_id === row.run_id) this.reservations.delete(key);
    }
  }

  /** A move that renamed steps: the reservations of run `runId` name them by their new names. */
  rename(runId: string, nameNow: (step: string) => string): void {
    for (const [key, held] of this.reservations) {
      if (held.run_id !== runId) continue;
      const { started_step } = held;
      this.reservations.set(key, {
        ...held,
        saving_steps: held.saving_steps.map(nameNow),
        ...(started_step !== undefined ? { started_step: nameNow(started_step) } : {}),
      });
    }
  }

  async rowsOfRun(runId: string): Promise<MemoryRow[]> {
    return [...this.rows.values()]
      .filter((row) => row.run_id === runId)
      .sort((a, b) => a.seq - b.seq)
      .map(copyOfRow);
  }

  async rowsForKey(request: MemoryKeyRequest): Promise<MemoryRow[]> {
    refuseUnsharedMemory(request);
    return this.rowsUnder(request);
  }

  /** Everything between the first read and the write is one synchronous stretch: the transaction. */
  async reserve(request: MemoryReserveRequest): Promise<MemoryReserveAnswer> {
    refuseUnsharedMemory(request);
    const [made] = this.rowsUnder({ ...request, exclude_run_id: request.run_id, limit: 1 });
    const held = this.reservations.get(reservationKeyOf(request));
    const holder = held !== undefined ? this.runOf(held.run_id) : undefined;
    const { answer, write } = reservationDecision(request, {
      ...(made !== undefined ? { made } : {}),
      ...(held !== undefined ? { held } : {}),
      ...(holder !== undefined ? { holder } : {}),
    });
    if (write !== undefined) {
      const now = request.now.toISOString();
      for (const [key, { until }] of this.reservations) {
        if (until <= now) this.reservations.delete(key);
      }
      this.reservations.set(reservationKeyOf(request), structuredClone(write));
    }
    return answer;
  }

  private rowsUnder(request: MemoryKeyRequest): MemoryRow[] {
    const since = request.since.toISOString();
    const now = request.now.toISOString();
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.workflow_id === request.workflow_id &&
          row.memory === request.memory &&
          row.key_hash === request.key_hash &&
          row.at >= since &&
          row.expires_at > now &&
          row.run_id !== request.exclude_run_id,
      )
      .sort(byNewestThenRun)
      .slice(0, request.limit)
      .map(copyOfRow);
  }
}

/** In-memory implementation of RunStore. Uses a Map keyed by run ID. No I/O, no locking. */
export class InMemoryStore implements RunStore {
  private readonly runs = new Map<string, RunRecord>();
  /** Idempotency-key pointer equivalent: `${workflowId}\0${key}` → runId. Parity with JsonFileStore. */
  private readonly keyIndex = new Map<string, string>();

  /** Parity with JsonFileStore: round-trips the per-claim `claims` liveness clock (issue #101). */
  readonly persistsClaims = true;

  /** This store never deletes a run, so it keeps no tombstones (#616 PR-2c c4-i). */
  readonly purgesRuns = false;

  /** Parity with JsonFileStore (issue #188): every `create`/`update` stores the whole `RunRecord`
   *  object as-is (no field-by-field mapping), so nothing is ever dropped — declares the full set. */
  readonly persistedRunRecordFields: ReadonlySet<LoadBearingRunRecordField> = new Set([
    'capability_blocks',
    'workflow_context_snapshots',
    'extension_identity',
    'validation_rejections',
    'defaulted_steps',
    // issue #279 (increment 1, PR-A): declared alongside settleStep — declaration-coherence.
    'settled',
    'finalizer_ledger',
    'sealed_by', // issue #367 — declaration-coherence with settleStep
    'definition', // the record is stored as given, each entry's `definition_hash` too
    'project_code',
    'workflow_context_added',
    'pending_gate', // gap 2, unit (iv-a2-ii): the gate is stored as given, every key kept
  ]);

  /**
   * The clock this store reads the time from (issue #715; rule 10: an in-memory store may use any
   * clock). What it governs (#715 (b), D-16): every call that returns spends ONE reading and returns
   * it — `create`, `update`, `claimStep` and `settleStep` at the write, `get` BEFORE it reads, and
   * `scan` once per page. `stampSeal`, `resolveKey`, `tombstonesSince`, the `seed` fixture
   * and this store's own internal reads spend none. What it does not govern: instants minted outside
   * a store, and durations.
   */
  readonly clock: Clock;

  /**
   * #729 CW-1b: the lease port this store was given (`options.leases`), or unset: a store built
   * without one keeps no claim leases, as before, and has no own `leases` property (`declare` emits
   * no class field; the constructor defines it only when given a port). With one (the lease double,
   * for example), a run a call returns carries `lease_facts` for each in-progress claim that names a
   * lease, asked of the port after the call's write.
   */
  declare readonly leases?: LeasePort | null;

  /**
   * #597 D1a: the outbound ledger this store keeps (an `InMemoryOutboundLedger` on this store's clock,
   * reading this store's runs' open questions), or `null` when it was built with `outbound: null`.
   */
  readonly outbound: OutboundLedger | null;

  /** What the tries of an agent step had already done, or `null` when built with `unsavedTries: null`. */
  readonly unsavedTries: UnsavedTryStore | null;

  /** R1.3 callback A1a: the callback store this store keeps, or `null` when built with `callbacks: null`. */
  readonly callbacks: InMemoryCallbackStore | null;

  /** Gap 3: the memory this store keeps, or `null` when built with `memory: null`. */
  readonly memory: MemoryStore | null;
  /** The same memory as its writes reach it, so `memory` stays the port a subclass may replace. */
  private readonly remembering: InMemoryMemoryStore | null;

  /**
   * @param options.clock The store's clock (#715 (a), D-3); defaults to core's shared
   *   `systemClock`. This is a defaulted AUTHORITY — it reads nothing at construction — not a
   *   parameter default that reads a clock at the call (`now = new Date()`), which is what #715's
   *   clock-reading lint forbids.
   * @param options.leases #729 CW-1b: a lease port (`createLeaseDouble()`, for example); unset or
   *   `null`, the store keeps no claim leases.
   * @param options.outbound #597 D1a: `null` builds the store without an outbound ledger; unset, it
   *   keeps one.
   * @param options.callbacks R1.3 callback A1a: `null` builds the store without a callback store; unset, it
   *   keeps one.
   * @param options.memory Gap 3: `null` builds the store without memory; unset, it keeps one.
   * @param options.unsavedTries `null` builds the store without unsaved tries; unset, it keeps them.
   */
  constructor(options?: {
    clock?: Clock;
    leases?: LeasePort | null;
    outbound?: null;
    callbacks?: null;
    memory?: null;
    unsavedTries?: null;
  }) {
    this.clock = options?.clock ?? systemClock;
    this.remembering =
      options?.memory === null ? null : new InMemoryMemoryStore((id) => this.runs.get(id));
    this.memory = this.remembering;
    if (options?.leases !== undefined) this.leases = options.leases;
    this.outbound =
      options?.outbound === null
        ? null
        : new InMemoryOutboundLedger(this.clock, (runId) => {
            // #597 D1a correction 1: core's one reading of an open question, none on a sealed run.
            const run = this.runs.get(runId);
            return run !== undefined && openQuestionOf(run) !== undefined
              ? run.pending_gate
              : undefined;
          });
    this.unsavedTries =
      options?.unsavedTries === null
        ? null
        : new InMemoryUnsavedTryStore(this.clock, (runId) => this.runs.has(runId));
    this.callbacks =
      options?.callbacks === null
        ? null
        : new InMemoryCallbackStore(this.clock, (runId) => {
            const run = this.runs.get(runId);
            return run === undefined
              ? undefined
              : { finished: run.terminal_state === true, updatedAt: run.updated_at };
          });
  }

  /**
   * #729 CW-1b: `snapshot` with the facts about its in-progress claims' leases (core's
   * `leaseFactsOf`), asked of the port after the call's write: no `await` comes before a write. A
   * run with no leased claim is returned as it is, unprobed. Called only when the store has a port,
   * so a store without one returns exactly what it returned before, with no extra `await`. These
   * helpers are TypeScript-private, not `#` members: tests call this store's methods through a
   * `Proxy` or on `Object.create(store)`, where reading a `#` member throws.
   */
  private async withLeaseFacts<S extends Snapshot>(snapshot: S): Promise<S> {
    const facts = await leaseFactsOf(this.leases, snapshot.record);
    if (facts === NO_LEASE_FACTS) return snapshot;
    return { ...snapshot, ...writtenSnapshot(snapshot.record, snapshot.at, facts) };
  }

  /** #729 CW-1b: a settlement's result with its run's lease facts, as {@link withLeaseFacts} does. */
  private async settlementWithLeaseFacts(result: StoreSettlement): Promise<StoreSettlement> {
    const facts = await leaseFactsOf(this.leases, result.run);
    return facts === NO_LEASE_FACTS ? result : { ...result, lease_facts: facts };
  }

  /** #729 CW-1b: a record page with each run's lease facts, as {@link withLeaseFacts} does. */
  private async pageWithLeaseFacts(
    page: ScanPage<'record' | 'row'>,
  ): Promise<ScanPage<'record' | 'row'>> {
    let changed = false;
    const items = await Promise.all(
      page.items.map(async (item) => {
        if (item.kind !== 'run') return item;
        const run = item.run as Snapshot;
        const withFacts = await this.withLeaseFacts(run);
        if (withFacts === run) return item;
        changed = true;
        return { ...item, run: withFacts };
      }),
    );
    return changed ? { ...page, items } : page;
  }

  /** Whether the store has a lease port, so its results carry lease facts. */
  private get keepsLeases(): boolean {
    return this.leases !== undefined && this.leases !== null;
  }

  async create(options: CreateRunOptions): Promise<CreateResult> {
    // R1.3 callback A1a: a malformed `callback` throws before any reading; a store without a callback store
    // refuses one; an idempotent match ignores it (below).
    const callback = options.callback;
    if (callback !== undefined) {
      checkCallbackRequest({ kind: 'register', callback });
      if (this.callbacks === null) {
        throw new WorkflowError('This store keeps no callback store: `callback` cannot be given.', {
          code: 'VALIDATION_OPTION_INVALID',
          category: 'VALIDATION',
          agentAction: 'report_to_user',
          retryable: false,
        });
      }
    }
    // A definition of another workflow throws here too. This store keeps no workflow texts.
    const from = createdFrom(options);
    // Idempotency: a key match applies the re-encounter policy, like JsonFileStore.
    // issue #558 PR-C: the id of the run this create SUPERSEDES, when it supersedes one — the
    // in-memory twin of JsonFileStore's `supersede()` parameter. Stays undefined when the mapped
    // run VANISHED (nothing was superseded) and on every fresh-key create.
    let supersededId: string | undefined;
    // issue #715 (a) (M1–M4): the create's ONE reading. Unkeyed (M1): taken here, with no holder.
    // Keyed: taken first thing in the keyed path; a create that returns the existing run (M2) has
    // spent it; a superseding create (M3) is floored by the run it supersedes; a vanished mapped
    // run or an unmapped key (M4) is floored by the key's newest run, if any.
    let at: Date;
    if (options.idempotencyKey !== undefined) {
      const r = takeReading(this.clock);
      const gk = `${options.workflowId}\0${options.idempotencyKey}`;
      const existingId = this.keyIndex.get(gk);
      if (existingId !== undefined) {
        const existing = this.runs.get(existingId);
        if (existing !== undefined) {
          // `reuse` → return the existing run; `supersede` → fall through to a fresh create
          // (which overwrites the keyIndex entry below). `fail`/`reject` throw. Derives (issue
          // #279, increment 2, PR-C — D-3 leg v), matching JsonFileStore's own call-site derive —
          // decideIdempotencyPolicy's own exported `Pick<>` signature stays untouched.
          if (
            decideIdempotencyPolicy(
              { ...existing, run_phase: deriveRunPhase(existing) },
              options,
            ) === 'reuse'
          ) {
            // #715 (b): the reading it spent, floored by the existing run's own stamp (pure).
            const reused = {
              ...writtenSnapshot(existing, floorAtRecord(r, existing)),
              created: false,
            };
            return this.keepsLeases ? this.withLeaseFacts(reused) : reused;
          }
          // Not `reuse` → this fresh create supersedes `existing`; stamp the link.
          supersededId = existing.id;
        }
        // mapped run vanished (or superseded) → fall through to a fresh create.
      }
      if (supersededId !== undefined) {
        at = floorAtHolder(r, this.runs.get(supersededId)!.created_at);
      } else {
        at = floorAtHolder(
          r,
          this.newestCreatedAtForKey(options.workflowId, options.idempotencyKey),
        );
      }
    } else {
      at = takeReading(this.clock);
    }

    if (options.refuseNew !== undefined) throw options.refuseNew;
    const now = at.toISOString();
    const record: RunRecord = {
      id: crypto.randomUUID(),
      workflow_id: options.workflowId,
      workflow_version: options.workflowVersion,
      ...(options.parentRunId !== undefined ? { parent_run_id: options.parentRunId } : {}),
      ...(options.idempotencyKey !== undefined ? { idempotency_key: options.idempotencyKey } : {}),
      ...(supersededId !== undefined ? { rerun_of: supersededId } : {}),
      ...runDefinitionOf(from),
      ...(options.projectCode !== undefined ? { project_code: options.projectCode } : {}),
      ...(options.workflowContext !== undefined
        ? { workflow_context_snapshots: options.workflowContext }
        : {}),
      // #729 PR-3 correction 5 (J-5): the creator's start entry, written with the record.
      ...(options.extensionIdentity !== undefined && options.extensionIdentity.length > 0
        ? { extension_identity: options.extensionIdentity }
        : {}),
      completed_steps: [],
      in_progress_steps: [],
      failed_steps: [],
      skipped_steps: [],
      run_phase: 'running',
      version: 0,
      params: options.params,
      evidence: [],
      created_at: now,
      updated_at: now,
      terminal_state: false,
    };
    // R1.3 callback A1a: the row in the same step as the run, both or neither; a held webhook id writes neither.
    if (callback !== undefined && this.callbacks!.holds(callback.webhook_id)) {
      throw new WorkflowError(
        'This `callback.webhook_id` is already registered; no run was created.',
        {
          code: 'VALIDATION_OPTION_INVALID',
          category: 'VALIDATION',
          agentAction: 'report_to_user',
          retryable: false,
        },
      );
    }
    this.runs.set(record.id, record);
    if (callback !== undefined)
      this.callbacks!.register(callbackRowOf(record.id, record.workflow_id, callback, at));
    if (options.idempotencyKey !== undefined) {
      this.keyIndex.set(`${options.workflowId}\0${options.idempotencyKey}`, record.id);
    }
    const created = { ...writtenSnapshot(record, at), created: true };
    return this.keepsLeases ? this.withLeaseFacts(created) : created;
  }

  /**
   * #715 (b) (D-15, D-16): ONE raw reading BEFORE the record is read (D6-16), then the record floored
   * by its own `updated_at`. A run that does not exist has spent its reading, and throws.
   */
  async get(runId: string): Promise<Snapshot> {
    const r = takeRawReading(this.clock);
    const record = this.runs.get(runId);
    if (record === undefined) {
      throw new WorkflowError(`Run '${runId}' not found`, {
        code: 'STATE_RUN_NOT_FOUND',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }
    const read = writtenSnapshot(record, floorAtRecord(r, record));
    return this.keepsLeases ? this.withLeaseFacts(read) : read;
  }

  async update(record: RunRecord): Promise<Snapshot> {
    const existing = this.runs.get(record.id);
    if (existing === undefined) {
      throw new WorkflowError(`Run '${record.id}' not found`, {
        code: 'STATE_RUN_NOT_FOUND',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }
    // issue #715 (a) (M5): the update's ONE reading, after the run is found and BEFORE the version
    // check and the seal guard (a refused update has spent it); floored by the stored record.
    const at = takeReading(this.clock, existing);
    if (existing.version !== record.version) {
      throw new WorkflowError('Version conflict — run was modified by another process', {
        code: 'STATE_SNAPSHOT_MISMATCH',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: true,
        details: { runId: record.id, expected: record.version, actual: existing.version },
      });
    }
    // issue #367: the seal-integrity boundary — identical to JsonFileStore's update tail (the
    // measured update/settle asymmetry closed; the listen/run-attach suites drive THIS store).
    assertSealIntegrity(existing, record);
    // Gap 1, unit A0: an update that drops a stored evidence entry's `model_text` is refused, as the
    // SQLite store refuses a changed entry: a listing's record leaves the texts out, and is never
    // written back over them. Unit A2a: so is one that removes or changes a drive failure's text.
    assertKeepsModelText(existing, record);
    const updated: RunRecord = {
      ...record,
      run_phase: deriveRunPhase(record),
      version: record.version + 1,
      updated_at: at.toISOString(),
    };
    this.runs.set(updated.id, updated);
    this.remembering?.add(updated, existing);
    const written = writtenSnapshot(updated, at);
    return this.keepsLeases ? this.withLeaseFacts(written) : written;
  }

  /** issue #715 (a) (M4): the newest PARSEABLE `created_at` among this store's runs under the key. */
  private newestCreatedAtForKey(workflowId: string, key: string): string | undefined {
    let newest: { ms: number; stamp: string } | undefined;
    for (const run of this.runs.values()) {
      if (run.workflow_id !== workflowId || run.idempotency_key !== key) continue;
      const ms = parseStamp(run.created_at);
      if (ms === undefined) continue;
      if (newest === undefined || ms > newest.ms) newest = { ms, stamp: run.created_at };
    }
    return newest?.stamp;
  }

  async claimStep(
    runId: string,
    stepName: string,
    definition: WorkflowDefinition,
    claimant?: Attributed,
    hold?: LeaseHold,
  ): Promise<Snapshot> {
    // #729 CW-2a: with leases, a hold is used by its first call, whether that call writes or is
    // refused; a later call with it throws here, before anything is read or written. Without leases
    // the store ignores it, as `JsonFileStore` does (Realm never passes one to such a store).
    const lease = this.keepsLeases && hold !== undefined ? hold : undefined;
    if (lease !== undefined) spendHold(lease, runId, stepName);
    // issue #188: read the record SYNCHRONOUSLY (a direct Map.get, not `await this.get(...)`) so
    // the read → eligibility-check → write below is one indivisible synchronous stretch. This is
    // what makes claimStep single-owner for concurrent same-process calls (the cross-cutting
    // obligation on RunStore.claimStep; the TCK's concurrent-claimStep case exercises exactly
    // this against this store). `await this.get(runId)` would NOT be safe here even though the
    // lookup itself has no I/O: unwrapping an already-resolved promise still costs one microtask
    // tick, during which a second `Promise.all`'d claimStep call's own (equally synchronous) read
    // can run BEFORE either call has written — verified empirically: two concurrent claimStep
    // calls for the same (runId, step) both resolved successfully before this fix.
    // issue #207: `isStepSettledOrInFlight` (below) is pure/synchronous by design — it performs no
    // I/O and awaits nothing, so calling it here does not reintroduce the microtask-yield point
    // this fix removes; the no-await constraint above still holds.
    const run = this.runs.get(runId);
    if (run === undefined) {
      throw new WorkflowError(`Run '${runId}' not found`, {
        code: 'STATE_RUN_NOT_FOUND',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }
    // issue #715 (a) (M6): the claim's ONE reading, after the run is found and BEFORE both guards;
    // `takeReading` is synchronous, so the single-owner stretch above stays unbroken.
    const at = takeReading(this.clock, run);
    if (isStepSettledOrInFlight(run, stepName)) {
      throw new WorkflowError(`Step '${stepName}' is already claimed or done`, {
        code: 'STATE_STEP_ALREADY_CLAIMED',
        category: 'STATE',
        agentAction: 'resolve_precondition',
        retryable: false,
      });
    }
    // The run's version: another one is refused, and a run not held is held by this write. This store
    // keeps no texts, so every `definition` on a run holds it.
    const held = holdWorkflowVersion(run, definition, { at });
    const eligible = findEligibleSteps(definition, run);
    if (!eligible.includes(stepName)) {
      throw new WorkflowError(`Step '${stepName}' is not eligible`, {
        code: 'STATE_STEP_NOT_ELIGIBLE',
        category: 'STATE',
        agentAction: 'resolve_precondition',
        retryable: false,
      });
    }
    // Per-claim liveness clock (issue #101) — mirrors JsonFileStore.claimStep: stamp claims[S]
    // atomically with the in_progress add (OVERWRITE, so a missed settle-site delete self-heals).
    // Q1 (#592) f2: the deadline and, when there is none, why (written as `deadline_absent`).
    const { deadline, absent } = claimDeadlineOf(definition, stepName, at);
    // issue #279 (increment 1, PR-A): mint an acquirer-minted fencing token alongside the
    // deadline, in the SAME synchronous stretch — dormant until PR-B's settleStep migration.
    const token = crypto.randomUUID();
    // issue #279 (increment 2, PR-C — D-3 leg vii): derive instead of hardcoding 'running' —
    // parity with JsonFileStore.claimStep, which derives off the PRE-claim `run` (claiming a step
    // touches none of deriveRunPhase's own inputs, so `deriveRunPhase(run)` and
    // `deriveRunPhase(updated)` are always identical; derived off `run` for consistency with that
    // precedent, not because it matters here).
    const updated: RunRecord = {
      ...run,
      ...(held !== undefined ? { definition: held.definition } : {}),
      in_progress_steps: [...run.in_progress_steps, stepName],
      claims: {
        ...run.claims,
        // issue #625 (holder slice): `since` on every claim (the store's own act); `holder` when
        // the caller passed one.
        [stepName]: {
          deadline,
          ...(absent !== undefined ? { deadline_absent: absent } : {}),
          token,
          since: at.toISOString(),
          ...(claimant !== undefined ? { holder: claimant } : {}),
          // #729 CW-2a: the lease the caller holds, in the claim's one write.
          ...(lease !== undefined ? { lease: { id: lease.id } } : {}),
        },
      },
      run_phase: deriveRunPhase(run),
      version: run.version + 1,
      updated_at: at.toISOString(),
    };
    this.runs.set(updated.id, updated);
    const claimed = writtenSnapshot(updated, at);
    return this.keepsLeases ? this.withLeaseFacts(claimed) : claimed;
  }

  /**
   * Atomically applies one `SettlementDelta` to this run's fresh state (issue #279) — see
   * `RunStore.settleStep`'s own JSDoc for the full contract. #715 (b) (D-19): ONE reading
   * `takeReading(clock, fresh, delta)` handed to the transform, which mints every instant from it
   * (`updated_at` included); returned as `at`, applied or refused. A `seal_run` refused `moved` is
   * THROWN as `STATE_SNAPSHOT_MISMATCH` (D6-65). A `seal_run` takes no definition (Amendment 1).
   *
   * NO `await` between the read (`this.runs.get`) and the write (`this.runs.set`) — mirrors
   * `claimStep`'s own documented no-await stretch above (issue #188's single-owner discipline):
   * `applySettlement` is itself pure/synchronous, so calling it here does not introduce a
   * microtask-yield point between the fresh read and the committing write. A behavioral overlap
   * test (this package's own conformance suite) pins this directly: two disjoint concurrent
   * settles via `Promise.all` both land, proving no interleaving window exists.
   */
  async settleStep(
    runId: string,
    delta: SettlementDelta,
    definition?: WorkflowDefinition,
  ): Promise<StoreSettlement> {
    const fresh = this.runs.get(runId);
    if (fresh === undefined) {
      throw new WorkflowError(`Run '${runId}' not found`, {
        code: 'STATE_RUN_NOT_FOUND',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }
    // issue #625: a store's own `settleStep` settles, in this SAME write, every guard the delta
    // makes eligible (the published law GUARD_CASCADE_ONE_WRITE).
    const at = takeReading(this.clock, fresh, delta);
    // As in `claimStep`: the run's version, before anything is judged by the definition.
    const held = holdWorkflowVersion(fresh, definition, { at, change: delta.kind });
    const outcome = applySettlement(fresh, delta, definition, {
      at,
      cascadeGuards: true,
      // issue #625 (holder slice): the transform mints the proof verdict's `store_keeps_no_claims`
      // cause itself, from this one input.
      storeKeepsClaims: this.persistsClaims === true,
    });
    if (!outcome.applied) {
      if (outcome.reason === 'moved') {
        throw new WorkflowError('Version conflict — run was modified by another process', {
          code: 'STATE_SNAPSHOT_MISMATCH',
          category: 'STATE',
          agentAction: 'report_to_user',
          retryable: true,
          details: { runId, expected: outcome.expected, actual: outcome.stored },
        });
      }
      // refusal/noop — fresh state, NO write (version unchanged)
      const refused: StoreSettlement = { ...outcome, at };
      return this.keepsLeases ? this.settlementWithLeaseFacts(refused) : refused;
    }
    // issue #367: the boundary on the settle tail too (both stores, both tails).
    // `assertSealIntegrity` is pure and synchronous — the documented no-await stretch above holds.
    assertSealIntegrity(fresh, outcome.run);
    const updated: RunRecord = {
      ...outcome.run,
      ...(held !== undefined ? { definition: held.definition } : {}),
      run_phase: deriveRunPhase(outcome.run),
      version: fresh.version + 1,
    };
    this.runs.set(updated.id, updated);
    this.remembering?.add(updated, fresh);
    if (delta.kind === 'move_run' && delta.renamed !== undefined) {
      const { renamed } = delta;
      const nameNow = (step: string): string =>
        Object.hasOwn(renamed, step) ? renamed[step]! : step;
      this.remembering?.rename(runId, nameNow);
      if (this.unsavedTries instanceof InMemoryUnsavedTryStore)
        this.unsavedTries.rename(runId, nameNow);
    }
    const applied: StoreSettlement = { ...outcome, run: updated, at };
    return this.keepsLeases ? this.settlementWithLeaseFacts(applied) : applied;
  }

  /**
   * Issue #367 (part 3): the stamp verb — see `RunStore.stampSeal` for the contract. Same shape as
   * JsonFileStore's, including the one thing that makes this verb exist: `updated_at` is carried
   * through byte-for-byte, because stamping is not activity.
   */
  async stampSeal(
    runId: string,
    sealedBy: SealedBy,
    expectedVersion: number,
  ): Promise<StampSealResult> {
    const fresh = this.runs.get(runId);
    if (fresh === undefined) {
      throw new WorkflowError(`Run '${runId}' not found`, {
        code: 'STATE_RUN_NOT_FOUND',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }
    if (fresh.version !== expectedVersion) {
      throw new WorkflowError('Version conflict — run was modified by another process', {
        code: 'STATE_SNAPSHOT_MISMATCH',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: true,
        details: { runId, expected: expectedVersion, actual: fresh.version },
      });
    }
    if (fresh.sealed_by !== undefined) {
      return { stamped: false, reason: 'already_stamped', run: fresh };
    }
    if (fresh.terminal_state !== true) {
      return { stamped: false, reason: 'not_terminal', run: fresh };
    }
    const stamped: RunRecord = { ...fresh, sealed_by: sealedBy };
    assertSealIntegrity(fresh, stamped);
    const written: RunRecord = {
      ...stamped,
      run_phase: deriveRunPhase(stamped),
      version: fresh.version + 1,
      updated_at: fresh.updated_at, // DELIBERATELY unchanged.
    };
    this.runs.set(runId, written);
    return { stamped: true, run: written };
  }

  /**
   * A test fixture (issue #616 PR-2c, c1a): plants `record` AS GIVEN — a structural copy stored under
   * its id, REPLACING whatever this store held for that id. It is the channel a raw run-file write
   * was on the JSON store, for a shape past the store boundary (a stale `run_phase` label, a seal the
   * boundary would refuse). Nothing is checked or derived: no version check, no lock, no seal guard;
   * `version`, `run_phase` and `updated_at` are kept as given; no reading is spent. When the record
   * carries `idempotency_key`, the key's pointer is repointed to it, so a keyed `create` finds it; a
   * key the replaced run held and the seed does not stays pointing at the id, as a raw file write
   * left the JSON store's `keys/`. Never an import: `save()` (design §5) stays off this store until a
   * test needs it.
   */
  seed(record: RunRecord): void {
    const planted = structuredClone(record);
    this.runs.set(planted.id, planted);
    if (planted.idempotency_key !== undefined) {
      this.keyIndex.set(`${planted.workflow_id}\0${planted.idempotency_key}`, planted.id);
    }
  }

  /**
   * A test fixture (gap 3, unit 3c): puts in memory what an earlier run saved, its rows derived from
   * `earlier`'s evidence as a real write derives them. The run itself is not stored, as after a purge.
   * A store built with `memory: null` keeps none.
   */
  seedMemory(earlier: EarlierRun): void {
    this.remembering?.add(earlier, { evidence: [] });
  }

  /**
   * Pages this store's runs (#616 PR-2c c4-i), as the SQLite store's `scan` does: an async iterator,
   * one raw reading per page (`read_at`), each run as `get()` returns it at that reading (`'record'`,
   * the default) or as its facts row (`'row'`). `filter` narrows it: `workflow`, `terminal`, `key`
   * (with `workflow`), `created_since`/`updated_since` (text, inclusive) and `phase` (derived from the
   * record); `include_purged` adds nothing, as this store keeps no tombstones. Ids come in UTF-8 byte
   * order, SQLite's BINARY order. A page that is full carries `next_after`, its last id, and the next
   * page starts after it; the iterator ends after a page that is not full. `derived_at_read` counts
   * the page's records whose stored phase is not the one derived from them. A page size that is not a
   * whole number from 1 to `SCAN_MAX_PAGE_SIZE`, or a `key` with no `workflow`, is refused before any
   * read: the first `next()` rejects with a plain error.
   */
  scan(
    filter: ScanFilter,
    options: ScanOptions & { projection: 'row' },
  ): AsyncGenerator<ScanPage<'row'>, void, undefined>;
  scan(
    filter: ScanFilter,
    options: ScanOptions & { projection?: 'record' },
  ): AsyncGenerator<ScanPage<'record'>, void, undefined>;
  scan(
    filter: ScanFilter,
    options: ScanOptions,
  ): AsyncGenerator<ScanPage<'record'> | ScanPage<'row'>, void, undefined>;
  async *scan(
    filter: ScanFilter,
    options: ScanOptions,
  ): AsyncGenerator<ScanPage<'record' | 'row'>, void, undefined> {
    const { pageSize } = options;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > SCAN_MAX_PAGE_SIZE) {
      throw new Error(
        `A scan's page size must be a whole number from 1 to ${SCAN_MAX_PAGE_SIZE}; it was ${String(pageSize)}.`,
      );
    }
    if (filter.key !== undefined && filter.workflow === undefined) {
      throw new Error(
        "A scan's key filter needs a workflow: an idempotency key belongs to one workflow, so give `workflow` with `key`.",
      );
    }
    // The caller's filter is copied, so a change to it mid-scan does not change the pages.
    const scanned: ScanFilter = { ...filter };
    const rows = options.projection === 'row';
    let after = Buffer.from(options.after ?? '', 'utf8');
    for (;;) {
      const r = takeRawReading(this.clock);
      const cut = [...this.runs.values()]
        .filter((record) => matchesScan(record, scanned))
        .map((record) => ({ record, id: Buffer.from(record.id, 'utf8') }))
        .filter(({ id }) => Buffer.compare(id, after) > 0)
        .sort((a, b) => Buffer.compare(a.id, b.id))
        .slice(0, pageSize)
        .map(({ record }) => record);
      const page: ScanPage<'record' | 'row'> = {
        items: cut.map((record) => ({
          kind: 'run',
          run: rows ? rowOf(record) : writtenSnapshot(record, floorAtRecord(r, record)),
        })),
        read_at: r,
        consistent_snapshot: true,
        derived_at_read: cut.filter((record) => record.run_phase !== deriveRunPhase(record)).length,
      };
      if (cut.length === pageSize) page.next_after = cut[cut.length - 1]!.id;
      // #729 CW-1b: each run's lease facts, asked after the page's cut.
      yield rows || !this.keepsLeases ? page : await this.pageWithLeaseFacts(page);
      if (page.next_after === undefined) return;
      after = Buffer.from(page.next_after, 'utf8');
    }
  }

  /**
   * Gap 1, unit A0: the runs `scan` gives in its `'record'` projection, each without its model
   * calls' texts, built from copies: this store's `scan` hands out its stored records themselves, so
   * each listed record is a copy (`structuredClone`) with the texts left out (`listedSnapshotOf`),
   * and the stored records keep theirs. The pages, filters, readings and lease facts are `scan`'s.
   */
  async *scanListed(
    filter: ScanFilter,
    options: Omit<ScanOptions, 'projection'>,
  ): AsyncGenerator<ListedScanPage, void, undefined> {
    for await (const page of this.scan(filter, { ...options, projection: 'record' })) {
      yield {
        ...page,
        items: page.items.map((item) =>
          item.kind === 'run'
            ? {
                kind: 'run',
                run: listedSnapshotOf({ ...item.run, record: structuredClone(item.run.record) }),
              }
            : item,
        ),
      };
    }
  }

  /**
   * Who holds `workflowId`'s idempotency key `key` (#616 PR-2c c4-i): `held`, with the run's id, when
   * the key's pointer names a run this store holds; otherwise `unseen`. Never `purged`: this store
   * deletes no run. `since` is the epoch: a store that never deletes a run has forgotten nothing.
   * Reads no clock.
   */
  async resolveKey(workflowId: string, key: string): Promise<KeyAnswer> {
    const runId = this.keyIndex.get(`${workflowId}\0${key}`);
    if (runId !== undefined && this.runs.has(runId)) return { state: 'held', run_id: runId };
    return { state: 'unseen', since: NOTHING_FORGOTTEN_SINCE };
  }

  /** The tombstone horizon (#616 PR-2c c4-i): the epoch, a constant; reads no clock. */
  async tombstonesSince(): Promise<string> {
    return NOTHING_FORGOTTEN_SINCE;
  }
}

brandClass(InMemoryStore, Symbol.for('@sensigo/realm-testing/InMemoryStore'), REALM_TESTING_BRAND);

/**
 * Gap 1, unit A0: refuses an update that drops the `model_text` a stored evidence entry holds (the
 * entry gone, or the key gone from it), with the SQLite store's code for a changed entry. Unit A2a:
 * and one that would remove or change the `model_text` a stored drive failure keeps, by core's
 * `driveFailureTextLoss` (the rule SQLite's `update` applies too), naming the failure by its number
 * counted from 1 (`total − length + index + 1`).
 */
function assertKeepsModelText(existing: RunRecord, record: RunRecord): void {
  const stored = Array.isArray(existing.evidence) ? existing.evidence : [];
  const next = Array.isArray(record.evidence) ? record.evidence : [];
  const dropped = stored.findIndex(
    (entry, i) =>
      Object.prototype.hasOwnProperty.call(entry, 'model_text') &&
      (next[i] === undefined || !Object.prototype.hasOwnProperty.call(next[i], 'model_text')),
  );
  if (dropped !== -1) {
    throw new WorkflowError(
      `The store refused a write that would remove the model calls' text from evidence entry ` +
        `${dropped} of run ${record.id}: a listing of runs leaves the texts out, and its record is ` +
        `never written back.`,
      {
        code: 'STATE_EVIDENCE_REWRITTEN',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { runId: record.id, entry: dropped },
      },
    );
  }
  const loss = driveFailureTextLoss(existing.drive_failures, record.drive_failures);
  if (loss === undefined) return;
  const n = loss.number + 1;
  throw new WorkflowError(
    loss.kind === 'removed'
      ? `The store refused a write that would remove the model calls' text from drive failure ${n} of run ${record.id}: a listing of runs leaves the texts out, and its record is never written back.`
      : `The store refused a write that would change the model calls' text kept on drive failure ${n} of run ${record.id}: a drive failure's text is written once.`,
    {
      code: 'STATE_EVIDENCE_REWRITTEN',
      category: 'STATE',
      agentAction: 'report_to_user',
      retryable: false,
      details: { runId: record.id, driveFailure: n },
    },
  );
}
