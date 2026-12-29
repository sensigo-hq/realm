// list command — displays all runs in the store, sorted by most recent first.
import chalk from 'chalk';
import { Command } from 'commander';
import {
  parseStamp,
  classifyRunHealth,
  RUN_HEALTH_STUCK_EXCLUDED,
  deriveRunPhase,
  RUN_PHASES,
  DEFAULT_IDLE_THRESHOLD_MS,
  DEFAULT_OWED_THRESHOLD_MS,
  type FailedAttemptStore,
  computeGateDueState,
  reminderScheduleOf,
  reminderScheduleWords,
  formatInstantWords,
  instantText,
  modelWaitNow,
  probeClassOf,
  shellWord,
  evidenceToday,
} from '@sensigo/realm';
import type {
  RunStore,
  RunPhase,
  RunHealthFinding,
  FailedAttemptReadResult,
  WorkflowDefinition,
} from '@sensigo/realm';
import { parseDuration } from '../lib/parse-duration.js';
import { RUN_PHASE_WORDS, writerCtx } from '../output/writer.js';
import { openCliHome } from '../lib/home.js';
import { outboundWords, readOutboundRows, rowsOfOneQuestion } from '../lib/outbound-words.js';
// Gap 1, unit A0: the listing that reads no model call's text.
import {
  heldVersionHash,
  scanListedRuns,
  type ListedRecord,
  type ListedSnapshot,
} from '@sensigo/realm';

/** Returns a chalk-coloured phase label — `phase` is the caller's already-DERIVED value (issue
 *  #279, increment 2, PR-C — D-3 leg vi: render sweep), never a raw `run.run_phase` read here.
 *  #729 PR-3 correction 3 (H-8): the phase is realm's own word, printed whole (a span around the
 *  word only, inside its colour). */
function colorState(phase: RunPhase): string {
  const word = writerCtx().word(phase, RUN_PHASE_WORDS);
  if (phase === 'completed') return chalk.green(word);
  if (phase === 'failed' || phase === 'abandoned') return chalk.red(word);
  if (phase === 'gate_waiting') return chalk.cyan(word);
  return chalk.yellow(word);
}

/**
 * Formats a threshold duration for the `--stuck` header, e.g. `24h`, `30d`, `10m`, `0m`. Whole-
 * unit only — matches the granularity `parseDuration`/`--older-than` itself accepts (d|h|m), so
 * every value this can ever be called with round-trips exactly.
 */
function formatThreshold(ms: number): string {
  if (ms === 0) return '0m';
  if (ms % 86_400_000 === 0 && ms >= 2 * 86_400_000) return `${ms / 86_400_000}d`;
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  return `${Math.round(ms / 60_000)}m`;
}

/**
 * Renders one finding's `--stuck` label — EXCLUSIVELY from the finding's own kind/evidence, never
 * by re-deriving from the run record (issue #221 [S4]: line format otherwise UNCHANGED except
 * appended labels — this is what keeps CS1's reapers parsing the same shape). `never_claimed_idle`
 * has no step-scoped label of its own (its presence is already implied by the run showing up in
 * the list at all, with `idle:` shown) — returns `undefined`, filtered out by the caller.
 */
