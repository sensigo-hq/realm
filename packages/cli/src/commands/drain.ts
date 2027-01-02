// drain command — post-commit finalizer recovery + operator void (issue #279, increment 1, PR-B).
//
// `realm run drain <run-id> [--force]` / `--all [--force]` / `--void <finalizer>`: dry-run is the
// DEFAULT (draining executes extension/handler code — the same reclaim posture as `realm run
// reclaim`'s own per-step/--force split). Loads project extensions (the respond.ts precedent) so
// a real drain fires REAL handlers, not the built-in default registry alone.
import { Command } from 'commander';
import type {
  RunRecord,
  RunStore,
  WorkflowRegistrar,
  WorkflowDefinition,
  ExtensionRegistry,
  EvidenceSnapshot,
  EngineEvidenceParams,
  SettlementResult,
  Attributed,
  ComposedWays,
  Snapshot,
} from '@sensigo/realm';
import {
  CLI_COMMANDS,
  advanceNeedsWords,
  cannotGoOnLines,
  heldEntriesOf,
  heldWithoutDefinitionLine,
  writerHost,
} from './ways-renderer.js';
import { TAKEN_UP, stepsTakenBack } from '../lib/holder-render.js';
import { drivePlaceholders } from '../lib/steps-to-come.js';
import {
  parseStamp,
  describePending,
  owedList,
  owedWords,
  respondWayOfGate,
  composeWaysAt,
  sentenceEnd,
  type PendingView,
  WorkflowError,
  applySettlement,
  overdueOf,
  deriveRunPhase,
  getWorkflowForRun,
  describeGuardLines,
  guardEndingOf,
  // issue #625 PR-2a (F1): how long ago a gate expired — core's one duration formatter (seconds
  // under a minute, never `0m`).
  formatInstantWords,
  shellWord,
  pendingCleanupLine,
  pendingCleanupWay,
  replacedBuiltInLines,
  writtenSnapshot,
} from '@sensigo/realm';
import { loadProjectExtensions } from '../extensions/load-project-extensions.js';
import { notLoadedLine, type ForRun } from '../extensions/run-code.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { setSettingsDoor } from '../lib/settings-in.js';
import { agentReadyReason, inFlightReasons } from './run-advance.js';
import { RUN_PHASE_WORDS, exitProcess, writerCtx } from '../output/writer.js';
import { relayIfLogged } from '../output/relay.js';
import { openCliHome } from '../lib/home.js';
// Gap 1, unit A0: the listing that reads no model call's text.
import { scanListedRuns, type ListedRecord, type ListedSnapshot } from '@sensigo/realm';

/**
 * issue #558 PR-C: ONE mint, rendered by BOTH surfaces that can find nothing to drain — the
 * dry-run's empty-ledger arm and `--force`'s arm (b) (a pass that leased nothing and left nothing
 * pending). `Drained run` must mean a drain happened; an abandoned run mints no ledger at all, so
 * saying it after abandon has just told the operator no finalizer will ever run is a second lie in
 * two lines.
 */
const nothingToDrain = (runId: string): string =>
  `Run '${runId}' has no pending finalizers. Nothing to drain.`;

/**
 * issue #558 PR-C (walk 2): the way out of a NON-terminal run, named from the record. `abandon`
 * refuses a run carrying a LIVE gate (`pending_gate` — the same predicate, never the persisted
 * label), so pointing such a run at `abandon` named a command that would fail on the next line.
 * ONE mint, rendered by both non-terminal refusals. Three arms:
 *
 * - no gate: `abandon` ends the run.
 * - a gate whose time limit has passed and that declares `on_expiry`: the command that acts is
 *   this one with `--expired` (reached only when the caller left `--expired` out — with it, the
 *   dry run reports the gate and `--force` enacts it, and neither prints this sentence).
 * - any other gate: answer it first. The answer can end the run in its own write — it completes
 *   the workflow when the gate was its last open step, and (issue #625) it settles the guards
 *   behind the gate, any of which can end the run; `abandon` then refuses ("already terminal").
 *   The sentence therefore names `abandon` only for a run that is still open after the answer.
 */
/**
 * decision C205: the way on of a run that has not ended, owes the engine nothing and has no step
 * that cannot run — the ready line for an agent step (the drive), else one line per step in flight
 * in another program (#922 P2-2: its state and what frees it, from its composed entry); empty when
 * neither. The same words `realm run advance` and `realm run respond` print. With no definition
 * read (`composed` absent), the held steps get the dry run's line in place of theirs.
 */
const waysOnWithoutEngineWork = (
  runId: string,
  run: RunRecord,
  composed: ComposedWays | undefined,
  pending: OwedView | undefined,
): string[] => {
  if (composed === undefined || pending === undefined) {
    const held = run.in_progress_steps.some((s) => s !== run.pending_gate?.step_name);
    return held ? [heldWithoutDefinitionLine(runId, writerCtx())] : [];
  }
  const drive = drivePlaceholders(pending.workflow, run);
  const ready = agentReadyReason(runId, pending.agent_steps, undefined, drive);
  // decision C212: each line ends with its command — no full stop.
  if (ready !== undefined)
    return [sentenceEnd(`${ready.charAt(0).toUpperCase()}${ready.slice(1)}`)];
  // #729 CW-5c: with the steps a `realm agent` drive takes back, from this read (the refusal's, or
  // the one after `--expired`).
  const takesBack = stepsTakenBack(run, pending.workflow, heldEntriesOf(composed));
  return inFlightReasons(composed, undefined, takesBack, drive).map((reason) =>
    sentenceEnd(reason),
  );
};

/**
 * The way out of a run that has not ended, as lines: the first follows `… — nothing to drain. ` on
 * the refusal's own line, each other is a line of its own. Decision C212: a command ends its line —
 * no punctuation follows it.
 */
/** The run's view with the workflow it was read from (F15: each refused step's way out reads it). */
type OwedView = PendingView & { workflow: WorkflowDefinition };

/**
 * Issue #923 (decision C33): drain loads no project code, so it cannot know whether the program that
 * runs `realm run advance` has the code an owed step needs. The words of the composed `advance`
 * way's condition (`advanceNeedsWords`, the one producer), as `, <words>` before the owed line's
 * `:`; `''` when it has none.
 */
