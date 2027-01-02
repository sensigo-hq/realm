// run advance command — runs what a run owes the engine, from this shell (issue #625 PR-2a).
import { resolve } from 'node:path';
import { Command } from 'commander';
import type {
  RunStore,
  RunRecord,
  WorkflowRegistrar,
  ExtensionRegistry,
  Attributed,
  WayOf,
  Snapshot,
} from '@sensigo/realm';
import {
  advanceRun,
  // #625 PR-2b, the actor unit: how a name is known, in words — core's one copy.
  BY_SOURCE_WORDS,
  lastExecutionIdentity,
  describePending,
  judgedSnapshotOf,
  leaseFactOf,
  leaseClause,
  stepsThatCannotRun,
  describeRunDriver,
  judgeProgramFit,
  finalizerOutcomeLines,
  resumeWay,
  offeredResumeWay,
  oldCodeSentence,
  programSentences,
  runEndingOf,
  NEW_RUN_SENTENCE,
  saysHowItEnded,
  getWorkflowForRun,
  deriveRunPhase,
  describeEndedBy,
  describeClaimHolder,
  guardPassedLine,
  guardEndingOfRun,
  withFullStop,
  sentenceEnd,
  pendingCleanupLine,
  classifyStop,
  composeWaysAt,
  stopAbout,
  type ComposedWays,
  type PendingView,
  type ProgramFit,
  type WorkflowDefinition,
} from '@sensigo/realm';
import {
  declaresExtensionModules,
  loadProjectExtensions,
} from '../extensions/load-project-extensions.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { setSettingsDoor } from '../lib/settings-in.js';
import {
  describeProgram,
  NO_SNAPSHOT,
  outcomeNotRecordedLine,
  stepsTakenBack,
  takenLine,
  takenPhrase,
} from '../lib/holder-render.js';
import { drivePlaceholders } from '../lib/steps-to-come.js';
import {
  agentReadyLine,
  cannotGoOnWithRefusal,
  wrongNameLines,
  cannotRunWayOut,
  heldEntriesOf,
  heldLine,
  owedItems,
  owedRunsWords,
  stopReasons,
  waitsOnlyOnPastHeld,
} from './ways-renderer.js';
import {
  PLAIN,
  RUN_PHASE_WORDS,
  errorWithCommand,
  exitProcess,
  writerCtx,
  writerSetFor,
  type RenderCtx,
} from '../output/writer.js';
import { relayIfLogged } from '../output/relay.js';
import { openCliHome } from '../lib/home.js';
import { otherNodeOf } from '../extensions/kept-node.js';
import { codeKeptWords, inTerminal } from '../lib/run-version.js';

/** How the project code of this program compares with the run's last record, in words. */
export const FIT_WORDS: Record<ProgramFit, string> = {
  same: "same as the run's last record",
  differs: "differs from the run's last record",
  not_comparable: "not comparable with the run's last record",
  none: 'neither side records project code',
};

/**
 * The fit words for the preview. `not_comparable` on a run that has recorded no project code yet
 * says why (decision C56): a fresh run from the same project is not a mismatch. Otherwise
 * {@link FIT_WORDS}.
 */
export function fitWords(fit: ProgramFit, run: Pick<RunRecord, 'extension_identity'>): string {
  // #729 PR-3 correction 5 (J-5): a run with only its start entry has recorded no project code yet.
  if (fit === 'not_comparable' && lastExecutionIdentity(run.extension_identity) === undefined) {
    return 'not comparable — the run has recorded no project code yet';
  }
  return FIT_WORDS[fit];
}

/** `<by> (<class words>)` — this program's name in the house words. */
function identityWords(driver: Attributed | undefined, ctx: RenderCtx): string {
  // C1 (DQ 1): this program's label is a fact, printed whole.
  return driver === undefined
    ? 'no name could be recorded'
    : ctx.cmd(`${driver.by} (${BY_SOURCE_WORDS[driver.by_source]})`);
}

/** The last recorded driver, in words (D8). */
function driverWords(
  run: Parameters<typeof describeRunDriver>[0],
  workflow: Parameters<typeof describeRunDriver>[1],
  ctx: RenderCtx,
): string {
  const d = describeRunDriver(run, workflow);
  if (d.driver.by === null) return 'none recorded';
  const n = d.newer_without_driver;
  const newer =
    n === 1
      ? '; 1 newer entry records no driver'
      : n > 1
        ? `; ${n} newer entries record no driver`
        : '';
  return `${describeProgram(d.driver, ctx)} at step '${d.step}', ${d.at}${newer}`;
}

type RunForReasons = Parameters<typeof deriveRunPhase>[0] &
  Pick<RunRecord, 'in_progress_steps' | 'claims'>;

/** The steps in flight (the open gate's own step holds a claim while it waits and is not in flight). */
function inFlightSteps(run: RunForReasons): string[] {
  return run.in_progress_steps.filter((step) => step !== run.pending_gate?.step_name);
}

