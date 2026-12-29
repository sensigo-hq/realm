// drive-failure.ts — recording a failed drive attempt on the run (issue #401).
//
// THE PROBLEM. Any failure while `realm agent` drives a step — a connection error, a timeout, an
// MCP discovery failure, a missing SDK, an engine throw mid-loop, a schema-rejection wedge — used
// to write NOTHING to the store. The console said what happened and the process exited; the run
// read healthy on every operator surface until `never_claimed_idle` noticed 24 hours later.
//
// THE INVARIANT this module serves: a failed drive attempt on an EXISTING run, whose process
// survives to a catch inside `runAgent`, is visible on every operator surface within one minute.
//
// The write itself is what makes that true twice over: it records the failure AND, because
// `update()` bumps `version`/`updated_at`, it resets the idle clock — so the run stops looking
// untouched at exactly the moment it stopped being driven.
import {
  CLAIMABLE_ERROR_CLASSES,
  WorkflowError,
  boundRequestFacts,
  type DriveFailureRecord,
  type DriveFailuresField,
  type Effort,
  type RunRecord,
  type RunStore,
  type UsageRecord,
} from '@sensigo/realm';
import { sanitizeError, extractHttpStatus, mintRequestIds } from './providers/agent-utils.js';

/** At most this many entries are retained, most-recent-last. */
const RING_CAP = 5;
/**
 * Messages are capped so one enormous provider error cannot dominate a run record. Exported so
 * run-agent's own validation mint uses THIS number rather than a second literal that could drift.
 */
export const MESSAGE_CAP = 500;
/** How deep the cause chain is walked looking for a payload. */
const CAUSE_DEPTH = 8;
/** How many times the fence re-reads and re-applies before giving up loudly. */
const WRITE_ATTEMPTS = 3;

/**
 * What a provider attaches to an error it throws, when it knows more than the error itself says.
 * A plain property on the SAME object, which is what survives every wrap point in the providers.
 */
export interface DriveCallPayload {
  error_class?: DriveFailureRecord['error_class'];
  attempts_sdk?: number;
  elapsed_ms?: number;
  last_observed_status?: number;
  retry_after_observed_ms?: number;
  declared_per_attempt_ms?: number;
  derived_ceiling_ms?: number;
  /** Issue #600 PR 1a (D9) — what the provider billed before the drive ultimately threw. */
  usage?: UsageRecord[];
}

/**
 * Walks the cause chain looking for an attached payload, PAYLOAD-FIRST and depth-bounded.
 *
 * The walk is the point: a provider's retry ladder wraps the original error in another one, so the
 * payload that knows what actually happened is a `cause` or two down. Reading only the outermost
 * error would classify every wrapped failure as `other`.
 */