const needsClause = (composed: ComposedWays | undefined): string => {
  const advance = composed?.ways.find((w) => w.verb === 'advance');
  const words =
    advance !== undefined && advance.verb === 'advance' ? advanceNeedsWords(advance) : '';
  return words === '' ? '' : `, ${words}`;
};

const wayOutOf = (
  runId: string,
  snap: Snapshot,
  // #922: whether the store keeps claims (a held step's reclaim way is offered only then).
  persistsClaims: boolean,
  pending?: OwedView,
): string[] => {
  const { record: run, at: now } = snap;
  const gate = run.pending_gate;
  if (gate === undefined) {
    // decision C64: when nothing can run from here, each engine step that cannot run and the way
    // out — core's lines (`correct the workflow …` for a refusal before the claim).
    // #729 PR-0 (A-10): the CLI renderer's lines over the ways core composes — composed once, with
    // no registry (an observer, C33), for this reply's lines.
    const composed =
      pending === undefined
        ? undefined
        : composeWaysAt(run, now, {
            definition: pending.workflow,
            persistsClaims,
            lease_facts: snap.lease_facts,
          });
    const cannotGoOn =
      composed === undefined
        ? []
        : cannotGoOnLines(composed, runId, deriveRunPhase(run), writerCtx());
    if (cannotGoOn.length > 0) return [cannotGoOn.join(' ')];
    // issue #625 PR-2a (decision C7): with engine work owed, the way on is `advance` — `abandon`
    // stays the alternative, never the only way out named.
    if (pending !== undefined && pending.owed.length > 0) {
      // decision C207: with several owed, where the call stops — never a promise that all run.
      const { steps, until } = owedWords(pending);
      // issue #923: the code an owed step needs, before the `:` (`needsClause`).
      return [
        `To run ${steps} the engine owes (${owedList(pending)})${until}${needsClause(composed)}: realm run advance ${runId}`,
        `To end the run instead: realm run abandon ${runId}`,
      ];
    }
    // decision C205: an agent step ready — the drive; a step in flight in another program — wait
    // for it. Each with the way out beside it.
    const goOn = waysOnWithoutEngineWork(runId, run, composed, pending);
    return goOn.length > 0
      ? [...goOn, `To end the run instead: realm run abandon ${runId}`]
      : [`To end the run: realm run abandon ${runId}`];
  }
  const expiry = classifyGateExpiry(run, now);
  if (expiry.kind === 'enactable') {
    return [
      `Its gate ${expiry.words}. To see what the expiry ` +
        `will do: realm run drain ${runId} --expired`,
      `To carry it out: realm run drain ${runId} --expired --force`,
    ];
  }
  // decision C206: the one answer command (`--choice <one of: a, b>`, or the one choice). Decision
  // C211 (walk c14 W1-2): after the answer, `respond` names what the run owes next — `advance`, the
  // drive, or nothing when the answer ended the run — and `abandon` is the way to end it then (it
  // refuses a run that waits on a question).
  return [
    `To go on, answer its question first: ${CLI_COMMANDS.respond(respondWayOfGate(runId, gate), undefined, writerHost())}`,
    `The answer can end the run by itself; if it does not, realm run respond names what the run ` +
      `owes next, and realm run abandon ${runId} ends it.`,
  ];
};

/**
 * Issue #291 ([F5] `drain --expired` opt-in flag): classifies a run's `pending_gate` against the
 * frozen enforce clock — pure, `now`-injectable. `'none'`/`'not_expired'` mean nothing to show;
 * `'finding_only'` (expires_at present, on_expiry absent) is listed but never acted on;
 * `'enactable'` carries the frozen disposition drain would enact under `--force`.
 */
export type GateExpiryClass =
  | { kind: 'none' }
  | { kind: 'not_expired' }
  | { kind: 'finding_only'; overdueMs: number; words: string }
  | {
      kind: 'enactable';
      disposition: 'settle_default' | 'abort';
      overdueMs: number;
      words: string;
    };

export function classifyGateExpiry(run: ListedRecord, now: Date): GateExpiryClass {
  const gate = run.pending_gate;
  if (gate === undefined || gate.expires_at === undefined) return { kind: 'none' };
  // #715 (b) (D-25): through core's one deadline reader. An unparseable `expires_at` is never past
  // (nothing is carried out on a deadline the record does not state readably) — it used to read as
  // NaN and fall through to `enactable`.
  const overdue = overdueOf(gate.expires_at, now);
  if (overdue === undefined || 'absent' in overdue) return { kind: 'not_expired' };
  const overdueMs = overdue.ms;
  // #715 (b) (03 §B.2 B2-B5): the expiry in words through the one formatter, at the same reading —
  // `EXPIRED 2m ago (2026-10-27T13:58:07Z)`; the deadline parsed above, so the words are there.
  const words = formatInstantWords(gate.expires_at, 'deadline', now)!;
  if (gate.on_expiry === undefined) return { kind: 'finding_only', overdueMs, words };
  return { kind: 'enactable', disposition: gate.on_expiry, overdueMs, words };
}

/**
 * Issue #291 ([F5]/[F4]): enacts an expired, enactable gate through the store's `settleStep`
 * (`expire_gate`; #715 (b): the one path — the store's own clock decides it is due). Returns the
 * resulting run (unchanged on a benign refusal/race) and whether it actually applied.
 */
async function enactGateExpiry(
  runStore: RunStore,
  definition: WorkflowDefinition,
  run: ListedRecord,
): Promise<{
  run: RunRecord;
  at: Date;
  snapshot: Snapshot;
  applied: boolean;
  guardLines: string[];
}> {
  const gateId = run.pending_gate!.gate_id;
  const outcome = await runStore.settleStep(run.id, { kind: 'expire_gate', gateId }, definition);
  // issue #625: the expiry's write also settled the guards its default made eligible — the ending
  // sentence and its `Reason:` when one ended the run, otherwise a passed line per guard.
  // #715 (b): with the write's reading — what follows judges the run at it.
  return {
    run: outcome.run,
    at: outcome.at,
    // #729 CW-1b part 2: the write's run with the lease facts the store attached.
    snapshot: writtenSnapshot(outcome.run, outcome.at, outcome.lease_facts),
    applied: outcome.applied,
    guardLines: describeGuardLines(outcome),
  };
}

/** issue #625: what an expired gate's frozen disposition enacts, naming the choice a
 *  `settle_default` settles — `settle_default 'reject'` / `abort`. */