export function renderFindingLabel(f: RunHealthFinding): string | undefined {
  switch (f.kind) {
    case 'stale_claim':
    case 'wedged_gate_sibling':
      return `${f.step}=${f.reason}`;
    case 'capability_block': {
      const req = f.evidence?.['requirement'] as { kind: string; name: string } | undefined;
      return req !== undefined ? `${f.step}: needs ${req.kind} '${req.name}'` : undefined;
    }
    // issue #406: an expired gate. The disposition is what an operator acts on — whether the
    // declared enactment is coming, or whether only a human response ends this. The producer
    // always supplies one (`on_expiry ?? 'finding_only'`), so the typeof guard is armor against a
    // corrupt record rather than doubt about the contract: a raw interpolation of a non-string
    // would ship `gate_expired([object Object])` on the very records this surface exists for.
    // The step is interpolated unguarded because `pending_gate.step_name` is a REQUIRED string
    // (run-record.ts) — unlike drive_failing, which can fire before any step is selected.
    case 'gate_expired_awaiting_drive': {
      const raw = f.evidence?.['disposition'];
      const disposition = typeof raw === 'string' ? raw : 'unknown';
      // The pointer is keyed on the LITERAL `finding_only`, never on "not abort/settle_default".
      // `unknown` is the armor branch above — an out-of-contract record — and prescribing a verb
      // against one is a claim the engine cannot back. issue #625 PR-2a (decision C106): the two
      // dispositions the engine carries out name the command that carries them out now —
      // `realm run advance` (C95) — never `respond`, whose answer the expiry would beat.
      const pointer =
        disposition === 'finding_only'
          ? ' (realm run respond)'
          : disposition === 'settle_default' || disposition === 'abort'
            ? ' (realm run advance)'
            : '';
      return `${f.step}=gate_expired(${disposition})${pointer}`;
    }
    // issue #406: a settled gate entry coexisting with a live pending_gate of the same id. This
    // kind IS the out-of-contract-store detection surface, so the step guard is load-bearing
    // here in a way it is not for the other two: a corrupt empty settled key must not render a
    // bare leading `=`. Detail lives in evidence/inspect; the label's job is the cause name.
    case 'gate_corruption':
      return f.step !== undefined && f.step !== ''
        ? `${f.step}=gate_corruption`
        : 'gate_corruption';
    // issue #406: a terminal record still carrying a pending_gate. Points at the recovery verb
    // directly, like terminal_pending_finalizer's `(realm run drain)`.
    //
    // The pointer is TRUE end-to-end, checked rather than assumed: purge keys on the DERIVED
    // phase (purge.ts's header invariant), so a grandfathered stale-gate record derives terminal
    // and is never refused as "still gate_waiting"; the store's only refusals are
    // no_longer_terminal and drain_pending, neither keyed on pending_gate. One nuance the label
    // has no room for: if the gate step's claim still lingers in `in_progress_steps` the record
    // classifies claim_unknown_age, which a BATCH purge skips with a warning — the single-id path
    // needs `--force` to delete (its dry-run selects and reports either way).
    case 'terminal_with_stale_gate':
      return `${f.step}=stale_gate (realm run purge)`;
    // issue #729 (the operator-side stuck marker): the step and the check that refused it, in the
    // house grammar. The residual group below appends the `inspect` pointer, which names the way
    // out (R9) — the label is built from the finding's own facts only (the #221 S4 rule).
    case 'cannot_go_on':
      return `${f.step}=cannot_go_on(${f.reason})`;
    // Q1 (#592) unit f1 (G11): the engine owes the step and nothing has driven the run for the owed
    // threshold. The residual group below appends the `advance` pointer, the command that runs it.
    case 'owed_undriven':
      return `${f.step}=owed_undriven`;
    // These kinds carry no --stuck label, and issue #406 settled why for each — this is a
    // decision, not a status quo. `never_claimed_idle` IS the listing reason itself; the
    // threshold header already says it, and a per-step label would restate the line.
    // `guard_awaiting_settlement` and `trust_value_invalid` (issue #508) reach `listRuns` since
    // issue #729 (the probe's parsed definition is passed), but both are EXCLUDED from --stuck
    // selection (the filter below): a guard awaiting settlement has `advance` offered, and once
    // nothing has driven it for the owed threshold `owed_undriven` co-fires and labels the line
    // (Q1 #592 unit f1) — and a refused trust value makes the run `cannot_go_on`, whose label
    // carries the line. `completed_with_failed_steps` and `structured_output_downgraded` are EXCLUDED too
    // (issues #302/#316). Each of the four can only co-ride a run selected by some other finding,
    // which renders its own label, so a label here would never be the reason a reader is looking
    // at the line.
    case 'never_claimed_idle':
    case 'guard_awaiting_settlement':
    case 'completed_with_failed_steps':
    case 'structured_output_downgraded':
    case 'trust_value_invalid':
    case 'record_stamped_ahead': // #715 (b) (02 §D.1, Amendment 7): a clock skew does not stop a run.
      return undefined;
    // issue #279 (increment 1, PR-B): a terminal run with an undrained finalizer — points at the
    // recovery verb directly in the label (appended-segment style; see the dedicated kind-filter
    // group below for the group header this label's segment rides in).
    case 'terminal_pending_finalizer':
      return `${f.step}=${f.reason} (realm run drain)`;
    // issue #401: the drive died and nothing has happened since. The step prefix appears only
    // when there IS a step — a pre-step-selection failure rendering as a bare leading `=` is a
    // rendering bug, not a convention.
    case 'drive_failing': {
      const errorClass = f.evidence?.['error_class'];
      const label = `drive_failing(${typeof errorClass === 'string' ? errorClass : 'unknown'})`;
      return f.step !== undefined && f.step !== '' ? `${f.step}=${label}` : label;
    }
    // issue #558 PR-T — the class, then the way out. `evidence.class` is the probe's own class
    // when there was one, the closure's word for the parse/legacy classes otherwise.
    case 'definition_unresolvable': {
      const cls = f.evidence?.['class'];
      // Review fold C15: a WORD or `unknown`, never the error CODE — the slot C2 exists to keep
      // human (the audit's contradiction question: the closure's non-WorkflowError escape carried
      // no class and this fallback printed `(ENGINE_INTERNAL)` one arm over).
      const which = typeof cls === 'string' ? cls : 'unknown';
      return `definition_unresolvable (${which})`;
    }
    default: {
      // Ride-along (boy-scout, not the reported problem): an exhaustiveness guard. A future
      // finding kind now fails to COMPILE here instead of silently rendering nothing — which is
      // how a finding reaches an operator's screen as absence rather than as news.
      const _exhaustive: never = f.kind;
      return _exhaustive;
    }
  }
}