/**
 * The steps in flight elsewhere, each as `'<s>', <taken phrase>[ since <since>]` (decision C37) —
 * the preview's `In flight:` line, the one place the holder and the time are printed (decision C43).
 */
export function inFlightItems(
  // #729 CW-1b part 2: the read the run came from, so each claim is described with its lease fact.
  snap: Snapshot,
  keepsClaims: boolean,
  ctx: RenderCtx = PLAIN,
  // #729 CW-4b: whether no held line follows from this read (work is owed, or a question is open),
  // so a leased claim's item says what its lease check found itself.
  saysLease = false,
): string[] {
  const run = snap.record;
  return inFlightSteps(run).map((step) => {
    const described = describeClaimHolder(
      run.claims?.[step],
      keepsClaims,
      leaseFactOf(snap, run.claims?.[step]),
    );
    // #729 CW-4b: a claim that names a lease is not "in flight": its holder and when.
    if (described.lease !== undefined) {
      const at = described.since !== undefined ? ` at ${described.since}` : '';
      const lease = saysLease ? ` (${leaseClause(described.lease)})` : '';
      return `'${step}' was ${takenPhrase(described, ctx)}${at}${lease}`;
    }
    const since = described.since !== undefined ? ` since ${described.since}` : '';
    return `'${step}' is in flight, ${takenPhrase(described, ctx)}${since}`;
  });
}

/**
 * The reason for each step in flight in another program (decisions C37, C205; #922 P2-2): the CLI's
 * one held line, from the step's composed entry — its state, then what frees it. `realm run advance`
 * prints it as a `Stopped:` reason; `realm run respond` and `realm run drain` as their own line —
 * the same words from here. A step whose question is open is not in flight (it waits on the answer).
 */
export function inFlightReasons(
  composed: Pick<ComposedWays, 'unavailable'>,
  ctx: RenderCtx = writerCtx(),
  takesBack?: ReadonlySet<string>,
  drive?: string,
): string[] {
  // #729 PR-0: the words are the CLI renderer's one line. #729 PR-3: a print helper, so its
  // commands carry the writer's marks by default. #729 CW-5c: `takesBack`, the steps a `realm agent`
  // drive takes back (the caller's `stepsTakenBack`).
  return heldEntriesOf(composed).map((held) => heldLine(held, ctx, takesBack, drive));
}

/**
 * The one ready line for agent steps (decisions C55, C59, C89, C96): `an agent step is ready: '<s>' —
 * drive it with realm agent --run-id <id> --provider <provider> --model <model>`, plural for two or
 * more; `undefined` when none is ready. `realm run advance` prints it as a `Stopped:` reason and
 * `realm run respond` as its own line — the same words from here.
 */
export function agentReadyReason(
  runId: string,
  agentSteps: readonly string[],
  ctx: RenderCtx = writerCtx(),
  drive?: string,
): string | undefined {
  // #729 PR-0: the words are the CLI renderer's one line. #729 PR-3: a print helper.
  return agentReadyLine(runId, agentSteps, ctx, drive);
}

/**
 * The line after the commands a run's state leaves (decisions C164, C181) — `realm run respond`
 * prints it after its owed lines, `realm run advance` after its ready line for an agent step: true
 * whether or not a process attends the run.
 */
export function attendingLine(commands: number): string {
  return `If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; ${commands === 1 ? 'the line above is' : 'the lines above are'} for when none is.`;
}

/**
 * decisions C202, C204; #625 A1b-2: the reasons, with the ended reason of a run that has ended said by
 * {@link endedResumeReason}. Every other reason unchanged.
 */
function withResumeWay(
  reasons: string[],
  run: Parameters<typeof resumeWay>[0],
  workflow: Parameters<typeof resumeWay>[1],
  sayEnding: boolean,
): string[] {
  const resumable = endedResumeReason(run, workflow, sayEnding);
  if (resumable === undefined) return reasons;
  const ended = `the run has ended (${writerCtx().word(deriveRunPhase(run), RUN_PHASE_WORDS)})`;
  return reasons.map((reason) => (reason === ended ? resumable : reason));
}

/**
 * decisions C202, C205; #625 A1b-2: the ended reason of a run that has ended. With `sayEnding` — the
 * run had ended before this command's read, or another program ended it during the call
 * (`saysHowItEnded`) — and always for an abandoned run: `the run has ended (<phase>). <how it ended>`,
 * the one ending composer's sentence (`runEndingOf`, its stored values through `ctx.escaped`), then
 * ` To run the work again, start a new run.` for an abandoned run, or ` To make '<step>' runnable
 * again: realm run resume <id> --from <step>` (`a failed step` and `<one of: …>` for several) when the
 * run offers the resume way (core's `offeredResumeWay`, F2). A run whose seal is the plain `complete`
 * arm, not classified, gets no sentence. Without `sayEnding` (this call's own act ended the run, and
 * its own lines said how): `the run has ended (<phase>) — to make '<step>' runnable again: <command>`
 * when it offers the resume way. `undefined` for any other run.
 */
