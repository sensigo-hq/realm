// run-health.ts — typed run-health classification with honest per-surface reporting (issue #221).
//
// classifyRunHealth is the SINGLE shared predicate the three READ surfaces — get_run_state,
// `realm run list --stuck`, and `realm run inspect` — derive from, so none of them can silently
// drift from another about what "wedged" or "idle" means (the issue's own AC-4: "all... surfaces
// derive from ONE shared predicate — no drift"). Pure, read-only, definition-optional,
// `now`-injectable (deterministic tests, no fake timers, no real sleeps).
//
// `realm run reclaim` is NOT a fourth consumer of this function (record §2, fold B2) — it answers
// a different question (settled vs. no-active-claim on an already-touched step, not health
// findings on an in-progress/parked run) via its own independent discriminator,
// `classifyNoActiveClaim` in reclaim-step.ts, which reads the same underlying record facts
// (settle-set membership, capability_blocks, reclaim-audit evidence) without calling this
// function at all.
//
// Branch-conditioning table (design record §1, fold B1 — the detectors are CALL-SITE-conditioned,
// not internal to any one detector):
//   1. issue #279 (increment 1, PR-B), design record §6 — this guard is NARROWED (explicitly
//      authorized): `terminal ∧ no pending finalizer_ledger entries ⇒ []`. Pendings are checked
//      BEFORE the terminal short-circuit — a terminal run with an undrained finalizer gets EXACTLY
//      the new `terminal_pending_finalizer` finding(s) and NOTHING else (no claim/capability/idle
//      finding may leak through on a terminal run; the narrowed guard still suppresses them once
//      the pending check clears). A terminal run with a fully-drained (or finalizer-free) ledger
//      still returns [] exactly as before — including a terminal+claimed guard-abort record (a
//      claim can still be `in_progress_steps` at the instant a guard aborts the run) — nothing
//      further to report — **and the run did not complete while carrying `failed_steps` (item 6,
//      below); that class is narrower still, checked in the same branch.**
//   2. Claim findings: `classifyInProgressClaims(snapshot)` entries with `state !== 'healthy' &&
//      step !== run.pending_gate?.step_name`. The open-gate claim is always `{deadline: null}` ⇒
//      `claim_unknown_age` — excluding it is what keeps a healthy gate_waiting run at ZERO
//      findings (the B1 negative pin); without the exclusion EVERY healthy gated run would flag.
//      `kind` is keyed by the DERIVED phase (never the persisted `run_phase` field — issue #432: a
//      divergent record, persisted `running` with a live `pending_gate`, must fork on what the
//      record actually IS, not on a stale label), not by the claim's own state:
//      `deriveRunPhase(run) === 'gate_waiting'` ⇒ `wedged_gate_sibling`, else `stale_claim` — so a
//      `claim_unknown_age` claim on a genuinely `running` run still gets `kind: 'stale_claim'` per
//      this table (the more precise distinction survives in `reason`, which mirrors the claim's
//      own state string verbatim — single-sourced, never reinvented). Subsumes list.ts's pre-#221
//      `wedgedNonGatedClaims` (deleted there; see the source-text negative pin in list.test.ts).
//   3. Capability findings: `findCapabilityBlockedSteps(run)` ⇒ `capability_block`. That function's
//      own eligibility cross-check already self-suppresses a stale marker whose step has since
//      settled. The one other suppression (issue #625 PR-2a, decision C46): a caller that passes
//      its registry (`opts.registry`) gets no finding for a step whose requirement that registry
//      has — the marker records another runner's lack, not this one's.
//   4. `never_claimed_idle` (the #221 class): `deriveRunPhase(run) === 'running'` (never the
//      persisted `run_phase` field — issue #432: a divergent record, persisted `running` with a
//      live `pending_gate`, derives `gate_waiting` and must not select as idle at all — an
//      un-expired live gate is the gate kinds' story to tell, not idle's) `&&
//      in_progress_steps.length === 0 && (now − updated_at) >= idleThresholdMs`. Age-gated by
//      DEFAULT_IDLE_THRESHOLD_MS
//      (24h, engine-minted per the K8s/Prometheus convention that detection never REQUIRES an
//      operator-supplied threshold) unless the caller overrides. `since`, `idle_ms`, and
//      `evidence.idle_threshold_ms` are REQUIRED on this finding (pinned by the boundary +
//      invariant tests) — the threshold rides the finding's own evidence so a reader never has to
//      go find it elsewhere. `opts.definition`, when supplied, additionally adds
//      `evidence.eligible_steps` (Temporal's list-cheap/describe-rich split); a definition-free
//      caller still classifies correctly on age alone.
//   5. issue #279 (increment 2, PR-D, design record §9) — THREE new finding classes surfacing the
//      #282 class and its adjacent gate-corruption/liveness classes:
//        - `terminal_with_stale_gate`: `run.terminal_state && run.pending_gate !== undefined` — a
//          grandfathered #282-class record (checked INSIDE branch 1, above the `pendingFindings`
//          return, since a terminal run never reaches branches 2-4). Pointer to `realm run purge`.
//        - `gate_corruption` (G-2): a `settled` entry with `outcome === 'gate'` whose `token`
//          equals `run.pending_gate.gate_id` — the both-match corruption N9 names (fail-safe
//          NOOP-not-RESOLVE pinned in settlement.ts, but `pending_gate` then never clears itself).
//          Checked in BOTH the terminal branch (1) and the non-terminal path — a live pending_gate
//          can coexist with either. Exits: settle_step abort or purge.
//        - `guard_awaiting_settlement` (issue #625; before it, `resolved_gate_with_eligible_guard`,
//          N8's surface): `opts.definition` supplied AND `findEligibleGuardSteps(definition, run)`
//          non-empty — that function ALREADY self-filters both a terminal run and an open gate
//          (eligibility.ts), so this is checked unconditionally in the non-terminal path with no
//          extra gating needed. It names a guard that is eligible and that nothing has settled.
//          Since #625 a store's own `settleStep` settles a guard in the write that makes it
//          eligible, so on such a store the state is left only by a write that is not a settlement
//          (a resume, run creation, `store.update`) — it never needed a gate, which is why the
//          name and the sentence no longer mention one. `realm run list --stuck` passes the
//          definition its probe parsed (issue #729, the operator-side stuck marker) but EXCLUDES
//          this kind from its selection: `advance` is offered on such a run, so it is not stuck,
//          and the kind has no `--stuck` label — selected, it would print a silent line.
//   5b. issue #508 — `trust_value_invalid`: `opts.definition` supplied AND a step in
//       `findEligibleSteps(definition, run)` (the DAG-eligibility set — auto/agent only,
//       terminal-run and open-gate short-circuited to `[]` by that function itself) has a `trust`
//       value `classifyStepTrust` classifies as `'refuse'`. Deliberately intersected with
//       ELIGIBILITY, never a whole-definition scan: a bad step not yet reachable on a healthy
//       fresh run must report ZERO findings (the control that discriminates this design from a
//       naive scan — see the module's cells below), and a whole-definition scan would also name
//       guard/finalizer steps whose declared `trust` the engine never even reads (L2 never
//       reaches those kinds; see execution-loop.ts's own eligibility scoping). Excluded from
//       `realm run list --stuck`'s selection like `guard_awaiting_settlement` (it has no label);
//       a refused trust value makes the run `cannot_go_on` (5c), whose label carries the line.
//   5c. issue #729 (the operator-side stuck marker, the owner's (A) of 2026-10-16) —
//       `cannot_go_on`: `opts.definition` supplied, the run open (derived `running`, nothing in
//       progress — a cheap pre-filter, not a second judge) AND PR-0's ONE predicate,
//       `cannotGoOnUntilCorrected(composeWaysAt(run, now, { definition, registry }))`: nothing
//       offered that moves the run, nothing held elsewhere, no question open or due, and a step
//       refused before its claim (trust, precondition or input_schema). The same predicate
//       `realm run inspect` prints its way-out line with, so no surface re-derives it. Found the
//       moment it is so, at ANY age (no clock: `since` is the record's `updated_at`); the 24-hour
//       `never_claimed_idle` stays the second detector (a run whose definition cannot be read).
//       A capability-only block is not this finding (`capability_block` is): another runner can
//       run that step.
//   6. issue #302 (disclosure gaps) — `completed_with_failed_steps`: `run.terminal_state === true`
//      ∧ `deriveRunPhase(run) === 'completed'` ∧ `run.failed_steps.length > 0` — checked inside
//      branch 1, above its `pendingFindings.length > 0` return. A completed seal carrying
//      `failed_steps` is DESIGNED recovery behavior (eligibility.ts:62-66: trigger_rule routes
//      around the failure and the run still reaches `terminal_reason: 'Workflow completed.'`), not
//      an error — informational only, never `report_to_user`. Deliberately keyed on the DERIVED
//      phase (never the persisted `run_phase` field, and never re-derived as the byte-equivalent
//      direct `terminal_reason === 'Workflow completed.'` check) — the disposal rule (D-3, above)
//      applies here exactly as it does everywhere else in this module: control flow keys on
//      `terminal_state`/marker fields/DERIVED phase, never on a persisted label. Finalizer
//      self-failures (F4: a finalizer's OWN failure grows `failed_steps` after the mint) are
//      included by name, undiscriminated from a domain-step failure — this is honest raw data, not
//      a judgment about WHICH failure kind produced the completed-with-failures seal. That
//      inclusion is what separates this finding from the MINT-time
//      `completed_with_failed_steps` finalizer trigger (settlement.ts `deriveEffectiveTriggers`),
//      which tests the same shape but tests it before any finalizer has run: a post-mint
//      finalizer self-failure is visible HERE and was never visible THERE. Tracked at #374 (P5).
//
// Honest-admission rule (Celery-corrected, record §1): `never_claimed_idle`'s reason text NEVER
// claims rejection — "parked with no claimed step, idle", never "rejected" or "stuck". Rescoped
// (issue #220): the two COUNTED validation-rejection codes (VALIDATION_INPUT_SCHEMA/
// VALIDATION_OUTPUT_SCHEMA) are now record-carried since #220 (`RunRecord.validation_rejections`)
// — but this function still does not render that count; surfacing it is #219's future enrichment
// slot, not this one's. A TRACE-rejection count (VALIDATION_TRACE_SCHEMA, uncounted v1 — see
// execution-loop.ts's countRejection doc) still requires sidecar evidence this function
// structurally cannot see (classification here is write-free by construction).
import type { ListedRecord } from '../types/run-record.js';
import type { ListedSnapshot } from './snapshot.js';
import { recordToJudge } from './snapshot.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import type { ExtensionRegistry } from '../extensions/registry.js';
import { classifyInProgressClaims } from './claim-liveness.js';
import { findCapabilityBlockedSteps } from './capability.js';
import { findEligibleSteps, findEligibleGuardSteps, deriveRunPhase } from './eligibility.js';
import { classifyStepTrust, buildTrustRefusal } from '../types/workflow-definition.js';
import {
  cannotGoOnUntilCorrected,
  composeWaysAt,
  type AdvanceWay,
  type Unavailable,
} from './ways.js';
import { moveCommandOf } from '../workflow/workflow-version.js';
import { CLOCK_SKEW_EPSILON_MS, parseStamp, recordStampedAheadSentence } from './instants.js';
import { formatInstantWords } from '../utils/duration.js';
import { NAMES_SHOWN, quotedNames } from '../utils/list-words.js';
import { driveFailuresToday, evidenceToday } from './step-name.js';