/** Cap on the appended validation-summary text (issue #219) — keeps a `--stuck` line readable
 *  even for a long Ajv `message`/`instancePath`. Ellipsis-truncated, never hard-cut without
 *  signalling truncation (mirrors `inspect.ts`'s `formatSummary` convention). */
const MAX_CAUSE_SUMMARY_CHARS = 80;

/**
 * Renders the `--stuck` cause-attribution segment (issue #219) from a `FailedAttemptStore` read —
 * pure and unit-testable in isolation from `listRuns`/the filesystem. `''` for the empty case (no
 * records — the CLI-driven / genuinely-parked-between-drives case), which the caller
 * appends as a no-op — cause is NEVER fabricated. Non-empty results are ALWAYS prefixed with the
 * same `'  '` two-space separator the claim/capability label groups use, so callers can
 * unconditionally `line += renderCauseSegment(result)`.
 *
 * `capped` renders the count as a `≥N×` FLOOR, never a claimed-exact count — #183's
 * append-and-stop ceiling means later attempts were silently dropped at write time, so `N` alone
 * would understate. The summary is built from the LATEST record (the last one in append order)
 * and its FIRST `validation_error_summary` entry only — omitted entirely when that array is empty
 * (a validation failure with no Ajv detail, or a non-validation `error_code`).
 */
export function renderCauseSegment(result: FailedAttemptReadResult): string {
  if (result.records.length === 0) return '';
  const latest = result.records[result.records.length - 1]!;
  const countLabel = `${result.capped ? '≥' : ''}${result.records.length}×`;

  let summary = '';
  const firstEntry = latest.validation_error_summary[0];
  if (firstEntry !== undefined) {
    const path = firstEntry.instancePath.length > 0 ? firstEntry.instancePath : '(root)';
    summary = ` — ${path} ${firstEntry.keyword}: ${firstEntry.message}`;
    if (summary.length > MAX_CAUSE_SUMMARY_CHARS) {
      summary = `${summary.slice(0, MAX_CAUSE_SUMMARY_CHARS)}…`;
    }
  }

  return `  rejected: ${countLabel} (${latest.step_id}: ${latest.error_code}${summary})`;
}

/**
 * issue #558 PR-T — what the `--stuck` definition probe reports per workflow id: a typed failure
 * (which becomes a `definition_unresolvable` finding), `uninspected` for a copy over the listing
 * cap (which becomes the stderr footer and NEVER a finding — an unread copy is a check that did not
 * run, not a broken copy; review fold C4), or (issue #729) the parsed definition, which the
 * classifier judges the run's ways with.
 */
export type StuckDefinitionProbe =
  | { code: string; message: string; class?: string }
  | { uninspected: { bytes: number; capBytes: number } }
  // issue #729: the copy parsed — the definition itself, kept for `classifyRunHealth` (no
  // second read: the probe already parsed it).
  | { definition: WorkflowDefinition };

/** One probe per workflow and version a run is held to (none: the current copy). */
const probeKeyOf = (run: ListedRecord): string =>
  `${run.workflow_id}\0${heldVersionHash(run) ?? ''}`;

/**
 * Lists runs from the store, sorted by updated_at descending.
 * @param workflowId        Optional filter — only show runs from this workflow.
 * @param store             Store holding run records.
 * @param statusFilter      Optional filter — only show runs with this run_phase.
 * @param stuck             Show only runs with a typed run-health finding (issue #221).
 * @param idleThresholdMs   `--older-than` (issue #221): when given, the age gate of BOTH age-gated
 *                          findings, `never_claimed_idle` and `owed_undriven` (Q1 #592 unit f1);
 *                          absent, each keeps its default (`DEFAULT_IDLE_THRESHOLD_MS`, 24h;
 *                          `DEFAULT_OWED_THRESHOLD_MS`, 1m). `0` lists every such run at any age.
 * @param failedAttemptStore Explicit injection (issue #219) for `--stuck` cause attribution —
 *                          deliberately NOT derived from `store` (no structural typing/duck-typed
 *                          `runsDirPath` probing on the `RunStore` interface, which stays plain
 *                          and untouched). The caller (the CLI action, from the home it opened)
 *                          passes it in; `undefined` means best-effort skip — no cause attribution
 *                          — never a crash. `listRuns` never constructs one itself.
 * @param workflowProbe     issue #558 PR-T: the `--stuck` definition probe (the caller holds the
 *                          registrar); see {@link StuckDefinitionProbe}. #616 PR-2c c5b: awaited
 *                          once per distinct workflow and held version, one after another, before
 *                          any run is judged. `undefined` ⇒ zero findings, no footer.
 * @returns                 Formatted output string.
 */