function endedResumeReason(
  run: Parameters<typeof resumeWay>[0],
  workflow: Parameters<typeof resumeWay>[1],
  sayEnding: boolean,
): string | undefined {
  const ctx = writerCtx();
  const phase = deriveRunPhase(run);
  const opening = `the run has ended (${ctx.word(phase, RUN_PHASE_WORDS)})`;
  const resume = offeredResumeWay(run, workflow);
  const which =
    resume === undefined
      ? undefined
      : resume.steps.length === 1
        ? `'${resume.steps[0]}'`
        : 'a failed step';
  const plainComplete = run.sealed_by?.arm === 'complete' && run.sealed_by.classified !== true;
  const ending =
    (sayEnding || phase === 'abandoned') && !plainComplete
      ? runEndingOf(run, workflow, { quote: (escaped) => ctx.escaped(escaped) })
      : undefined;
  if (ending !== undefined) {
    const way =
      ending.wayOut.kind === 'new_run'
        ? ` ${NEW_RUN_SENTENCE}`
        : resume !== undefined
          ? ` To make ${which} runnable again: ${ctx.cmd(resume.command)}`
          : '';
    return `${opening}. ${ending.sentence}${way}`;
  }
  if (resume === undefined) return undefined;
  return `${opening} — to make ${which} runnable again: ${ctx.cmd(resume.command)}`;
}

/**
 * What this program's load of the project read (decision C209), from the loader's own result:
 * `hasCode` — the project holds code a load WITHOUT `--extensions-module` reads, a declared module
 * or a realm.yaml (decision C107); `readsManifest` — this load read a realm.yaml.
 */
export interface ProjectLoad {
  hasCode: boolean;
  readsManifest: boolean;
  /** The code is the run's own copy: when it was kept, as `25 Dec, 14:02`. */
  asOf?: string;
}

/**
 * The {@link ProjectLoad} of a load (decision C209). Without `--extensions-module` the registry
 * carries a code identity only when a realm.yaml or a declared module was found (decision C107);
 * with it, the declared modules are not loaded, so whether the project holds code is the workflow's
 * own `extensions` or the realm.yaml this load read.
 */
export function projectLoadOf(
  workflow: Pick<WorkflowDefinition, 'extensions'>,
  loaded: { registry: ExtensionRegistry; manifestPath?: string; isCopy?: true },
  overrideActive: boolean,
  run?: Pick<RunRecord, 'moves' | 'created_at' | 'project_code' | 'definition'>,
): ProjectLoad {
  const readsManifest = loaded.manifestPath !== undefined;
  const node = run && otherNodeOf(run);
  return {
    hasCode: overrideActive
      ? declaresExtensionModules(workflow) || readsManifest
      : loaded.registry.identity !== undefined,
    readsManifest,
    ...(loaded.isCopy === true && run !== undefined
      ? { asOf: codeKeptWords(run) + (node !== undefined ? `, on Node ${node}` : '') }
      : {}),
  };
}

/** A project with code and a realm.yaml — the words' default for a caller that read none itself. */
const PROJECT_WITH_CODE: ProjectLoad = { hasCode: true, readsManifest: true };

/**
 * Where the project code of a run's steps is loaded from (decision C98) — the folder
 * `loadProjectExtensions` anchors on: the workflow's own `trust_root` (its declared modules are
 * resolved under it, and its realm.yaml is read there) whatever folder the shell is in; for a
 * definition with none (made by an agent or from a string), the folder given with `--project`, else
 * the shell's own. With `--extensions-module`, that module replaces the declared ones.
 */
export function projectCodeWhere(
  workflow: Pick<WorkflowDefinition, 'trust_root'>,
  opts: { project?: string; extensionsModule?: string },
  cwd: string,
  // decisions C107, C209: what the load found there.
  load: ProjectLoad = PROJECT_WITH_CODE,
): string {
  return projectWords({ id: '', ...workflow }, opts, cwd, load).where;
}

/**
 * The line for a `--project` the command did not use (decision C108): the workflow has its own
 * project (its `trust_root`), and its code and realm.yaml are loaded from there — or, when that
 * project holds no code, `(no project code there)` (decision C121); with `--extensions-module`,
 * only its realm.yaml can be, `(no realm.yaml there)` when it has none (decision C209).
 * `undefined` when `--project` was not given or was used.
 */
export function projectNotUsedLine(
  workflow: Pick<WorkflowDefinition, 'id' | 'trust_root'>,
  opts: { project?: string; extensionsModule?: string },
  // decisions C121, C209: what the load found in the workflow's own project — the header's facts.
  load: ProjectLoad = PROJECT_WITH_CODE,
): string | undefined {
  return projectWords(workflow, opts, process.cwd(), load).notUsed;
}