/**
 * Default age threshold for the `never_claimed_idle` finding (issue #221) — 24 hours. Engine-
 * minted so detection never REQUIRES an operator-supplied threshold; callers (surfaces) may
 * override via `opts.idleThresholdMs`. This constant is THE resolution point for every surface —
 * only `realm run list --stuck` exposes an observer override (`--older-than`); get_run_state and
 * inspect take no override by design (agents don't tune detectors).
 */
export const DEFAULT_IDLE_THRESHOLD_MS = 24 * 60 * 60 * 1000;

/**
 * Q1 (#592) unit f1: default age threshold for the `owed_undriven` finding — one minute (GitHub
 * Actions' own pick-up window for a queued job). A run whose next work is the engine's and that has
 * not changed for this long is listed by `realm run list --stuck`; `--older-than` overrides it
 * together with {@link DEFAULT_IDLE_THRESHOLD_MS} (`opts.owedThresholdMs`).
 */
export const DEFAULT_OWED_THRESHOLD_MS = 60 * 1000;

/**
 * A single, typed run-health observation: the shared vocabulary every surface renders from.
 * @public
 */
export interface RunHealthFinding {
  kind:
    | 'never_claimed_idle'
    | 'drive_failing'
    | 'stale_claim'
    | 'wedged_gate_sibling'
    | 'capability_block'
    | 'terminal_pending_finalizer'
    // issue #279 (increment 2, PR-D, design record §9) — the #282 class + its adjacent classes.
    | 'terminal_with_stale_gate'
    | 'gate_corruption'
    | 'guard_awaiting_settlement'
    // issue #302 (disclosure gaps) — a completed seal that still carries failed_steps (designed
    // recovery behavior; see item 6 in the branch-conditioning table above).
    | 'completed_with_failed_steps'
    // issue #291: a live gate whose frozen enforce clock has expired but nothing has enacted it
    // yet — the "awaiting a drive" window the feature's own read-side finding names. NEVER a
    // reminder-overdue signal (the B1 negative pin: the notify clock has zero settlement
    // authority, so a reminder-overdue gate stays HEALTHY — see the module doc's honest-
    // admission rule).
    | 'gate_expired_awaiting_drive'
    // issue #316: one or more steps that DECLARED `structured_output: 'strict'` ran without it —
    // a degraded-assurance disclosure (outputs were still validated post-hoc, L1), never an
    // error. Excludes `external_agent`-attributed downgrades (an MCP-driven run's synthesized
    // stamp is never realm's own doing to report on) — see `findStructuredOutputDowngrades`.
    // issue #311: for a strict step that also declares tools this fires on EVERY run by design
    // (permanent `unsupported_context_tools` baseline for the OUTPUT dimension) — read the
    // reason list, not the finding's presence. See the detector's own scope notes.
    | 'structured_output_downgraded'
    // issue #508: an ELIGIBLE step (auto/agent, on a definition that was supplied) whose `trust`
    // value the engine will refuse at dispatch (VALIDATION_TRUST_VALUE) — see item 5b in the
    // branch-conditioning table above. Definition-gated, like `guard_awaiting_settlement`.
    | 'trust_value_invalid'
    // issue #729 (the operator-side stuck marker): the run cannot go on until its workflow is
    // corrected — a step it must run next is refused before its claim and nothing else can move
    // it. Definition-gated; found at any age. See item 5c in the branch-conditioning table above.
    | 'cannot_go_on'
    // Q1 (#592) unit f1 (G11): the run is in `running`, no step is in progress, the engine owes work
    // — a guard to decide or an `auto` step to run — and the run has not changed for the owed
    // threshold. Definition-gated, like `cannot_go_on`; a `--stuck` member.
    | 'owed_undriven'
    // issue #558 PR-T: this run's registered workflow copy cannot be read — missing, permission-
    // denied, a directory, empty, corrupt JSON, a legacy record, or a registry directory that
    // itself cannot be read. Fires on ANY run, live or terminal: the class is about the COPY, not
    // the phase. Supplied by the caller (`definitionError`) — this function never touches a store.
    | 'definition_unresolvable'
    // #715 (b) (02 §D.1, D6-3, D6-34, Amendment 7): this run's last write is stamped more than ε after
    // this reader's RAW reading — one of the two clocks is off (it cannot tell which). Fires on any
    // run, live or terminal. Not a `--stuck` member (RUN_HEALTH_STUCK_EXCLUDED); no act pointer.
    | 'record_stamped_ahead';
  /** The affected step, when the finding is step-scoped. Absent for `never_claimed_idle` — a
   *  run-level observation (no step is claimed at all). */
  step?: string;
  /** Programmatic-identifier style, stable, single-sourced from the underlying detector (e.g. the
   *  claim's own liveness state, or the capability block's own error code) — never a freshly
   *  invented sentence per finding. */
  reason: string;
  /** Age anchor (ISO timestamp) — the reader computes human-readable age from this; it is never
   *  pre-formatted here. `updated_at` for `never_claimed_idle` and `cannot_go_on` (the record's
   *  instant — no clock); the capability block's own `at` for `capability_block`. Absent for claim findings (no reliable claim-start timestamp is
   *  tracked anywhere in the run record — only a deadline, which is carried in `evidence`
   *  instead). REQUIRED for kind `never_claimed_idle`. */
  since?: string;
  /** Milliseconds idle, computed at the snapshot's `at`. REQUIRED (together with `since`) for kinds
   *  `never_claimed_idle` and `owed_undriven`; absent otherwise. */
  idle_ms?: number;
  /** Kind-specific supporting data — label-sufficient for every surface to render without
   *  reaching back into the run record: claim findings carry `{state, deadline}`; capability
   *  findings carry `{requirement, code}`; `never_claimed_idle` carries `{idle_threshold_ms}` and,
   *  when `opts.definition` was supplied, `{eligible_steps}`; `cannot_go_on` carries `{refused}` —
   *  each refused step's facts (`step`, `check`, `refusal`, and `param` / `precondition` when the
   *  engine has them) — nothing else; `owed_undriven` carries `{owed, owed_threshold_ms}` — the
   *  names of what the engine owes and the threshold applied. */
  evidence?: Record<string, unknown>;
}