export function findDriveCall(err: unknown): DriveCallPayload | undefined {
  let e: unknown = err;
  for (let depth = 0; e != null && depth < CAUSE_DEPTH; depth++) {
    if (typeof e === 'object' && 'driveCall' in e) {
      return (e as { driveCall: DriveCallPayload }).driveCall;
    }
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

const NUMERIC_PAYLOAD_FIELDS = [
  'attempts_sdk',
  'elapsed_ms',
  'last_observed_status',
  'retry_after_observed_ms',
  'declared_per_attempt_ms',
  'derived_ceiling_ms',
] as const;

/**
 * Picks the known fields out of an attached payload, key-filtered and typeof-checked.
 *
 * The payload is an UNTYPED boundary into a record realm persists, so a raw spread would let any
 * key a provider happened to attach land in the store forever. Filtering is per FIELD, not
 * whole-payload: the numbers are measurements and are kept when they are numbers, while the class
 * is a CLAIM — an out-of-union value is dropped and shape classification decides instead. Q1 (#592)
 * unit c: so is `startup_failure`, which only Realm's startup writers mint
 * (`CLAIMABLE_ERROR_CLASSES`, the list core's `closeModelAttempts` closes against too).
 */
function pickPayload(payload: DriveCallPayload): {
  error_class?: DriveFailureRecord['error_class'];
  [k: string]: unknown;
} {
  const out: Record<string, unknown> = {};
  for (const field of NUMERIC_PAYLOAD_FIELDS) {
    const value = (payload as Record<string, unknown>)[field];
    if (typeof value === 'number' && Number.isFinite(value)) out[field] = value;
  }
  const cls = (payload as Record<string, unknown>)['error_class'];
  if (typeof cls === 'string' && (CLAIMABLE_ERROR_CLASSES as readonly string[]).includes(cls))
    out['error_class'] = cls;
  // issue #600 PR 1a (D9): an ARRAY, not a number — picked separately from the numeric loop above.
  // Length-0 is kept, as exactly what it is: a payload that carried a `usage` key with no requests
  // (realm's own providers never attach one; a third-party provider module can). It does NOT say a
  // call happened — `formatDriveFailureUsage` renders it as "no per-request usage was recorded".
  // `undefined`/non-array is dropped.
  const usage = (payload as Record<string, unknown>)['usage'];
  if (Array.isArray(usage)) out['usage'] = usage;
  return out as { error_class?: DriveFailureRecord['error_class'] };
}

/**
 * Classifies a thrown error, in strict precedence order.
 *
 * 1. an attached payload — the producer knew more than the error's shape says, so it wins;
 * 2. the SDK's own error names — `APIConnectionTimeoutError` is a timeout even if a status is also
 *    somehow present, which is why the name is checked before the status;
 * 3. an HTTP status, which also carries the status VALUE forward as a discriminator;
 * 4. `other`.
 */
export function classifyDriveError(err: unknown): DriveCallPayload & {
  error_class: DriveFailureRecord['error_class'];
} {
  const payload = findDriveCall(err);
  if (payload !== undefined) {
    const picked = pickPayload(payload);
    // A payload whose class did not survive the pick falls through to shape classification —
    // the measurements it carried are still kept.
    return { error_class: picked.error_class ?? shapeClassify(err), ...picked };
  }

  // `constructor.name`, not just `.name`: neither installed SDK sets `.name` on its error
  // classes, so a real connection failure or request timeout reports `name === 'Error'` and was
  // recorded as `other` — the two classes an operator most needs told apart from a hang, silently
  // collapsed. `.name` is kept for wrappers that re-throw with a copied name. Deliberately NOT
  // wrapped in try/catch: `buildEntry`'s own catch is this path's totality, and a hostile value
  // that throws here is meant to reach it.
  const name = (err as { name?: unknown } | null)?.name;
  const ctor = (err as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  if (name === 'APIConnectionTimeoutError' || ctor === 'APIConnectionTimeoutError') {
    return { error_class: 'connection_timeout' };
  }
  if (name === 'APIConnectionError' || ctor === 'APIConnectionError') {
    return { error_class: 'connection_error' };
  }

  const status = extractHttpStatus(err);
  if (status !== undefined) return { error_class: 'api_status', last_observed_status: status };

  return { error_class: 'other' };
}

/**
 * The class an error's SHAPE implies, for a payload whose own claim did not survive the pick.
 *
 * The same constructor check as the arm above, and the easiest of the three to overlook: a
 * payload carrying measurements but no usable class lands here, so leaving it on `.name` would
 * have kept the whole defect alive on that one path. Same totality boundary — `buildEntry`'s
 * catch, not a guard here.
 */
function shapeClassify(err: unknown): DriveFailureRecord['error_class'] {
  const name = (err as { name?: unknown } | null)?.name;
  const ctor = (err as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  if (name === 'APIConnectionTimeoutError' || ctor === 'APIConnectionTimeoutError') {
    return 'connection_timeout';
  }
  if (name === 'APIConnectionError' || ctor === 'APIConnectionError') return 'connection_error';
  if (extractHttpStatus(err) !== undefined) return 'api_status';
  return 'other';
}

/**
 * Builds the record for one failed attempt.
 *
 * TOTAL BY CONSTRUCTION, and this is not defensive habit — it closes a real hole. `buildEntry`
 * runs OUTSIDE the fence's try at every chokepoint, and every step of it touches the thrown value:
 * `classifyDriveError` reads `err.name` (a throwing getter throws here), `findDriveCall` does
 * `'driveCall' in e` (a proxy with a `has` trap throws), and `sanitizeError` calls `String(err)`
 * (a poisoned `toString` throws). A hostile thrown object would therefore make the MINT throw
 * from inside a catch — replacing the operator's actual error with a secondary one, and at
 * chokepoints (1)/(2) escalating it to (3), which would then re-mint against the WRONG error.
 *
 * So: the mint must never out-throw the failure it records. When the value cannot be rendered,
 * the degraded entry below carries all six required fields and says plainly that it could not.
 */
export function buildEntry(
  err: unknown,
  step: string,
  provider: string,
  attemptStartedAt: number,
  // #715 (b) (02 §D.2; census class `event`): when the failure happened, on the run store's clock —
  // the caller reads `store.clock.now()`; the entry is written with it.
  at: Date,
  /** What was asked of the model on the step's requests. */
  effort?: Effort,
): DriveFailureRecord {
  try {
    return buildEntryUnsafe(err, step, provider, attemptStartedAt, at, effort);
  } catch {
    return {
      at: at.toISOString(),
      step,
      provider,
      error_class: 'other',
      message: 'unrenderable thrown value',
      elapsed_ms: Math.max(0, Math.round(performance.now() - attemptStartedAt)),
    };
  }
}

function buildEntryUnsafe(
  err: unknown,
  step: string,
  provider: string,
  attemptStartedAt: number,
  at: Date,
  effort: Effort | undefined,
): DriveFailureRecord {
  const classified = classifyDriveError(err);
  return {
    at: at.toISOString(),
    step,
    provider,
    message: sanitizeError(err).slice(0, MESSAGE_CAP),
    // The spread goes ABOVE the computed span deliberately (issue #401): a payload key that is
    // PRESENT but undefined-valued would otherwise clobber a real measurement with nothing. With
    // this order the `??` below is the live protector of a payload's genuine 0ms span, which also
    // makes an `||` there a caught mutant rather than an equivalent one.
    ...classified,
    // #715 (R): the usage a provider attached to the thrown error enters realm's records here, the
    // one funnel for all three chokepoints, so each of its requests gets its id once (D6-28). The
    // step's earlier requests the caller prepends were minted where they arrived.
    ...(Array.isArray(classified.usage) ? { usage: mintRequestIds(classified.usage, effort) } : {}),
    elapsed_ms:
      classified.elapsed_ms ?? Math.max(0, Math.round(performance.now() - attemptStartedAt)),
  };
}

/** The one loud line printed when a failure could not be recorded — never replaces the original. */
export function lostLine(runId: string, entry: DriveFailureRecord): string {
  return `⚠ drive-failure record LOST for run ${runId} (${entry.error_class} at ${entry.at}, step '${entry.step}'): ${entry.message}`;
}

function workflowErrorCode(err: unknown): string | undefined {
  return err instanceof WorkflowError ? err.code : undefined;
}

/**
 * Issue #600 PR 2 (C4) — stamps `provider` on each request record, overriding anything an adapter
 * or a provider module wrote; `undefined` stamps nothing. Total, like core's `boundRequestFacts`:
 * an entry that is not a plain object (a provider module's `null`) passes through unchanged — a
 * spread would turn it into `{ provider }`. Returns new objects.
 */
export function stampRequestProvider<T>(requests: readonly T[], provider: string | undefined): T[] {
  return requests.map((entry) =>
    provider === undefined || entry === null || typeof entry !== 'object' || Array.isArray(entry)
      ? entry
      : ({ ...entry, provider } as T),
  );
}

/**
 * Q1 (#592) unit c: what {@link recordDriveFailure} did with the entry — `written`; `run_ended` (the
 * run had a terminal state: nothing written); `not_found` (no such run in the store); `not_written`
 * (lost to contention, or the store failed: its `lostLine` was printed).
 */
export type DriveFailureOutcome = 'written' | 'run_ended' | 'not_found' | 'not_written';

/**
 * The run with `entry` appended to its drive-failure ring: the entry stamped with the run's
 * evidence count and open gate, read from `run` (#715 (b), 02 §D.2: `drive_failing` fires while
 * nothing was recorded since — counts, never stamps); `first_failed_at` kept from the first entry,
 * `total` counted outside the ring, the ring the last five. Q1 (#592) unit c: one function, used by
 * {@link recordDriveFailure} and by `realm listen`'s startup mark, so both append the same way.
 */
export function appendDriveFailure(run: RunRecord, entry: DriveFailureRecord): RunRecord {
  const prev: DriveFailuresField | undefined = run.drive_failures;
  const fenced: DriveFailureRecord = {
    ...entry,
    evidence_count: run.evidence.length,
    ...(run.pending_gate !== undefined ? { gate_id: run.pending_gate.gate_id } : {}),
  };
  const field: DriveFailuresField = {
    first_failed_at: prev?.first_failed_at ?? entry.at,
    // Monotonic and OUTSIDE the ring: a run that failed forty times must not read as five.
    total: (prev?.total ?? 0) + 1,
    entries: [...(prev?.entries ?? []), fenced].slice(-RING_CAP),
  };
  return { ...run, drive_failures: field };
}

/**
 * THE FENCE. Appends one entry to the run's drive-failure ring, and never lets its own failure
 * become the operator's problem.
 *
 * Everything here is subordinate to one rule: this must never replace, hide, or crash on top of
 * the operator's actual error. So a terminal run is a silent skip (the seal is already the
 * visibility), a vanished run is a silent skip (disposal is the visibility), contention is
 * retried, and anything else prints ONE line naming exactly what was lost.
 *
 * That line lands BESIDE the original, not always after it: chokepoints (1), (2) and (4) print
 * their error first, so the lost line follows — but chokepoint (3) mints BEFORE its re-throw
 * reaches the CLI's printer, so there the lost line comes first. Either way the operator has both.
 *
 * Q1 (#592) unit c: it returns what it did ({@link DriveFailureOutcome}); `realm agent`'s startup
 * refusal says it in its closing sentence, and the drive's own callers ignore it.
 */
export async function recordDriveFailure(
  store: Pick<RunStore, 'get' | 'update'>,
  runId: string,
  entry: DriveFailureRecord,
): Promise<DriveFailureOutcome> {
  try {
    // issue #600 PR 2 (C4, A3 b): the requests this failure billed carry the provider that served
    // them (none when it is 'unknown'), and their names are bounded before the write. Both are
    // total, so neither can lose the record inside this fence.
    const stored: DriveFailureRecord =
      entry.usage === undefined
        ? entry
        : {
            ...entry,
            usage: boundRequestFacts(
              stampRequestProvider(
                entry.usage,
                entry.provider === 'unknown' ? undefined : entry.provider,
              ),
            ) as UsageRecord[],
          };
    for (let i = 0; i < WRITE_ATTEMPTS; i++) {
      const { record: run } = await store.get(runId);
      // A sealed run already tells its story; adding to it would be noise, and writing to it
      // would reopen a settled record.
      if (run.terminal_state) return 'run_ended';

      try {
        // #715 (b) (02 §D.2): stamped with what the run held, read in this write. The record carries
        // its own CAS version, read a few lines above. `update()` bumps version and updated_at — the
        // latter is what resets the idle clock.
        await store.update(appendDriveFailure(run, stored));
        return 'written';
      } catch (err) {
        const code = workflowErrorCode(err);
        // Contention, either flavour: re-read and re-apply against the newer record.
        if (code === 'STATE_SNAPSHOT_MISMATCH' || code === 'STATE_RUN_BUSY') continue;
        if (code === 'STATE_RUN_NOT_FOUND') return 'not_found'; // concurrently purged — disposal is visibility
        throw err;
      }
    }
    // Lost to contention after every retry.
    console.error(lostLine(runId, entry));
    return 'not_written';
  } catch (err) {
    if (workflowErrorCode(err) === 'STATE_RUN_NOT_FOUND') return 'not_found';
    // issue #719: a typed store error says why the record was lost, so its message rides the one
    // line, unchanged.
    // An untyped error is not echoed: its text is not Realm's to vouch for. issue #719 (C6): when the
    // failure being recorded IS that store error (the same file failed both reads), the entry's
    // message already carries it — said once. issue #719 (F2): said once, and whole — the store's
    // own text (built from the file's facts, never quoting it), not the entry's capped, sanitised
    // copy, which cut the way out and hid the runs folder.
    const said =
      err instanceof WorkflowError && entry.message === sanitizeError(err).slice(0, MESSAGE_CAP);
    console.error(
      !(err instanceof WorkflowError)
        ? lostLine(runId, entry)
        : said
          ? lostLine(runId, { ...entry, message: err.message })
          : `${lostLine(runId, entry)} — ${err.message}`,
    );
    return 'not_written';
  }
}
