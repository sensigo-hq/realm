// `realm run move`: brings an open or failed run to the newest registered version of its workflow.
//
// The preview and the move are one calculation: core's pure `move_run` transform. Without `--force` it
// is applied to the record that was read, and what it gives is compared with that record; with it, the
// store applies the same change in its own write, refused when the run is no longer the one judged.
import { Command } from 'commander';
import {
  WorkflowError,
  applySettlement,
  classifyInProgressClaims,
  composeWaysAt,
  definitionAbsenceOf,
  deriveRunPhase,
  describeGuardLines,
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
  workflowVersionOf,
  type MoveRunDelta,
  type RunRecord,
  type SettlementResult,
  type Snapshot,
  type StoreSettlement,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { openCliHome, type CliHome } from '../lib/home.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { RUN_PHASE_WORDS, writerCtx } from '../output/writer.js';
import { reclaimStepFlag, stopReasons } from './ways-renderer.js';

/** One chosen run, judged; `gone`: its finished and failed steps the newest version does not have. */
interface Judged {
  readonly id: string;
  readonly kind: 'nothing' | 'refused' | 'fits';
  readonly lines: readonly string[];
  readonly gone: readonly string[];
  /** What moves it: on a run that fits only. */
  readonly delta?: MoveRunDelta;
}

const list = (steps: readonly string[]): string => steps.join(', ');
const isCleanup = (definition: WorkflowDefinition, step: string): boolean =>
  definition.steps[step]?.execution === 'finalizer';

/** The finished and failed steps of `run` that `target` does not have. */
const goneFrom = (run: RunRecord, target: WorkflowDefinition): string[] =>
  [...new Set([...run.completed_steps, ...run.failed_steps])].filter(
    (step) => target.steps[step] === undefined,
  );

/** Every reason `run` does not fit `target`, in the words the person reads. */
function misfitReasons(
  snap: Snapshot,
  held: WorkflowDefinition,
  target: WorkflowDefinition,
  dropped: ReadonlySet<string>,
): string[] {
  const { record: run } = snap;
  const ctx = writerCtx();
  const reasons: string[] = [];
  const asking = run.pending_gate?.step_name;
  if (asking !== undefined && !isGateTrust(target.steps[asking]?.trust)) {
    reasons.push(
      `'${asking}' is asking a question now, and ` +
        (target.steps[asking] === undefined
          ? 'the newest version has no such step.'
          : 'in the newest version it asks nothing.'),
    );
  }
  // Told apart as `realm run resume` does: a claim past its deadline or whose lease no program holds
  // is dead, a step with no claim can be freed; any other may be alive.
  for (const { step, state } of classifyInProgressClaims(snap)) {
    if (step === asking) continue;
    const free = ctx.cmd(`realm run reclaim ${run.id} ${reclaimStepFlag(step)} --force`);
    reasons.push(
      run.claims?.[step] === undefined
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
          `If '${step}' was really removed, say so: ${ctx.cmd(`--dropped ${shellWord(step)}`)}`,
      );
    }
  }
  // It would have no way on after the move, while today it can be resumed on its own version.
  if (run.terminal_state && resumeWay(run, target) === undefined) {
    reasons.push(
      run.failed_steps.length > 0
        ? `No step that failed is in the newest version, so this run could not be resumed after the move: ${list(run.failed_steps)}.`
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
 * The steps of `definition` that can still run: not finished, not skipped, not the open question. A
 * failed run's are the ones a resume would leave, so its failed steps count and its skips are worked out.
 */
function stillToCome(
  definition: WorkflowDefinition,
  before: RunRecord,
  after: RunRecord,
): string[] {
  const skipped = before.terminal_state
    ? propagateSkips({ ...before, failed_steps: [], skipped_steps: [] }, definition).skipped
    : after.skipped_steps;
  const done = new Set([
    ...before.completed_steps,
    ...(before.terminal_state ? [] : before.failed_steps),
    ...skipped,
    ...(before.pending_gate !== undefined ? [before.pending_gate.step_name] : []),
  ]);
  return Object.keys(definition.steps).filter((step) => !done.has(step));
}

/**
 * What the move changes for `run`: the lines between its first line and the verdict. `held`: the version
 * it is held to, when that can be read.
 */
function changeLines(
  run: RunRecord,
  moved: Extract<SettlementResult, { applied: true }>,
  held: WorkflowDefinition | undefined,
  target: WorkflowDefinition,
): string[] {
  const now = held === undefined ? [] : stillToCome(held, run, run);
  const then = stillToCome(target, run, moved.run);
  // A step's text and the text of the agent profile it runs with.
  const textOf = (definition: WorkflowDefinition, step: string): string => {
    const profile = definition.steps[step]?.agent_profile;
    const hash = profile && definition.resolved_profiles?.[profile]?.content_hash;
    return JSON.stringify([definition.steps[step], hash]);
  };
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
): Promise<Judged> {
  const { record: run } = snap;
  const { id } = run;
  const phase = deriveRunPhase(run);
  const word = writerCtx().word(phase, RUN_PHASE_WORDS);
  const line = (kind: Judged['kind'], text: string): Judged => {
    return { id, kind, lines: [`Run ${id} ${text}`], gone: [] };
  };
  if (phase === 'completed' || phase === 'aborted') {
    return line('refused', `has ended (${word}), so it can't be moved. Nothing was changed.`);
  }
  if (run.definition?.follows === true) {
    return line('nothing', 'follows the newest version by itself (open_runs: follow).');
  }
  const hash = heldVersionHash(run);
  let held: WorkflowDefinition | undefined;
  let own: WorkflowDefinition | undefined;
  try {
    own = (hash && (await home.workflowStore.getVersion(run.workflow_id, hash))) || undefined;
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
  if (hash === workflowVersionOf(target).hash) {
    return line('nothing', 'is already on the newest version.');
  }
  const gone = goneFrom(run, target);
  const state =
    run.pending_gate !== undefined
      ? `waiting for an answer to '${run.pending_gate.step_name}'`
      : word;
  const head = `Run ${id} (${run.workflow_id}, ${state}):`;
  const reasons = misfitReasons(snap, held, target, dropped);
  if (reasons.length > 0) {
    const verdict = "It doesn't fit the newest version, and nothing was changed:";
    const lines = [head, verdict, ...reasons.map((reason) => `  ${reason}`)];
    return { id, kind: 'refused', lines, gone };
  }
  const said = gone.filter((step) => dropped.has(step));
  const delta: MoveRunDelta = {
    kind: 'move_run',
    expected_version: run.version,
    door: 'realm_run_move',
    ...(said.length > 0 ? { dropped: said } : {}),
  };
  const moved = applySettlement(run, delta, target, { at: snap.at, cascadeGuards: true });
  if (!moved.applied) throw new Error(`move_run was refused: ${moved.reason}`);
  return { id, kind: 'fits', lines: [head, ...changeLines(run, moved, own, target)], gone, delta };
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
    ...stopReasons(ways, run.id, phase, ctx).map((reason) =>
      sentenceEnd(reason.charAt(0).toUpperCase() + reason.slice(1)),
    ),
    ...(cleanup !== undefined ? [cleanup] : []),
  ];
}

interface MoveOptions {
  workflow?: string;
  force?: boolean;
  dropped: string[];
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
  const chosen = await chosenRuns(home, runId, workflow);
  if (chosen.length === 0) {
    console.log(`Workflow '${workflow}' has no open run.`);
    return true;
  }
  // Every run is judged before one is written, so a wrong --dropped is refused with nothing changed.
  const judged: Judged[] = [];
  for (const id of chosen) {
    try {
      judged.push(await judge(home, await home.runStore.get(id), target, dropped));
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const lines = [`Run ${id} can't be moved, and nothing was changed: ${withFullStop(why)}`];
      judged.push({ id, kind: 'refused', lines, gone: [] });
    }
  }
  const unknown = opts.dropped.find((step) => !judged.some((one) => one.gone.includes(step)));
  if (unknown !== undefined) {
    throw new Error(
      `'${unknown}' isn't a finished or failed step of ${runId === undefined ? 'an open run of this workflow' : 'this run'} ` +
        `that the newest version leaves out, so --dropped can't name it. Nothing was changed.`,
    );
  }
  const ctx = writerCtx();
  const again = [
    `realm run move ${runId ?? `--workflow ${shellWord(workflow)}`}`,
    ...opts.dropped.map((step) => `--dropped ${shellWord(step)}`),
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
    try {
      const delta = { ...one.delta, ...(by !== undefined ? { by } : {}) };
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
    'Bring an open or failed run to the newest registered version of its workflow (shows what would change; --force moves it)',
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
  .action(async (runId: string | undefined, opts: MoveOptions) => {
    let ok = false;
    try {
      ok = await runMove(runId, opts);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
    }
    if (!ok) process.exitCode = 1;
  });