function describeEnactment(run: RunRecord, disposition: 'settle_default' | 'abort'): string {
  const choice = run.pending_gate?.default_choice;
  return disposition === 'settle_default' && choice !== undefined
    ? `settle_default '${choice}'`
    : disposition;
}

/**
 * issue #625: what `--force` would do to this run's guards, one clause per guard — PREDICTED by
 * running the same pure transform the store's `settleStep` runs, and never persisted (the record
 * and its version are untouched). Empty when the expiry would settle no guard, or when the
 * prediction cannot be made.
 */
function predictExpiryGuards(definition: WorkflowDefinition, run: RunRecord, now: Date): string[] {
  if (run.pending_gate === undefined) return [];
  let predicted: SettlementResult;
  try {
    // #715 (b) (D-19): the pure transform at the reading the run was judged at.
    predicted = applySettlement(
      run,
      { kind: 'expire_gate', gateId: run.pending_gate.gate_id },
      definition,
      { at: now, cascadeGuards: true },
    );
  } catch {
    return [];
  }
  if (!predicted.applied || predicted.guards === undefined) return [];
  const ending = guardEndingOf(predicted);
  return predicted.guards.map((g) => {
    if (ending === undefined || g.step !== ending.step) return `guard '${g.step}' would pass`;
    const reason = ending.reason !== undefined ? ` (${ending.reason})` : '';
    return ending.outcome === 'abort'
      ? `guard '${g.step}' would then abort the run${reason}`
      : ending.outcome === 'resolution_error'
        ? `guard '${g.step}' would then fail the run${reason}`
        : `guard '${g.step}' would pass and complete the run`;
  });
}

// issue #279 (increment 1, PR-B): NO top-level VALUE import from `@sensigo/realm` in THIS file —
// but that alone is NOT sufficient, and this comment corrects an earlier (wrong) assumption to
// that effect. `loadProjectExtensions` (above) itself has a top-level VALUE import of
// `@sensigo/realm` (adapters, createDefaultRegistry, etc.) — so merely *statically* importing
// anything from this module (e.g. a test file's `import { drainCommand } from './drain.js'`)
// ALREADY evaluates `@sensigo/realm`'s module graph, including JsonFileStore's module-load-time
// `DEFAULT_RUNS_DIR = join(homedir(), ...)` capture — BEFORE any test's `beforeEach` can override
// `$HOME`. Confirmed by direct observation: an isolated `vitest run` of a $HOME-override test
// exercising `drainCommand.parseAsync(...)` silently read/wrote the REAL `~/.realm/runs`, not the
// test's temp dir (both the seeding store and drainCommand's internal store resolved to the same
// frozen-wrong default — internally consistent, so the test still "passed" while polluting real
// user data). The FIX is architectural, not import-ordering: `runDrainAction` below takes
// `runStore`/`workflowStore`/the three `@sensigo/realm` runtime values it needs as EXPLICIT
// parameters (mirrors resume.ts's `resumeRun`) — tests call it directly with an explicitly-dired
// store, never through `drainCommand.parseAsync`'s default-store construction. Only
// `drainCommand`'s own `.action()` (real CLI use) still does the dynamic `@sensigo/realm` import
// and constructs the real defaults.
//
// issue #285 (2026-08-13): the paragraph above is now HISTORICAL, not current — this comment adds
// a layer rather than flattening the ones before it, per its own established style. The capture
// mechanism itself is FIXED AT THE ROOT: `JsonFileStore`'s default `runsDir` (and
// `JsonFileReplayStore`'s default `replaysDir`) now resolve `homedir()` INSIDE their constructors,
// exactly like `JsonWorkflowStore` (`registrar.ts:26`) always has — never at module load. A static
// top-level VALUE import of `@sensigo/realm` anywhere in the transitive closure no longer freezes
// anything; `$HOME` is read fresh at the moment a store is actually constructed. Concretely: `:18`
// below (`import { applySettlement } from '@sensigo/realm'`, added by #317, after this header's
// "NO top-level VALUE import" claim was written) no longer contradicts anything — the invariant
// this paragraph enforced is RETIRED, and #317's import was always harmless post-#285, just
// pre-#285-inconsistent with a rule that has now been dissolved rather than followed. The
// explicit-params architecture (`runDrainAction` taking `runStore`/`workflowStore` etc.) REMAINS
// the preferred test idiom regardless — it was never solely a workaround for this hazard (it also
// avoids constructing REAL default stores in tests at all, keeps call sites explicit about what
// they depend on, and is the same shape `resumeRun` already uses) — so it is NOT being unwound;
// only the "must never top-level-import @sensigo/realm" prohibition is. `drain.test.ts`/
// `drain-purge-integration.test.ts`'s own lazy-import workarounds are similarly left in place
// (still correct, no longer load-bearing against this specific hazard — not worth the churn to
// simplify) — see their own headers' #285 addenda.

/** One pending finalizer's classification at the RANK-PASS level (design record §6) — what the
 *  NEXT real drain pass would do with it, in rank order. `no_pendings` is a whole-run summary
 *  (never a per-entry class) emitted only when the ledger has zero pending entries. */
export type DrainRankPassClass =
  'actionable' | 'lease_held' | 'rank_blocked_behind_held_lease' | 'no_pendings';

export interface DrainRankPassEntry {
  name: string;
  rank: number;
  class: Exclude<DrainRankPassClass, 'no_pendings'>;
  lease_deadline?: string;
}

/**
 * Classifies every PENDING finalizer_ledger entry, in rank order, mirroring exactly what a real
 * `drainFinalizers` pass would encounter: the first entry whose lease is absent-or-expired is
 * `actionable`; the first entry with an UNEXPIRED lease is `lease_held` and HALTS the simulated
 * pass — every pending entry ranked after it is `rank_blocked_behind_held_lease` (R11:
 * rank-monotonic HALT withholds every higher-ranked deliverable finalizer behind it). Returns `[]`
 * when there are no pending entries (the caller renders `no_pendings`).
 */
