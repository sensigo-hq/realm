// `realm run move`: brings an open or failed run to the newest registered version of its workflow, and
// to today's code of its project.
//
// The preview and the move are one calculation: core's pure `move_run` transform. Without `--force` it
// is applied to the record that was read, and what it gives is compared with that record; with it, the
// store applies the same change in its own write, refused when the run is no longer the one judged. The
// copy of the code that the preview compared is made just before that write.
import { Command } from 'commander';
import {
  WorkflowError,
  applySettlement,
  classifyInProgressClaims,
  closestKey,
  composeWaysAt,
  definitionAbsenceOf,
  deriveRunPhase,
  describeGuardLines,
  evidenceToday,
  heldVersionHash,
  isGateTrust,
  pendingCleanupLine,
  propagateSkips,
  resumeWay,
  scanListedRuns,
  sentenceEnd,
  shellWord,
  validateRunParams,
  withFullStop,
  withStepsRenamed,
  workflowVersionOf,
  type MoveRunDelta,
  type RunRecord,
  type SettlementResult,
  type Snapshot,
  type StepDefinition,
  type StoreSettlement,
  type WorkflowDefinition,
  contextTextsOf,
  keepCopies,
  loadWorkflowContext,
  missingTexts,
  readNewTexts,
  usesOf,
  withNewTexts,
  dayWords,
} from '@sensigo/realm';
import { openCliHome, type CliHome } from '../lib/home.js';
import { drivePlaceholders, stillToCome } from '../lib/steps-to-come.js';
import {
  cannotKeep,
  codeChanges,
  listedChanges,
  quoted,
  type CodeChange,
} from '../extensions/code-change.js';
import { keepListedFiles, keepTodays } from '../extensions/keep-project-code.js';
import type { ProjectCode } from '../extensions/project-code.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { RUN_PHASE_WORDS, writerCtx } from '../output/writer.js';
import { reclaimStepFlag, stopReasons } from './ways-renderer.js';

/** One chosen run, judged; `gone`: its finished and failed steps the newest version does not have. */
interface Judged {
  readonly id: string;
  readonly kind: 'nothing' | 'refused' | 'fits';
  readonly lines: readonly string[];
  readonly gone: readonly string[];
  /** The step names `--renamed` may give as an old one: the run's version's, and its own. */
  readonly known: readonly string[];
  /** What moves it: on a run that fits only. */
  readonly delta?: MoveRunDelta;
  /** The project code it gets: its copy is made first. `keeps`: it has a copy of its own code now. */
  readonly code?: ProjectCode;
  readonly keeps?: boolean;
}

const list = (steps: readonly string[]): string => steps.join(', ');
const isCleanup = (definition: WorkflowDefinition, step: string): boolean =>
  definition.steps[step]?.execution === 'finalizer';

/** The finished and failed steps of `run` that `target` does not have. */
const goneFrom = (run: RunRecord, target: WorkflowDefinition): string[] =>
  [...new Set([...run.completed_steps, ...run.failed_steps])].filter(
    (step) => target.steps[step] === undefined,
  );

/** What was said with `--renamed`: each step's old name, then its new one. */
type Renamed = Record<string, string>;
const nameIn = (renamed: Renamed, step: string): string =>
  Object.hasOwn(renamed, step) ? renamed[step]! : step;

const didYouMean = (name: string, names: readonly string[]): string => {
  const near = closestKey(name, names);
  return near === undefined ? '' : ` Did you mean '${near}'?`;
};

/** The steps the run's own row and its history name. */
const namedBy = (run: RunRecord): Set<string> =>
  new Set([
    ...run.completed_steps,
    ...run.in_progress_steps,
    ...run.failed_steps,
    ...run.skipped_steps,
    ...evidenceToday(run).map((entry) => entry.step_id),
  ]);

const kindOf = (step: StepDefinition): string =>
  isGateTrust(step.trust)
    ? 'a question to a person'
    : {
        agent: 'an agent step',
        auto: 'a step Realm runs',
        guard: 'a guard step',
        finalizer: 'a cleanup step',
      }[step.execution];

