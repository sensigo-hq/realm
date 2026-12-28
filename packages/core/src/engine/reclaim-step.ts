// reclaimStep — deliberate per-claim recovery of an after-claim wedge (issue #101, Phase 1).
//
// Sibling of abandon-run.ts: a version-CAS mutation via store.get/store.update (NOT a new RunStore
// CRUD method). It moves a stale / unknown-age / force-overridden claim out of `in_progress_steps`
// so the step returns to eligible (findEligibleSteps re-includes it) and the next driver re-drives
// it. This is AT-LEAST-ONCE (the re-driven step's side effects may repeat) — the deliberate
// per-step act (`realm run reclaim <step> --force`) + a loud warning is the safety gate; the
// handler author owns idempotency. reclaim is PER-CLAIM (unlike abandon, which is per-run): a dead
// non-gated sibling on a gate_waiting run is reclaimable.
import type { RunStore } from '../store/store-interface.js';
import type { EvidenceSnapshot, RunRecord } from '../types/run-record.js';
import type { TraceBufferStore } from '../store/trace-buffer-store.js';
import { storeDeclaresSeal } from '../store/trace-buffer-store.js';
import { ReclaimVersionChanged, type FencePredicate } from '../store/fence-predicate.js';
import { WorkflowError } from '../types/workflow-error.js';
import {
  composeWaysOn,
  judgeReclaim,
  progressWays,
  reclaimRefusalWords,
  respondWayOfGate,
  type Cond,
  type ReclaimWay,
  type Unavailable,
} from './ways.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { admitEntry } from '../admission.js';
import { captureEvidence } from '../evidence/snapshot.js';
import { classifyClaim, omitClaim, type ClaimState } from './claim-liveness.js';
import { isPastDeadline } from './instants.js';
import type { Snapshot } from './snapshot.js';
import { isLeaseFact, leaseFactOf } from '../store/lease-facts.js';
import type { LeaseProbeReason } from '../store/lease-port.js';
import { readDrivenBy, type ActorAbsent, type Attributed } from './holder.js';
import { evidenceToday } from './step-name.js';

/**
 * What `reclaimStep` did: moved the claim out, so the step can run again; nothing, as the step was
 * already settled or held no claim; or left a claim another program had just taken.
 * @public
 */
export type ReclaimOutcome =
  /** The claim was moved out of `in_progress_steps` this call → the step is eligible again. */
  | 'reclaimed'
  /** The step is in completed/failed/skipped_steps → genuinely settled → idempotent no-op. */
  | 'already_settled'
  /** A live driver re-claimed the step FRESH under a CAS race (now healthy) → not stomped (Sig-6). */
  | 'taken_over'
  /**
   * issue #221, B2-corrected: no active claim on the step AND it is not in the settled set
   * (completed/failed/skipped). Replaces the pre-#221 conflation of this case with
   * `already_settled` — "never claimed" is provably FALSE in general (a previously-reclaimed step,
   * or a capability-blocked step, WAS touched), so this outcome asserts only the narrow, always-
   * true fact for this region: no active claim, not settled. See `detail` below for the two cases
   * where positive evidence narrows it further.
   */
  | 'no_active_claim';

/**
 * What `reclaimStep` returns: the run, the step, the outcome, and the claim's state and deadline
 * before the call.
 * @public
 */
export interface ReclaimResult {
  run: RunRecord;
  step: string;
  outcome: ReclaimOutcome;
  /**
   * issue #221: optional, evidence-EARNED refinement of `no_active_claim` — never inferred from
   * absence. `'previously_reclaimed'` when a reclaim-audit evidence entry for this step is found
   * (`applyReclaim`'s own marker: `output_summary.reclaimed === true`); `'capability_blocked'`
   * when `run.capability_blocks[step]` is present. Omitted when neither positive marker is found
   * (a genuinely never-claimed step). Never set for any outcome other than `no_active_claim`.
   */
  detail?: 'previously_reclaimed' | 'capability_blocked';
  /** The claim state observed at the initial read (for the caller's warning/audit output). */
  priorState: ClaimState;
  priorDeadline: string | null;
  /**
   * Issue #291 ([F7]: "reclaim = defer-to-drain WITH advisory — no new plumbing"). Present only
   * when this run ALSO carries an expired, enactable gate (on a DIFFERENT step — the gate's own
   * step is refused above and never reaches here) at the time this result was produced.
   * `reclaimStep` never enacts it itself (no settlement write added to this verb); the advisory
   * points the operator at `realm run drain --expired`, the guaranteed-reachable enactment lever.
   */
  gateAdvisory?: string;
  /**
   * #922: on a judged call (`force: true`) that reclaimed, the conditions `force` discharged, in the
   * way's order (the reclaim record's `conditions_discharged`).
   * @beta
   */
  conditionsDischarged?: readonly Cond[];
  /**
   * #922: on a judged call that found the step not held, the judged entry (`not_held`): its facts
   * and the run's ways on, which a door renders after the words.
   * @beta
   */
  refusal?: Unavailable;
}

/**
 * Issue #291 ([F7] reclaim advisory): builds the defer-to-drain advisory string when `record`
 * carries an expired, enactable gate — undefined otherwise (a finding-only or non-expired gate,
 * or no gate at all, produces no advisory). Pure, read-only; never used to decide reclaim's OWN
 * outcome — purely informational.
 */