export async function listRuns(
  workflowId: string | undefined,
  store: RunStore,
  statusFilter?: RunPhase,
  stuck?: boolean,
  idleThresholdMs?: number,
  failedAttemptStore?: FailedAttemptStore,
  workflowProbe?: (workflowId: string, hash?: string) => Promise<StuckDefinitionProbe | undefined>,
): Promise<string> {
  // #616 PR-2c c4: every page of the store's scan, of one workflow when one is given.
  // Gap 1, unit A0: listed, so no model call's text is read.
  const snapshots: ListedSnapshot[] = [];
  const filter = workflowId === undefined ? {} : { workflow: workflowId };
  for await (const page of scanListedRuns(store, filter, { pageSize: 1000 })) {
    for (const item of page.items) if (item.kind === 'run') snapshots.push(item.run);
  }
  const runs = snapshots.map((s) => s.record);
  // #715 (b) (D6-17, D-26): each row is judged at its own snapshot's `at`.
  const atOf = new Map(snapshots.map((s) => [s.record.id, s.at]));
  // #729 CW-1b part 2: each row's snapshot whole, with the lease facts the store attached.
  const snapshotOf = new Map(snapshots.map((s) => [s.record.id, s]));
  const effectiveIdleThresholdMs = idleThresholdMs ?? DEFAULT_IDLE_THRESHOLD_MS;
  // Q1 (#592) unit f1: one flag, two defaults — `--older-than` sets both limits when given.
  const effectiveOwedThresholdMs = idleThresholdMs ?? DEFAULT_OWED_THRESHOLD_MS;
  // The listing's first line names the limits it applied: the one value given, or both defaults.
  const thresholdWords =
    idleThresholdMs !== undefined
      ? formatThreshold(idleThresholdMs)
      : `${formatThreshold(effectiveIdleThresholdMs)}; owed work ${formatThreshold(effectiveOwedThresholdMs)}`;

  let filtered = runs;
  const findingsByRun = new Map<string, RunHealthFinding[]>();
  // issue #558 PR-T (review fold C4): copies over the listing cap, by workflow id — the footer.
  const uninspected = new Map<string, { bytes: number; capBytes: number; runs: number }>();
  if (stuck === true) {
    // #616 PR-2c c5b: the probe is awaited once per distinct workflow and version a run is held to
    // (none: the current copy), one call after another, before any run is judged; each run's
    // judgement reads its own version's answer.
    const probes = new Map<string, StuckDefinitionProbe | undefined>();
    if (workflowProbe !== undefined) {
      for (const r of runs) {
        const key = probeKeyOf(r);
        if (!probes.has(key))
          probes.set(key, await workflowProbe(r.workflow_id, heldVersionHash(r)));
      }
    }
    filtered = runs.filter((r) => {
      // issue #221: classifyRunHealth is the SAME shared predicate get_run_state/inspect (the
      // OTHER two READ surfaces) derive from — no drift. issue #729: with the definition the probe
      // parsed (no second read), so a run that cannot go on is found at any age.
      //
      // Note: `realm run reclaim` is a separate, independent consumer of the underlying record
      // facts (settle sets, capability_blocks, reclaim-audit evidence) — it does NOT call this
      // function; see its own classifyNoActiveClaim discriminator in reclaim-step.ts.
      // issue #558 PR-T: the 7th parameter (the #219 injection precedent) — `listRuns` holds no
      // registrar, so the --stuck action constructs the probe and passes it; `undefined` ⇒ zero
      // `definition_unresolvable` findings, never a crash.
      const probed = probes.get(probeKeyOf(r));
      if (probed !== undefined && 'uninspected' in probed) {
        const entry = uninspected.get(r.workflow_id) ?? { ...probed.uninspected, runs: 0 };
        entry.runs += 1;
        uninspected.set(r.workflow_id, entry);
      }
      const definitionError = probed !== undefined && 'code' in probed ? probed : undefined;
      const definition =
        probed !== undefined && 'definition' in probed ? probed.definition : undefined;
      const findings = classifyRunHealth(snapshotOf.get(r.id)!, {
        idleThresholdMs: effectiveIdleThresholdMs,
        owedThresholdMs: effectiveOwedThresholdMs,
        ...(definitionError !== undefined ? { definitionError } : {}),
        ...(definition !== undefined ? { definition } : {}),
      });
      if (findings.length > 0) findingsByRun.set(r.id, findings);
      // issue #302: a completed run is not stuck — deliberately INVERTS the
      // terminal_pending_finalizer precedent (which selects AND labels). A run whose entire
      // finding set is completed_with_failed_steps is excluded from --stuck; the FULL array is
      // still stored above, so a run selected for some OTHER co-occurring finding still renders
      // that finding's own label (completed_with_failed_steps itself has none — the
      // terminal_with_stale_gate/gate_corruption no-label precedent).
      //
      // issue #316: structured_output_downgraded joins the SAME exclusion — a degraded-assurance
      // disclosure is not a "stuck" symptom either. MORE load-bearing than the #302 conjunct: that
      // kind is terminal-only (a completed run was already excluded from --stuck's live-run scan
      // by other means), but this kind fires on LIVE runs too — without this exclusion, a
      // perfectly healthy in-flight run that merely downgraded strict on one step would
      // misreport as --stuck.
      //
      // issue #729: `guard_awaiting_settlement` and `trust_value_invalid` join the exclusion now
      // that the definition is passed — neither has a label, and a guard awaiting settlement has
      // `advance` offered (selected alone, it would print a silent line at age 0). A refused trust
      // value selects the run through `cannot_go_on`, which co-fires and is labelled.
      //
      // #715 (b) (02 §D.1, Amendment 7): the excluded kinds are core's one set, `record_stamped_ahead`
      // among them (a clock skew does not stop a run).
      return findings.some((f) => !RUN_HEALTH_STUCK_EXCLUDED.has(f.kind));
    });
  } else if (statusFilter !== undefined) {
    // issue #279 (increment 2, PR-C — D-3 leg vi): filter on the DERIVED phase, never the
    // persisted one — a grandfathered terminal-with-stale-gate record (the #282 class) must
    // never falsely match `--status gate_waiting`.
    filtered = runs.filter((r) => deriveRunPhase(r) === statusFilter);
  }

  // issue #558 PR-T (review fold C4) — the listing cap's disclosure. A copy over the cap was
  // never read, so nothing is KNOWN about it: it is not a finding (a finding claims the run needs
  // action — the fresh walk executed a VALID 5 MB copy rendered as `definition_unresolvable`
  // with `realm run abandon` as its remedy), it is a check that did not run, stated (the #553
  // `checks not run` shape) — on stderr, so the row shape CS1's reapers parse stays untouched,
  // and BEFORE the empty-list early return: a run listed for nothing else still has its copy named.
  // Review fold C18 (walk 4): ONE line per definition, only facts and pasteable commands — the
  // earlier "its runs are listed here only for some other finding" sat beside a list with none of
  // them in it, and two definitions on one line degraded the commands to an `<id>` placeholder.
  if (uninspected.size > 0) {
    for (const [id, u] of uninspected) {
      const capMb = Math.round(u.capBytes / (1024 * 1024));
      const one = u.runs === 1;
      console.error(
        `⚠ workflow definition ${id} (${(u.bytes / (1024 * 1024)).toFixed(1)} MiB, ${u.runs} run${one ? '' : 's'}) ` +
          `was not inspected by --stuck (over the ${capMb} MiB listing cap): ` +
          `${one ? 'this run was' : 'these runs were'} not checked for a broken definition or for whether it can go on; ` +
          `realm run list --workflow ${shellWord(id)} lists ${one ? 'it' : 'them'}, ` +
          `realm workflow validate --registered ${shellWord(id)} reads the copy.`,
      );
    }
  }

  // Review fold C20 (walk 5): the stdout verdict says when the sweep was partial — the ⚠ lines
  // are stderr, and a reader of stdout alone was handed an unqualified clean bill of health for
  // a store whose over-cap copies were never inspected. No positional word: stderr may be gone.
  // Review fold C22 (walk 6): the ids ride the stdout verdict too — a stdout-only reader had a
  // count and no way to learn WHICH definitions (the ⚠ lines are stderr).
  const skipped =
    uninspected.size > 0
      ? `; ${uninspected.size} definition${uninspected.size === 1 ? '' : 's'} not inspected: ${[...uninspected.keys()].join(', ')}`
      : '';

  if (filtered.length === 0) {
    const scope = workflowId !== undefined ? ` for workflow '${workflowId}'` : '';
    if (stuck === true) {
      return `No stuck runs found${scope} (threshold ${thresholdWords}${skipped}).`;
    }
    return `No runs found${scope}.`;
  }

  filtered.sort((a, b) => (parseStamp(b.updated_at) ?? NaN) - (parseStamp(a.updated_at) ?? NaN));

  const lines: string[] = [];
  if (stuck === true) {
    lines.push(`Stuck runs (threshold ${thresholdWords}${skipped}):`);
  }
  for (const run of filtered) {
    // issue #279 (increment 2, PR-C — D-3 leg vi): derive ONCE per run, used for both the
    // colored state label and the gate-line suppression below.
    const derivedPhase = deriveRunPhase(run);
    const state = colorState(derivedPhase);
    // #715 (b) (03 §B.2 A7): the stored UTC instant, as stored — never the host's local zone.
    const updated = run.updated_at;
    const steps = new Set(
      evidenceToday(run)
        .filter((e) => e.kind !== 'gate_response')
        .map((e) => e.step_id),
    ).size;
    let line = `${chalk.dim(run.id)}  ${chalk.bold(run.workflow_id)} v${run.workflow_version}  ${state}  ${updated}  ${steps} step(s)`;
    const snap = snapshotOf.get(run.id)!;
    for (const step of run.in_progress_steps) {
      const wait = modelWaitNow(snap, step);
      if (wait === undefined) continue;
      const until = Date.parse(wait.until);
      line += `  ${step} waits for its model${snap.at.getTime() <= until ? ` until ${instantText(until)}` : ', on its last try'}`;
    }
    if (stuck === true) {
      // Show how long the run has been parked (idle age since last update) — #715 (b) (03 §B.2 A7):
      // through the one formatter, at this row's reading, with the instant beside it.
      const idleWords = formatInstantWords(run.updated_at, 'past_event', atOf.get(run.id)!);
      if (idleWords !== undefined) line += `  idle: ${idleWords}`;
      // issue #221 correction: restore main's TWO-GROUP join (an undisclosed deviation in the
      // original round) — claim-based labels first, capability labels second (classifyRunHealth
      // already emits findings in that order), each group internally ', '-joined, each appended
      // with its OWN leading '  ' only when non-empty. The S4 rail is "line format otherwise
      // UNCHANGED" — a single flattened, comma-joined list (the original round's shape) is a
      // different wire format than main's, which CS1's reapers parse.
      const findings = findingsByRun.get(run.id) ?? [];
      const claimLabels = findings
        .filter((f) => f.kind === 'stale_claim' || f.kind === 'wedged_gate_sibling')
        .map(renderFindingLabel)
        .filter((l): l is string => l !== undefined);
      if (claimLabels.length > 0) {
        line += `  ${claimLabels.join(', ')}`;
      }
      const capabilityLabels = findings
        .filter((f) => f.kind === 'capability_block')
        .map(renderFindingLabel)
        .filter((l): l is string => l !== undefined);
      if (capabilityLabels.length > 0) {
        line += `  ${capabilityLabels.join(', ')}`;
      }
      // issue #279 (increment 1, PR-B): a THIRD kind-filter group, appended-segment style — same
      // pattern as claimLabels/capabilityLabels above, NOT routed through #219's
      // renderCauseSegment (that one is FailedAttemptStore-sourced — a different mechanism; this
      // is classifyRunHealth-sourced, like the two groups above it).
      // issue #401: a FOURTH kind-filter group, same appended-segment pattern — classifyRunHealth-
      // sourced like the three above it, deliberately NOT #219's renderCauseSegment channel.
      const driveFailingLabels = findings
        .filter((f) => f.kind === 'drive_failing')
        .map(renderFindingLabel)
        .filter((l): l is string => l !== undefined);
      if (driveFailingLabels.length > 0) {
        line += `  ${driveFailingLabels.join(', ')}`;
      }
      const pendingFinalizerLabels = findings
        .filter((f) => f.kind === 'terminal_pending_finalizer')
        .map(renderFindingLabel)
        .filter((l): l is string => l !== undefined);
      if (pendingFinalizerLabels.length > 0) {
        line += `  ${pendingFinalizerLabels.join(', ')}`;
      }
      // issue #406: the three gate-shaped causes, in ONE group so their findings-array order
      // survives to the line. A terminal both-match record fires stale_gate then gate_corruption,
      // and that order is part of what a reader (or a reaper parsing this line) sees.
      const gateCauseLabels = findings
        .filter(
          (f) =>
            f.kind === 'gate_expired_awaiting_drive' ||
            f.kind === 'gate_corruption' ||
            f.kind === 'terminal_with_stale_gate',
        )
        .map(renderFindingLabel)
        .filter((l): l is string => l !== undefined);
      if (gateCauseLabels.length > 0) {
        line += `  ${gateCauseLabels.join(', ')}`;
      }
      // issue #558 PR-T — the RESIDUAL group, and the reason it exists: `renderFindingLabel` is
      // `never`-exhaustive, but the five hard-coded groups above are NOT — a kind in none of them
      // renders NO label at all (selected and silent, executed on main). This group takes every
      // kind the groups above did not, so a new kind is visible the day it is labelled. The run id
      // is in scope HERE, which is what lets the label carry an executable remedy.
      const groupedKinds = new Set<RunHealthFinding['kind']>([
        'stale_claim',
        'wedged_gate_sibling',
        'capability_block',
        'drive_failing',
        'terminal_pending_finalizer',
        'gate_expired_awaiting_drive',
        'gate_corruption',
        'terminal_with_stale_gate',
      ]);
      const residualLabels = findings
        .filter((f) => !groupedKinds.has(f.kind))
        .map((f) =>
          f.kind === 'definition_unresolvable' || f.kind === 'cannot_go_on'
            ? // issue #729: `cannot_go_on` points at `inspect` too — it prints the refusal and the
              // three ways out (correct and register, then advance; or abandon).
              // A gate-waiting run cannot be abandoned (abandon-run.ts refuses it) — its copy
              // must be repaired before the gate can be answered, and `inspect` carries that
              // sentence with the path and the answer command (review fold C13).
              // R9 (walk 2): EVERY live run points at `inspect` — the surface that names the repair,
              // the consequence AND the way out. `abandon` as the selection line's only act sent a
              // walker to destroy a run whose copy was one chmod away (and `abandon`'s own text then
              // named a command that does not exist). A gate-waiting run pointed here already (C13).
              `${renderFindingLabel(f) ?? ''} (realm run inspect ${run.id})`
            : f.kind === 'owed_undriven'
              ? // Q1 (#592) unit f1: the one command that runs what the engine owes.
                `${renderFindingLabel(f) ?? ''} (realm run advance ${run.id})`
              : renderFindingLabel(f),
        )
        .filter((l): l is string => l !== undefined && l !== '');
      if (residualLabels.length > 0) {
        line += `  ${residualLabels.join(', ')}`;
      }
      // issue #219: cause attribution, appended LAST — best-effort, per-run (one run's failed-attempt
      // read failure never aborts the rest of the list). `records.length === 0` (no throw) means
      // absence — the CLI-driven / parked-between-drives case — renders nothing
      // (renderCauseSegment returns '', a no-op append). A genuine read() throw is a DIFFERENT,
      // visible outcome — never conflated with absence (issue #183) and never silently swallowed
      // into the empty rendering.
      if (failedAttemptStore !== undefined) {
        try {
          const result = await failedAttemptStore.read(run.id);
          line += renderCauseSegment(result);
        } catch {
          line += '  cause: unavailable';
        }
      }
    } else if (derivedPhase === 'gate_waiting' && run.pending_gate !== undefined) {
      // issue #279 (increment 2, PR-C — D-3 leg vi): keyed on the DERIVED phase — no live-looking
      // gate line on a terminal run carrying a stale/leftover pending_gate (the #282 class).
      // #715 (b) (03 §B.2 A8, A9): the opening's age and the expiry through the one formatter, at this
      // row's reading, each with its instant beside it.
      const rowAt = atOf.get(run.id)!;
      const openedWords = formatInstantWords(run.pending_gate.opened_at, 'past_event', rowAt);
      line += `  gate: ${run.pending_gate.step_name}${openedWords !== undefined ? ` opened ${openedWords}` : ''}`;
      // issue #291 (Deliverable 7): the EXPIRED marker + next-reminder-due annotation — the SAME
      // shared computeGateDueState derivation get_run_state/inspect also read from, off the
      // frozen record fields only (never the definition — definition-free by construction here).
      const due = computeGateDueState(run.pending_gate, rowAt);
      if (due.expired) {
        const expiredWords = formatInstantWords(run.pending_gate.expires_at!, 'deadline', rowAt);
        if (expiredWords !== undefined) line += `  ${expiredWords}`;
      }
      // #715 (b) (02 §D.3, Amendment 9): the authored reminder SCHEDULE, from the one core function,
      // at this row's reading — never "due" or "overdue": no send is recorded on the run.
      const reminders = reminderScheduleOf(snapshotOf.get(run.id)!);
      if (reminders !== undefined) line += `  ${reminderScheduleWords(reminders, rowAt)}`;
      // #597 D1b: what the store's outbound ledger recorded, at this row's reading; a read that
      // throws adds nothing to this row.
      const outboundRows = await readOutboundRows(store, run.id);
      if (outboundRows !== undefined) {
        // Correction 1: the open question's rows only.
        const ofQuestion = rowsOfOneQuestion(outboundRows, run.pending_gate.gate_id);
        const words = outboundWords(ofQuestion, rowAt, true);
        if (words.reminders !== undefined) line += `  reminders: ${words.reminders}`;
        if (words.escalation !== undefined) line += `  escalation: ${words.escalation}`;
      }
    }
    lines.push(line);
  }

  return lines.join('\n');
}