/**
 * G-2-corruption detector (issue #279, increment 2, PR-D, design record §9/N9): a `settled` entry
 * recording a resolved gate (`outcome === 'gate'`) whose `token` equals the run's OWN live
 * `pending_gate.gate_id` — the both-match corruption `settleGateArms`'s lookup-first ordering
 * fail-safes against (NOOP, never RESOLVE — settlement.ts), but which then leaves `pending_gate`
 * permanently unclearable by normal means (exits: `settle_step` abort, or `realm run purge`).
 * Out-of-contract producer only (a real store honoring `settleStep`'s own atomicity can never
 * produce this); a run-health finding is the detection surface. Checked from BOTH branches of
 * {@link classifyRunHealth} (a live pending_gate can coexist with this corruption whether or not
 * the run has separately gone terminal).
 */
function findGateCorruption(run: ListedRecord): RunHealthFinding | undefined {
  if (run.pending_gate === undefined) return undefined;
  const gateId = run.pending_gate.gate_id;
  for (const [step, entry] of Object.entries(run.settled ?? {})) {
    if (entry.outcome === 'gate' && entry.token === gateId) {
      return {
        kind: 'gate_corruption',
        step,
        reason:
          'settled gate entry coexists with a live pending_gate bearing the same gate_id — ' +
          'store history divergent',
        evidence: { gate_id: gateId },
      };
    }
  }
  return undefined;
}