function buildGateExpiryAdvisory(snapshot: Snapshot): string | undefined {
  // #715 (b) (D6-17, D-25): judged at the snapshot's `at`, through the one due test — an unparseable
  // deadline is never past (Q10), so it draws no advisory (its NaN compare used to draw one).
  const { record, at } = snapshot;
  const gate = record.pending_gate;
  if (
    gate === undefined ||
    gate.expires_at === undefined ||
    gate.on_expiry === undefined ||
    !isPastDeadline(gate.expires_at, at)
  ) {
    return undefined;
  }
  return (
    `this run's gate '${gate.step_name}' has also expired (on_expiry: ${gate.on_expiry}) and is ` +
    `awaiting enactment — 'realm run drain --expired' will enact it.`
  );
}

/**
 * issue #221, B2-corrected discriminator: distinguishes a genuinely-settled step from a step with
 * no active claim that was never provably settled — reused at BOTH membership sites (the direct
 * guard in `reclaimStep` below, and its CAS-retry re-evaluation). `detail` is earned ONLY from
 * positive evidence in `record`, never inferred from absence: a capability block takes precedence
 * over reclaim-audit evidence when (rare) both happen to be present, since it is the more
 * actionable, more-recent-in-time signal. Pure, read-only.
 */
function classifyNoActiveClaim(
  record: RunRecord,
  stepName: string,
): {
  outcome: 'already_settled' | 'no_active_claim';
  detail?: 'previously_reclaimed' | 'capability_blocked';
} {
  if (
    record.completed_steps.includes(stepName) ||
    record.failed_steps.includes(stepName) ||
    record.skipped_steps.includes(stepName)
  ) {
    return { outcome: 'already_settled' };
  }
  if (record.capability_blocks?.[stepName] !== undefined) {
    return { outcome: 'no_active_claim', detail: 'capability_blocked' };
  }
  const reclaimedBefore = evidenceToday(record).some(
    (e) => e.step_id === stepName && e.output_summary?.['reclaimed'] === true,
  );
  if (reclaimedBefore) {
    return { outcome: 'no_active_claim', detail: 'previously_reclaimed' };
  }
  return { outcome: 'no_active_claim' };
}

/**
 * `reclaimStep`'s settings: the trace buffer store whose leftover trace for the step it clears, and
 * a judged call's `force`, `definition` and `claimed_at`.
 * @public
 */
export interface ReclaimStepOptions {
  /**
   * Trace-buffer WAL store. The stale `(runId, stepName)` buffer is cleared best-effort so a
   * re-drive does not fold duplicated pre-crash trace spans. Optional: the only in-repo buffer is
   * in-memory (it dies with a crashed process, so nothing persists cross-process); clearing is
   * meaningful in-process and for any future file-backed WAL.
   */
  traceBufferStore?: TraceBufferStore;
  /**
   * #922: the run's workflow definition, read from the source the reclaim offer was composed from.
   * Read only by a judged call; without it, whether a rerun is safe is not known
   * (`rerun_not_idempotent { basis: 'definition_absent' }`).
   * @beta
   */
  definition?: WorkflowDefinition;
  /**
   * #922: the judged call. JUDGE.reclaim runs on the record read, and on the re-read after a write
   * race; it admits the step's offered reclaim way with every condition discharged, and refuses
   * anything else with a `WorkflowError` carrying `refusal`, except a step not held (returned, with
   * `refusal` on the result) and, for a call that passed no stamp, a claim taken since
   * (`taken_over`). Required with `definition` or
   * `claimed_at`. Without it a call behaves as before #922.
   * @beta
   */
  force?: true;
  /**
   * #922: the fence — the claim's stamp as the offered way carried it. A claim with another stamp,
   * or none, is refused `claim_changed` and nothing is removed. Required for a stamped claim whose
   * deadline is ahead or of unknown age (`fence_required`).
   * @beta
   */
  claimed_at?: string;
}

/**
 * A manual reclaim's audit entry. #729 CW-1b part 2: `snap` is the store's snapshot the decision
 * read, its lease facts included (the prior state judges the claim's lease). The engine makes it:
 * it names no program (an operator's act, not a step's work).
 */
function manualReclaimEntry(
  snap: Snapshot,
  stepName: string,
  definition: WorkflowDefinition | undefined,
  // #922: a judged call's discharged conditions; absent, the audit entry is as before #922.
  discharged?: readonly Cond[],
): EvidenceSnapshot {
  const { record: run, at: now } = snap;
  const priorClaim = run.claims?.[stepName];
  return captureEvidence({
    definition,
    stepId: stepName,
    startedAt: now,
    completedAt: now,
    input: {},
    output: {
      reclaimed: true,
      reason: 'manual reclaim',
      prior_state: classifyClaim(priorClaim, now, leaseFactOf(snap, priorClaim)),
      prior_deadline: priorClaim?.deadline ?? null,
      reclaimed_at: now.toISOString(),
      ...(discharged !== undefined ? { conditions_discharged: [...discharged] } : {}),
    },
  });
}

/** Pure mutation: remove the claim from in_progress + claims and append `entry`, the audit entry.
 *  The step is NOT added to completed/failed/skipped (it returns to eligible); terminal marks,
 *  aborted_at, and pending_gate are untouched. */
function applyReclaim(run: RunRecord, stepName: string, entry: EvidenceSnapshot): RunRecord {
  return {
    ...run,
    in_progress_steps: run.in_progress_steps.filter((s) => s !== stepName),
    claims: omitClaim(run.claims, stepName),
    evidence: [...run.evidence, entry],
  };
}