/**
 * The project words, from ONE composer (decisions C98, C107, C108, C121, C209): where a run's
 * project code is loaded from — `the project code under <folder>`, `no project code (nothing to load
 * under <folder>)`, or the `--extensions-module` module, with `and the realm.yaml of <folder>` only
 * when the load read one — and, for a `--project` the workflow's own project overrides, the line
 * that says it was not used, with the same fact about what is loaded from that project. The folder
 * is the workflow's own `trust_root` whatever folder the shell is in; for a definition with none,
 * the folder given with `--project`, else the shell's.
 */
export function projectWords(
  workflow: Pick<WorkflowDefinition, 'id' | 'trust_root'>,
  opts: { project?: string; extensionsModule?: string },
  cwd: string,
  load: ProjectLoad,
): { where: string; notUsed?: string } {
  const root =
    workflow.trust_root ?? (opts.project !== undefined ? resolve(cwd, opts.project) : cwd);
  const override = opts.extensionsModule !== undefined;
  const where = override
    ? `the module ${resolve(cwd, opts.extensionsModule!)} (--extensions-module)${load.readsManifest ? ` and the realm.yaml of ${root}` : ''}`
    : load.hasCode
      ? projectCodeOf(root, load.asOf)
      : noProjectCode(root);
  if (opts.project === undefined || workflow.trust_root === undefined) return { where };
  // decision C209: with --extensions-module the project's own modules are not loaded — only its
  // realm.yaml is, when it has one.
  const code = override
    ? load.readsManifest
      ? `${workflow.trust_root}, and its realm.yaml is loaded from there`
      : `${workflow.trust_root} (no realm.yaml there)`
    : load.hasCode
      ? `${workflow.trust_root}, and its code is loaded from there`
      : `${workflow.trust_root} (no project code there)`;
  return {
    where,
    notUsed: `--project ${opts.project} was not used: workflow '${workflow.id}' has its own project, ${code}.`,
  };
}

/**
 * The `--project` help of `realm run advance` and `realm run respond` (decision C121): when it is
 * used — a workflow registered without a project folder — and that a workflow registered from a
 * folder loads its code from there.
 */
export const PROJECT_OPTION_HELP =
  'Used only for a workflow registered without a project folder (made by an agent or from a string): the folder whose realm.yaml and code it loads (default: current directory). A workflow registered from a folder loads its code from there, and --project is not used.';

/** `the project code under <folder>`, or for a run on its own copy when that code was the folder's. */
const projectCodeOf = (root: string, asOf: string | undefined): string =>
  asOf === undefined
    ? `the project code under ${root}`
    : `the project code of ${root} as it was on ${asOf}`;

/** `no project code (nothing to load under <folder>)` — a workflow with none (decision C107). */
function noProjectCode(root: string): string {
  return `no project code (nothing to load under ${root})`;
}

/**
 * Where a later `realm run advance` loads the run's project code from (decision C98), said before it
 * runs: under the workflow's own `trust_root` — whatever folder that shell is in — or, for a
 * definition with none, under the folder it runs in (or its `--project`).
 */
export function laterAdvanceCodeWhere(
  workflow: Pick<WorkflowDefinition, 'trust_root'>,
  // decision C107: whether any project code was found under the workflow's own project.
  hasCode = true,
  asOf?: string,
): string {
  if (workflow.trust_root === undefined) {
    return 'the project code under the folder it runs in (or its --project)';
  }
  return hasCode ? projectCodeOf(workflow.trust_root, asOf) : noProjectCode(workflow.trust_root);
}

/**
 * Whether the run still owes the engine work, though none of it can run now (decision C43): an
 * `auto` step the view refuses, or an `auto` step or guard in flight in another program. With no
 * act, every entry in `engine_runnable` is refused.
 */
function engineWorkOwed(
  run: RunForReasons,
  pending: PendingView,
  workflow: { steps: Record<string, { execution?: string } | undefined> },
): boolean {
  if (run.terminal_state || run.pending_gate !== undefined) return false;
  return (
    pending.engine_runnable.length > 0 ||
    pending.pending_guards.length > 0 ||
    inFlightSteps(run).some((step) => {
      const kind = workflow.steps[step]?.execution;
      return kind === 'auto' || kind === 'guard';
    })
  );
}

/** What `advanceRunCommand` returns to the action (and to tests). */
export interface AdvanceOutcome {
  lines: string[];
  exitCode: 0 | 1;
}

/**
 * Advances the run: prints the preview, runs what the engine owes, then says where it stopped.
 * Every line goes to stdout through `print` as it is produced (so `→ <step>` appears as it starts).
 */