/** Why a step of `run` can't take the new name given for it. `own`: the version it is held to. */
const renameReasons = (
  run: RunRecord,
  own: WorkflowDefinition | undefined,
  target: WorkflowDefinition,
  renamed: Renamed,
): string[] =>
  Object.entries(renamed).flatMap(([step, to]) => {
    if (namedBy(run).has(to) || own?.steps[to] !== undefined)
      return [`'${to}' is already another step of this run, so '${step}' can't take its name.`];
    const was = own?.steps[step] && kindOf(own.steps[step]);
    const is = kindOf(target.steps[to]!);
    return was === undefined || was === is
      ? []
      : [`'${step}' is ${was}, and '${to}' is ${is}: that is another step, not a new name.`];
  });

/** What a rename does to `run`, for each step it was said of. */
function renameLines(run: RunRecord, renamed: Renamed): string[] {
  return Object.entries(renamed).map(([step, to]) => {
    if (run.pending_gate?.step_name === step)
      return `  The question '${step}' becomes '${to}'. It stays open as it is.`;
    const last = evidenceToday(run)
      .filter((entry) => entry.step_id === step)
      .at(-1);
    const on = last === undefined ? '' : ` on ${dayWords(new Date(last.completed_at))}`;
    if (run.completed_steps.includes(step))
      return `  '${step}', finished${on}, becomes '${to}'. It will not run again.`;
    if (run.failed_steps.includes(step))
      return `  '${step}', which failed${on}, becomes '${to}'. It runs again only when you resume the run.`;
    if (run.skipped_steps.includes(step)) return `  '${step}', which was skipped, becomes '${to}'.`;
    return `  The rename of '${step}' doesn't touch this run.`;
  });
}

/**
 * Every reason `run` does not fit `target`, in the words the person reads. `run` and `held` have the new
 * names already; `snap` is the run as it is stored, so what is said of a claim names the step as it is.
 */