/**
 * Clears the reclaimed step's stale trace buffer — the NON-declaring-store fallback (issue #198;
 * superseded by `clearStaleWalFenced` below for any store declaring the fenced trio, issue #207
 * PR-2). Order and behavior here are BYTE-FROZEN (called only after the un-claiming update,
 * best-effort, warned-on-failure) — this is the normative fallback D3 §5 requires for a store
 * that cannot fence the clear at all.
 *
 * Honest disposition (issue #207 PR-2 — this doc previously overclaimed a stronger guarantee than
 * is actually true; issue #197 PR-2 narrows the claim further, now that preservation has
 * shipped). It used to read: "nothing is being discarded that any consumer has seen or could ever
 * see" — that is FALSE as of #207 PR-2's persist-gated failure-settle delete (execution-loop.ts:
 * the WAL delete there now only fires once `store.update` has already SUCCEEDED). When that
 * persist instead FAILS, the step is left in_progress with its trace ALREADY READ INTO an
 * evidence write that never landed anywhere durable — reclaim is exactly the recovery path for
 * that wedge, and THIS function (the non-declaring-store / non-seal fallback ONLY, as of #197
 * PR-2 — see `sealStaleWalFenced` below for the seal-capable path) destroys that adopted-but-
 * unpersisted content too, same as it always destroyed pre-claim, never-adopted content. This is
 * a DELIBERATE, WARNED policy (the #198 delta: reclaim always warns with the count it destroys),
 * not a silent loss, and it is bounded: the destroyed content was never durable anywhere a future
 * reader could find it (the failed `store.update` never committed), so this never destroys any
 * consumer's already-durable view — only a write attempt that never took effect. Full
 * preservation (seal-by-rename, not a sidecar copy) SHIPPED in #197 PR-2: sealed on any
 * seal-declaring store — this function remains only the byte-frozen fallback for a store that
 * cannot seal at all.
 *
 * Best-effort and non-blocking by design: a failed clear must never fail the reclaim itself (the
 * claim recovery is the important, safety-gated act; WAL hygiene is secondary) — but per the
 * #183 contract (a real I/O failure must be loud, never silently swallowed), a genuine delete
 * failure now warns instead of vanishing into an empty catch.
 */
async function clearStaleWal(
  traceBufferStore: TraceBufferStore | undefined,
  runId: string,
  stepName: string,
): Promise<void> {
  if (traceBufferStore === undefined) return;
  try {
    await traceBufferStore.delete(runId, stepName);
  } catch (err) {
    console.warn(
      `⚠ realm: failed to clear stale trace buffer for run '${runId}' step '${stepName}' during ` +
        `reclaim (${err instanceof Error ? err.message : String(err)}) — the reclaim itself ` +
        `still succeeded; the next attempt may adopt this buffer's lines.`,
    );
  }
}

// `ReclaimVersionChanged` (issue #207 PR-2) now lives in `store/fence-predicate.ts` (issue #616
// PR-0): it is the `run_at_version` fence's refusal, thrown by `evaluateFence` inside the trace
// buffer's critical section when the run's version no longer matches the version captured at
// reclaim's decision read — caught ONLY inside `clearStaleWalFenced`/`sealStaleWalFenced`, below;
// never propagates past this file. A plain `Error` (deliberately NOT a `WorkflowError`) so no
// store's own error-classification logic (e.g. a fenced fs store's `instanceof FsIoError`
// wrap-scoping) could ever mistake it for something else.

/** Outcome of `clearStaleWalFenced` (issue #207 PR-2) — what `reclaimStep` needs to decide what
 *  to log; never surfaced to reclaim's own caller beyond the console.warn it drives. */
interface FencedClearResult {
  /** `true` iff the version fence refused (the clear was skipped, buffer left intact). */
  skipped: boolean;
  /** Entries actually cleared — meaningful only when `skipped` is `false`. */
  count: number;
}

/**
 * Fenced pre-update clear (issue #207 PR-2, D3 §5): clears the reclaimed step's trace buffer
 * BEFORE the un-claiming `store.update`, guarded by a run-VERSION fence (the `run_at_version`
 * predicate, issue #616 PR-0) the trace buffer evaluates inside the SAME per-(runId, stepName)
 * critical section `deleteFenced` uses, against the run it reads there. The trace buffer's run
 * reader must read the same runs as the run store reclaim writes — the hosts construct it so.
 * `expectedVersion` is the version captured at THIS call's own reclaim-decision read (the primary
 * path's `run`, read by `reclaimStep` below; the CAS-retry path's `reloaded` — never a fresh get
 * taken here). Every `RunStore` mutation (claimStep, settle, reclaim) bumps `version`, so ANY
 * intervening write on this run is detected — a concurrent claim/settle/reclaim of this exact step
 * since the decision read means reclaim's premise ("this is a dead, still-in-progress claim") may
 * no longer hold, and the fence refuses rather than risk destroying content a live/newer actor
 * already adopted or is mid-adopting.
 *
 * A separate `step ∈ in_progress_steps` re-check is deliberately NOT added: since ANY store
 * mutation bumps version, an unchanged version already implies a byte-identical record — the
 * membership fact cannot have changed without the version changing too. D3 §5 states this
 * explicitly: every agent `ClaimRecord` is `{deadline: null}`, so record identity/classification
 * cannot discriminate further — the version fence alone is the whole check.
 *
 * Returns `{skipped: true}` when the fence refused (the caller must skip-and-warn, never treat
 * this as an error). Any OTHER thrown error (lock contention, genuine I/O failure) propagates to
 * the caller UNCHANGED and must abort the reclaim entirely, BEFORE the un-claiming update — the
 * decision table is total (fence-pass ⇒ drain-with-warned-count; fence-refusal ⇒ skip+warn;
 * genuine throw ⇒ propagate, claim intact, retryable).
 */