/**
 * issue #316: `structured_output_downgraded` — ONE aggregated finding per run (the #304 shape:
 * one finding carrying the list, never one per step), covering every `EvidenceSnapshot` in
 * `run.evidence` whose `diagnostics.structured_output.downgrade_reason` is present and is NOT
 * `'external_agent'`. That exclusion is LOAD-BEARING, not belt-and-braces: the three synthesized
 * stamps execution-loop.ts mints when a declared step arrives with no `stepMeta.structuredOutput`
 * at all (an external agent driving `execute_step` over MCP directly) all set
 * `sent: false, downgrade_reason: 'external_agent'` — without this exclusion, EVERY MCP-driven
 * declared run would fire this finding regardless of whether strict was ever actually attempted.
 *
 * Dedup'd per step: a step retried N times with the SAME reason across attempts contributes that
 * reason once; a step that saw DIFFERENT reasons across distinct attempts (e.g. `api_rejected_schema`
 * on attempt 1, `service_unavailable` on a retry) lists every distinct reason it saw, in
 * first-seen order — never conflated into one bucket, never silently dropped to "the last one".
 * Checked from BOTH branches of {@link classifyRunHealth}, mirroring {@link findGateCorruption}'s
 * own dual-branch pattern — a live run's evidence and a terminal run's evidence are read exactly
 * the same way; only WHERE the caller is standing differs.
 *
 * THREE scope notes an operator needs before reading this finding:
 *
 * 1. EXPECTED FIRE, not an anomaly. Every run of a step that declares `structured_output: strict`
 *    AND declares tools now fires this finding with `unsupported_context_tools`, on every run,
 *    permanently — that step's OUTPUT is produced on the tools path, which has no
 *    grammar-constrained submit call. It is a true statement about the output dimension, and it
 *    is a baseline, not a regression signal. Do not tune alerting on the finding's mere presence
 *    for such steps; look at the reason list.
 * 2. The finding is OUTPUT-dimension-first. The tool-ARGUMENTS dimension contributes exactly one
 *    marked literal, `tool_args:api_rejected_schema` (see the loop below). A tools step can be
 *    running strict successfully on most of its tools while this finding reports
 *    `unsupported_context_tools` — those are not in contradiction. Per-tool detail is deliberately
 *    NOT surfaced here (it belongs to `realm run inspect`/`export`); MCP pollers see this narrow
 *    finding only.
 * 3. (issue #313) A SECOND expected-fire baseline: a strict-declared step driven through an
 *    OpenAI-COMPATIBLE endpoint (`--base-url`) without the `--strict-base-url` attestation fires
 *    this finding on every run with `compat_endpoint`. Realm declined to send strict rather than
 *    send it into an endpoint that might accept and ignore it — a deliberate choice, correctly
 *    reported. Baseline, not regression; the operator remedy is either `--strict-base-url` (if
 *    the endpoint genuinely enforces strict) or a native endpoint. Note this is INCLUDED while
 *    `external_agent` is excluded, and the distinction is epistemic, not cosmetic: realm cannot
 *    KNOW what an external driver did, whereas compat is realm's own decision — the same footing
 *    as `unsupported_context_tools`, which is also included.
 */
function findStructuredOutputDowngrades(run: ListedRecord): RunHealthFinding | undefined {
  const reasonsByStep = new Map<string, Set<string>>();
  for (const entry of evidenceToday(run)) {
    const meta = entry.diagnostics?.structured_output;
    if (meta === undefined) continue;
    if (meta.downgrade_reason !== undefined && meta.downgrade_reason !== 'external_agent') {
      const reasons = reasonsByStep.get(entry.step_id) ?? new Set<string>();
      reasons.add(meta.downgrade_reason);
      reasonsByStep.set(entry.step_id, reasons);
    }
    // issue #311 — the NARROW tool-arguments widening. Only ONE class from the tool-args
    // dimension is admitted: `api_rejected_schema`, the event where the API actively REJECTED a
    // strict tool schema realm had assessed as eligible. That is the trigger #346 watches for,
    // and it is the only tool-args outcome an operator can act on. Everything else in
    // `tool_args.reasons` (`budget_excluded`, the eligibility verdict codes, the 503 labels) is
    // routine, expected, and would drown the finding — it stays visible via inspect/export.
    //
    // The literal is DIMENSION-MARKED (`tool_args:` prefix) so it can never be confused with the
    // step-OUTPUT reason of the same name, and so the #346 trigger greps cleanly against the
    // permanent `unsupported_context_tools` baseline every opted-in tools step now carries.
    for (const tool of meta.tool_args?.tools ?? []) {
      if (!(tool.reasons ?? []).includes('api_rejected_schema')) continue;
      const reasons = reasonsByStep.get(entry.step_id) ?? new Set<string>();
      reasons.add('tool_args:api_rejected_schema');
      reasonsByStep.set(entry.step_id, reasons);
    }
  }
  if (reasonsByStep.size === 0) return undefined;

  const steps = [...reasonsByStep.entries()].map(([step, reasons]) => ({
    step,
    reasons: [...reasons],
  }));
  const stepSummaries = steps.map((s) => `${s.step}: ${s.reasons.join(', ')}`);
  return {
    kind: 'structured_output_downgraded',
    reason:
      `${steps.length} step(s) requested strict structured output but ran without it ` +
      `(${stepSummaries.join('; ')}) — outputs were validated post-hoc (L1), not grammar-constrained`,
    evidence: { steps },
  };
}

/**
 * `drive_failing` (issue #401) — the run's last recorded drive attempt failed, and nothing has
 * happened since.
 *
 * WHY THE LAST-EVENT TEST. A drive failure is only news while it is still the latest thing that
 * happened to the run. If a sibling step settled afterwards, or a gate opened, the run moved on and
 * the failure is history — reporting it then would train an operator to ignore the finding, which
 * is how a watchdog dies. So the entry must be strictly newer than every other timestamped event,
 * floored at `created_at` so a fresh run with no evidence still fires (max of an empty set is
 * negative infinity, and without the floor a stale entry predating the run would fire too).
 *
 * The settled-step guard is the second half of the same idea: if the step the failure names has
 * since landed in completed/failed/skipped, the drive that failed was retried and resolved.
 *
 * Record-only by construction — no definition, no I/O — so `list --stuck`, which passes neither,
 * gets this finding for free.
 */