export function classifyDrainRankPass(
  ledger: RunRecord['finalizer_ledger'],
  now: Date,
): DrainRankPassEntry[] {
  const pending = Object.entries(ledger ?? {})
    .filter(([, e]) => e.status === 'pending')
    .sort(([, a], [, b]) => a.rank - b.rank);

  const result: DrainRankPassEntry[] = [];
  let halted = false;
  for (const [name, entry] of pending) {
    if (halted) {
      result.push({ name, rank: entry.rank, class: 'rank_blocked_behind_held_lease' });
      continue;
    }
    const isHeld =
      entry.lease_token !== undefined &&
      entry.lease_deadline !== undefined &&
      (parseStamp(entry.lease_deadline) ?? NaN) > now.getTime();
    if (isHeld) {
      result.push({
        name,
        rank: entry.rank,
        class: 'lease_held',
        ...(entry.lease_deadline !== undefined ? { lease_deadline: entry.lease_deadline } : {}),
      });
      halted = true;
    } else {
      result.push({ name, rank: entry.rank, class: 'actionable' });
    }
  }
  return result;
}

/** Batch actionability (design record §6): `status 'pending' ∧ (lease absent ∨ expired)` — a
 *  never-leased pending entry is IN (it has never been attempted), matching `classifyDrainRankPass`
 *  labeling it `actionable` rather than excluding it for lacking a lease at all. */
export function isBatchActionable(run: ListedRecord, now: Date): boolean {
  return classifyDrainRankPass(run.finalizer_ledger, now).some((e) => e.class === 'actionable');
}

/** Issue #291 ([F5]): prints the gate-expiry dry-run line when `--expired` is set and this run
 *  carries an expired gate — the EXACT pinned strings ("would enact <disposition>" /
 *  "expired — finding-only"). Returns `true` when an enactable gate was reported (the caller
 *  uses this to decide whether the run still counts as "nothing to drain" when it has neither a
 *  gate nor pending finalizers). No-op (returns `false`) when `--expired` is unset or nothing
 *  gate-related applies: bare `drain` neither predicts nor enacts the expiry. Its one mention of
 *  an expired, enactable gate is `wayOutOf`'s line, which says the gate has expired and names
 *  `--expired` (issue #625). */
function renderGateExpiryDryRun(
  runId: string,
  run: RunRecord,
  now: Date,
  expiredFlag: boolean,
  predictedGuards: readonly string[] = [],
): boolean {
  if (!expiredFlag) return false;
  const cls = classifyGateExpiry(run, now);
  if (cls.kind === 'enactable') {
    // issue #625: the line names the choice a `settle_default` would settle, then what the
    // guards that choice unlocks would do — one clause per guard.
    console.log(
      `Run '${runId}': gate ${cls.words} — would enact ` +
        describeEnactment(run, cls.disposition) +
        predictedGuards.map((clause) => `; ${clause}`).join('') +
        ' on --force.',
    );
    return true;
  }
  if (cls.kind === 'finding_only') {
    console.log(
      `Run '${runId}': gate ${cls.words} — finding-only (no on_expiry declared, nothing to enact).`,
    );
    return false;
  }
  return false;
}

function renderDryRun(
  runId: string,
  snap: Snapshot,
  persistsClaims: boolean,
  expiredFlag = false,
  declared?: ReadonlySet<string>,
  predictedGuards: readonly string[] = [],
  pending?: OwedView,
): void {
  const { record: run, at: now } = snap;
  const gateReported = renderGateExpiryDryRun(runId, run, now, expiredFlag, predictedGuards);
  if (!run.terminal_state) {
    if (!gateReported) {
      const [first, ...more] = wayOutOf(runId, snap, persistsClaims, pending);
      console.log(
        `Run '${runId}' is not terminal (phase: '${writerCtx().word(deriveRunPhase(run), RUN_PHASE_WORDS)}') — nothing to drain. ${first}`,
      );
      for (const line of more) console.log(line);
    }
    return;
  }
  const entries = classifyDrainRankPass(run.finalizer_ledger, now);
  if (entries.length === 0) {
    console.log(nothingToDrain(runId));
    return;
  }
  console.log(
    `Run '${runId}' (${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)}) — pending finalizers, rank order:`,
  );
  for (const e of entries) {
    // issue #558 PR-C (walk): never predict "would lease, execute, and mark" for a finalizer the
    // workflow does not declare — --force halts on it and leaves it (and everything behind it)
    // pending. `declared` is undefined when the copy could not be read (said above).
    const label =
      e.class === 'actionable'
        ? declared === undefined
          ? // walk 2: after "could not read the copy", predicting "would lease and run" sent the
            // operator into a --force that REFUSED (Workflow not found). Say what --force will do.
            `unknown — the workflow copy could not be read, so --force will refuse until it is repaired; to void it instead: realm run drain ${runId} --void ${shellWord(e.name)} --force`
          : !declared.has(e.name)
            ? `NOT declared by the workflow definition — --force would leave it pending; to void it: realm run drain ${runId} --void ${shellWord(e.name)} --force`
            : 'actionable — would lease and run on --force, if its handler resolves on this surface'
        : e.class === 'lease_held'
          ? `lease held until ${e.lease_deadline} — ${TAKEN_UP}`
          : 'rank-blocked — a lower rank holds an active lease, withholding this one';
    console.log(`  • [${e.rank}] ${e.name}: ${label}`);
  }
  // walk 3: when the copy reads and NO listed finalizer is declared, `--force` drains nothing —
  // say so instead of inviting it (the per-entry lines already carry each void command).
  const nothingRunnable =
    declared !== undefined &&
    entries.some((e) => e.class === 'actionable') &&
    !entries.some((e) => e.class === 'actionable' && declared.has(e.name));
  console.log(
    declared === undefined
      ? `\n--force will refuse until the workflow copy reads (realm run inspect ${runId}). Use --void <finalizer> --force to void one instead.`
      : nothingRunnable
        ? `\n--force would drain nothing here: no listed finalizer is declared by the workflow. Use --void <finalizer> --force to void each one.`
        : `\nRe-run with --force to actually drain. Use --void <finalizer> to void one instead.`,
  );
}

async function resolveRegistry(
  workflow: WorkflowDefinition,
  opts: { project?: string; extensionsModule?: string },
  run: NonNullable<ForRun['run']>,
): Promise<ExtensionRegistry> {
  // issue #558 PR-T (review fold C5) — the definition is fetched by the CALLER, outside the
  // `Error loading extensions:` try. #466 had adjudicated the fetch INTO it ("fetching the
  // definition IS part of resolving the registry"); the fresh walk refuted that from the
  // operator's chair: with no realm.yaml anywhere, a deleted copy printed under a heading naming
  // a failure that never happened, and the walker went looking for an extensions problem they
  // did not have. The heading's claim now matches its guard: only `loadProjectExtensions` wears it.
  const { registry } = await loadProjectExtensions(workflow, {
    ...(opts.extensionsModule !== undefined ? { overrideModule: opts.extensionsModule } : {}),
    projectDir: opts.project ?? process.cwd(),
    forRun: { run, many: true },
  });
  return registry;
}