async function clearStaleWalFenced(
  traceBufferStore: TraceBufferStore,
  runId: string,
  stepName: string,
  expectedVersion: number,
): Promise<FencedClearResult> {
  // The trace buffer reads the run afresh inside its own critical section — never the record
  // already in hand (`run`/`reloaded`), which is exactly what this fence exists to re-verify
  // against (issue #616 PR-0: the fence is data, evaluated by the store).
  const fence: FencePredicate = { kind: 'run_at_version', version: expectedVersion };
  try {
    const count = await traceBufferStore.deleteFenced!(runId, stepName, fence);
    return { skipped: false, count };
  } catch (err) {
    if (err instanceof ReclaimVersionChanged) {
      return { skipped: true, count: 0 };
    }
    throw err;
  }
}

/** Logs the fenced clear's decision-table outcome (issue #207 PR-2) — the sole place this
 *  console.warn is emitted, called from both reclaimStep call sites. */
function warnFencedClearOutcome(runId: string, stepName: string, result: FencedClearResult): void {
  if (result.skipped) {
    console.warn(
      `⚠ realm: skipped clearing the trace buffer for run '${runId}' step '${stepName}' during ` +
        'reclaim — the run changed since the reclaim decision (version fence refused); the ' +
        'buffer is left intact.',
    );
  } else if (result.count > 0) {
    console.warn(
      `reclaim cleared ${result.count} buffered trace entries for run '${runId}' step '${stepName}'.`,
    );
  }
}

/** Outcome of `sealStaleWalFenced` (issue #197 PR-2) — what `reclaimStep` needs to decide what to
 *  log; never surfaced to reclaim's own caller beyond the console.warn it drives. */
interface FencedSealResult {
  /** `true` iff the version fence refused (the seal attempt was skipped, buffer left intact). */
  skipped: boolean;
  /** `true` iff the buffer was actually sealed. */
  sealed: boolean;
  /** Set (to the destroyed entry count) iff the per-key seal budget was reached and this call
   *  fell back to the existing destructive drain (`deleteFenced`) instead. */
  cappedFallbackCount?: number;
}

/**
 * Fenced pre-update SEAL (issue #197 PR-2, deliverable 1g): reclaim ALWAYS preserves ALL of a
 * stale step's WAL (no partitioning — zero-cooperation preservation, design §3: "reclaim/settle
 * preservation ⇔ trio ∧ seal, no carriage needed") on any store declaring `seal`, via the exact
 * SAME version fence `clearStaleWalFenced` uses above (re-verified against
 * `expectedVersion`, captured at THIS call's own reclaim-decision read — never a fresh get taken
 * here). `{sealed:false, reason:'capped'}` falls back to the existing destructive drain
 * (`deleteFenced`, reusing the SAME `run_at_version` fence — a second, independent version-fence
 * re-verification, cheap and safe even if slightly redundant) rather than silently evicting an
 * already-sealed artifact to make room. `{sealed:false, reason:'absent'}` (no live WAL at all) is
 * a no-op — nothing to preserve or destroy. Any OTHER thrown error (lock contention, genuine I/O
 * failure) propagates UNCHANGED, exactly like `clearStaleWalFenced`'s own contract.
 */
async function sealStaleWalFenced(
  traceBufferStore: TraceBufferStore,
  runId: string,
  stepName: string,
  expectedVersion: number,
): Promise<FencedSealResult> {
  const fence: FencePredicate = { kind: 'run_at_version', version: expectedVersion };
  try {
    const result = await traceBufferStore.sealFenced!(runId, stepName, fence);
    if (result.sealed) {
      return { skipped: false, sealed: true };
    }
    if (result.reason === 'capped') {
      const count = await traceBufferStore.deleteFenced!(runId, stepName, fence);
      return { skipped: false, sealed: false, cappedFallbackCount: count };
    }
    // reason === 'absent' — nothing to seal or drain.
    return { skipped: false, sealed: false };
  } catch (err) {
    if (err instanceof ReclaimVersionChanged) {
      return { skipped: true, sealed: false };
    }
    throw err;
  }
}

/** Logs the fenced seal's decision-table outcome (issue #197 PR-2) — the sole place this
 *  console.warn is emitted, called from both reclaimStep call sites. NO fabricated entry counts
 *  on a successful seal — the sealed artifact's contents are unparsed at reclaim time (design
 *  §7: "sealed, contents unparsed"); only the capped-fallback drain has an honest count to report,
 *  exactly as `warnFencedClearOutcome` already does for the non-seal path. */
function warnFencedSealOutcome(runId: string, stepName: string, result: FencedSealResult): void {
  if (result.skipped) {
    console.warn(
      `⚠ realm: skipped sealing the trace buffer for run '${runId}' step '${stepName}' during ` +
        'reclaim — the run changed since the reclaim decision (version fence refused); the ' +
        'buffer is left intact.',
    );
  } else if (result.sealed) {
    console.warn(
      `stale WAL sealed (contents unparsed) — retrievable via realm run export for run '${runId}' ` +
        `step '${stepName}'.`,
    );
  } else if (result.cappedFallbackCount !== undefined && result.cappedFallbackCount > 0) {
    console.warn(
      `reclaim cleared ${result.cappedFallbackCount} buffered trace entries for run '${runId}' ` +
        `step '${stepName}' (seal budget reached — fell back to the destructive drain).`,
    );
  }
}

/**
 * Reclaims a single in-progress claim on a run. Guards (in order): store capability → terminal
 * run → the open-gate step → membership. With `force: true` the call is judged after the load
 * instead: the run ended → a step not in progress (`not_a_step`, else `not_held`) → the open-gate
 * step → a store that keeps no claims → the stamp (`fence_required`, `claim_changed`). Returns
 * idempotent success when the step is already settled. On a CAS mismatch it RE-EVALUATES the predicate (never a blind abandon-style re-remove).
 * @public
 */