function misfitReasons(
  snap: Snapshot,
  run: RunRecord,
  held: WorkflowDefinition,
  target: WorkflowDefinition,
  dropped: ReadonlySet<string>,
): string[] {
  const ctx = writerCtx();
  const reasons: string[] = [];
  /** How to say that a step was renamed, the new name left open. */
  const ifRenamed = (step: string): string =>
    `If '${step}' was renamed, say so: ${ctx.cmd(`--renamed ${shellWord(step)}=<new name>`)}`;
  const asking = run.pending_gate?.step_name;
  if (asking !== undefined && !isGateTrust(target.steps[asking]?.trust)) {
    reasons.push(
      `'${asking}' is asking a question now, and ` +
        (target.steps[asking] === undefined
          ? `the newest version has no such step. ${ifRenamed(asking)}`
          : 'in the newest version it asks nothing.'),
    );
  }
  // Told apart as `realm run resume` does: a claim past its deadline or whose lease no program holds
  // is dead, a step with no claim can be freed; any other may be alive.
  for (const { step, state } of classifyInProgressClaims(snap)) {
    if (step === snap.record.pending_gate?.step_name) continue;
    const free = ctx.cmd(`realm run reclaim ${run.id} ${reclaimStepFlag(step)} --force`);
    reasons.push(
      snap.record.claims?.[step] === undefined
        ? `'${step}' was started, and nothing shows by which program. If none works on it now, free it first: ${free}`
        : state === 'claim_stale'
          ? `'${step}' was taken by a program that is gone. Free it first: ${free}`
          : `'${step}' is being worked on now. Wait until it is done.`,
    );
  }
  const added = Object.keys(target.steps).filter((step) => held.steps[step] === undefined);
  if (added.length > 0) {
    for (const step of goneFrom(run, target)) {
      if (dropped.has(step)) continue;
      const how = run.failed_steps.includes(step) ? 'it failed' : 'it finished';
      reasons.push(
        `'${step}' has already run (${how}), and the newest version doesn't have it but has new steps: ` +
          `${list(added)}. If one of them does the same work, moving would do it twice. ` +
          `${ifRenamed(step)}. ` +
          `If it was really removed: ${ctx.cmd(`--dropped ${shellWord(step)}`)}`,
      );
    }
  }
  // It would have no way on after the move, while today it can be resumed on its own version.
  if (run.terminal_state && resumeWay(run, target) === undefined) {
    // The reason above has said it already of a step that was not named with --dropped.
    const unsaid =
      added.length > 0 ? run.failed_steps.find((step) => dropped.has(step)) : undefined;
    reasons.push(
      run.failed_steps.length > 0
        ? `No step that failed is in the newest version, so this run could not be resumed after the move: ${list(run.failed_steps)}.` +
            (unsaid === undefined ? '' : ` ${ifRenamed(unsaid)}`)
        : 'Nothing in this run can be resumed, so there is nothing to move it for.',
    );
  }
  if (target.params_schema !== undefined) {
    try {
      validateRunParams(run.params, target.params_schema, target.id);
    } catch (err) {
      const rows = err instanceof WorkflowError ? (err.facts as { errors?: unknown })?.errors : [];
      const missing =
        Array.isArray(rows) &&
        rows.length > 0 &&
        rows.every((row: { keyword?: unknown }) => row.keyword === 'required');
      const said = err instanceof Error ? err.message : String(err);
      const words = said.replace(`Invalid params for workflow '${target.id}': `, '');
      reasons.push(
        withFullStop(
          missing
            ? `The newest version needs an input this run wasn't given: ${words}`
            : `This run's inputs don't pass the newest version's check: ${words}`,
        ),
      );
    }
  }
  for (const [step, entry] of Object.entries(run.finalizer_ledger ?? {})) {
    if (entry.status !== 'pending' || isCleanup(target, step)) continue;
    reasons.push(
      `Cleanup step '${step}' is still to be delivered, and the newest version doesn't have it. ` +
        `First: ${ctx.cmd(`realm run drain ${run.id} --force`)}`,
    );
  }
  return reasons;
}

/**
 * What the move changes for `run`: the lines between its first line and the verdict. `held`: the version
 * it is held to, when that can be read, and `now` its steps still to come.
 */