function findDriveFailing(snapshot: ListedSnapshot): RunHealthFinding | undefined {
  const { record: run, at: now } = snapshot;
  const field = run.drive_failures;
  const lastEntry = driveFailuresToday(run).at(-1);
  if (field === undefined || lastEntry === undefined) return undefined;
  if (run.terminal_state) return undefined;

  const lastAt = parseStamp(lastEntry.at) ?? NaN;
  // #715 (b) (02 §D.2, D6-15, D6-47): an entry that recorded what the run held when it was appended
  // fires while the run still holds exactly that — nothing recorded since, the same question open —
  // never by comparing stamps, so a frozen or stepped clock judges it right. An entry written before
  // #715 (b) carries neither: it is judged by the stamp order, and says so (`legacy_stamp_order`).
  const legacy = lastEntry.evidence_count === undefined;
  if (!legacy) {
    if (run.evidence.length !== lastEntry.evidence_count) return undefined;
    if (run.pending_gate?.gate_id !== lastEntry.gate_id) return undefined;
  }
  const floor = parseStamp(run.created_at) ?? NaN;
  const gateOpened =
    run.pending_gate !== undefined ? (parseStamp(run.pending_gate.opened_at) ?? NaN) : -Infinity;
  const lastEvidence = run.evidence.reduce(
    (max, snap) => Math.max(max, parseStamp(snap.completed_at) ?? NaN),
    -Infinity,
  );
  // NOTE the `<=`, and what it costs: a run created and failed inside the SAME MILLISECOND is
  // not reported, because its failure does not sort after its own creation instant. Real drives
  // spend far longer than a millisecond reaching a provider, so this is invisible in practice —
  // but an in-memory test that creates and fails in one tick will see no finding and should
  // separate the two rather than conclude the predicate is broken.
  if (legacy && lastAt <= Math.max(gateOpened, lastEvidence, floor)) return undefined;

  const settled = new Set([...run.completed_steps, ...run.failed_steps, ...run.skipped_steps]);
  if (settled.has(lastEntry.step)) return undefined;

  // #715 (b) (03 §B.2 A12, D6-70): the failure's age through the one formatter, at the snapshot's
  // reading, with its instant beside it; a stamp that does not parse prints no age.
  const agoWords = formatInstantWords(lastEntry.at, 'past_event', now);
  const ago = agoWords !== undefined ? ` ${agoWords}` : '';
  // The total suffix appears ONLY when the ring has rolled — otherwise it would repeat a number
  // the entries themselves already carry.
  const rolled = field.total > field.entries.length;
  const suffix = rolled ? `; ${String(field.total)} failures since ${field.first_failed_at}` : '';
  return {
    kind: 'drive_failing',
    step: lastEntry.step,
    reason: `the last drive attempt failed${ago} (${lastEntry.error_class}): ${lastEntry.message}${suffix}`,
    evidence: {
      step: lastEntry.step,
      error_class: lastEntry.error_class,
      at: lastEntry.at,
      total: field.total,
      first_failed_at: field.first_failed_at,
      // The discriminators reach the operator only if they travel — an operator debugging a
      // 429 storm needs the status and the Retry-After, not just "api_status".
      ...(lastEntry.last_observed_status !== undefined
        ? { last_observed_status: lastEntry.last_observed_status }
        : {}),
      ...(lastEntry.retry_after_observed_ms !== undefined
        ? { retry_after_observed_ms: lastEntry.retry_after_observed_ms }
        : {}),
      ...(lastEntry.declared_per_attempt_ms !== undefined
        ? { declared_per_attempt_ms: lastEntry.declared_per_attempt_ms }
        : {}),
      ...(lastEntry.derived_ceiling_ms !== undefined
        ? { derived_ceiling_ms: lastEntry.derived_ceiling_ms }
        : {}),
      // #715 (b) (02 §D.2, FW-4): an entry from before #715 (b) was judged by the stamp order.
      ...(legacy ? { basis: 'legacy_stamp_order' } : {}),
    },
  };
}

/**
 * The options of `classifyRunHealth`, the bag `classifyRecordHealth` takes.
 * @public
 */
export interface ClassifyRunHealthOptions {
  idleThresholdMs?: number;
  /** Q1 (#592) unit f1: the `owed_undriven` finding's age threshold; absent ⇒
   *  `DEFAULT_OWED_THRESHOLD_MS` (one minute). */
  owedThresholdMs?: number;
  definition?: WorkflowDefinition;
  /** issue #558 PR-T — the failure the CALLER got when it tried to resolve this run's
   *  workflow copy. Additive to the existing bag; absent ⇒ zero `definition_unresolvable`
   *  findings, never a crash. */
  definitionError?: { code: string; message: string; class?: string };
  /**
   * issue #625 PR-2a (decision C46): the CALLER's registry. With one, a step's `capability_block`
   * finding fires only when that registry lacks the step's requirement — a runner that has the
   * handler or adapter is not blocked by another runner's old marker. Absent ⇒ the record alone
   * decides (`inspect`, `--stuck`). The marker itself stays in `capability_blocks`.
   */
  registry?: ExtensionRegistry;
}

/**
 * Classifies a run's health into zero or more typed findings. Pure, read-only, definition-
 * optional, judged at the snapshot's `at` (#715 (b)). See the module doc above for the full branch-conditioning table
 * (design record §1, fold B1) and the honest-admission rule.
 * @public
 */
export function classifyRunHealth(
  // #715 (b) (D6-17): one snapshot — the record and the reading it is judged at; no default clock.
  // Gap 1, unit A0: a listing's snapshot too (every `Snapshot` is one).
  snapshot: ListedSnapshot,
  opts?: ClassifyRunHealthOptions,
): RunHealthFinding[] {
  // #715 (b) (02 §D.1): the stamped-ahead finding is about the record and the reader's clock, on
  // any run — after every other finding.
  const ahead = recordStampedAheadOf(snapshot);
  const findings = classifyRecordHealth(snapshot, opts);
  return ahead === undefined ? findings : [...findings, ahead];
}

/**
 * #715 (b) (02 §D.1, D6-3, D6-34, Amendment 7): `record_stamped_ahead` — the record's `updated_at`
 * lies more than ε after the reader's RAW reading `r`. Read off the snapshot alone: a store's read is
 * judged at `max(r, min(updated_at, r + ε))` (the store contract's `READ_AT_CAPPED`), so
 * `updated_at > at` ⇔ `updated_at − r > ε`, and then `r = at − ε`. A store whose reads do not cap
 * is not supported by this finding. Evidence: `{ record_updated_at, reader_at, delta_ms }`, the RAW
 * lead (never the capped one).
 */
export function recordStampedAheadOf(snapshot: ListedSnapshot): RunHealthFinding | undefined {
  const stamped = parseStamp(snapshot.record.updated_at);
  if (stamped === undefined || stamped <= snapshot.at.getTime()) return undefined;
  const readerMs = snapshot.at.getTime() - CLOCK_SKEW_EPSILON_MS;
  const deltaMs = stamped - readerMs;
  const seconds = Math.round(deltaMs / 1000);
  return {
    kind: 'record_stamped_ahead',
    reason: `this run's last write is stamped ${seconds} s after this reader's clock; ${recordStampedAheadSentence(deltaMs)}`,
    evidence: {
      record_updated_at: snapshot.record.updated_at,
      reader_at: new Date(readerMs).toISOString(),
      delta_ms: deltaMs,
    },
  };
}