export async function reclaimStep(
  store: RunStore,
  runId: string,
  stepName: string,
  options?: ReclaimStepOptions,
): Promise<ReclaimResult> {
  admitEntry('reclaimStep', {
    store,
    storeKind: 'run store',
    parts: { runId, stepName, options },
  });
  // #922: a call passing `force: true` is judged (its own order: the store's claims after the load).
  if (options?.force === true) {
    return reclaimJudged(store, runId, stepName, options);
  }
  // Guard — store capability: a store that drops `claims` cannot detect or recover a wedge.
  if (!store.persistsClaims) {
    throw new WorkflowError(
      `Store does not persist claims; liveness recovery is unavailable on this store.`,
      {
        code: 'STATE_TRANSITION_DENIED',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { runId, stepName },
      },
    );
  }

  // #715 (b): the run and the store's reading it is judged at (taken before the load).
  // #729 CW-1b part 2: the decision read, kept whole: its lease facts are what the claim is judged on.
  const read = await store.get(runId);
  const { record: run, at: now } = read;

  // Guard — terminal: a wedge is non-terminal (a terminal+claimed guard-abort record is left alone).
  if (run.terminal_state) {
    throw new WorkflowError(
      `Run '${runId}' is terminal (${run.run_phase}); a terminal run has no reclaimable claim.`,
      {
        code: 'STATE_RUN_TERMINAL',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { runId, stepName, run_phase: run.run_phase },
      },
    );
  }

  // Guard — the OPEN-GATE step only (per-claim, not per-run): its claim is legitimately pinned by a
  // human gate; reclaiming it would re-drive a step awaiting a decision. A dead NON-gated sibling on
  // a gate_waiting run is still reclaimable (findEligibleSteps returns [] under a gate, so the
  // re-eligible step waits inertly until the gate resolves).
  if (run.pending_gate?.step_name === stepName) {
    // #729 PR-0 (Table row 41): the way on — answering the open question — is the error's remedy
    // (a `respond` way), worded by each door; the message names no tool.
    const gate = run.pending_gate;
    throw new WorkflowError(
      `Step '${stepName}' is the open gate on run '${runId}'; its claim is held by the open ` +
        `question, which is answered, not reclaimed.`,
      {
        code: 'STATE_TRANSITION_DENIED',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { runId, stepName },
        remedy: [respondWayOfGate(runId, gate)],
      },
    );
  }

  const priorClaim = run.claims?.[stepName];
  const priorState = classifyClaim(priorClaim, now, leaseFactOf(read, priorClaim));
  const priorDeadline = priorClaim?.deadline ?? null;

  // Guard — membership: not in_progress → discriminate settled vs no-active-claim (issue #221, B2).
  if (!run.in_progress_steps.includes(stepName)) {
    const { outcome, detail } = classifyNoActiveClaim(run, stepName);
    const gateAdvisory = buildGateExpiryAdvisory(read);
    return {
      run,
      step: stepName,
      outcome,
      ...(detail !== undefined ? { detail } : {}),
      priorState,
      priorDeadline,
      ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
    };
  }

  // issue #207 PR-2: a declaring store's clear moves BEFORE the un-claiming update, version-fenced
  // against the decision read's own version (`run.version`, just above) — a non-declaring store
  // falls back to the byte-frozen legacy order (after the update, best-effort). `fenced` decides
  // which branch each call site below takes; a `deleteFenced`/lock/I-O throw from the fenced path
  // propagates BEFORE any update runs (claim intact, reclaim aborts loudly, retryable).
  //
  // issue #197 PR-2 (deliverable 1g): `sealCapable` is checked FIRST — a seal-declaring store
  // preserves ALL of a stale step's WAL (zero-cooperation, no partitioning) instead of destroying
  // it; a fenced-trio-only (non-seal) store keeps the #207 destructive drain unchanged; a
  // non-declaring store keeps the byte-frozen legacy fallback unchanged.
  const traceBufferStore = options?.traceBufferStore;
  const fenced =
    traceBufferStore !== undefined && typeof traceBufferStore.deleteFenced === 'function';
  const sealCapable = fenced && storeDeclaresSeal(traceBufferStore!);

  try {
    if (sealCapable) {
      const sealResult = await sealStaleWalFenced(traceBufferStore!, runId, stepName, run.version);
      warnFencedSealOutcome(runId, stepName, sealResult);
    } else if (fenced) {
      const clearResult = await clearStaleWalFenced(
        traceBufferStore!,
        runId,
        stepName,
        run.version,
      );
      warnFencedClearOutcome(runId, stepName, clearResult);
    }
    const written = await store.update(
      applyReclaim(run, stepName, manualReclaimEntry(read, stepName, options?.definition)),
    );
    if (!fenced) {
      await clearStaleWal(traceBufferStore, runId, stepName);
    }
    const gateAdvisory = buildGateExpiryAdvisory(written);
    return {
      run: written.record,
      step: stepName,
      outcome: 'reclaimed',
      priorState,
      priorDeadline,
      ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
    };
  } catch (err) {
    if (!(err instanceof WorkflowError) || err.code !== 'STATE_SNAPSHOT_MISMATCH') throw err;

    // CAS mismatch — the run changed under us. Unlike abandon (whose `abandoned_at` key is
    // permanent), reclaim's condition can FLIP BACK: a reclaimed step can be re-claimed FRESH by a
    // live driver. A blind abandon-style re-remove would double-remove that live claim and
    // double-drive live work (reviewer Sig-6). So RE-EVALUATE the predicate on the reloaded record.
    const reread = await store.get(runId);
    const { record: reloaded, at: reloadedAt } = reread;

    if (!reloaded.in_progress_steps.includes(stepName)) {
      // A live driver settled it, or another reclaim already removed it → idempotent, no
      // re-remove. Discriminate + earn `detail` against `reloaded` — NEVER `run` (issue #221, B2:
      // the settle-set / evidence / capability_blocks facts that matter here are whatever is TRUE
      // NOW, after the concurrent write that caused this CAS mismatch, not at the stale decision
      // read).
      const { outcome, detail } = classifyNoActiveClaim(reloaded, stepName);
      const gateAdvisory = buildGateExpiryAdvisory(reread);
      return {
        run: reloaded,
        step: stepName,
        outcome,
        ...(detail !== undefined ? { detail } : {}),
        priorState,
        priorDeadline,
        ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
      };
    }
    const reclaimed = reloaded.claims?.[stepName];
    if (classifyClaim(reclaimed, reloadedAt, leaseFactOf(reread, reclaimed)) === 'healthy') {
      // Re-claimed FRESH (a future deadline) → a live driver took over. Never stomp live work.
      const gateAdvisory = buildGateExpiryAdvisory(reread);
      return {
        run: reloaded,
        step: stepName,
        outcome: 'taken_over',
        priorState,
        priorDeadline,
        ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
      };
    }
    // Still a stale / unknown-age wedge after the concurrent write → re-apply ONCE on the fresh
    // record. A second mismatch propagates (reclaim loses, abandon-style — no retry loop).
    // issue #207 PR-2 / #197 PR-2: same seal-or-clear-before-update shape as the primary path
    // above, but version-fenced against THIS path's own decision read (`reloaded.version`) —
    // never `run`'s.
    if (sealCapable) {
      const sealResult = await sealStaleWalFenced(
        traceBufferStore!,
        runId,
        stepName,
        reloaded.version,
      );
      warnFencedSealOutcome(runId, stepName, sealResult);
    } else if (fenced) {
      const clearResult = await clearStaleWalFenced(
        traceBufferStore!,
        runId,
        stepName,
        reloaded.version,
      );
      warnFencedClearOutcome(runId, stepName, clearResult);
    }
    const written = await store.update(
      applyReclaim(reloaded, stepName, manualReclaimEntry(reread, stepName, options?.definition)),
    );
    if (!fenced) {
      await clearStaleWal(traceBufferStore, runId, stepName);
    }
    const gateAdvisory = buildGateExpiryAdvisory(written);
    return {
      run: written.record,
      step: stepName,
      outcome: 'reclaimed',
      priorState,
      priorDeadline,
      ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
    };
  }
}