function changeLines(
  run: RunRecord,
  moved: Extract<SettlementResult, { applied: true }>,
  held: WorkflowDefinition | undefined,
  now: readonly string[],
  target: WorkflowDefinition,
): string[] {
  const then = stillToCome(target, run, moved.run);
  // A step's text and the text of the agent profile it runs with.
  const textOf = (definition: WorkflowDefinition, step: string): string => {
    const profile = definition.steps[step]?.agent_profile;
    const hash = profile && definition.resolved_profiles?.[profile]?.content_hash;
    return JSON.stringify([definition.steps[step], hash]);
  };
  // The model an agent step asks for: its own, else the one of every step that names none.
  const asks = (definition: WorkflowDefinition | undefined, step: string): string | undefined => {
    const def = definition?.steps[step];
    return def?.execution === 'agent'
      ? (def.model ?? definition?.defaults?.model ?? '')
      : undefined;
  };
  // And how hard that model is asked to think: the step's own word, or the one beside the shared model.
  const asksEffort = (of: WorkflowDefinition | undefined, step: string): string | undefined => {
    const def = of?.steps[step];
    if (def?.execution !== 'agent') return undefined;
    return def.effort ?? (def.model === undefined ? of?.defaults?.effort : undefined) ?? '';
  };
  const changed = (ask: typeof asks, none: string): string[] =>
    then.flatMap((step) => {
      const [was, is] = [now.includes(step) ? ask(held, step) : undefined, ask(target, step)];
      return was === undefined || is === undefined || was === is
        ? []
        : [`${step} (${was || none} → ${is || none})`];
    });
  // Skipped earlier, though this version, asked afresh, would not skip it.
  const afresh = propagateSkips({ ...moved.run, skipped_steps: [] }, target).skipped;
  const gone = goneFrom(run, target);
  // A step's condition is read once every step before it has finished: until then it can still skip it.
  const undecided = (step: string): boolean =>
    target.steps[step]?.when !== undefined &&
    (target.steps[step].depends_on ?? []).some(
      (before) => then.includes(before) || before === run.pending_gate?.step_name,
    );
  const lines = (
    [
      ['Will not run any more', now.filter((step) => !then.includes(step))],
      [
        'Will run now',
        then
          .filter((step) => !now.includes(step))
          .map((step) => (undecided(step) ? `${step} (only if its condition holds)` : step)),
      ],
      [
        'Changed, still to come',
        then.filter(
          (step) => held && now.includes(step) && textOf(held, step) !== textOf(target, step),
        ),
      ],
      ['Asks for another model', changed(asks, 'the one given at the start')],
      ['Asks for another effort', changed(asksEffort, 'none named')],
      [
        'Stays skipped',
        run.terminal_state
          ? []
          : run.skipped_steps.filter(
              (step) => target.steps[step] !== undefined && !afresh.includes(step),
            ),
      ],
      [
        'No longer in the workflow, already done',
        gone.map((step) => (run.failed_steps.includes(step) ? `${step} (it failed)` : step)),
      ],
    ] as const
  ).flatMap(([title, steps]) => (steps.length > 0 ? [`${title}: ${list(steps)}`] : []));
  if (moved.transitioned) {
    const guard = moved.guards?.at(-1);
    lines.push(
      guard === undefined
        ? 'Nothing is left to do: moving it ends the run.'
        : `Guard step '${guard.step}' decides at once: moving it ends the run.`,
    );
  }
  if (held === undefined) {
    lines.push("The version it is held to can't be read, so the steps it had are not compared.");
  } else if (lines.length === 0) lines.push('The steps still to come are the same.');
  return lines.map((line) => `  ${line}`);
}