/**
 * #715 (b) (02 §D.1, Amendment 7): the finding kinds that never select a run for
 * `realm run list --stuck` — each co-rides a run some other finding selects (or none), and carries no
 * `--stuck` label. Decided here, read by the CLI's selection.
 */
export const RUN_HEALTH_STUCK_EXCLUDED: ReadonlySet<RunHealthFinding['kind']> = new Set<
  RunHealthFinding['kind']
>([
  'completed_with_failed_steps',
  'structured_output_downgraded',
  'guard_awaiting_settlement',
  'trust_value_invalid',
  'record_stamped_ahead',
]);

/**
 * #715 (b) (02 §D.1, D6-26): every finding kind, as a list a program can walk (the `--stuck` law
 * cell reads it). Compile-checked against {@link RunHealthFinding}'s `kind`: a kind added there and
 * not here fails to build.
 */
export const RUN_HEALTH_KINDS = [
  'never_claimed_idle',
  'drive_failing',
  'stale_claim',
  'wedged_gate_sibling',
  'capability_block',
  'terminal_pending_finalizer',
  'terminal_with_stale_gate',
  'gate_corruption',
  'guard_awaiting_settlement',
  'completed_with_failed_steps',
  'gate_expired_awaiting_drive',
  'structured_output_downgraded',
  'trust_value_invalid',
  'cannot_go_on',
  'owed_undriven',
  'definition_unresolvable',
  'record_stamped_ahead',
] as const satisfies readonly RunHealthFinding['kind'][];
type MissingKind = Exclude<RunHealthFinding['kind'], (typeof RUN_HEALTH_KINDS)[number]>;
const _everyKindListed: [MissingKind] extends [never] ? true : MissingKind = true;
void _everyKindListed;