/**
 * #922 (D3 §5, D4 decision 2): a judged reclaim. JUDGE.reclaim runs on the record read; refused, it
 * throws its refusal (`not_held` is returned as before). Admitted, the claim is removed and the
 * audit entry names the conditions discharged. On a write race the judge runs again on the re-read:
 * a stamp passed that is no longer the claim's is `claim_changed`, nothing removed; the same stamp
 * re-applies once; a call that passed no stamp, met by a stamped claim it was not shown, is
 * `taken_over`.
 */
async function reclaimJudged(
  store: RunStore,
  runId: string,
  stepName: string,
  options: ReclaimStepOptions,
): Promise<ReclaimResult> {
  const judge = (snap: Snapshot): { ok: true; way: ReclaimWay } | Unavailable =>
    judgeReclaim(
      snap,
      options.definition,
      store.persistsClaims === true,
      stepName,
      options.claimed_at,
      () =>
        options.definition === undefined
          ? []
          : progressWays(
              composeWaysOn(snap, {
                definition: { ok: options.definition },
                enactor: { kind: 'observer' },
                store: { persistsClaims: store.persistsClaims === true },
              }).ways,
            ),
    );
  const read = await store.get(runId);
  const priorClaim = read.record.claims?.[stepName];
  const prior = {
    priorState: classifyClaim(priorClaim, read.at, leaseFactOf(read, priorClaim)),
    priorDeadline: priorClaim?.deadline ?? null,
  };
  const first = judge(read);
  if (!('ok' in first)) return refuseReclaim(read, stepName, first, prior);
  try {
    return judgedResult(
      await writeReclaim(
        store,
        read,
        stepName,
        options.traceBufferStore,
        manualReclaimEntry(read, stepName, options.definition, first.way.conditions),
      ),
      stepName,
      first.way.conditions,
      prior,
    );
  } catch (err) {
    if (!(err instanceof WorkflowError) || err.code !== 'STATE_SNAPSHOT_MISMATCH') throw err;
    const reread = await store.get(runId);
    const again = judge(reread);
    if (!('ok' in again)) {
      // #729 CW-3a: a leased claim is never `taken_over` — its refusal is thrown as on a first read.
      const leased = reread.record.claims?.[stepName]?.lease !== undefined;
      if (options.claimed_at === undefined && again.code === 'fence_required' && !leased) {
        const gateAdvisory = buildGateExpiryAdvisory(reread);
        return {
          run: reread.record,
          step: stepName,
          outcome: 'taken_over',
          ...prior,
          ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
        };
      }
      return refuseReclaim(reread, stepName, again, prior);
    }
    // once: a second mismatch propagates (reclaim loses, as before)
    return judgedResult(
      await writeReclaim(
        store,
        reread,
        stepName,
        options.traceBufferStore,
        manualReclaimEntry(reread, stepName, options.definition, again.way.conditions),
      ),
      stepName,
      again.way.conditions,
      prior,
    );
  }
}

/**
 * #922: the write of an admitted reclaim — the trace buffer's seal or clear at the read's version,
 * then the whole-record update with `entry`, the audit entry. #729 CW-3b: the automatic take-back
 * writes through it too, with its own entry. Returns the written snapshot.
 */