export interface DrainCommandOptions {
  force?: boolean;
  all?: boolean;
  void?: string;
  project?: string;
  extensionsModule?: string;
  /** Issue #291 ([F5]): opt-in — without it, drain's terminal-only behavior (incl. batch
   *  `--force`) is unchanged: it writes nothing to a run that has not ended. Its "not terminal"
   *  line for such a run names this flag when the run's gate has expired and declares
   *  `on_expiry` (issue #625). With it, drain ALSO reports/enacts expired-and-enactable
   *  gates (never finding-only ones), flowing an abort-disposition's terminalization straight
   *  into drain's native finalizer pass. */
  expired?: boolean;
}

/**
 * #828 unit 3b: what a drain pass printed and says — its warnings, then one line per finalizer it ran
 * in place of a built-in, composed from the pass's run and list by core's one composer (the replies'
 * own). The pass's `warnings` hold no such line, so none is printed twice.
 */
function drainLines(outcome: {
  run: RunRecord;
  warnings: readonly string[];
  replaced_built_ins?: ReadonlyArray<{ step: string; kind: 'handler' | 'adapter'; name: string }>;
}): string[] {
  return [
    ...outcome.warnings,
    ...replacedBuiltInLines(outcome.run, outcome.replaced_built_ins ?? []),
  ];
}

/** The three `@sensigo/realm` runtime values `runDrainAction` needs, injected explicitly (never
 *  re-imported internally) — this is what makes the function testable without a `$HOME` override:
 *  see the file-header note on why `$HOME`-override alone is unreliable for this command. */
export interface DrainRuntimeDeps {
  drainFinalizers: (
    store: RunStore,
    definition: WorkflowDefinition,
    registry: ExtensionRegistry,
    runId: string,
    // issue #625: the program making this call, named on the cleanup steps the pass leases.
    driver?: Attributed,
    // issue #558 PR-C: `leftPending` names the finalizers the pass could not run (ONE source with
    // the warning text), so this surface can print the per-finalizer void command; `attempted`
    // names every finalizer it leased, so this surface can tell "drained nothing because there was
    // nothing" from "drained something".
  ) => Promise<{
    run: RunRecord;
    /** #715 (b): the reading of the write (or load) `run` comes from. */
    at: Date;
    warnings: string[];
    leftPending: string[];
    attempted: string[];
    /** #828 unit 3b: the finalizers the pass ran whose code replaced one of Realm's built-ins. */
    replaced_built_ins?: Array<{ step: string; kind: 'handler' | 'adapter'; name: string }>;
  }>;
  captureEvidence: (params: EngineEvidenceParams) => EvidenceSnapshot;
  drainLeaseMax: number;
  /**
   * Issue #625 (the holder slice): the program this `realm run drain` runs as (channel `drain`) —
   * named as `driven_by` on every cleanup step this command runs. Made once, in the action.
   */
  driver?: Attributed;
  /** Test-only injection point — when absent (the real CLI path), `resolveRegistry` below (the
   *  project-extensions loader) is used. Lets tests supply a hand-built `ExtensionRegistry` with a
   *  real handler registered, without needing an on-disk extensions-module fixture. */
  resolveRegistry?: (
    workflow: WorkflowDefinition,
    opts: { project?: string; extensionsModule?: string },
  ) => Promise<ExtensionRegistry>;
}

/**
 * The full `realm run drain` behaviour (--void / --all / per-run dry-run/--force), factored out of
 * the Commander `.action()` so tests can drive it directly against an explicitly-constructed store
 * rather than through `drainCommand.parseAsync(...)`, which opens the CLI's home (see the
 * file-header note).
 */