/** The run's findings but `record_stamped_ahead` — see {@link classifyRunHealth}. */
function classifyRecordHealth(
  snapshot: ListedSnapshot,
  opts?: ClassifyRunHealthOptions,
): RunHealthFinding[] {
  const { record: run, at: now } = snapshot;
  // issue #432: computed ONCE per classify call, ahead of every branch — the module's own D-3
  // disposal rule (module doc item 6, eligibility.ts:259-264) applies to every control-flow read
  // in this function, not just the completed_with_failed_steps check that already honored it. A
  // divergent store record (persisted run_phase disagreeing with what the record's OTHER fields
  // actually derive) must classify — and render — on the SAME truth; deriveRunPhase is pure and
  // throw-free on every record shape (terminal or not), so hoisting it above the terminal branch
  // costs nothing and lets all three consumers below (the terminal completed_with_failed_steps
  // check, the claim-kind fork, and never_claimed_idle) share one value that can never disagree
  // with itself.
  const derivedPhase = deriveRunPhase(run);

  /**
   * issue #558 PR-T — this run's registered workflow copy could not be resolved by the CALLER
   * (`opts.definitionError`). ONE builder, called on the LIVE path only (review fold C6): a
   * terminal run's copy matters only to `replay`/`drain`, which name the repair themselves, and
   * the finding's one remedy (`realm run abandon`) refuses a finished run — branch 1 therefore
   * returns without it, deliberately. Gate-waiting runs DO get it (review fold C13); the CLI's
   * `--stuck` label forks to `realm run inspect` for them.
   *
   * NOTE (audit divergence, round-2 N-B1): the design record's literal carries
   * `severity: 'warning'`. `RunHealthFinding` has NO `severity` field and none of the other kinds
   * sets one (TS2353, executed) — adding it is a decision about every kind, not a line in that
   * PR. The label and the `--stuck` selection ARE the signal.
   */
  const definitionUnresolvableFinding = (): RunHealthFinding | undefined => {
    const de = opts?.definitionError;
    if (de === undefined) return undefined;
    return {
      kind: 'definition_unresolvable',
      // Review fold R6: the composed sentence IS the reason — the kind names the class and
      // `evidence.code` carries the code; a "cannot be read (<code>): " prefix restated the
      // sentence's own first clause (three "cannot be read" in one line on the walk).
      reason: de.message,
      evidence: {
        workflow_id: run.workflow_id,
        code: de.code,
        ...(de.class !== undefined ? { class: de.class } : {}),
      },
    };
  };

  // Branch 1 — NARROWED first guard (issue #279, increment 1, PR-B, design record §6, explicitly
  // authorized): checked BEFORE the terminal short-circuit. A terminal run with a still-'pending'
  // finalizer_ledger entry gets EXACTLY these findings and returns immediately — no claim,
  // capability, or idle finding may leak through on a terminal run.
  if (run.terminal_state) {
    const pendingFindings: RunHealthFinding[] = [];
    for (const [name, entry] of Object.entries(run.finalizer_ledger ?? {})) {
      if (entry.status !== 'pending') continue;
      const isLeased = entry.lease_token !== undefined && entry.lease_deadline !== undefined;
      const leaseExpired = isLeased && (parseStamp(entry.lease_deadline!) ?? NaN) <= now.getTime();
      const reason = !isLeased ? 'never_leased' : leaseExpired ? 'lease_expired' : 'lease_held';
      pendingFindings.push({
        kind: 'terminal_pending_finalizer',
        step: name,
        reason,
        evidence: {
          rank: entry.rank,
          ...(entry.lease_deadline !== undefined ? { lease_deadline: entry.lease_deadline } : {}),
        },
      });
    }
    // issue #279 (increment 2, PR-D, design record §9): terminal-with-stale-gate — the #282
    // class's own surface. A terminal record that STILL carries a pending_gate is a grandfathered
    // (or mixed-fleet old-binary-written) record; purge is the disposal path.
    if (run.pending_gate !== undefined) {
      pendingFindings.push({
        kind: 'terminal_with_stale_gate',
        step: run.pending_gate.step_name,
        reason:
          'run is terminal but still carries a pending_gate (a grandfathered #282-class record)',
        evidence: { gate_id: run.pending_gate.gate_id },
      });
    }
    // G-2-corruption: checked here too — a terminal record can carry the same both-match
    // corruption a live run can (N9).
    const terminalGateCorruption = findGateCorruption(run);
    if (terminalGateCorruption !== undefined) pendingFindings.push(terminalGateCorruption);
    // issue #302 (disclosure gaps, item 6 above): a completed seal that still carries failed_steps
    // — designed recovery behavior, informational only. Keyed on the DERIVED phase (never the
    // persisted run_phase field, never the byte-equivalent direct terminal_reason check).
    if (derivedPhase === 'completed' && run.failed_steps.length > 0) {
      pendingFindings.push({
        kind: 'completed_with_failed_steps',
        reason:
          `completed with ${run.failed_steps.length} failed step(s): ${run.failed_steps.join(', ')} ` +
          `— fail-triggered finalizers do not run on a completed seal unless the workflow opts ` +
          `into the 'completed_with_failed_steps' trigger`,
        evidence: { failed_steps: run.failed_steps },
      });
    }
    // issue #316: structured_output_downgraded on the terminal path — the run is sealed, but its
    // permanent evidence still records any strict-downgrade that happened before it sealed. This
    // is the ONLY surface a downgrade on a run's final step reaches (get_run_state hard-zeroes
    // run_health on a terminal run, the frozen #279-R3 guard below — see the module doc).
    const terminalDowngrade = findStructuredOutputDowngrades(run);
    if (terminalDowngrade !== undefined) pendingFindings.push(terminalDowngrade);
    // issue #558 PR-T (review fold C6) — deliberately NOT minted here: a terminal run's copy
    // matters only to `replay` and `drain`, which name the repair themselves, and the finding's
    // one remedy (`realm run abandon`) refuses a finished run (executed: an already-abandoned run
    // kept a --stuck row whose printed remedy was the one already applied — the fresh walk's T5).
    if (pendingFindings.length > 0) return pendingFindings;
    // terminal ∧ no pending ledger entries ∧ not completed-with-failed-steps ∧ no recorded
    // structured-output downgrade ⇒ [] (byte-identical to pre-#279 behavior for every OTHER class
    // of terminal record).
    return [];
  }

  const idleThresholdMs = opts?.idleThresholdMs ?? DEFAULT_IDLE_THRESHOLD_MS;
  const owedThresholdMs = opts?.owedThresholdMs ?? DEFAULT_OWED_THRESHOLD_MS;
  const findings: RunHealthFinding[] = [];

  // Branch 2 — claim findings (subsumes list.ts's pre-#221 wedgedNonGatedClaims).
  for (const c of classifyInProgressClaims(snapshot)) {
    if (c.state === 'healthy') continue;
    if (c.step === run.pending_gate?.step_name) continue; // the open-gate claim is never a wedge
    // issue #432: `derivedPhase`, never `run.run_phase` — the D-3 disposal rule (module doc item
    // 6, eligibility.ts:259-264).
    findings.push({
      kind: derivedPhase === 'gate_waiting' ? 'wedged_gate_sibling' : 'stale_claim',
      step: c.step,
      reason: c.state,
      // #729 CW-3a: a leased claim's lease fact beside its state (axis 14: a fact)
      evidence: {
        state: c.state,
        deadline: c.deadline,
        // Q1 (#592) unit f2: why there is no time limit, only where there is none.
        ...(c.deadline_absent !== undefined ? { deadline_absent: c.deadline_absent } : {}),
        ...(c.lease !== undefined ? { lease: c.lease } : {}),
      },
    });
  }

  // Branch 3 — capability findings (findCapabilityBlockedSteps already self-suppresses a stale
  // marker whose step has since settled, via its own eligibility cross-check).
  for (const b of findCapabilityBlockedSteps(run)) {
    // decision C46: a caller whose registry has the requirement is not blocked by the marker.
    if (opts?.registry?.has(b.requirement.kind, b.requirement.name) === true) continue;
    findings.push({
      kind: 'capability_block',
      step: b.step,
      reason: b.code,
      since: b.at,
      evidence: { requirement: b.requirement, code: b.code },
    });
  }

  // issue #279 (increment 2, PR-D, design record §9): G-2-corruption on the non-terminal path too
  // — a live pending_gate can coexist with the same both-match corruption a terminal record can.
  const gateCorruption = findGateCorruption(run);
  if (gateCorruption !== undefined) findings.push(gateCorruption);

  // issue #316: structured_output_downgraded on the live path too — this is the run-health
  // watchdog scenario the issue was filed for: a poller sees the downgrade WHILE the run is still
  // in flight, via get_run_state's run_health + its warning line, without waiting for a terminal
  // seal (which, per the module doc, get_run_state never surfaces run_health for at all).
  const structuredOutputDowngrade = findStructuredOutputDowngrades(run);
  if (structuredOutputDowngrade !== undefined) findings.push(structuredOutputDowngrade);

  // issue #401: drive_failing — the run's last drive attempt failed and nothing has happened
  // since. Deliberately NOT exclusive with `never_claimed_idle`: from 24h onward a
  // failed-then-silent run legitimately trips both, and suppressing either would hide a fact.
  const driveFailing = findDriveFailing(snapshot);
  if (driveFailing !== undefined) findings.push(driveFailing);

  // issue #291: gate_expired_awaiting_drive — record-fields-only (never the definition), fires
  // for BOTH an enactable gate AND a finding-only one (expires_at present, on_expiry absent) —
  // the finding-only payload names its own disposition as 'finding_only' rather than omitting
  // the finding entirely (a finding-only gate is STILL awaiting a human drive; the operator
  // should still see it). Unreachable on a terminal record by construction (the terminal branch,
  // above, returns before this line is ever reached).
  if (
    run.pending_gate !== undefined &&
    run.pending_gate.expires_at !== undefined &&
    now.getTime() >= (parseStamp(run.pending_gate.expires_at) ?? NaN)
  ) {
    const overdueMs = now.getTime() - (parseStamp(run.pending_gate.expires_at) ?? NaN);
    findings.push({
      kind: 'gate_expired_awaiting_drive',
      step: run.pending_gate.step_name,
      reason:
        run.pending_gate.on_expiry !== undefined
          ? `gate expired — awaiting enactment of the declared ${run.pending_gate.on_expiry}`
          : 'gate expired — finding-only (no on_expiry declared), awaiting a human response',
      evidence: {
        gate_id: run.pending_gate.gate_id,
        expires_at: run.pending_gate.expires_at,
        overdue_ms: overdueMs,
        disposition: run.pending_gate.on_expiry ?? 'finding_only',
      },
    });
  }

  // issue #279 (increment 2, PR-D, design record §9, N8's surface), renamed by issue #625: a guard
  // that is eligible and has not been settled. findEligibleGuardSteps ALREADY self-filters both a
  // terminal run and an open gate (eligibility.ts), so no extra gating is needed beyond requiring
  // a definition. The sentence states the record's fact and nothing about what will settle it —
  // the finding fires on runs that never had a gate, and no later call is promised.
  if (opts?.definition !== undefined) {
    for (const guardName of findEligibleGuardSteps(opts.definition, run)) {
      findings.push({
        kind: 'guard_awaiting_settlement',
        step: guardName,
        reason: `guard '${guardName}' is eligible and has not been settled`,
      });
    }
  }

  // issue #508 (module doc item 5b): trust_value_invalid — intersected with ELIGIBILITY
  // (findEligibleSteps), never a whole-definition scan. findEligibleSteps already returns []
  // for a terminal run or an open gate, and never includes a guard/finalizer step name at all
  // (eligibility.ts), so this loop naturally satisfies every cell the finding needs: a bad step
  // not yet reachable on a fresh run contributes nothing, and a guard's own declared (and
  // engine-ignored) trust value is never named here.
  if (opts?.definition !== undefined) {
    for (const stepName of findEligibleSteps(opts.definition, run)) {
      const stepDef = opts.definition.steps[stepName];
      if (classifyStepTrust(stepDef?.execution, stepDef?.trust) === 'refuse') {
        // issue #508 (final correction): this finding's `reason` is now `buildTrustRefusal`
        // (types/workflow-definition.ts) — the same composer L1 (yaml-loader.ts), L2
        // (execution-loop.ts), and the protocol briefing (generator.ts) all use, so this surface
        // can no longer silently fall back to the generic "not a recognized value" text while
        // the others name a service-trust confusion or the human_notified tombstone by their own
        // arm. `stepDef!` is sound: `findEligibleSteps` never returns a guard/finalizer step
        // name (eligibility.ts), so `stepDef.execution` is always 'auto' or 'agent' here.
        const move = moveCommandOf(run, opts.definition);
        findings.push({
          kind: 'trust_value_invalid',
          step: stepName,
          reason: buildTrustRefusal({
            kind: stepDef!.execution,
            value: stepDef!.trust,
            step: stepName,
            surface: 'finding',
            ...(move !== undefined ? { move } : {}),
          }),
          evidence: { trust: stepDef!.trust },
        });
      }
    }
  }

  // issue #729 (module doc item 5c): cannot_go_on — PR-0's one predicate decides; the phase and
  // in-progress conjuncts only spare the composition on a run that is plainly not stuck (an
  // open question, a step in flight). `step` is the first refused step in definition order (the
  // order the ways list them in); `reason` its check; `evidence.refused` every refused entry's
  // facts, whole — what every surface renders from.
  if (
    opts?.definition !== undefined &&
    derivedPhase === 'running' &&
    run.in_progress_steps.length === 0
  ) {
    // Gap 1, unit A0: the ways engine judges a full record; a listing's is given as one to judge.
    const composed = composeWaysAt(recordToJudge(run), now, {
      definition: opts.definition,
      ...(opts.registry !== undefined ? { registry: opts.registry } : {}),
      // #922: this pure classifier has no store; `cannotGoOnUntilCorrected` reads no reclaim way, so
      // whether the store keeps claims does not change its answer.
      persistsClaims: false,
      lease_facts: snapshot.lease_facts,
    });
    if (cannotGoOnUntilCorrected(composed)) {
      const refused = composed.unavailable.filter(
        (u): u is Extract<Unavailable, { code: 'refused_before_claim' }> =>
          u.verb === 'run_step' && u.code === 'refused_before_claim',
      );
      // The predicate holds only with a step refused before its claim, so `refused` is never
      // empty here — the predicate is the one judge (no second check that could hide it).
      const first = refused[0]!;
      findings.push({
        kind: 'cannot_go_on',
        step: first.facts.step,
        reason: first.facts.check,
        since: run.updated_at,
        evidence: { refused: refused.map((u) => ({ ...u.facts })) },
      });
    }
    // Q1 (#592) unit f1 (G11): owed_undriven — the same composition decides. Its `advance` way is
    // offered iff `describePending(…).owed` is non-empty (ways.ts `advanceWayOf`), with the caller's
    // registry: a step whose handler that registry lacks is not owed (capability), and a step
    // `realm agent` must run never is. A `running` run owes no expiry (an expiry is owed only while a
    // question is open, which derives `gate_waiting`), so every owed item names a step. No command in
    // the reason: the act pointer is the CLI's label, as for `cannot_go_on`.
    const advance = composed.ways.find((w): w is AdvanceWay => w.verb === 'advance');
    const owed = (advance?.owed ?? []).flatMap((o) => ('step' in o ? [o.step] : []));
    const unchangedMs = now.getTime() - (parseStamp(run.updated_at) ?? NaN);
    if (owed.length > 0 && unchangedMs >= owedThresholdMs) {
      const agoWords = formatInstantWords(run.updated_at, 'past_event', now);
      findings.push({
        kind: 'owed_undriven',
        step: owed[0]!,
        reason:
          `the engine owes ${quotedNames(owed, NAMES_SHOWN)}` +
          (agoWords !== undefined ? `, and the run last changed ${agoWords}` : ''),
        since: run.updated_at,
        idle_ms: unchangedMs,
        evidence: { owed, owed_threshold_ms: owedThresholdMs },
      });
    }
  }

  // Branch 4 — never_claimed_idle (the #221 class). since/idle_ms/evidence.idle_threshold_ms are
  // REQUIRED on this finding. issue #432: `derivedPhase`, never `run.run_phase` — the D-3 disposal
  // rule (module doc item 6, eligibility.ts:259-264).
  if (
    derivedPhase === 'running' &&
    run.in_progress_steps.length === 0 &&
    now.getTime() - (parseStamp(run.updated_at) ?? NaN) >= idleThresholdMs
  ) {
    findings.push({
      kind: 'never_claimed_idle',
      reason: 'parked with no claimed step, idle',
      since: run.updated_at,
      idle_ms: now.getTime() - (parseStamp(run.updated_at) ?? NaN),
      evidence: {
        idle_threshold_ms: idleThresholdMs,
        ...(opts?.definition !== undefined
          ? { eligible_steps: findEligibleSteps(opts.definition, run) }
          : {}),
      },
    });
  }

  // issue #558 PR-T — every LIVE run, gate-waiting included (review folds C6 + C13): a
  // gate-waiting run whose copy cannot be read is stuck in the strongest sense — its gate cannot
  // be answered — and a sweep must find it (the fresh walk's T13). The CLI's --stuck label forks
  // for it (`realm run inspect`, whose sentence carries the repair and the answer command, never
  // `abandon`, which refuses a gate-waiting run). get_run_state alone leaves gate-waiting runs
  // out: its frozen `awaiting_human` branch never reads the definition (#331).
  const liveDefinitionFinding = definitionUnresolvableFinding();
  if (liveDefinitionFinding !== undefined) findings.push(liveDefinitionFinding);

  return findings;
}