export async function advanceRunFromShell(
  runId: string,
  opts: { project?: string; extensionsModule?: string },
  runStore: RunStore,
  workflowStore: WorkflowRegistrar,
  driver: Attributed | undefined,
  print: (line: string) => void,
  registryOverride?: ExtensionRegistry,
): Promise<0 | 1> {
  // decision C95: the reading the view judges the run at, so an open question whose time is up and
  // that declares `on_expiry` is named as owed — and `advanceRun` carries it out first. #715 (b):
  // the store's own reading, taken before the load; `advanceRun` takes its own. #729 CW-1b part 2:
  // `read` whole, with the lease facts the store attached.
  const read = await runStore.get(runId);
  const { record: run, at: now } = read;
  const workflow = await getWorkflowForRun(workflowStore, run, {
    retryVerb: 'advance again',
    verb: 'advance',
  });
  const projectDir = opts.project ?? process.cwd();
  const loaded =
    registryOverride === undefined
      ? await loadProjectExtensions(workflow, {
          ...(opts.extensionsModule !== undefined ? { overrideModule: opts.extensionsModule } : {}),
          projectDir,
          forRun: { run },
        })
      : undefined;
  const registry = registryOverride ?? loaded!.registry;

  const pending = describePending(workflow, read, registry);
  const keepsClaims = runStore.persistsClaims === true;
  // #729 PR-0 (A-10): the run's ways, composed by core and rendered here.
  const ways: ComposedWays = composeWaysAt(run, now, {
    definition: workflow,
    registry,
    persistsClaims: keepsClaims,
    lease_facts: read.lease_facts,
  });
  // decision C98: what comes from where — the folder the step's project code is loaded from (not
  // the shell's, unless it is), and the environment, which is the shell's. Decision C107: a
  // workflow with no project code is said to have none (the registry loaded no realm.yaml and no
  // module, so it carries no code identity); decision C108: a `--project` not used is said.
  // Decision C209: a realm.yaml is named only when this load read one (an injected registry read
  // none here).
  const load =
    loaded !== undefined
      ? projectLoadOf(workflow, loaded, opts.extensionsModule !== undefined, run)
      : { hasCode: true, readsManifest: false };
  const words = projectWords(workflow, opts, process.cwd(), load);
  print(
    `Advancing run ${runId} (workflow '${workflow.id}') with ${words.where}, in this shell's environment.`,
  );
  if (words.notUsed !== undefined) print(words.notUsed);
  print(
    `This program: ${identityWords(driver, writerCtx())} · project code: ${fitWords(judgeProgramFit(run, registry.identity), run)}.`,
  );
  print(`Last recorded driver: ${driverWords(run, workflow, writerCtx())}.`);
  // decision C37: a step another process holds is named before anything runs — so a second program
  // is told why it may find nothing to run.
  // #729 CW-4b: with nothing owed and no question open, the held line below says each lease.
  const heldLineFollows = pending.owed.length === 0 && run.pending_gate === undefined;
  const inFlight = run.terminal_state
    ? []
    : inFlightItems(read, keepsClaims, writerCtx(), !heldLineFollows);
  if (inFlight.length > 0) print(`In flight: ${withFullStop(inFlight.join('; '))}`);
  if (pending.owed.length === 0) {
    // decision C43: "Nothing is owed" only when nothing is; owed work none of which can run now
    // opens with what the engine can do.
    const opening = engineWorkOwed(run, pending, workflow)
      ? 'The engine can run nothing now'
      : 'Nothing is owed to the engine';
    // decision C103, F7 (a): at an open question the line renders the question's `respond` way,
    // composed by core from the record this command read — never by a call of the writer
    // `advanceRun`, which would run any step that became ready since that read.
    // #625 A1b-2: a run that had ended before this read says how it ended.
    // #729 CW-5c: the steps a `realm agent` drive takes back, from this read.
    const takesBack = stepsTakenBack(run, workflow, heldEntriesOf(ways));
    const drive = drivePlaceholders(workflow, run);
    const reasons = withResumeWay(
      stopReasons(ways, runId, deriveRunPhase(run), writerCtx(), takesBack, drive),
      run,
      workflow,
      run.terminal_state === true,
    );
    // decision C212: a reason that ends with a command ends without a full stop; several reasons
    // are each a line of their own, so none is joined to a command.
    if (reasons.length === 1) print(`${opening}: ${sentenceEnd(reasons[0]!)}`);
    else {
      print(`${opening}:`);
      for (const reason of reasons) print(`  ${sentenceEnd(reason)}`);
    }
    // decision C211 (walk c14 W3-4): a run that ended with cleanup steps left pending — the command
    // that runs them.
    const cleanupPreview = pendingCleanupLine(run, now);
    if (cleanupPreview !== undefined) print(cleanupPreview);
    // decision C181: the ready line for an agent step is followed by the line `realm run respond`
    // prints after its commands — a `realm workflow run` or `realm agent` waiting on the run goes on
    // by itself.
    const readyPreview = agentReadyReason(runId, pending.agent_steps, undefined, drive);
    if (readyPreview !== undefined && reasons.includes(readyPreview)) print(attendingLine(1));
    if (cannotGoOnWithRefusal(ways)) {
      print(cannotRunWayOut(ways, runId, deriveRunPhase(run), writerCtx()));
    }
    for (const line of wrongNameLines(ways, runId, writerCtx())) print(line);
    // decision C23 with D4.4: a step that cannot run here (refused before its claim, or
    // capability-blocked) exits 1 whether or not anything else was owed — the same code as after a
    // call that ran other steps.
    // #922 P2-2 (ladder row 4): it exits 1 too when the only thing it waits on is steps held past
    // their deadline.
    return !run.terminal_state &&
      (stepsThatCannotRun(pending).length > 0 || waitsOnlyOnPastHeld(ways))
      ? 1
      : 0;
  }
  // decision C207: with several owed, where this call stops — never a promise that all of them run.
  // #729 PR-0 (Part B): the owed work as the `advance` way carries it, in the CLI renderer's words.
  const owedWay: WayOf<'advance'> = (ways.ways.find((w) => w.verb === 'advance') as
    WayOf<'advance'> | undefined) ?? {
    verb: 'advance',
    conditions: [],
    run_id: runId,
    owed: pending.owed,
  };
  print(`Owed to the engine: ${owedItems(owedWay).join(', ')}${owedRunsWords(owedWay)}.`);

  let lastStep: string | undefined;
  // decision C123: the line that says this call carried out an expired question is printed when it
  // happens — before the steps it led to — and not again with the reply's other warnings.
  let expiryLine: string | undefined;
  // decision C187: the guards decided since the last step started. A step the loop picks after them
  // (it starts, or another process holds it) means each passed — a guard that ended the run lets no
  // step be picked — so their lines are printed before its line, in the order the steps ran. Those
  // left when the call returns are said below.
  let decidedGuards: string[] = [];
  const guardsSaid = new Set<string>();
  const sayDecidedGuards = (): void => {
    for (const guard of decidedGuards) {
      print(guardPassedLine(guard));
      guardsSaid.add(guard);
    }
    decidedGuards = [];
  };
  // One call of the engine's advance, with this command's callbacks — called again after the race
  // below (decision C194).
  async function advanceOnce() {
    const reply = await advanceRun(runStore, workflow, {
      runId,
      caller: 'advance',
      registry,
      // #729 PR-4 (01): a question this call opens is minted with the writer's private set.
      ...((set) => (set !== undefined ? { disclosure: set } : {}))(writerSetFor('private')),
      ...(driver !== undefined ? { driver } : {}),
      onExpiry: (line) => {
        expiryLine = line;
        print(`⚠ ${line}`);
      },
      onGuard: (guard) => {
        decidedGuards.push(guard);
      },
      onStep: (step) => {
        sayDecidedGuards();
        lastStep = step;
        print(`→ ${step}`);
      },
      // D6.1: a step another process took is said as a past-tense fact — never "cannot run here".
      // #729 CW-1b part 2: the re-read snapshot core passes, its lease fact read for the claim.
      onTaken: (step, record, snapshot: Pick<Snapshot, 'lease_facts'> = NO_SNAPSHOT) => {
        sayDecidedGuards();
        print(
          takenLine(
            step,
            describeClaimHolder(
              record.claims?.[step],
              keepsClaims,
              leaseFactOf(snapshot, record.claims?.[step]),
            ),
            writerCtx(),
          ),
        );
      },
      // decisions C194, C199, F7: the step this call ran was settled, or taken over, by another
      // process — or the run was ended — before its own outcome was recorded. Core's classifier names
      // the race and its loop goes on with what is left; said from the record, never "failed". A
      // claim refused because the record changed after this call read it (the run ended, a question
      // opened) ran nothing here: no line of its own — the stop reasons below say what the record
      // shows. The refusals' own warnings are said with the last reply's (the reply carries them).
      onNotRecorded: (
        step,
        kind,
        record,
        snapshot: Pick<Snapshot, 'lease_facts'> = NO_SNAPSHOT,
      ) => {
        sayDecidedGuards();
        print(outcomeNotRecordedLine(kind, record, step, keepsClaims, writerCtx(), snapshot));
      },
    });
    return reply;
  }
  const result = await advanceOnce();

  // decision C28: PR-1's lines for the guards this call settled. A reply carrying `ended_by` (a
  // guard a step's own write settled) gives the ending and its reason. Otherwise one passed line
  // per guard the loop settled — and, for a guard that ended the run, the reply's sentence, then
  // PR-1's `Reason:` line read off the record the call left (the loop's own guard replies carry no
  // `ended_by`).
  const endingLines = describeEndedBy(result);
  const chainedGuards = (result.chained_auto_steps ?? [])
    .map((c) => c.step)
    .filter((step) => workflow.steps[step]?.execution === 'guard' && !guardsSaid.has(step));
  // #715 (b) (D6-17, Amendment 4): the snapshot the engine judged its reply on — every line below
  // about the record after the call is judged on it; the run is never read again for them. A reply
  // that loaded no run carries none.
  const judged = judgedSnapshotOf(result);
  if (endingLines.length > 0) {
    // F13: a guard that passed in this call before the one that ended the run (not yet said before
    // a step's line) gets its passed line first, as below — also now that the loop's own guard
    // ending carries `ended_by`.
    for (const guard of chainedGuards) {
      if (guard !== result.ended_by?.step) print(guardPassedLine(guard));
    }
    for (const line of endingLines) print(line);
  } else {
    // decision C174 (pinning lane A, F2): only the guard the record names as the run's ending ended
    // it — a guard that passed, before a later step completed the run, prints its passed line.
    const guardEnding = judged !== undefined ? guardEndingOfRun(judged.record) : undefined;
    chainedGuards.forEach((guard) => {
      const endedTheRun = guardEnding?.step === guard;
      if (!endedTheRun) {
        print(guardPassedLine(guard));
        return;
      }
      print(result.context_hint);
      if (guardEnding.reason !== undefined) print(`Reason: ${guardEnding.reason}`);
    });
  }

  // decision C109: the reply's warnings — the expiry line among them (core prints nothing) — are
  // this command's to show; the expiry line was shown before the steps (C123).
  let expirySaid = false;
  for (const warning of result.warnings) {
    if (!expirySaid && warning === expiryLine) {
      expirySaid = true;
      continue;
    }
    print(`⚠ ${warning}`);
  }

  if (judged === undefined) {
    // #715 (b) (Amendment 4 (4)): the reply loaded no run — nothing is said about the record after
    // the call (no stop reasons from its ways, no phase line); the engine's own words stop the
    // command, naming the step they are about as the reply does.
    if (result.errors.length > 0) {
      const about = stopAbout(result);
      const words = result.errors.join(', ');
      print(`Stopped: ${about === undefined ? words : `'${about}': ${words}`}`);
    }
    return result.status === 'ok' ? 0 : 1;
  }
  const { record: after, at: afterAt } = judged;
  const afterView = describePending(workflow, judged, registry);
  // F7: the reply the call ended on, read by core's classifier against the record after the call —
  // `capability`, `failed` and `refused` stop the command; a race is never left here (core's loop
  // goes on past it).
  const stop = classifyStop(result, lastStep, after);
  const reasons: string[] = [];
  // A failed step is first. A capability block is not a failure (the run is NOT failed): the step
  // is named below as a step that cannot run here, from the view after the call. Decision C199:
  // "failed" comes from the record, never from the reply's status — only when the record lists the
  // step the refusal is about (`stopped_step`, or the guard the reply names) as failed. Any other
  // refusal names that step with the engine's words (or gives the words alone when it names none),
  // and names it once: never also as in flight in another program, which a claim this call took and
  // its refusal left on the record would make it read as.
  const about = stopAbout(result);
  const refusal = stop?.kind === 'failed' || stop?.kind === 'refused';
  // F8 (review G2-R2): a guard that ended the run `failed` while this call ran (its path found
  // nothing) is a step that failed: round 26's rule ("failed" from the record) covers it as it covers
  // an `auto` step — said first, with the guard's own reason, and the exit code is 1. A guard that
  // aborted the run did not fail; one that failed before this call read the run is not this call's;
  // one this call's own refusal already names (its settle was refused) is said once, by that line.
  const ending = guardEndingOfRun(after);
  const guardFailed =
    !run.terminal_state &&
    ending !== undefined &&
    after.failed_steps.includes(ending.step) &&
    !run.failed_steps.includes(ending.step) &&
    !(refusal && about === ending.step);
  if (guardFailed) reasons.push(`'${ending.step}' failed: ${ending.reason ?? ending.sentence}`);
  if (refusal) {
    const words = result.errors.join(', ');
    reasons.push(
      about === undefined
        ? words
        : stop.kind === 'failed'
          ? `'${about}' failed: ${words}`
          : `'${about}': ${words}`,
    );
  }
  // #729 PR-0 (A-10): the stop reasons from the ways of the record as this call left it — what is
  // owed read from that record as it is; the step this call's refusal names is said once, by that
  // line, so it is never also listed as in flight in another program (its claim is this call's).
  const composedAfter = composeWaysAt(after, afterAt, {
    definition: workflow,
    registry,
    persistsClaims: runStore.persistsClaims === true,
    lease_facts: judged.lease_facts,
  });
  const afterWays: ComposedWays =
    refusal && about !== undefined
      ? {
          ...composedAfter,
          unavailable: composedAfter.unavailable.filter(
            (u) => !(u.code === 'held_elsewhere' && u.facts.step === about),
          ),
        }
      : composedAfter;
  // #625 A1b-2: said once — how the run ended only when another program ended it during the call
  // (core's `saysHowItEnded`); a run this call ended said it in its own lines above.
  const sayEnding = saysHowItEnded(result, after);
  const oldCode = await oldCodeSentence(registry, workflow, run, after, inTerminal);
  if (oldCode !== undefined) reasons.push(oldCode);
  const takesBack = stepsTakenBack(after, workflow, heldEntriesOf(afterWays));
  const drive = drivePlaceholders(workflow, after);
  reasons.push(
    ...withResumeWay(
      stopReasons(afterWays, runId, deriveRunPhase(after), writerCtx(), takesBack, drive),
      after,
      workflow,
      sayEnding,
    ),
  );
  if (reasons.length > 1) {
    const none = reasons.indexOf('nothing is ready to run now');
    if (none >= 0) reasons.splice(none, 1);
  }
  // decision C37: a run that completed is not a stop — the phase line below says it, so its ending
  // gets no `Stopped:` line (any other reason that holds still does).
  // #729 PR-3 correction 5 (J-2): the reason carries the phase as a word span, so the ending is
  // built the same way in this process — equal by construction.
  // #625 A1b-2: by the phase, not the string — the ended reason of a completed run may now carry how
  // it completed.
  const completedEnding =
    deriveRunPhase(after) === 'completed'
      ? withResumeWay(
          [`the run has ended (${writerCtx().word('completed', RUN_PHASE_WORDS)})`],
          after,
          workflow,
          sayEnding,
        )[0]
      : undefined;
  // decision C181: right after the ready line for an agent step, the line `realm run respond` prints
  // after its commands.
  const ready = agentReadyReason(runId, afterView.agent_steps, undefined, drive);
  for (const reason of reasons.filter((r) => r !== completedEnding)) {
    print(reason === oldCode ? reason : `Stopped: ${reason}`);
    if (reason === ready) print(attendingLine(1));
  }
  for (const line of programSentences(registry, workflow, run, after)) print(`⚠ ${line}`);
  // decision C208: a run that ended while this call ran gets each cleanup step's outcome, read off
  // the record, before the last line — the composer `realm run respond` prints them with. Decision
  // C210: only the cleanup steps this ending ran or left pending (their status changed since the
  // record this call read) — never one that completed or failed at an earlier ending.
  if (!run.terminal_state && after.terminal_state) {
    for (const line of finalizerOutcomeLines(after, run)) print(line);
    // decision C211 (walk c14 W3-4): cleanup steps this ending left pending — the command that runs
    // them, with code that has their handlers.
    const cleanup = pendingCleanupLine(after, afterAt);
    if (cleanup !== undefined) print(cleanup);
  }
  // decision C44: when the run stops on a step refused before its claim with nothing else ready, the
  // last line is the way out (it carries the phase); otherwise the phase line.
  print(
    cannotGoOnWithRefusal(afterWays)
      ? cannotRunWayOut(afterWays, runId, deriveRunPhase(after), writerCtx())
      : `Run ${runId}: phase '${writerCtx().word(deriveRunPhase(after), RUN_PHASE_WORDS)}'`,
  );
  for (const line of wrongNameLines(afterWays, runId, writerCtx())) print(line);
  const refused = !after.terminal_state && stepsThatCannotRun(afterView).length > 0;
  // #922 P2-2 (ladder row 4): steps held past their deadline as the only thing it waits on.
  const pastHeldOnly = !after.terminal_state && waitsOnlyOnPastHeld(afterWays);
  return refusal || refused || guardFailed || pastHeldOnly ? 1 : 0;
}