/** Judges one run against the newest version, as `move_run` would change it. Writes nothing. */
async function judge(
  home: CliHome,
  snap: Snapshot,
  target: WorkflowDefinition,
  dropped: ReadonlySet<string>,
  given: Renamed,
  codeChange: ReturnType<typeof codeChanges>,
  take: readonly string[],
): Promise<Judged> {
  const { record: stored } = snap;
  const { id } = stored;
  let run = stored;
  const phase = deriveRunPhase(run);
  const word = writerCtx().word(phase, RUN_PHASE_WORDS);
  const line = (kind: Judged['kind'], text: string): Judged => {
    return { id, kind, lines: [`Run ${id} ${text}`], gone: [], known: [] };
  };
  if (phase === 'completed' || phase === 'aborted') {
    return line('refused', `has ended (${word}), so it can't be moved. Nothing was changed.`);
  }
  const isFollowing = run.definition?.follows === true;
  if (isFollowing && take.length === 0) {
    return line('nothing', 'follows the newest version by itself (open_runs: follow).');
  }
  const hash = heldVersionHash(run);
  const isNewest = isFollowing || hash === workflowVersionOf(target).hash;
  let held: WorkflowDefinition | undefined;
  let own: WorkflowDefinition | undefined;
  try {
    own = isNewest
      ? target
      : (hash && (await home.workflowStore.getVersion(run.workflow_id, hash))) || undefined;
    held = own;
  } catch (err) {
    // Moving is the way on from a version that cannot be used any more. Which of the newest version's
    // steps are new cannot be told then, so every one this run has not run counts as new.
    if (definitionAbsenceOf(err, run) === undefined) throw err;
    const ran = [...run.completed_steps, ...run.failed_steps];
    const steps = Object.entries(target.steps).filter(([step]) => ran.includes(step));
    held = { ...target, steps: Object.fromEntries(steps) };
  }
  if (held === undefined) {
    return line('nothing', "isn't held to a version: it takes the newest one at its next step.");
  }
  // A run that follows the newest version uses today's code by itself: only files are brought to it.
  const code: CodeChange = isFollowing ? { lines: [] } : await codeChange(stored, isNewest);
  // A pair for a step this run doesn't have is no part of its move. When its version can't be read, it
  // can't be told which steps it had, so every pair is.
  const known = [...namedBy(stored), ...Object.keys(own?.steps ?? given)];
  const renamed: Renamed = Object.fromEntries(
    Object.entries(given).filter(([step]) => known.includes(step)),
  );
  const rename = (definition: WorkflowDefinition): WorkflowDefinition => ({
    ...definition,
    steps: Object.fromEntries(
      Object.entries(definition.steps).map(([step, def]) => [nameIn(renamed, step), def]),
    ),
  });
  run = withStepsRenamed(stored, renamed);
  // The files the newest version lists and this run has not read. What it has stays as it is, but for
  // what `--take` names.
  const read = await readNewTexts(target, run, stillToCome(target, run, run), snap.at);
  const before = withNewTexts(run, read);
  const changed = await listedChanges(before, target);
  const taken = take.filter((name) => changed.some((one) => one.name === name));
  const todays = await loadWorkflowContext(target, snap.at, taken);
  const texts = { ...read, ...todays };
  const files = listedLines(changed, taken);
  if (isNewest && !code.brings && !code.refused && taken.length === 0) {
    const withCode = code.isTodays === true ? ", with today's code" : '';
    const asKept = take.length > 0 ? `, and its ${quoted(take)} ${isOrAre(take)} today's` : '';
    const nothing = line('nothing', `is already on the newest version${withCode}${asKept}.`);
    return { ...nothing, lines: [...nothing.lines, ...files] };
  }
  const gone = goneFrom(run, target);
  const state =
    stored.pending_gate !== undefined
      ? `waiting for an answer to '${stored.pending_gate.step_name}'`
      : word;
  const head = `Run ${id} (${run.workflow_id}, ${state}):`;
  const wrong = renameReasons(stored, own, target, renamed);
  const coming = stillToCome(target, run, run);
  const missing = missingTexts(target, contextTextsOf(withNewTexts(run, texts)) ?? {}, coming);
  const reasons =
    wrong.length > 0
      ? wrong
      : [
          ...misfitReasons(snap, run, rename(held), target, dropped),
          ...missing.map((reason) => `${reason}.`),
        ];
  if (reasons.length > 0) {
    const verdict = "It doesn't fit the newest version, and nothing was changed:";
    const lines = [head, verdict, ...reasons.map((reason) => `  ${reason}`)];
    return { id, kind: 'refused', lines, gone, known };
  }
  if (code.refused !== undefined)
    return { id, kind: 'refused', lines: [head, code.refused], gone, known };
  const said = gone.filter((step) => dropped.has(step));
  const delta: MoveRunDelta = {
    kind: 'move_run',
    expected_version: run.version,
    door: 'realm_run_move',
    ...(said.length > 0 ? { dropped: said } : {}),
    ...(Object.keys(renamed).length > 0 ? { renamed } : {}),
    ...(code.brings !== undefined ? { project_code: code.brings } : {}),
    ...(Object.keys(texts).length > 0 ? { workflow_context: texts } : {}),
    ...(taken.length > 0 ? { taken } : {}),
  };
  const moved = applySettlement(stored, delta, target, { at: snap.at, cascadeGuards: true });
  if (!moved.applied) throw new Error(`move_run was refused: ${moved.reason}`);
  const lines = [
    head,
    ...renameLines(stored, given),
    ...changeLines(
      run,
      moved,
      own && rename(own),
      own ? stillToCome(own, stored).map((step) => nameIn(renamed, step)) : [],
      target,
    ),
    ...code.lines,
    ...files,
  ];
  const keeps = stored.project_code?.kept === true;
  const copy = code.code !== undefined ? { code: code.code, keeps } : {};
  return { id, kind: 'fits', lines, gone, known, delta, ...copy };
}

const isOrAre = (names: readonly unknown[]): string => (names.length === 1 ? 'is' : 'are');