async function writeReclaim(
  store: RunStore,
  snap: Snapshot,
  stepName: string,
  traceBufferStore: TraceBufferStore | undefined,
  entry: EvidenceSnapshot,
): Promise<Snapshot> {
  const runId = snap.record.id;
  const fenced =
    traceBufferStore !== undefined && typeof traceBufferStore.deleteFenced === 'function';
  if (fenced && storeDeclaresSeal(traceBufferStore!)) {
    const result = await sealStaleWalFenced(
      traceBufferStore!,
      runId,
      stepName,
      snap.record.version,
    );
    warnFencedSealOutcome(runId, stepName, result);
  } else if (fenced) {
    const result = await clearStaleWalFenced(
      traceBufferStore!,
      runId,
      stepName,
      snap.record.version,
    );
    warnFencedClearOutcome(runId, stepName, result);
  }
  const written = await store.update(applyReclaim(snap.record, stepName, entry));
  if (!fenced) {
    await clearStaleWal(traceBufferStore, runId, stepName);
  }
  return written;
}

/** #922: a judged reclaim's result, from the snapshot its write returned. */
function judgedResult(
  written: Snapshot,
  stepName: string,
  discharged: readonly Cond[],
  prior: Pick<ReclaimResult, 'priorState' | 'priorDeadline'>,
): ReclaimResult {
  const gateAdvisory = buildGateExpiryAdvisory(written);
  return {
    run: written.record,
    step: stepName,
    outcome: 'reclaimed',
    ...prior,
    ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
    conditionsDischarged: discharged,
  };
}

/**
 * #922 (D4 "From P1's audit"): a judged refusal. `not_held` is returned as before (`already_settled`
 * / `no_active_claim`); every other is thrown as the guards throw, with `remedy` its act and
 * `refusal` the judged entry. `run_ended` and `gated_step` keep their guards' codes and words.
 */
function refuseReclaim(
  snap: Snapshot,
  stepName: string,
  refusal: Unavailable,
  prior: Pick<ReclaimResult, 'priorState' | 'priorDeadline'>,
): ReclaimResult {
  const run = snap.record;
  const runId = run.id;
  if (refusal.code === 'not_held') {
    const { outcome, detail } = classifyNoActiveClaim(run, stepName);
    const gateAdvisory = buildGateExpiryAdvisory(snap);
    return {
      run,
      step: stepName,
      outcome,
      ...(detail !== undefined ? { detail } : {}),
      ...prior,
      ...(gateAdvisory !== undefined ? { gateAdvisory } : {}),
      refusal,
    };
  }
  const carried = {
    category: 'STATE' as const,
    agentAction: 'report_to_user' as const,
    retryable: false,
    ...(refusal.remedy.length > 0 ? { remedy: refusal.remedy } : {}),
    refusal,
  };
  if (refusal.code === 'run_ended') {
    throw new WorkflowError(
      `Run '${runId}' is terminal (${run.run_phase}); a terminal run has no reclaimable claim.`,
      {
        ...carried,
        code: 'STATE_RUN_TERMINAL',
        details: { runId, stepName, run_phase: run.run_phase },
      },
    );
  }
  const words =
    refusal.code === 'gated_step'
      ? `Step '${stepName}' is the open gate on run '${runId}'; its claim is held by the open ` +
        `question, which is answered, not reclaimed.`
      : reclaimRefusalWords(refusal)!;
  throw new WorkflowError(words, {
    ...carried,
    code: 'STATE_TRANSITION_DENIED',
    details: { runId, stepName },
  });
}

// ---------------------------------------------------------------------------------------------
// #729, the claim window (CW-3b; design record C5 §4.2, §4.4): the automatic take-back
// ---------------------------------------------------------------------------------------------

/** How many times a step is taken back automatically before a person must decide (§4.4). */
export const AUTOMATIC_TAKEBACKS_PER_STEP = 1;

/** Whether `entry` is an automatic take-back's audit entry. */
function isTakeBackEntry(entry: EvidenceSnapshot): boolean {
  return (
    entry.output_summary?.['reclaimed'] === true &&
    entry.output_summary['reason'] === 'lease_not_held'
  );
}

/**
 * The step's automatic take-backs since a person last reclaimed it (§4.2's one counter): the
 * `lease_not_held` entries for `step` after its last `manual reclaim` entry, and the newest of them —
 * when it was written and by whom (read through `readDrivenBy`).
 */
export function automaticTakebacksOf(
  run: RunRecord,
  step: string,
): { automatic: number; last?: { at: string; driven_by: Attributed | ActorAbsent } } {
  const entries = evidenceToday(run).filter((e) => e.step_id === step);
  let since = 0;
  entries.forEach((e, i) => {
    if (e.output_summary?.['reclaimed'] === true && e.output_summary['reason'] === 'manual reclaim')
      since = i + 1;
  });
  const automatic = entries.slice(since).filter(isTakeBackEntry);
  const newest = automatic[automatic.length - 1];
  if (newest === undefined) return { automatic: 0 };
  const at = newest.output_summary['reclaimed_at'];
  return {
    automatic: automatic.length,
    last: {
      at: typeof at === 'string' ? at : newest.completed_at,
      driven_by: readDrivenBy(newest),
    },
  };
}

/** Why {@link takeBackStep} did not take the step back (each but `lease_unknown`, which says why). */
export const TAKE_BACK_NOT_TAKEN_REASONS = [
  'run_ended',
  'not_in_progress',
  'open_gate',
  'unleased',
  'lease_held',
  'lease_absent',
  'at_cap',
] as const;

export type TakeBackNotTakenReason = (typeof TAKE_BACK_NOT_TAKEN_REASONS)[number];