export async function runDrainAction(
  runId: string | undefined,
  opts: DrainCommandOptions,
  runStore: RunStore,
  workflowStore: WorkflowRegistrar,
  deps: DrainRuntimeDeps,
): Promise<void> {
  // #715 (b) (D6-17, D-26): no clock read here — each run is judged at its own snapshot's `at`.

  // ============================ --void <finalizer> ============================
  if (opts.void !== undefined) {
    if (runId === undefined) {
      console.error('Provide a <run-id> when using --void.');
      exitProcess(1);
    }
    if (opts.all === true) {
      console.error('Cannot combine --void with --all.');
      exitProcess(1);
    }
    try {
      const { record: run, at: runAt } = await runStore.get(runId);
      const entry = run.finalizer_ledger?.[opts.void];
      if (entry === undefined) {
        console.error(`No finalizer ledger entry named '${opts.void}' on run '${runId}'.`);
        exitProcess(1);
      }
      if (entry.status !== 'pending') {
        console.error(
          `Finalizer '${opts.void}' is '${entry.status}', not 'pending' — nothing to void.`,
        );
        exitProcess(1);
      }
      const isHeld =
        entry.lease_token !== undefined &&
        entry.lease_deadline !== undefined &&
        (parseStamp(entry.lease_deadline) ?? NaN) > runAt.getTime();
      if (isHeld) {
        console.error(
          `Finalizer '${opts.void}' has an active drain lease (expires ` +
            `${entry.lease_deadline}) — ${TAKEN_UP}. Wait for the lease to ` +
            `expire (bounded — leases are clamped to ${deps.drainLeaseMax}s) and retry. Not ` +
            `force-bypassable.`,
        );
        exitProcess(1);
      }
      const neverLeased = entry.lease_token === undefined;
      const disclosure = neverLeased
        ? `finalizer '${opts.void}' voided by operator — never executed`
        : `finalizer '${opts.void}' voided by operator — may have executed without a ` +
          `recorded mark (its lease had already expired)`;
      // #715 (b) (A.9): the void's instant is an EVENT on the store's clock (start = end, zero-ms).
      const voidAt = runStore.clock.now();
      const voidEvidence = deps.captureEvidence({
        // An operator's act on the record: no definition was read for it.
        definition: undefined,
        stepId: opts.void,
        startedAt: voidAt,
        completedAt: voidAt,
        input: {},
        output: { voided: true, provenance: 'operator', never_leased: neverLeased },
      });
      await runStore.update({
        ...run,
        finalizer_ledger: {
          ...run.finalizer_ledger,
          [opts.void]: { status: 'voided', rank: entry.rank },
        },
        evidence: [...run.evidence, voidEvidence],
      });
      console.log(disclosure);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      exitProcess(1);
    }
    return;
  }

  // ============================ Batch mode (--all) ============================
  if (opts.all === true) {
    if (runId !== undefined) {
      console.error('Cannot combine a <run-id> with --all. Use one or the other.');
      exitProcess(1);
    }
    // issue #719 (B3): its own `try` — a listing that throws is rendered like every other failure
    // here, never an unhandled rejection.
    let runs: ListedRecord[];
    // #715 (b) (D-26): each row is judged at its own snapshot's `at`.
    let atOf: Map<string, Date>;
    try {
      // #616 PR-2c c4: every page of the store's scan.
      // Gap 1, unit A0: listed, so no model call's text is read; each run is drained by its id.
      const snapshots: ListedSnapshot[] = [];
      for await (const page of scanListedRuns(runStore, {}, { pageSize: 1000 })) {
        for (const item of page.items) if (item.kind === 'run') snapshots.push(item.run);
      }
      runs = snapshots.map((s) => s.record);
      atOf = new Map(snapshots.map((s) => [s.record.id, s.at]));
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      exitProcess(1);
    }
    const finalizerActionable = runs.filter(
      (r) => r.terminal_state && isBatchActionable(r, atOf.get(r.id)!),
    );
    // issue #291 ([F5]): OPT-IN — without --expired, batch mode is byte-stable terminal-only
    // (a non-terminal run with an expired gate is invisible to bare `drain --all`, exactly as
    // before). finalizerActionable requires terminal_state; gateActionable/findingOnlyGates
    // require !terminal_state — mutually exclusive by construction, no dedup needed.
    const gateActionable =
      opts.expired === true
        ? runs.filter(
            (r) => !r.terminal_state && classifyGateExpiry(r, atOf.get(r.id)!).kind === 'enactable',
          )
        : [];
    const findingOnlyGates =
      opts.expired === true
        ? runs.filter(
            (r) =>
              !r.terminal_state && classifyGateExpiry(r, atOf.get(r.id)!).kind === 'finding_only',
          )
        : [];
    const actionable = [...finalizerActionable, ...gateActionable];

    if (actionable.length === 0 && findingOnlyGates.length === 0) {
      console.log('No runs with an actionable pending finalizer.');
      return;
    }

    if (opts.force !== true) {
      if (actionable.length > 0) {
        console.log(`${actionable.length} run(s) WOULD be drained:`);
        for (const r of finalizerActionable) {
          console.log(`  • ${r.id}`);
        }
        for (const r of gateActionable) {
          const cls = classifyGateExpiry(r, atOf.get(r.id)!);
          if (cls.kind === 'enactable') {
            console.log(`  • ${r.id}: gate ${cls.words} — would enact ${cls.disposition}`);
          }
        }
      }
      for (const r of findingOnlyGates) {
        console.log(`  • ${r.id}: gate expired — finding-only (no on_expiry, nothing to enact)`);
      }
      console.log(`\nRe-run with --force to actually drain them.`);
      return;
    }

    let drained = 0;
    for (const r of finalizerActionable) {
      try {
        // issue #456 / #558 PR-T (review fold C5): the definition FIRST — its failure renders as
        // its own composed sentence through the outer catch below (`✗ <id>: <sentence>`), never
        // under the extensions heading.
        const workflow = await getWorkflowForRun(workflowStore, r, {
          retryVerb: 'drain again',
          verb: 'drain',
          terminalOk: true,
        });
        // issue #466 — the resolve call alone, in place. It must NOT swallow drainFinalizers — a
        // drain failure wearing the extensions sentence is the same misattribution class #477
        // exists for respond's naked catch.
        let registry: ExtensionRegistry;
        try {
          registry = await (deps.resolveRegistry ?? resolveRegistry)(workflow, opts, r);
        } catch (err) {
          console.error(`  ✗ ${r.id}: ${notLoadedLine(err)}`);
          continue;
        }
        const outcome = await deps.drainFinalizers(runStore, workflow, registry, r.id, deps.driver);
        drained += 1;
        for (const w of drainLines(outcome)) console.log(`  ⚠ ${r.id}: ${w}`);
        console.log(`  ✓ ${r.id}: drained`);
      } catch (err) {
        console.error(`  ✗ ${r.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // issue #291: enact each expired gate, then — per [F5]'s "abort enactment flows into
    // drain's own finalizer pass" — run the native finalizer drain on any run the enactment
    // just terminalized (settle_default may or may not terminalize; abort always does).
    for (const r of gateActionable) {
      try {
        // issue #456: LIVE first fetch on this path — no resolveRegistry precedes it here, so
        // this adoption's remedy is genuinely reachable (unlike the finalizer arm above).
        const workflow = await getWorkflowForRun(workflowStore, r, {
          retryVerb: 'drain again',
          verb: 'drain',
          terminalOk: true,
        });
        const {
          run: enactedRun,
          at: enactedAt,
          applied,
          guardLines,
        } = await enactGateExpiry(runStore, workflow, r);
        if (!applied) {
          console.log(`  • ${r.id}: gate expiry already resolved (race) — skipped`);
          continue;
        }
        drained += 1;
        console.log(`  ✓ ${r.id}: gate enacted`);
        // issue #625: what the guards the expiry unlocked did — a run a guard ended is never
        // reported as "gate enacted" alone.
        for (const line of guardLines) console.log(`    ${line}`);
        if (enactedRun.terminal_state && isBatchActionable(enactedRun, enactedAt)) {
          // issue #466 — the resolve call alone, in place: the enactment above already ran and
          // stays counted (`drained` already incremented, `✓ gate enacted` already printed) — a
          // broken module here means the finalizer pass didn't run, not that the gate didn't.
          let registry: ExtensionRegistry;
          try {
            registry = await (deps.resolveRegistry ?? resolveRegistry)(workflow, opts, enactedRun);
          } catch (err) {
            console.error(`  ✗ ${r.id}: ${notLoadedLine(err)}`);
            continue;
          }
          const outcome = await deps.drainFinalizers(
            runStore,
            workflow,
            registry,
            r.id,
            deps.driver,
          );
          for (const w of drainLines(outcome)) console.log(`  ⚠ ${r.id}: ${w}`);
        }
      } catch (err) {
        console.error(`  ✗ ${r.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.log(`Drained ${drained}/${actionable.length} run(s).`);
    return;
  }

  // ============================ Per-run mode ============================
  if (runId === undefined) {
    console.error('Provide a <run-id>, or use --all for batch mode.');
    exitProcess(1);
  }

  try {
    const read = await runStore.get(runId);
    const { record: run, at: runAt } = read;
    // issue #625 PR-2a: what the engine owes on a live run with no open question — a JSON read of
    // the registered copy; when it cannot be read, nothing is added to the line.
    // #715 (b) (D6-17): `r` judged at `at` — the reading its record was read or written at.
    const ownedWork = async (snap: Snapshot): Promise<OwedView | undefined> => {
      const r = snap.record;
      if (r.terminal_state || r.pending_gate !== undefined) return undefined;
      try {
        const wf = await getWorkflowForRun(workflowStore, r, {
          retryVerb: 'drain again',
          verb: 'drain',
        });
        return { ...describePending(wf, snap, undefined), workflow: wf };
      } catch (err) {
        if (!(err instanceof WorkflowError)) throw err;
        return undefined;
      }
    };
    const gateClass = classifyGateExpiry(run, runAt);
    const hasEnactableGate = opts.expired === true && gateClass.kind === 'enactable';

    if (opts.force !== true) {
      // issue #558 PR-C (walk): the dry run is the screen an operator uses to decide on --force,
      // so it reads the registered copy (a JSON read — no extension code runs here) to say which
      // pending finalizers the workflow actually declares. When the copy cannot be read, say so
      // rather than predict blind; `inspect` composes the reason (PR-T).
      let declared: ReadonlySet<string> | undefined;
      if (run.terminal_state) {
        try {
          const workflow = await getWorkflowForRun(workflowStore, run, {
            retryVerb: 'drain again',
            verb: 'drain',
            terminalOk: true,
          });
          declared = new Set(Object.keys(workflow.steps));
        } catch (err) {
          if (!(err instanceof WorkflowError)) throw err;
          console.log(
            `⚠ could not read this run's workflow copy, so which finalizers it declares is unknown — realm run inspect ${runId} shows the reason.`,
          );
        }
      }
      // issue #625: an expired, enactable gate — say what `--force` would do to the guards its
      // disposition unlocks. A JSON read of the registered copy plus the pure transform; nothing
      // is written. When the copy cannot be read, nothing is added to the line.
      let predictedGuards: string[] = [];
      if (hasEnactableGate) {
        try {
          const workflowForGate = await getWorkflowForRun(workflowStore, run, {
            retryVerb: 'drain again',
            verb: 'drain',
            terminalOk: true,
          });
          predictedGuards = predictExpiryGuards(workflowForGate, run, runAt);
        } catch (err) {
          if (!(err instanceof WorkflowError)) throw err;
        }
      }
      renderDryRun(
        runId,
        read,
        runStore.persistsClaims === true,
        opts.expired === true,
        declared,
        predictedGuards,
        await ownedWork(read),
      );
      return;
    }

    if (!run.terminal_state && !hasEnactableGate) {
      const [first, ...more] = wayOutOf(
        runId,
        read,
        runStore.persistsClaims === true,
        await ownedWork(read),
      );
      console.error(
        `Run '${runId}' is not terminal (phase: '${writerCtx().word(deriveRunPhase(run), RUN_PHASE_WORDS)}') — nothing to drain. ${first}`,
      );
      for (const line of more) console.error(line);
      exitProcess(1);
    }

    // #729 CW-1b part 2: the run this drive works on, held as one snapshot (its lease facts too).
    let working: Snapshot = read;
    if (hasEnactableGate) {
      // issue #456: this run may be non-terminal (an enactable expired gate bypasses the
      // terminal refusal above) — a LIVE dev-run the operator walked away from, the class's
      // most natural member. No banner here: this throw reaches the OUTER catch (bare message
      // + exit 1), never the extensions sentence.
      const workflowForGate = await getWorkflowForRun(workflowStore, run, {
        retryVerb: 'drain again',
        verb: 'drain',
        terminalOk: true,
      });
      const { snapshot, applied, guardLines } = await enactGateExpiry(
        runStore,
        workflowForGate,
        run,
      );
      working = snapshot;
      if (applied) {
        console.log(
          `✓ gate enacted (${gateClass.kind === 'enactable' ? describeEnactment(run, gateClass.disposition) : ''}).`,
        );
        // issue #625: the guards the expiry unlocked, right after the enactment line — the
        // ending sentence and its `Reason:` when one of them ended the run, otherwise a passed
        // line per guard.
        for (const line of guardLines) console.log(line);
      } else {
        console.log(`• gate expiry already resolved (race) — skipped.`);
      }
    }

    if (!working.record.terminal_state) {
      // The enactment (settle_default) did not terminalize this run — nothing further to drain.
      // issue #558 PR-C: the derived phase, and NO disposal clause — a run that went non-terminal
      // mid-drain is a race (a live writer advanced it), not a disposal case; pointing the
      // operator at `abandon` here would recommend killing a run somebody just advanced.
      console.log(
        `Run '${runId}' is not terminal (phase: '${writerCtx().word(deriveRunPhase(working.record), RUN_PHASE_WORDS)}') — nothing further to drain.`,
      );
      // issue #625 PR-2a (decision C7): the expiry left steps owed to the engine — name the call.
      const owed = await ownedWork(working);
      // #729 PR-0 (A-10): the run's ways, composed once by core with no registry (an observer,
      // C33), for both lines below. #715 (b): at the working record's own reading.
      const composed =
        owed === undefined
          ? undefined
          : composeWaysAt(working.record, working.at, {
              definition: owed.workflow,
              persistsClaims: runStore.persistsClaims === true,
              lease_facts: working.lease_facts,
            });
      if (owed !== undefined && owed.owed.length > 0) {
        // decision C207: with several owed, where the call stops.
        const { steps, until } = owedWords(owed);
        // decision C212: the line ends with its command — no full stop.
        // issue #923: the code an owed step needs, before the `:` (`needsClause`).
        console.log(
          `To run ${steps} the engine owes (${owedList(owed)})${until}${needsClause(composed)}: realm run advance ${runId}`,
        );
      }
      // decision C64: the expiry left nothing that can run from here — the steps and the way out.
      const cannotGoOn =
        composed === undefined
          ? []
          : cannotGoOnLines(composed, runId, deriveRunPhase(working.record), writerCtx());
      for (const line of cannotGoOn) console.log(line);
      // decision C205: with no engine work and nothing that cannot run, an agent step ready (the
      // drive) or a step in flight in another program (wait for it).
      if (
        (owed === undefined && working.record.pending_gate === undefined) ||
        (owed !== undefined && owed.owed.length === 0 && cannotGoOn.length === 0)
      ) {
        for (const line of waysOnWithoutEngineWork(runId, working.record, composed, owed)) {
          console.log(line);
        }
      }
      return;
    }

    // issue #456 / #558 PR-T (review fold C5): the definition FIRST — its failure renders as its
    // own composed sentence through the outer catch below, never under the extensions heading.
    const workflow = await getWorkflowForRun(workflowStore, working.record, {
      retryVerb: 'drain again',
      verb: 'drain',
      terminalOk: true,
    });
    // issue #466 — the existing resolve call, wrapped IN PLACE: dry-run's early return, the
    // non-terminal refusal and gate enactment above are all persisted/read-only work that must
    // keep succeeding on a broken module; only resolution itself gets the sentence.
    let registry: ExtensionRegistry;
    try {
      registry = await (deps.resolveRegistry ?? resolveRegistry)(workflow, opts, working.record);
    } catch (err) {
      console.error(notLoadedLine(err));
      exitProcess(1);
      return;
    }
    const outcome = await deps.drainFinalizers(runStore, workflow, registry, runId, deps.driver);
    for (const w of drainLines(outcome)) console.log(`  ⚠ ${w}`);
    // A step that this pass took up and that is still pending did not run to its end.
    const ledger = outcome.run.finalizer_ledger;
    const done = outcome.attempted.some((n) => ledger?.[n]?.status === 'pending') ? 'tried' : 'ran';
    // issue #558 PR-C: a pass that left a finalizer pending is not a completed drain. Saying
    // `Drained run` and exiting 0 made `realm run list --stuck` re-offer this very command
    // forever — a closed loop with no printed exit. Name the escape per finalizer (each command
    // carries its own ids, never a placeholder) and exit 1. The `--all` batch summary is #478's
    // and is untouched.
    if (outcome.leftPending.length > 0) {
      // issue #558 PR-C (walk): `Drained run` must mean a drain happened — a pass that leased
      // nothing says `nothing drained`; the per-finalizer reason is the ⚠ line printed above.
      const names = outcome.leftPending.join(', ');
      console.log(
        outcome.attempted.length === 0
          ? `Run '${runId}' — nothing drained; ${outcome.leftPending.length} finalizer(s) left pending: ${names}. To void:`
          : `Drained run '${runId}' (${outcome.attempted.length} ${done}) — ${outcome.leftPending.length} finalizer(s) left pending: ${names}. To void:`,
      );
      for (const name of outcome.leftPending)
        console.log(`  realm run drain ${runId} --void ${shellWord(name)} --force`);
      exitProcess(1);
      return;
    }
    // F12 (review G2-R4, G3-1): the pass halted at another drainer's lease (its `⚠` line above says
    // so) and left that cleanup step pending: said as held, with the lease's deadline and the command
    // for after it — never "no pending finalizers"; exit 1, as for any pass that left a step pending.
    // #715 (b): the pass's last write's reading (drainFinalizers returns it).
    const afterPass = outcome.at;
    if (pendingCleanupWay(outcome.run, afterPass)?.held_until !== undefined) {
      if (outcome.attempted.length > 0) {
        console.log(`Drained run '${runId}' (${outcome.attempted.length} ${done}).`);
      }
      console.log(pendingCleanupLine(outcome.run, afterPass)!);
      exitProcess(1);
      return;
    }
    if (outcome.attempted.length === 0) {
      // issue #558 PR-C, arm (b): the pass leased nothing and left nothing pending — the ledger
      // held nothing to run (an abandoned run mints no `finalizer_ledger` at all; `sealRunLevel`
      // does not create one). `Drained run` would assert a drain that did not happen, one line
      // after `realm run abandon` told the operator no finalizer would run for this run. Same
      // sentence the dry-run prints, from the same mint.
      console.log(nothingToDrain(runId));
      return;
    }
    console.log(`Drained run '${runId}'.`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    exitProcess(1);
  }
}

export const drainCommand = new Command('drain')
  .description(
    'Drain post-commit finalizers for a terminal run (recovery for issue #279 crash windows)',
  )
  .argument('[run-id]', 'ID of the run to drain; omit when using --all')
  .option('--force', 'Actually drain (without this, drain only reports what WOULD run)')
  .option('--all', 'Batch mode: drain every run with an actionable pending finalizer')
  .option('--void <finalizer>', 'Void a specific pending finalizer instead of draining it')
  .option(
    '--expired',
    'OPT-IN (issue #291): also report/enact expired-and-enactable gates (never finding-only ' +
      'ones). Without this flag drain acts on no expired gate: --all does not list such a run, ' +
      "and per-run drain only names this flag. An abort disposition's terminalization flows into " +
      'the same drain pass.',
  )
  .option(
    '--project <dir>',
    'CONFIG anchor: deployment root whose realm.yaml applies to definitions without a stored trust_root (default: current directory)',
  )
  .option(
    '--extensions-module <path>',
    "CODE override: module that REPLACES the workflow's declared 'extensions' modules (repair tool)",
  )
  .action(async (runId: string | undefined, opts: DrainCommandOptions) => {
    // U1b Unit 2 (D1): in log mode the work runs in a second process, which this one relays and
    // masks — decided here, before the identity, the runtime import and the store; this process then
    // never returns from it.
    await relayIfLogged();
    setSettingsDoor('says');
    // issue #625 (holder slice): this program's name, made once, before any other output. A name
    // that cannot be used prints one line and exits 1 here; nothing has been started.
    const driver = resolveProgramIdentity('drain');
    const { drainFinalizers, captureEngineEvidence, DRAIN_LEASE_MAX } =
      await import('@sensigo/realm');
    // #616 PR-2a (iii): the one door, opened once.
    const home = await openCliHome();
    const runStore = home.runStore;
    const workflowStore = home.workflowStore;
    await runDrainAction(runId, opts, runStore, workflowStore, {
      drainFinalizers,
      captureEvidence: captureEngineEvidence,
      drainLeaseMax: DRAIN_LEASE_MAX,
      ...(driver !== undefined ? { driver } : {}),
    });
  });