/** The listed files that differ from today's: those the run gets, and those it keeps as they are. */
function listedLines(
  changed: Awaited<ReturnType<typeof listedChanges>>,
  taken: readonly string[],
): string[] {
  const stays = changed.filter(({ name }) => !taken.includes(name));
  const canTake = stays.filter((one) => one.canTake).map(({ name }) => name);
  const names = stays.map(({ name }) => name);
  const [first] = canTake;
  return [
    ...(taken.length > 0 ? [`  It gets today's ${quoted(taken)}.`] : []),
    ...(names.length > 0
      ? [
          `  ${quoted(names)} ${names.length === 1 ? 'has' : 'have'} changed since. This run keeps its own.` +
            (first !== undefined
              ? ` To give it today's ${quoted(canTake)}, add ${writerCtx().cmd(canTake.map((name) => `--take ${name}`).join(' '))}`
              : ''),
        ]
      : []),
  ];
}

/** Why today's file can't be brought to a run by the name `--take` gives; `undefined` when it can. */
function cannotTake(name: string, target: WorkflowDefinition): string | undefined {
  const listed = Object.keys(target.workflow_context ?? {});
  if (!listed.includes(name))
    return `The newest version lists no '${name}' under workflow_context, so --take can't name it.${didYouMean(name, listed)}`;
  if (target.workflow_context![name]!.source.program !== undefined)
    return `'${name}' is a program of this machine: every run uses today's, so there is nothing to take.`;
  const { text, place } = usesOf(target, name);
  if (text)
    return `The text of '${name}' is shown to a person or a model, or sent, so a run keeps the one it began with. For a new one, start a new run.`;
  return place
    ? undefined
    : `No step is handed the place of '${name}', so there is nothing to take.`;
}

/** What comes next for a run that was moved, as the other commands say it for such a run. */
function nextLines(
  home: CliHome,
  settled: Extract<StoreSettlement, { applied: true }>,
  target: WorkflowDefinition,
): string[] {
  const { run, at } = settled;
  const ctx = writerCtx();
  const phase = deriveRunPhase(run);
  if (phase === 'failed' || phase === 'abandoned') {
    const resume = resumeWay(run, target);
    return resume === undefined ? [] : [`Go on with: ${ctx.cmd(resume.command)}`];
  }
  const ways = composeWaysAt(run, at, {
    definition: target,
    persistsClaims: home.runStore.persistsClaims === true,
    lease_facts: settled.lease_facts,
  });
  const cleanup = pendingCleanupLine(run, at);
  return [
    ...describeGuardLines(settled),
    ...stopReasons(ways, run.id, phase, ctx, undefined, drivePlaceholders(target, run)).map(
      (reason) => sentenceEnd(reason.charAt(0).toUpperCase() + reason.slice(1)),
    ),
    ...(cleanup !== undefined ? [cleanup] : []),
  ];
}

interface MoveOptions {
  workflow?: string;
  force?: boolean;
  dropped: string[];
  renamed: string[];
  take: string[];
}

/** The pairs of `--renamed`, or the reason they are refused, whatever the runs: nothing was read yet. */
function renamedPairs(given: readonly string[], target: WorkflowDefinition): Renamed {
  const pairs: [string, string][] = [];
  const refuse = (why: string): never => {
    throw new Error(`${why} Nothing was changed.`);
  };
  for (const pair of given) {
    const [step, to, more] = pair.split('=');
    if (!step || !to || more !== undefined)
      return refuse(`--renamed takes <old name>=<new name>, not '${pair}'.`);
    if (target.steps[step] !== undefined)
      return refuse(`The newest version still has a step '${step}', so it was not renamed.`);
    if (target.steps[to] === undefined)
      return refuse(
        `The newest version has no step '${to}', so '${step}' can't be renamed to it.` +
          didYouMean(to, Object.keys(target.steps)),
      );
    const clash = pairs.find(([one, other]) => (one === step) !== (other === to));
    if (clash !== undefined)
      return refuse(
        clash[0] === step
          ? `'${step}' is given two new names, '${clash[1]}' and '${to}'.`
          : `'${clash[0]}' and '${step}' are both renamed to '${to}'.`,
      );
    pairs.push([step, to]);
  }
  return Object.fromEntries(pairs);
}