/** {@link takeBackStep}'s settings. */
export interface TakeBackStepOptions {
  /** The token of the claim the caller read: only that claim is taken back. */
  expectToken: string;
  /** The program taking the step back: the audit entry's `driven_by`. */
  drivenBy: Attributed;
  /** The definition the caller holds: the audit entry names its text (`definition_hash`). */
  definition?: WorkflowDefinition;
  /** The trace buffer store whose leftover trace for the step is sealed or cleared, as a reclaim's is. */
  traceBufferStore?: TraceBufferStore;
}

/**
 * What {@link takeBackStep} answers, with the snapshot it was judged on, or the written one:
 * - `taken_back`: the claim is gone and the step can run again (the written snapshot);
 * - `not_taken`, with why: the first condition that failed (`lease_unknown` with the probe's reason);
 * - `changed`: the step's claim is not the one the caller read; nothing was removed.
 */
export type TakeBackOutcome =
  | { readonly kind: 'taken_back'; readonly snapshot: Snapshot }
  | {
      readonly kind: 'not_taken';
      readonly reason: TakeBackNotTakenReason;
      readonly snapshot: Snapshot;
    }
  | {
      readonly kind: 'not_taken';
      readonly reason: 'lease_unknown';
      readonly unknown: LeaseProbeReason;
      readonly snapshot: Snapshot;
    }
  | { readonly kind: 'changed'; readonly snapshot: Snapshot };

/**
 * The conditions, in order, on the record `snap` holds; the first that fails is the answer. Every one
 * holds ⇒ `undefined`: take it back.
 */
function takeBackBlock(
  snap: Snapshot,
  stepName: string,
  expectToken: string,
): TakeBackOutcome | undefined {
  const run = snap.record;
  const notTaken = (reason: TakeBackNotTakenReason): TakeBackOutcome => ({
    kind: 'not_taken',
    reason,
    snapshot: snap,
  });
  if (run.terminal_state === true) return notTaken('run_ended');
  const claim = run.in_progress_steps.includes(stepName) ? run.claims?.[stepName] : undefined;
  if (claim === undefined) return notTaken('not_in_progress');
  if (claim.token === undefined || claim.token !== expectToken) {
    return { kind: 'changed', snapshot: snap };
  }
  if (run.pending_gate?.step_name === stepName) return notTaken('open_gate');
  const lease = leaseFactOf(snap, claim);
  if (!isLeaseFact(lease)) return notTaken('unleased');
  if (lease.state === 'held') return notTaken('lease_held');
  if (lease.state === 'absent') return notTaken('lease_absent');
  if (lease.state === 'unknown') {
    return { kind: 'not_taken', reason: 'lease_unknown', unknown: lease.reason, snapshot: snap };
  }
  if (automaticTakebacksOf(run, stepName).automatic >= AUTOMATIC_TAKEBACKS_PER_STEP) {
    return notTaken('at_cap');
  }
  return undefined;
}

/**
 * The automatic take-back's audit entry: written by the taker (`driven_by`), with the taken claim as
 * it was, without its token (`prior_claim`). Nothing is discharged, so it has no
 * `conditions_discharged`.
 */
function takeBackEntry(
  snap: Snapshot,
  stepName: string,
  drivenBy: Attributed,
  definition: WorkflowDefinition | undefined,
): EvidenceSnapshot {
  const { record: run, at: now } = snap;
  const priorClaim = run.claims?.[stepName];
  const { token: _token, ...claimWithoutToken } = priorClaim ?? {};
  return captureEvidence({
    definition,
    stepId: stepName,
    startedAt: now,
    completedAt: now,
    input: {},
    output: {
      reclaimed: true,
      reason: 'lease_not_held',
      prior_state: classifyClaim(priorClaim, now, leaseFactOf(snap, priorClaim)),
      prior_deadline: priorClaim?.deadline ?? null,
      reclaimed_at: now.toISOString(),
      prior_claim: claimWithoutToken,
    },
    drivenBy,
  });
}

/**
 * #729, the claim window (CW-3b): takes back a step whose claim's lease no program holds, without a
 * person, once. Only the claim the caller read (`expectToken`), whose lease a probe found not held,
 * and only while the step has not been taken back since a person last reclaimed it
 * (`AUTOMATIC_TAKEBACKS_PER_STEP`). It shares a reclaim's write: the trace buffer's fenced seal and
 * the whole-record write at the read's version. On a write race it reads the run again and judges
 * that read; a second race is thrown. `realm agent` calls it from its watch. It does not read the
 * step's kind: its caller passes only the steps it may take back.
 */
export async function takeBackStep(
  store: RunStore,
  runId: string,
  stepName: string,
  options: TakeBackStepOptions,
): Promise<TakeBackOutcome> {
  admitEntry('takeBackStep', {
    store,
    storeKind: 'run store',
    driver: (options as Partial<TakeBackStepOptions> | undefined)?.drivenBy,
    parts: { runId, stepName, options },
  });
  const take = async (snap: Snapshot): Promise<TakeBackOutcome> =>
    takeBackBlock(snap, stepName, options.expectToken) ?? {
      kind: 'taken_back',
      snapshot: await writeReclaim(
        store,
        snap,
        stepName,
        options.traceBufferStore,
        takeBackEntry(snap, stepName, options.drivenBy, options.definition),
      ),
    };
  const read = await store.get(runId);
  try {
    return await take(read);
  } catch (err) {
    if (!(err instanceof WorkflowError) || err.code !== 'STATE_SNAPSHOT_MISMATCH') throw err;
    // Once: the conditions again on the re-read; a second mismatch is thrown, as a reclaim's is.
    return take(await store.get(runId));
  }
}