export const listCommand = new Command('list')
  .description('List all runs, sorted by most recent first')
  .option('--workflow <id>', 'Filter by workflow ID')
  .option('--status <phase>', `Filter by run phase (${RUN_PHASES.join(', ')})`)
  .option(
    '--stuck',
    'Show only runs with a health finding (realm run inspect names it) — among them a run that cannot go on until its workflow is corrected, at any age, and an open run idle past --older-than; ' +
      `these findings do not select a run: ${[...RUN_HEALTH_STUCK_EXCLUDED].join(', ')}`,
  )
  .option(
    '--older-than <duration>',
    // Q1 (#592) unit f1: both age-gated findings, both defaults (from core's constants).
    'With --stuck: how long a run must have been unchanged to be listed for the two age-gated ' +
      `findings — the never-claimed-idle check (default ${formatThreshold(DEFAULT_IDLE_THRESHOLD_MS)}) ` +
      `and the owed-undriven check (default ${formatThreshold(DEFAULT_OWED_THRESHOLD_MS)}); one value ` +
      "sets both (e.g. 24h, 7d). '0m' lists every such run regardless of age; bare '0' is rejected — " +
      "use '0m'. Distinct from 'realm run reclaim --older-than', which is a deadline-margin add-on " +
      'for auto-reclaim selection, not an idle-age threshold.',
  )
  .action(
    async (opts: { workflow?: string; status?: string; stuck?: boolean; olderThan?: string }) => {
      // #616 PR-2a (iii): the one door, opened once; the registry is built on its first use (only
      // under --stuck, as before).
      const home = await openCliHome();
      const store = home.runStore;
      // issue #219: explicit injection — handed on ONLY for --stuck; the door's failed-attempt store
      // sits in the SAME runsDir the run store persists to.
      const failedAttemptStore = opts.stuck === true ? home.failedAttemptStore : undefined;

      // issue #558 PR-T — the --stuck probe closure. The 4 MB parse cap lives HERE and NOWHERE
      // else: `get()` stays uncapped (#552's door B, its Resolution). #616 PR-2c c5b: the registry
      // reads under the cap (`getCapped`, either registry); `listRuns` calls this once per workflow
      // and version a run is held to.
      let workflowProbe:
        ((workflowId: string, hash?: string) => Promise<StuckDefinitionProbe>) | undefined;
      if (opts.stuck === true) {
        const { WorkflowError, STUCK_DEFINITION_PARSE_CAP_BYTES } = await import('@sensigo/realm');
        const wfStore = home.workflowStore;
        workflowProbe = async (workflowId, hash): Promise<StuckDefinitionProbe> => {
          try {
            const read = await wfStore.getCapped(
              workflowId,
              STUCK_DEFINITION_PARSE_CAP_BYTES,
              hash,
            );
            // Over the cap: zero bytes parsed. A #557 bomb is NAMED by its size, never parsed — and
            // never JUDGED: an unread copy is a check that did not run, not a broken copy (the fresh
            // walk executed a VALID 5 MB copy listed as `definition_unresolvable` with `realm run
            // abandon` as its remedy). `listRuns` turns this into the stderr footer, not a row.
            // issue #729: a read copy is kept — the classifier judges the run's ways with it.
            return 'over' in read
              ? {
                  uninspected: {
                    bytes: read.over.bytes,
                    capBytes: STUCK_DEFINITION_PARSE_CAP_BYTES,
                  },
                }
              : { definition: read.definition };
          } catch (err) {
            // Narrowed with `instanceof` — never duck-typed on `err.code` (house rule). A
            // non-WorkflowError escape (a TOCTOU remnant) is reported, never a crash.
            if (err instanceof WorkflowError) {
              // The class slot on the --stuck line holds a WORD for every class (executed: a
              // corrupt copy rendered `(RESOURCE_FORMAT_INVALID)` beside `(missing)`) — the
              // parse and legacy classes carry no probe class, so the closure names them.
              // The probe class is read through core's `probeClassOf` (review fold R1) — one
              // reader of that slot, never a second hand-narrowing. #616 PR-2c c5b: a workflow that
              // is not registered is `missing` on either registry (the JSON registry's probe class).
              const word =
                probeClassOf(err) ??
                (err.code === 'STATE_WORKFLOW_NOT_FOUND'
                  ? 'missing'
                  : err.code === 'RESOURCE_FORMAT_INVALID'
                    ? 'corrupt'
                    : err.code === 'STATE_LEGACY_FORMAT'
                      ? 'legacy'
                      : // #627 W (W-r2): a copy a later Realm registered.
                        err.code === 'STATE_NEWER_FORMAT'
                        ? 'newer'
                        : undefined);
              return {
                code: err.code,
                message: err.message,
                ...(word !== undefined ? { class: word } : {}),
              };
            }
            return {
              code: 'ENGINE_INTERNAL',
              message: err instanceof Error ? err.message : String(err),
              class: 'unknown',
            };
          }
        };
      }

      if (opts.stuck === true && opts.status !== undefined) {
        console.error('--stuck cannot be combined with --status.');
        process.exit(1);
      }
      if (opts.olderThan !== undefined && opts.stuck !== true) {
        console.error('--older-than is only valid with --stuck.');
        process.exit(1);
      }

      let idleThresholdMs: number | undefined;
      if (opts.olderThan !== undefined) {
        try {
          idleThresholdMs = parseDuration(opts.olderThan);
        } catch (err) {
          console.error(err instanceof Error ? err.message : String(err));
          process.exit(1);
        }
      }

      let statusFilter: RunPhase | undefined;
      if (opts.status !== undefined) {
        if (!RUN_PHASES.includes(opts.status as RunPhase)) {
          console.error(
            `Invalid --status value '${opts.status}'. Valid values: ${RUN_PHASES.map((p) => writerCtx().word(p, RUN_PHASE_WORDS)).join(', ')}`,
          );
          process.exit(1);
        }
        statusFilter = opts.status as RunPhase;
      }

      try {
        const output = await listRuns(
          opts.workflow,
          store,
          statusFilter,
          opts.stuck,
          idleThresholdMs,
          failedAttemptStore,
          workflowProbe,
        );
        console.log(output);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    },
  );