/** The runs to judge: the one named, or every run of the workflow that has not ended. */
async function chosenRuns(home: CliHome, runId: string | undefined, workflow: string) {
  if (runId !== undefined) return [runId];
  const ids: string[] = [];
  const filter = { workflow, terminal: false };
  for await (const page of scanListedRuns(home.runStore, filter, { pageSize: 1000 })) {
    for (const item of page.items) if (item.kind === 'run') ids.push(item.run.record.id);
  }
  return ids;
}

/** Judges, prints, and with `--force` moves. Answers whether every chosen run fits, or was moved. */
async function runMove(runId: string | undefined, opts: MoveOptions): Promise<boolean> {
  if ((runId === undefined) === (opts.workflow === undefined)) {
    throw new Error('Give one run ID, or --workflow <id> for every open run of a workflow.');
  }
  const by =
    opts.force === true ? resolveProgramIdentity('move', 'nothing was changed') : undefined;
  const home = await openCliHome();
  const workflow = opts.workflow ?? (await home.runStore.get(runId!)).record.workflow_id;
  const target = await home.workflowStore.get(workflow).catch((err: unknown) => {
    if (!(err instanceof WorkflowError) || err.code !== 'STATE_WORKFLOW_NOT_FOUND') throw err;
    throw new Error(
      `Workflow '${workflow}' isn't registered, so there is no newest version to move to. ` +
        `Register it first: ${writerCtx().cmd('realm workflow register <file>')}`,
    );
  });
  const dropped = new Set(opts.dropped);
  const renamed = renamedPairs(opts.renamed, target);
  const take = [...new Set(opts.take)];
  for (const name of take) {
    const why = cannotTake(name, target);
    if (why !== undefined) throw new Error(`${why} Nothing was changed.`);
  }
  const chosen = await chosenRuns(home, runId, workflow);
  if (chosen.length === 0) {
    console.log(`Workflow '${workflow}' has no open run.`);
    return true;
  }
  // Every run is judged before one is written, so a wrong --dropped is refused with nothing changed.
  const judged: Judged[] = [];
  const codeChange = codeChanges(target);
  for (const id of chosen) {
    try {
      judged.push(
        await judge(home, await home.runStore.get(id), target, dropped, renamed, codeChange, take),
      );
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const lines = [`Run ${id} can't be moved, and nothing was changed: ${withFullStop(why)}`];
      judged.push({ id, kind: 'refused', lines, gone: [], known: [] });
    }
  }
  const unknown = opts.dropped.find((step) => !judged.some((one) => one.gone.includes(step)));
  if (unknown !== undefined) {
    throw new Error(
      `'${unknown}' isn't a finished or failed step of ${runId === undefined ? 'an open run of this workflow' : 'this run'} ` +
        `that the newest version leaves out, so --dropped can't name it. Nothing was changed.`,
    );
  }
  const known = judged.flatMap((one) => one.known);
  const nobodys = Object.keys(renamed).find((step) => !known.includes(step));
  if (nobodys !== undefined && known.length > 0) {
    const none = runId === undefined ? 'No run that can be moved has a' : 'This run has no';
    throw new Error(
      `${none} step '${nobodys}', so --renamed can't name it.${didYouMean(nobodys, known)} Nothing was changed.`,
    );
  }
  const ctx = writerCtx();
  const again = [
    `realm run move ${runId ?? `--workflow ${shellWord(workflow)}`}`,
    ...opts.renamed.map((pair) => `--renamed ${shellWord(pair)}`),
    ...opts.dropped.map((step) => `--dropped ${shellWord(step)}`),
    ...take.map((name) => `--take ${name}`),
    '--force',
  ].join(' ');
  let good = 0;
  for (const [i, one] of judged.entries()) {
    if (i > 0) console.log('');
    for (const line of one.lines) console.log(line);
    if (one.delta === undefined) continue;
    if (opts.force !== true) {
      good += 1;
      console.log(
        runId === undefined
          ? 'It fits.'
          : `It fits. Nothing was changed. To move it:\n  ${ctx.cmd(again)}`,
      );
      continue;
    }
    let settled: StoreSettlement;
    const delta: MoveRunDelta = { ...one.delta, ...(by !== undefined ? { by } : {}) };
    const texts = delta.workflow_context ?? {};
    const kept = await keepCopies(texts, keepListedFiles);
    const failed = Object.keys(texts).find((name) => kept[name]!.kept !== texts[name]!.kept);
    if (failed !== undefined) {
      console.log(
        `It was not moved, because of '${failed}': ${withFullStop(kept[failed]!.error!)}`,
      );
      continue;
    }
    const { why, node } = (one.code && (await keepTodays(one.code))) ?? {};
    if (why !== undefined && one.keeps === true) {
      console.log(cannotKeep(why));
      continue;
    }
    // A run that kept none goes on as a new run would: without a copy.
    if (why !== undefined) delta.project_code = { to: { kept: false, why: 'could_not_copy' } };
    else if (one.code !== undefined)
      delta.project_code = {
        to: { hash: one.code.name, kept: true, ...(node !== undefined && { node }) },
      };
    try {
      settled = await home.runStore.settleStep(one.id, delta, target);
      if (!settled.applied) throw new Error(`the run has ended (${settled.run.run_phase})`);
    } catch (err) {
      const changed = err instanceof WorkflowError && err.code === 'STATE_SNAPSHOT_MISMATCH';
      const why = err instanceof Error ? err.message : String(err);
      console.log(
        changed
          ? 'It was not moved: another program changed the run meanwhile. Run the command again.'
          : `It was not moved: ${withFullStop(why)}`,
      );
      continue;
    }
    good += 1;
    console.log('Moved.');
    for (const line of nextLines(home, settled, target)) console.log(line);
  }
  const nothing = judged.filter((one) => one.kind === 'nothing').length;
  if (runId === undefined) {
    const of = `${good} of ${judged.length} runs`;
    const rest = nothing > 0 ? ` ${nothing} had nothing to move.` : '';
    const them = good === 1 ? 'it' : `those ${good}`;
    const verb = good === 1 ? ['fits', 'was'] : ['fit', 'were'];
    console.log(
      opts.force === true
        ? `\n${of} ${verb[1]} moved.${rest}`
        : `\n${of} ${verb[0]}.${rest} Nothing was changed.` +
            (good > 0 ? ` To move ${them}: ${ctx.cmd(again)}` : ''),
    );
  }
  return good + nothing === judged.length;
}

export const runMoveCommand = new Command('move')
  .description(
    "Bring an open or failed run to the newest registered version of its workflow, and to its project's code of today (shows what would change; --force moves it)",
  )
  .argument('[run-id]', 'ID of the run to move')
  .option(
    '--workflow <id>',
    'Move every run of this workflow that has not ended, in place of one run',
  )
  .option('--force', 'Move. Without it nothing is written')
  .option(
    '--dropped <step>',
    'A finished or failed step that the newest version removed on purpose (repeat for each)',
    (step: string, all: string[]) => [...all, step],
    [] as string[],
  )
  .option(
    '--renamed <old=new>',
    'A step that has a new name in the newest version: its old name, then the new one (repeat for each)',
    (pair: string, all: string[]) => [...all, pair],
    [] as string[],
  )
  .option(
    '--take <name>',
    "A file or folder the workflow lists (workflow_context) whose place a step is handed: the run gets today's in place of its own (repeat for each)",
    (name: string, all: string[]) => [...all, name],
    [] as string[],
  )
  .action(async (runId: string | undefined, opts: MoveOptions) => {
    let ok = false;
    try {
      ok = await runMove(runId, opts);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
    }
    if (!ok) process.exitCode = 1;
  });