export const runAdvanceCommand = new Command('advance')
  .description(
    "Run what a run owes the engine — an expired question's declared on_expiry, then its guards and automatic steps — from this shell, with no model provider and no key",
  )
  .argument('<run-id>', 'ID of the run to advance')
  .option('--project <dir>', PROJECT_OPTION_HELP)
  .option(
    '--extensions-module <path>',
    "CODE override: module that REPLACES the workflow's declared 'extensions' modules (repair tool)",
  )
  .action(async (runId: string, opts: { project?: string; extensionsModule?: string }) => {
    // U1b Unit 2 (D1): in log mode the work runs in a second process, which this one relays and
    // masks — decided before the identity and the store; this process then never returns from it.
    await relayIfLogged();
    setSettingsDoor('asks');
    // The program's name is checked first: a name that cannot be used prints one line and exits 1
    // before any work.
    const driver = resolveProgramIdentity(
      'advance',
      'it is written as the program that ran the steps, and advance checks it before reading the run, so nothing was run',
    );
    // #616 PR-2a (iii): the one door, opened once.
    const home = await openCliHome();
    const runStore = home.runStore;
    const workflowStore = home.workflowStore;
    try {
      const code = await advanceRunFromShell(runId, opts, runStore, workflowStore, driver, (l) =>
        console.log(l),
      );
      exitProcess(code);
    } catch (err) {
      console.error(errorWithCommand(err, writerCtx()));
      exitProcess(1);
    }
  });
