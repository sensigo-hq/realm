// realm run <path> — interactive workflow runner (development driver).
import { Command } from 'commander';
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import { constants as osConstants } from 'node:os';
import {
  validateRunParams,
  loadWorkflowFromFile,
  findEligibleSteps,
  executeChain,
  submitHumanResponse,
  describeAnswerEnding,
  lateAnswerOutcome,
  unmetCapabilities,
  capabilityWarning,
  WorkflowError,
  deriveRunPhase,
  describePending,
  writtenSnapshot,
  judgedSnapshotOf,
  leaseFactOf,
  stepsThatCannotRun,
  cannotGoOnHere,
  composeWaysAt,
  respondWayOfGate,
  consumesInputMap,
  pendingCleanupLine,
  describeClaimHolder,
  composeQuestionView,
  discloseGate,
  stripSpanMarks,
  classifyStop,
  isRaceStop,
  type NotRecordedKind,
  markersIn,
  inboundMarkerWarning,
  persistsField,
  projectCodeToStart,
  workflowContextToStart,
  startIdentityEntry,
  type EvidenceSnapshot,
  isRecallStep,
  StepOutcomeUnknown,
  evidenceToday,
  settledStepOf,
  missingProgramLines,
} from '@sensigo/realm';
import { renderOutcome } from '@sensigo/realm-mcp';
import {
  PEOPLE_DOOR_WORDS,
  recordedAnswer,
  renderAnswerLine,
  recordedArrival,
  questionLines,
  takenPhrase,
  takenLine,
  inFlightLine,
  waitingLine,
  ranElsewherePhrase,
  goOnLine,
  resumeLine,
  answerLinesSayEnding,
  outcomeNotRecordedLine,
  cutWayLine,
  viewSetFor,
  stepsTakenBack,
  NO_SNAPSHOT,
} from '../lib/holder-render.js';
import { drivePlaceholders } from '../lib/steps-to-come.js';
import { IN_FLIGHT_WATCH_MS } from '../agent/run-agent.js';
import { renderLoadFailure } from '../lib/loader-warnings.js';
import { rememberedNothingLines } from '../lib/remembered-lines.js';
import { fileRunSharesMemoryLine } from '../lib/two-projects.js';
import { programReader } from '../lib/program-lines.js';
import { replacedBuiltInReader } from '../lib/replaced-lines.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { setSettingsDoor } from '../lib/settings-in.js';
import { beforeResume, cutLines, registerFirstLine } from '../lib/stop-lines.js';
import type {
  WorkflowDefinition,
  StepDefinition,
  ExtensionRegistry,
  RunRecord,
  RunStore,
  Attributed,
  Snapshot,
} from '@sensigo/realm';
import type { EngineReply, StepDispatcher, PendingView, WayOf } from '@sensigo/realm';
import {
  CLI_COMMANDS,
  writerHost,
  cannotGoOnLines,
  heldEntriesOf,
  owedItems,
  owedRunsWords,
  type HeldEntry,
} from './ways-renderer.js';
import { loadProjectExtensions } from '../extensions/load-project-extensions.js';
import { isCodeRefused, type ForRun } from '../extensions/run-code.js';
import { buildReattachFlags } from './agent.js';
import { attendingLine } from './run-advance.js';
import { scheduleGateExpiryTimer } from '../agent/gate/gate-expiry-timer.js';
import {
  PLAIN,
  RUN_PHASE_WORDS,
  digestSpan,
  drivePid,
  errorWithCommand,
  exitProcess,
  questionSpan,
  stdoutAudience,
  writerCtx,
  writerSetFor,
  type RenderCtx,
} from '../output/writer.js';
import { relayIfLogged } from '../output/relay.js';
import { openCliHome, type CliHome } from '../lib/home.js';

/**
 * Dormant strict posture (issue #197 PR-2, design §6 — the #169→#170 template): read PER CALL,
 * never cached at module load. "on" = set to any non-empty value other than `'0'`/`'false'`. A
 * strict-flip force-enables minting even without `--mint-writer-nonce` (design §8).
 */
function isWriterNonceRequired(): boolean {
  const v = process.env['REALM_REQUIRE_WRITER_NONCE'];
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
}

/**
 * The line `realm workflow run` prints when a step's call does not return `ok`. It sits under the
 * prompt for `stepName`, so when the reply is the own reply of another step — one the engine ran
 * AFTER it (`stopped_step`, issue #676 review) — the line names that step; otherwise it would read
 * as `stepName`'s own.
 *
 * @internal Exported for testing only.
 */
export function renderStepFailureLine(
  result: Pick<EngineReply, 'status' | 'errors' | 'stopped_step'>,
  stepName: string,
): string {
  const stoppedAfter =
    result.stopped_step !== undefined && result.stopped_step !== stepName
      ? ` (step '${result.stopped_step}', run by the engine after '${stepName}' finished)`
      : '';
  return `  ✗ ${result.status}${stoppedAfter}: ${result.errors.join(', ')}`;
}

/**
 * The detach map (issue #447): what to do next, for THIS run's state.
 *
 * Cancelling a dev-run prompt used to dump a raw Node stack over an unhandled AbortError, which
 * reads like a crash. The run was always saved — every settled step persists before the next
 * prompt — so the exit should say so, and then hand over the exact commands that work from here.
 *
 * The fork is on the RECORD, not on a guess, because two of the three states REFUSE most of the
 * remedies and printing a command that will be rejected is worse than printing nothing:
 *
 *  - TERMINAL — reachable for real: an external `realm run respond`, or a gate-expiry enactment,
 *    can terminalize this run while this process sits blocked on the prompt (the #291 race the
 *    fresh get below exists to catch). Inspect ONLY, because both other remedies refuse a
 *    terminal run, by two DIFFERENT mechanisms: `realm run abandon` throws STATE_RUN_TERMINAL
 *    (abandon-run.ts), while `realm agent --run-id` refuses through a separate uncoded check in
 *    resolveRunAttach (run-attach.ts) — a plain Error, not that code.
 *    Decisions C202, C204: a run an engine failure ended with a failed step `realm run resume`
 *    takes (core's `offeredResumeWay`, F2) gets that command first (`Resume:`); a run an operator
 *    ended gets its ending and reason in that place (`Ended:`), never the undo.
 *  - PENDING GATE — respond and inspect, and deliberately NO Discard line: `realm run abandon`
 *    REFUSES a run with a pending gate (STATE_TRANSITION_DENIED, abandon-run.ts) and tells you to
 *    resolve the gate first. The gate_id and choices come from the FROZEN record, the same source
 *    `respond` validates against, so what is printed is what will be accepted. Decision C202: a
 *    question whose time is up and that declares `on_expiry` gets the owed call in place of respond.
 *  - OTHERWISE — decision C202: the ways on the run's view (`describePending`, read by the caller on
 *    the same record) gives: the owed call (`Advance: realm run advance`) when the engine owes work,
 *    the drive (`Drive it: realm agent`) only when an agent step is ready — then the line `realm run
 *    respond` prints after its commands; when neither, the steps that cannot run and the way out
 *    (`cannotGoOnLines`) when the run cannot go on from here, or C188's `Go on:` line for a step in
 *    flight in another program (no Discard: the run is in that program's hands); then inspect, and
 *    discard. A run with nothing ready gets inspect and discard alone: no command goes on with it.
 *
 * The choices are joined with `|` deliberately: this is a usage template showing alternation, not
 * a list. (inspect renders them `', '` and the prompt `'/'`; three renderings, three purposes.)
 * An empty `choices: []` renders an empty alternation — that run is already human-unresolvable.
 * The authored form is a load error since issue #433; a GRANDFATHERED registered copy (one
 * registered before #433 shipped) can still carry it and keeps running — not special-cased here
 * either way.
 *
 * @internal Exported for testing only.
 */
export function renderDetachMap(
  record: RunRecord,
  // #715 (b) (D6-17): the reading `record` was read at — the map judges it there.
  recordAt: Date,
  promptStep: string | undefined,
  /**
   * Decision C202: what the run owes and what is ready — `describePending` on `record` — and the
   * workflow (which failed steps `realm run resume` takes).
   */
  ways: {
    pending: PendingView;
    // #729 PR-0: the whole definition — the run's ways are composed from it.
    workflow: WorkflowDefinition;
    /** #922: whether the store keeps claims (a held step's reclaim way is offered only then). */
    persistsClaims: boolean;
  },
  opts?: {
    headline?: string;
    /**
     * Issue #676 (review walk): the flags this `realm workflow run` was given that `realm agent`
     * takes too (`--extensions-module`, `--project`, `--mint-writer-nonce`), built by
     * `buildReattachFlags`. The `Drive it` line repeats them; the model flags stay placeholders,
     * because a dev run is never driven by a model.
     */
    driveFlags?: string;
    /**
     * #625 A1b-2 (the one-note rule): this command already printed a line that says how the run
     * ended, so the map's `Ended:` line does not say it again.
     */
    endingSaid?: boolean;
    /** The `First:` line, printed before the first command that needs the workflow registered. */
    first?: string;
    /** The header's step, read from the record by the caller; `null` leaves the clause out. */
    step?: string | null;
  },
  // #729 CW-1b part 2: the snapshot `record` came from, so the ways read its claims' lease facts.
  snapshot: Pick<Snapshot, 'lease_facts'> = NO_SNAPSHOT,
): string {
  // DERIVED, never the persisted field: a record can carry a stale `run_phase` that disagrees
  // with what its own seal says (issue #432's class), and a map that names the wrong phase sends
  // an operator to the wrong remedy.
  const phase = deriveRunPhase(record);
  const step =
    opts?.step !== undefined
      ? opts.step
      : (promptStep ?? record.pending_gate?.step_name ?? '(step unknown)');
  // issue #468 — the default is the #447 cancel route's own claim, byte-identical. The stall
  // route (below, in the loop) passes 'Workflow stalled', or 'Engine work owed' when the engine owes
  // work this command does not run (F16): no prompt was ever cancelled there, and the hardcoded
  // word would be a false statement about what just happened.
  const headline = opts?.headline ?? 'Prompt cancelled';
  const lines = [
    `${headline} — detached from run '${record.id}'${step === null ? '' : ` at step '${step}'`} (phase: ${writerCtx().word(phase, RUN_PHASE_WORDS)}). The run is saved.`,
  ];
  let first = opts?.first;
  const sayFirst = (): void => {
    if (first !== undefined) lines.push(first);
    first = undefined;
  };
  // #729 PR-0 (A-10, A-11: the detach map once per verb family): the PR-0 ways' commands are the CLI
  // renderer's — inspect, advance, abandon, the answer.
  const inspectLine = `  Inspect:   ${CLI_COMMANDS.inspect({ verb: 'inspect', conditions: [], run_id: record.id }, undefined, writerHost())}`;

  if (record.terminal_state) {
    // decisions C202, C205: the way on from a failed step `realm run resume` takes.
    const resume = resumeLine(record, ways.workflow, writerCtx(), opts?.endingSaid === true);
    if (resume !== undefined) {
      // `realm run resume` reads the workflow from the registry; an `Ended:` line alone runs nothing.
      const said = beforeResume(resume, first);
      if (said !== resume) first = undefined;
      lines.push(said);
    }
    // decision C211: cleanup steps the ending left pending — the command that runs them.
    const cleanup = pendingCleanupLine(record, recordAt);
    if (cleanup !== undefined) {
      sayFirst();
      lines.push(`  ${cleanup}`);
    }
    lines.push(inspectLine);
    return lines.join('\n');
  }

  const gate = record.pending_gate;
  const { pending } = ways;
  // decision C202: the owed call — for what the engine owes, an expired question's declared
  // `on_expiry` included (the view's act); decision C207: with several owed, where the call stops.
  const owedWay: WayOf<'advance'> = {
    verb: 'advance',
    conditions: [],
    run_id: record.id,
    owed: pending.owed,
  };
  const advanceLine = `  Advance:   ${CLI_COMMANDS.advance(owedWay, undefined, writerHost())} — for what the engine owes (${owedItems(owedWay).join(', ')}), with no model${owedRunsWords(owedWay)}`;
  if (gate !== undefined) {
    sayFirst();
    // decision C202: a question whose time is up and that declares `on_expiry` can no longer be
    // answered — the owed call carries its expiry out.
    lines.push(
      pending.owed.length > 0
        ? advanceLine
        : // decision C206: the one answer command (`--choice <one of: a, b>`), never `a|b` — a
          // shell runs that as a pipe, and records the first choice.
          `  Respond:   ${CLI_COMMANDS.respond(respondWayOfGate(record.id, gate), undefined, writerHost())}`,
    );
    lines.push(inspectLine);
    return lines.join('\n');
  }

  // decision C202: the ways on the run's view gives — the owed call where the engine owes work, the
  // drive only where an agent step is ready.
  const commands: string[] = [];
  if (pending.owed.length > 0) commands.push(advanceLine);
  if (pending.agent_steps.length > 0) {
    const driveFlags =
      opts?.driveFlags !== undefined && opts.driveFlags !== '' ? ` ${opts.driveFlags}` : '';
    commands.push(
      `  Drive it:  realm agent --run-id ${record.id} ${drivePlaceholders(ways.workflow, record)}${driveFlags}`,
    );
  }
  if (commands.length > 0) {
    sayFirst();
    // decision C196: a `realm workflow run` or `realm agent` waiting on this run goes on by itself —
    // the line `realm run respond` and `realm run advance` print after theirs, from the same
    // composer, under the commands.
    lines.push(...commands, `             ${attendingLine(commands.length)}`);
  } else if (cannotGoOnHere(record, pending)) {
    // decision C202: the run cannot go on from here — core's lines: each step that cannot run, then
    // the way out (which ends with `realm run abandon`).
    const composed = composeWaysAt(record, recordAt, {
      definition: ways.workflow,
      persistsClaims: ways.persistsClaims,
      lease_facts: snapshot.lease_facts,
    });
    sayFirst();
    lines.push(
      ...cannotGoOnLines(composed, record.id, phase, writerCtx()).map((line) => `  ${line}`),
    );
    lines.push(inspectLine);
    return lines.join('\n');
  } else {
    // decision C202: a step another program holds — C188's way on, and no Discard line. #922
    // P2-2: each held step as core composed it, so a step past its deadline is said to be freed.
    const held = heldEntriesOf(
      composeWaysAt(record, recordAt, {
        definition: ways.workflow,
        persistsClaims: ways.persistsClaims,
        lease_facts: snapshot.lease_facts,
      }),
    );
    if (held.length > 0) {
      sayFirst();
      lines.push(
        goOnLine(
          held,
          record.id,
          CLI_COMMANDS.advance(
            { verb: 'advance', conditions: [], run_id: record.id, owed: [] },
            undefined,
            writerHost(),
          )!,
          writerCtx(),
        ),
      );
      lines.push(inspectLine);
      return lines.join('\n');
    }
  }
  lines.push(inspectLine);
  lines.push(
    `  Discard:   ${CLI_COMMANDS.abandon({ verb: 'abandon', conditions: [], run_id: record.id }, undefined, writerHost())}`,
  );
  return lines.join('\n');
}

/**
 * decision C188: how `realm workflow run` hands the run back when its watch on a step another process
 * holds (decision C173) ends with the record unchanged. It stops waiting — the run is not stalled: the
 * other program may still be running the step — so it names the held step, not the last step it
 * prompted, and offers the ways on that fit a run in that state: `realm run advance`, once the held
 * step is no longer in flight (it runs what the engine then owes, and names an agent step or a question
 * that is ready), and `realm run inspect`. No `Drive it` line: an agent step that is ready is asked for
 * at this command's own prompt, so the loop never reaches this hand-back with one. No `Discard` line:
 * the run is in another program's hands. The record is the one the watch found unchanged (no gate,
 * not ended).
 *
 * @internal Exported for testing only.
 */
export function renderInFlightHandBack(
  record: RunRecord,
  held: readonly HeldEntry[],
  // #729 CW-5c: the steps a `realm agent` drive takes back (the caller's `stepsTakenBack`).
  takesBack?: ReadonlySet<string>,
  drive?: string,
): string {
  const names = held.map((e) => `'${e.facts.step}'`).join(', ');
  const steps = held.length === 1 ? `step ${names}` : `steps ${names}`;
  return [
    `Stopped waiting — detached from run '${record.id}' at ${steps} (phase: ${writerCtx().word(deriveRunPhase(record), RUN_PHASE_WORDS)}). The run is saved.`,
    // #729 PR-0 (F.2): the commands come from the CLI door's renderer, never a literal here.
    goOnLine(
      held,
      record.id,
      CLI_COMMANDS.advance(
        { verb: 'advance', conditions: [], run_id: record.id, owed: [] },
        undefined,
        writerHost(),
      )!,
      writerCtx(),
      takesBack,
      drive,
    ),
    `  Inspect:   ${CLI_COMMANDS.inspect({ verb: 'inspect', conditions: [], run_id: record.id }, undefined, writerHost())}`,
  ].join('\n');
}

/** How often the open prompt reads the run to see its question settled elsewhere (decision C158). */
export const QUESTION_WATCH_MS = 500;
let questionWatchMs = QUESTION_WATCH_MS;

/**
 * A test seam, not a user option (the architect's review of round 20, finding 10): sets the interval
 * the prompt's watch reads the run at, and returns the restore. A cell sets it past its own length to
 * neutralise the watch, so that only the attending timer's `onApplied` can close the prompt.
 */
export function setQuestionWatchIntervalForTests(ms: number): () => void {
  const before = questionWatchMs;
  questionWatchMs = ms;
  return (): void => {
    questionWatchMs = before;
  };
}

/**
 * decision C173: how long the loop watches an unchanged record while a step is in flight in another
 * process before it names the step — `realm agent`'s {@link IN_FLIGHT_WATCH_MS}. A test seam, not an
 * option: a cell sets it short and restores it with the returned function.
 */
let inFlightWatchMs = IN_FLIGHT_WATCH_MS;
export function setInFlightWatchForTests(ms: number): () => void {
  const before = inFlightWatchMs;
  inFlightWatchMs = ms;
  return (): void => {
    inFlightWatchMs = before;
  };
}

/**
 * decision C173: reads the run every {@link QUESTION_WATCH_MS} until its record changes (another
 * `version`) or `withinMs` passes; the changed record, or `undefined`. A read that fails is tried
 * again at the next tick.
 */
async function recordChange(
  store: Pick<RunStore, 'get'>,
  runId: string,
  version: number,
  withinMs: number,
): Promise<Snapshot | undefined> {
  // issue #715 (a) (D6-23): the watch window is a duration — on the monotonic clock.
  const end = performance.now() + withinMs;
  while (performance.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, questionWatchMs));
    const fresh = await store.get(runId).catch(() => undefined);
    if (fresh !== undefined && fresh.record.version !== version) return fresh;
  }
  return undefined;
}

/**
 * Reads the run every {@link QUESTION_WATCH_MS} (a cell can change it: {@link setQuestionWatchIntervalForTests}) while a prompt waits on the question `gateId`, and
 * calls `onClosed` once when that question is no longer open: the run ended, or its open question
 * is another one or none (decision C158). A read that fails is tried again at the next tick.
 * Returns the stop.
 */
function watchQuestion(
  store: Pick<RunStore, 'get'>,
  runId: string,
  gateId: string,
  onClosed: () => void,
): () => void {
  return watchRun(
    store,
    runId,
    (r) => r.terminal_state === true || r.pending_gate?.gate_id !== gateId,
    onClosed,
  );
}

/**
 * The one watch behind every prompt (decisions C158, C165): reads the run every
 * {@link QUESTION_WATCH_MS} and calls `onClosed` once `closed(record)` holds. A read that fails is
 * tried again at the next tick. Returns the stop.
 */
function watchRun(
  store: Pick<RunStore, 'get'>,
  runId: string,
  closed: (r: RunRecord) => boolean,
  onClosed: () => void,
): () => void {
  let stopped = false;
  const timer = setInterval(() => {
    void store.get(runId).then(
      ({ record: r }) => {
        if (stopped) return;
        if (closed(r)) {
          stopped = true;
          clearInterval(timer);
          onClosed();
        }
      },
      () => undefined,
    );
  }, questionWatchMs);
  return (): void => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * The line the prompt prints when its question was settled while it waited (decision C158): the
 * answer the record holds for the step, as `realm run inspect` prints it (`Answer: <choice> · …`),
 * or — when no answer was recorded (an `on_expiry: abort`, an abandoned run) — the run's phase.
 */
export function questionClosedLine(run: RunRecord, step: string, ctx: RenderCtx = PLAIN): string {
  const last = recordedAnswer(run, step);
  const what =
    last !== undefined
      ? renderAnswerLine(last, recordedArrival(run, step), ctx)
      : `no answer was recorded; the run is '${ctx.word(deriveRunPhase(run), RUN_PHASE_WORDS)}'`;
  return `This prompt is closed: the question on '${step}' is no longer open — ${what}.`;
}

/**
 * What the record shows of a step another process took or ran (decisions C165, C179): `was taken by
 * <program>` while its claim is on the record, `was taken by <program>, and completed` (or `failed`)
 * once it settled, the program read off its evidence (`driven_by`). A claim with `ownClaimToken` is
 * this prompt's own (an agent step's prompt holds the step's claim while it waits) and is no other
 * process's. `undefined` when neither holds.
 */
function elsewherePhrase(
  run: RunRecord,
  step: string,
  storeKeepsClaims: boolean,
  ownClaimToken?: string,
  ctx: RenderCtx = PLAIN,
  // #729 CW-1b part 2: the snapshot `run` came from, its lease facts read for the claim.
  snapshot: Pick<Snapshot, 'lease_facts'> = NO_SNAPSHOT,
): string | undefined {
  const claim = run.claims?.[step];
  if (claim !== undefined && (ownClaimToken === undefined || claim.token !== ownClaimToken)) {
    // #729 CW-4b correction 1: the holder only; the waiting line this command prints next, from the
    // same read, says what the claim's lease check found.
    return `was ${takenPhrase(describeClaimHolder(claim, storeKeepsClaims, leaseFactOf(snapshot, claim)), ctx)}`;
  }
  const ran = ranElsewherePhrase(run, step, ctx);
  return ran !== undefined ? `was ${ran}` : undefined;
}

/**
 * The line a step's prompt prints when the step stopped waiting for its answer while the prompt was
 * open (decision C165): another process took it (its claim names the program), or ran it (its
 * evidence names the program, `driven_by`), or the run ended. The same past-tense phrase `realm
 * agent` prints for a step another process took (`takenPhrase`). For an agent step, whose claim the
 * prompt holds (decision C179), `ownClaimToken` is that claim's token: the prompt also closes when
 * another process removed the claim (`realm run reclaim --force`, for one), and the step is asked for
 * again if it is still ready. F7 (f): when another process opened a question, the step waits behind
 * it — said, and the step is asked for again after the answer.
 */
export function stepClosedLine(
  run: RunRecord,
  step: string,
  storeKeepsClaims: boolean,
  ownClaimToken?: string,
  ctx: RenderCtx = PLAIN,
  // #729 CW-1b part 2: the snapshot `run` came from.
  snapshot: Pick<Snapshot, 'lease_facts'> = NO_SNAPSHOT,
): string {
  const elsewhere = elsewherePhrase(run, step, storeKeepsClaims, ownClaimToken, ctx, snapshot);
  if (elsewhere !== undefined) {
    return `This prompt is closed: step '${step}' ${elsewhere}; not run here.`;
  }
  if (ownClaimToken !== undefined && !run.terminal_state && run.claims?.[step] === undefined) {
    return `This prompt is closed: the claim it held on step '${step}' was removed by another process, and the step has not run.`;
  }
  if (!run.terminal_state && run.pending_gate !== undefined) {
    return `This prompt is closed: a question is open on '${run.pending_gate.step_name}', and '${step}' waits for its answer.`;
  }
  return `This prompt is closed: step '${step}' no longer waits for an answer — the run is '${ctx.word(deriveRunPhase(run), RUN_PHASE_WORDS)}'.`;
}

/**
 * decision C179: the line after a step's typed answer when another process took or ran the step
 * before the engine's own claim for the answer — for an agent step, after the prompt let its claim
 * go. `undefined` when the record shows neither (the reply is then the engine's to explain).
 */
export function answerNotRunLine(
  run: RunRecord,
  step: string,
  storeKeepsClaims: boolean,
  ctx: RenderCtx = PLAIN,
  // #729 CW-1b part 2: the snapshot `run` came from.
  snapshot: Pick<Snapshot, 'lease_facts'> = NO_SNAPSHOT,
): string | undefined {
  const elsewhere = elsewherePhrase(run, step, storeKeepsClaims, undefined, ctx, snapshot);
  return elsewhere === undefined
    ? undefined
    : `Not run here: step '${step}' ${elsewhere}; the answer typed here was not recorded.`;
}

/**
 * decision C179: while `realm workflow run` waits for an agent step's typed output it holds the
 * step's claim (holder: this program, via `run`), so another driver — `realm agent`, an
 * `execute_step` call — sees the step taken and does no work for it. The claim is released before
 * the answer goes to the engine (which claims the step again for the answer), when the prompt is
 * cancelled or closed, and when the process is ended by SIGHUP, SIGINT or SIGTERM (it then exits
 * 128 + the signal's number). `undefined` when another process took the step first.
 */
async function holdStepClaim(
  store: RunStore,
  runId: string,
  step: string,
  definition: WorkflowDefinition,
  driver: Attributed | undefined,
): Promise<
  | {
      run: RunRecord;
      snapshot: Snapshot;
      token: string | undefined;
      release: () => Promise<void>;
    }
  | undefined
> {
  // #729 CW-1b part 2: the claim's snapshot whole, with the lease facts the store attached.
  let snapshot: Snapshot;
  try {
    snapshot = await store.claimStep(runId, step, definition, driver);
  } catch (err) {
    if (
      err instanceof WorkflowError &&
      (err.code === 'STATE_STEP_ALREADY_CLAIMED' || err.code === 'STATE_STEP_NOT_ELIGIBLE')
    ) {
      return undefined;
    }
    throw err;
  }
  const claimed = snapshot.record;
  const token = claimed.claims?.[step]?.token;
  let released = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    void release().finally(() => exitProcess(128 + (osConstants.signals[signal] ?? 0)));
  };
  const signals: NodeJS.Signals[] = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  for (const signal of signals) process.once(signal, onSignal);
  async function release(): Promise<void> {
    if (released) return;
    released = true;
    for (const signal of signals) process.removeListener(signal, onSignal);
    // A release the record no longer allows (another process settled or took the step, the run
    // ended, the claim is gone) changes nothing: the next read shows what happened.
    await store
      .settleStep?.(
        runId,
        { kind: 'release_step', step, ...(token !== undefined ? { claimToken: token } : {}) },
        definition,
      )
      .catch(() => undefined);
  }
  return { run: claimed, snapshot, token, release };
}

/**
 * Asks until the answer is usable: empty ⇒ {}, invalid JSON or a non-object ⇒ says why
 * and re-asks (issue #459 — operator input gets a re-prompt, never the #123 rethrow;
 * `42`/`null`/`[1]` are valid JSON that would lie through the object cast, MA-executed).
 * Cancellation is untouched BY CONSTRUCTION: `rl.question` sits OUTSIDE the try, so an
 * ABORT_ERR rejection propagates straight to the #447 catch and its detach map.
 */
async function askJsonObject(
  rl: { question: (q: string, opts?: { signal?: AbortSignal }) => Promise<string> },
  prompt: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  for (;;) {
    const raw = await rl.question(prompt, signal !== undefined ? { signal } : undefined);
    const trimmed = raw.trim();
    if (trimmed === '') return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err; // belt — only JSON.parse is in the try
      console.error(`  Not valid JSON: ${err.message} — try again (Enter for {}).`);
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      console.error(
        '  Not a JSON object — the step\'s output must be an object like {"key": "value"}. Try again (Enter for {}).',
      );
      continue;
    }
    // #729 PR-3 (D1 D5): an answer that sends a marker back is recorded as sent — and said so.
    const markers = markersIn(parsed);
    if (markers.length > 0) console.warn(`  ${inboundMarkerWarning(markers)}`);
    return parsed as Record<string, unknown>;
  }
}

export const runCommand = new Command('run')
  .argument('<path>', 'Path to workflow directory or workflow.yaml file')
  .option('--params <json>', 'Initial run parameters as JSON string', '{}')
  .option(
    '--params-from-run <run-id>',
    "Start with the params of an earlier run of this workflow, read from that run's record as given (not as any output showed them)",
  )
  .option(
    '--extensions-module <path>',
    "CODE override: module that REPLACES the workflow's declared 'extensions' modules (repair tool)",
  )
  .option(
    '--project <dir>',
    'CONFIG anchor: deployment root whose realm.yaml applies to definitions without a stored trust_root (default: current directory)',
  )
  .option(
    '--mint-writer-nonce',
    'Mint a fresh writer_nonce (UUIDv4) per step-attempt for faithful trace attribution (issue ' +
      "#197) — opt-in; default OFF (today's behavior). No caller-supplied value is accepted.",
    false,
  )
  .description('Run a workflow interactively (development mode)')
  .action(
    async (
      inputPath: string,
      options: {
        params: string;
        paramsFromRun?: string;
        extensionsModule?: string;
        project?: string;
        mintWriterNonce?: boolean;
      },
      command: Command,
    ) => {
      // U1b Unit 2 (D1): in log mode the work runs in a second process, which this one relays and
      // masks — decided before the identity and the store; this process then never returns from it.
      // The stdin refusal below runs in that process (stdin is passed on) and prints once.
      await relayIfLogged();
      setSettingsDoor('asks');
      // issue #625 (holder slice): this program's name, made once, before any other output. A name
      // that cannot be used prints one line and exits 1 here; nothing has been started.
      const driver = resolveProgramIdentity('run');
      // issue #197 PR-2 (design §8): the strict-flip force-enables minting even without the flag.
      const mintWriterNonce = options.mintWriterNonce === true || isWriterNonceRequired();
      // issue #676 (review walk): the detach map's `Drive it` line repeats the flags `realm agent`
      // shares with this command, as the operator typed them.
      const driveFlags = buildReattachFlags({
        ...(options.extensionsModule !== undefined
          ? { extensionsModule: options.extensionsModule }
          : {}),
        ...(options.project !== undefined ? { project: options.project } : {}),
        mintWriterNonce: options.mintWriterNonce === true,
      });
      const filePath =
        inputPath.endsWith('.yaml') || inputPath.endsWith('.yml')
          ? inputPath
          : join(inputPath, 'workflow.yaml');

      // 1. Load workflow
      let definition: WorkflowDefinition;
      try {
        definition = loadWorkflowFromFile(filePath);
      } catch (err) {
        // issue #425 — this catch wraps loadWorkflowFromFile ALONE, so everything it can see is
        // a loader failure and the family split needs no else-arm here. A structural refusal
        // renders verbatim; an unreadable file rides the helper's `Invalid: ` fallback, which
        // replaces today's `Error loading workflow: ` prefix — a deliberate text change, so that
        // one voice reaches an author from every command.
        //
        // No `err.warnings` render here: surfacing the lenient path's warnings on run/agent/
        // listen stays out of scope (#424's stated non-goal).
        console.error(renderLoadFailure(err instanceof WorkflowError ? err : String(err)));
        exitProcess(1);
      }

      // 1b. Load project extensions BEFORE run creation (fail-before-create).
      let registry: ExtensionRegistry;
      const load = (forRun: ForRun): ReturnType<typeof loadProjectExtensions> =>
        loadProjectExtensions(definition, {
          ...(options.extensionsModule !== undefined
            ? { overrideModule: options.extensionsModule }
            : {}),
          projectDir: options.project ?? process.cwd(),
          forRun,
        });
      try {
        ({ registry } = await load({ starting: true }));
      } catch (err) {
        console.error(
          `Error loading extensions: ${err instanceof Error ? err.message : String(err)}`,
        );
        exitProcess(1);
      }

      // #616 PR-2a (iii): the one door, opened once, where the first store was built before: the
      // earlier run's read under --params-from-run, or the run's creation below (3).
      let opened: Promise<CliHome> | undefined;
      const home = (): Promise<CliHome> => (opened ??= openCliHome());

      // 2. Parse params
      let params: Record<string, unknown>;
      if (options.paramsFromRun !== undefined) {
        // #729 PR-3 (RECORD 01 #17): the params as the earlier run's record holds them — raw, never
        // as a masked output printed them (I1).
        // F31: an explicit --params is refused whatever its value (`--params '{}'` included), by
        // where Commander took the value from — never by comparing it with the default.
        if (command.getOptionValueSource('params') !== 'default') {
          console.error('Error: give --params or --params-from-run, not both.');
          exitProcess(1);
        }
        try {
          const { record: earlier } = await (await home()).runStore.get(options.paramsFromRun);
          if (earlier.workflow_id !== definition.id) {
            console.error(
              `Error: run '${options.paramsFromRun}' is a run of workflow '${earlier.workflow_id}', not '${definition.id}'; its params are not this workflow's.`,
            );
            exitProcess(1);
          }
          params = earlier.params;
        } catch (err) {
          console.error(
            `Error: --params-from-run: ${err instanceof Error ? err.message : String(err)}`,
          );
          exitProcess(1);
        }
      } else {
        try {
          params = JSON.parse(options.params) as Record<string, unknown>;
        } catch {
          console.error('Error: --params is not valid JSON');
          exitProcess(1);
        }
        // #729 PR-3 (D1 D5): params typed with a marker in them were copied from masked output.
        const markers = markersIn(params);
        if (markers.length > 0) console.warn(`Warning: ${inboundMarkerWarning(markers)}`);
      }

      // issue #426 — dev mode is interactive BY DESIGN: every step kind and every gate prompts
      // on stdin (agent output, auto mock output, gate choices), so a non-TTY stdin can only
      // ever EOF into ERR_USE_AFTER_CLOSE — and it did so AFTER the run was minted and its id
      // printed, leaving a wedged `running` record behind on every scripted invocation.
      //
      // Refused BEFORE any store work, joining the "1b … BEFORE run creation" doctrine one
      // member up. The placement is load → extensions → params → HERE → params-schema (#586) →
      // create, and each boundary is pinned: earlier than the load and the loader-voice cells
      // lose their messages; earlier than extensions and the spawned orphan-manifest case loses
      // its refusal; earlier than params and `--params '{'` reports the wrong problem; LATER than
      // the params_schema check and a piped invocation is told to fix its params, then told on
      // the next try that the command can never run there at all — two round trips with the
      // fatal fact last (#586 walk J3-a). This refusal is UNCONDITIONAL for this wiring; the
      // params one is conditional on the values, so this one goes first.
      //
      // `!== true` rather than a truthiness test: isTTY is `undefined` on a pipe, never false.
      if (process.stdin.isTTY !== true) {
        console.error(
          'Error: dev-mode run is interactive — it prompts on stdin for every step and gate, ' +
            'and stdin here is not a terminal. No run was created. ' +
            "Scripted flows: 'realm workflow test' drives fixtures; " +
            "'realm listen' / 'realm agent' are the production drives. " +
            'To run this workflow by hand, use a real terminal.',
        );
        exitProcess(1);
      }

      // issue #586: a declared `params_schema` is applied AFTER the #426 guard above and before
      // any store work, so a violating invocation creates no run. The voice is `:212`'s
      // (`Error: --params is not valid JSON`) — the same command, the same channel, one grammar.
      if (definition.params_schema !== undefined) {
        try {
          validateRunParams(params, definition.params_schema, definition.id);
        } catch (err) {
          console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
          exitProcess(1);
        }
      }

      // 3. Create store and initial run record
      // issue #207 PR-2 (D3 §5, mixed-wiring gap): the door's trace buffer sits beside its run store
      // (same runsDir) and is threaded into executeChain below — without it, `realm run`'s own
      // dev-mode driver never adopted/fenced a step's streamed WAL trace at all. issue #616 PR-0:
      // its run reader is the run store this driver writes.
      const { runStore: store, traceBufferStore, workflowStore } = await home();
      await workflowStore.checkHolder?.(definition);

      const { record: initialRecord } = await store.create({
        workflowId: definition.id,
        workflowVersion: definition.version,
        definition,
        params,
        ...(await projectCodeToStart(registry, store, definition)),
        ...(await workflowContextToStart(store, definition, registry)),
        // #729 PR-3 correction 5 (J-5): the run is born with this program's identity, the manifest
        // reference included (a never-executed run still names its manifest).
        ...(startIdentityEntry(registry) !== undefined && persistsField(store, 'extension_identity')
          ? { extensionIdentity: [startIdentityEntry(registry)!] }
          : {}),
      });
      const runId = initialRecord.id;

      console.log(`\nRealm — ${definition.name} v${definition.version}`);
      console.log(`Run ID: ${runId}\n`);

      // #134 pre-flight (WARN-only, never refuse): surface capability gaps up front so a dev sees them
      // before a step blocks recoverably. `registry` here is always a real registry (loadProjectExtensions
      // returns one or the CLI has already exited), so the `?? createDefaultRegistry()` invariant holds.
      for (const req of unmetCapabilities(definition, registry)) {
        console.warn(`⚠ ${capabilityWarning(req, initialRecord)}`);
      }
      for (const line of missingProgramLines(definition, initialRecord)) console.warn(`⚠ ${line}`);
      const shared = await fileRunSharesMemoryLine(workflowStore, definition);
      if (shared !== undefined) console.warn(shared);

      // 4. Set up readline
      //
      // issue #458 — three load-bearing facts, in order: (a) prompts follow the SCREEN, not the
      // pipe — with stdout redirected, the interactive surface (prompt text + echo) joins the
      // reasons/maps that already print on stderr, and the log keeps the pure narrative (bash
      // `read -p`'s norm, executed against every surveyed tool); (b) `terminal` keys on STDIN —
      // the #426 guard above makes `process.stdin.isTTY` an invariant `true` here, and terminal
      // mode is the only route into node's fixed ^C/^D AbortError path (nodejs/node#54030; the
      // non-terminal path is unfixed and upstream-declined, nodejs/node#60344), which is what
      // keeps cancellation ABORT_ERR-coded and the exit code truthful even with BOTH streams
      // piped; (c) the both-piped corner cost — readline then writes prompts/echo/cursor codes
      // into the stderr pipe and the human types blind — is accepted (matches bash's exact
      // posture; a `/dev/tty` alternative is ecosystem-unprecedented in Node and
      // documentation-discouraged).
      const rl = createInterface({
        input: process.stdin,
        output: process.stdout.isTTY ? process.stdout : process.stderr,
        terminal: process.stdin.isTTY,
      });
      // U1b Unit 2 (D5): Ctrl-Z at a prompt stops the command as a terminal's Ctrl-Z does, and `fg`
      // gives the prompt back taking keys. readline's own path stops only this process (in a relay's
      // worker, a session of its own, the relay would keep the terminal) and leaves the input paused
      // after SIGCONT. So the stop goes to the drive's pid as the operator sees it — in a worker the
      // relay's, which stops this group and then itself (the sudo way) — and on SIGCONT the input
      // flows again, the prompt redrawn only while a question is open.
      let asking = false;
      // A stop with no question open (Ctrl+C, Ctrl+D): once `stopping` is set, the loop below goes
      // no further, and the stop path prints what is left and ends the process. `inCall` counts
      // this program's engine calls in flight, `firing` those of the question timer among them.
      let stopping = false;
      let inCall = 0;
      let firing = 0;
      const parked = (): Promise<never> => new Promise<never>(() => undefined);
      const engineCall = async <T>(call: () => Promise<T>): Promise<T> => {
        inCall += 1;
        try {
          return await call();
        } finally {
          inCall -= 1;
          if (stopping) await parked();
        }
      };
      const ask = async (query: string, options?: { signal?: AbortSignal }): Promise<string> => {
        if (stopping) await parked();
        asking = true;
        try {
          return await rl.question(query, options ?? {});
        } finally {
          asking = false;
        }
      };
      // Node's readline always carries the listener; a stand-in with only `question` and `close` (an
      // in-process test's) gets none.
      if (typeof rl.on === 'function')
        rl.on('SIGTSTP', () => {
          process.once('SIGCONT', () => {
            process.stdin.setRawMode(true);
            rl.resume();
            if (asking) rl.prompt(true);
          });
          rl.pause();
          process.stdin.setRawMode(false);
          process.kill(drivePid(), 'SIGTSTP');
        });

      // 5. Execution loop
      // #729 CW-1b part 2: the run the loop holds, as one snapshot (its lease facts too). `run` and
      // `runAt` are set only through `holdSnapshot`, which refreshes both from it.
      let runSnap = await store.get(runId);
      let { record: run, at: runAt } = runSnap;
      const holdSnapshot = (next: Snapshot): void => {
        runSnap = next;
        ({ record: run, at: runAt } = next);
      };
      // Gap 3, unit 1b-ii: the line for each entry new since this read that remembered nothing,
      // printed on the stream of the `✓` lines once the call that wrote it has said its lines — at
      // the head of the next pass, and before the last lines.
      const rememberedNothing = rememberedNothingLines(definition, run);
      const sayRememberedNothing = (): void => {
        for (const line of rememberedNothing(run)) console.log(`  ${line}\n`);
      };
      // #828 unit 3c: and, at the same places, the line for each new entry whose code replaced a
      // built-in.
      const replacedBuiltIn = replacedBuiltInReader(run);
      const programs = programReader(definition, initialRecord);
      const sayReplaced = (): void => {
        for (const line of replacedBuiltIn(run)) console.warn(`⚠ ${line}`);
        for (const line of programs.news(run)) console.warn(line);
      };
      // #625 A1b-2 (the owner's one-note rule): "have I already printed how this run ended?" — set by
      // every line this command prints that says it (the `✗` line of the step that ended the run, an
      // answer's guard-ending lines, the ⏰ line of the timer whose write ended it, an answer's refusal
      // on an ended run). The last line's `Ended:` says the ending only while it is unset.
      let endingSaid = false;

      // issue #447: which step the operator was answering for, assigned immediately before each
      // question. The block-scoped names below are not visible from the catch, and the catch is
      // where this is needed.
      let promptStep: string | undefined;
      // decision C179: the claim this process holds while an agent step's prompt waits, if any.
      let heldClaim: Awaited<ReturnType<typeof holdStepClaim>> = undefined;
      // decision C182: the claims the loop has said it waits on (step and claim), each said once.
      const waitingSaid = new Set<string>();
      const releaseHeldClaim = async (): Promise<void> => {
        const held = heldClaim;
        heldClaim = undefined;
        if (held !== undefined) await held.release();
      };

      // With no question open, readline answers Ctrl+C and Ctrl+D by closing itself, and nobody
      // hears it. The keyboard is read before readline does (so the key is known), and stays held
      // between questions: released, the terminal would hand text typed early to the next question.
      const stopBetweenQuestions = async (key: 'c' | 'd', wasInCall: boolean): Promise<void> => {
        await releaseHeldClaim();
        let text: string;
        try {
          const read = await store.get(runId);
          holdSnapshot(read);
          sayRememberedNothing();
          sayReplaced();
          const { record, at } = read;
          const first = await registerFirstLine((await home()).workflowStore, record, inputPath);
          text =
            cutLines(
              record,
              at,
              { inCall: wasInCall, channel: 'run' },
              { workflow: definition, first, endingSaid },
            ) ??
            renderDetachMap(
              record,
              at,
              undefined,
              {
                pending: describePending(definition, read, registry),
                workflow: definition,
                persistsClaims: store.persistsClaims === true,
              },
              {
                headline: 'Stopped',
                step: record.terminal_state
                  ? null
                  : (record.pending_gate?.step_name ?? record.in_progress_steps[0] ?? null),
                driveFlags,
                endingSaid,
                ...(first !== undefined ? { first } : {}),
              },
              read,
            );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          text = `Stopped — detached from run '${runId}'; its record could not be re-read. To read it: ${CLI_COMMANDS.inspect({ verb: 'inspect', conditions: [], run_id: runId }, undefined, writerHost())}\n  Error: ${message}`;
        }
        console.error(text);
        rl.close();
        // What the cut step started stops too: the stop goes to the process group, as a terminal's
        // Ctrl+C does (in a relay's worker, the worker's own group).
        if (key === 'd') {
          // Ctrl+D ends this command with exit code 1, so its own copy of the signal is ignored.
          process.on('SIGINT', () => undefined);
          process.kill(0, 'SIGINT');
          exitProcess(1);
        }
        process.kill(0, 'SIGINT');
        // Reached only if something here listens for the signal, so that it did not end this process:
        // without its listeners, the same signal does.
        setTimeout(() => {
          process.removeAllListeners('SIGINT');
          process.kill(process.pid, 'SIGINT');
        }, 1000);
      };
      const onKey = (_text: string | undefined, key?: { ctrl?: boolean; name?: string }): void => {
        if (stopping || key?.ctrl !== true) return;
        // Ctrl+D is an end of input only on an empty line, as at a question.
        const pressed =
          key.name === 'c' ? 'c' : key.name === 'd' && rl.line === '' ? 'd' : undefined;
        // At a question the press is readline's, as before. A question whose time has run out is
        // no longer open while its cleanup runs.
        if (pressed === undefined || (asking && firing === 0)) return;
        stopping = true;
        void stopBetweenQuestions(pressed, inCall > 0);
      };
      process.stdin.prependListener('keypress', onKey);

      try {
        while (!run.terminal_state) {
          if (stopping) await parked();
          sayRememberedNothing();
          sayReplaced();
          // Handle open gate
          if (run.pending_gate !== undefined) {
            const g = run.pending_gate;
            console.log(`  ⏸  Gate: ${g.step_name} | gate_id: ${g.gate_id}`);
            // decisions C167, C175; #729 PR-4 (03 #4): the question and the preview through core's ONE
            // composer, over the gate disclosed for the stream it prints to, as `realm agent`'s gate
            // print does (fix 1, piece 3b) — the question each line as written (#729 PR-3, P-9; R2);
            // a gate with no message shows its preview alone ((f)).
            const audience = stdoutAudience() ?? 'private';
            const view = composeQuestionView(
              discloseGate(stripSpanMarks(g), viewSetFor(audience), audience),
              definition.steps[g.step_name]?.display,
            );
            if (view.question_text !== '') {
              for (const line of questionLines(view.question_text)) console.log(questionSpan(line));
            }
            console.log(`  Preview: ${view.preview_text}`);
            if (view.cut !== undefined) console.log(`  ${cutWayLine(runId, writerCtx())}`);
            // issue #291 (Deliverable 4e, Amendment 4): the ATTENDING-PROCESS enactment timer.
            // Races with another process are SAFE: if this timer fires having lost a race with
            // another settlement (a different terminal's `realm run respond`, `drain --expired`,
            // `listen`), the [F1] `already_settled` lookup-first arm NOOPs harmlessly; and an answer
            // read here after another enactment already won reaches `submitHumanResponse` below,
            // which composes the honest late-response envelope exactly as any other late submit does.
            //
            // decision C158: the prompt closes when its question is settled by anything else — this
            // timer's write, or another process (`realm run respond` in another terminal, `realm run
            // advance`, `drain --expired`, `listen`), seen by a read of the record every
            // QUESTION_WATCH_MS — and says what settled it; it never waits on a question that can no
            // longer be answered. An answer read before the close is submitted as before.
            const settledElsewhere = new AbortController();
            const clearExpiryTimer = scheduleGateExpiryTimer(runId, g, {
              store,
              definition,
              registry,
              reread: async (now) => ({
                definition,
                registry: (await load({ run: now })).registry,
              }),
              ...(driver !== undefined ? { driver } : {}),
              onEndingSaid: () => {
                endingSaid = true;
              },
              onApplied: () => settledElsewhere.abort(),
              onFiring: (fired) => {
                firing += 1;
                void engineCall(() => fired.finally(() => (firing -= 1)));
              },
            });
            const stopWatching = watchQuestion(store, runId, g.gate_id, () =>
              settledElsewhere.abort(),
            );
            promptStep = g.step_name;
            let raw: string;
            try {
              raw = await ask(`  Choice [${g.choices.join('/')}]: `, {
                signal: settledElsewhere.signal,
              });
            } catch (err) {
              // Not this close: the operator's cancel (#447), handled below as before.
              if (stopping) await parked();
              if (!settledElsewhere.signal.aborted) throw err;
              // #828 unit 3c: the cleanup the timer started is waited for before this read.
              await clearExpiryTimer();
              if (stopping) await parked();
              holdSnapshot(await store.get(runId));
              // readline ends the prompt's line when the question is closed.
              console.log(`  ${questionClosedLine(run, settledStepOf(run, g), writerCtx())}`);
              continue;
            } finally {
              // Never waited for here: an operator's cancel passes through and exits as before.
              void clearExpiryTimer();
              stopWatching();
            }
            // #828 unit 3c: an answer typed while the timer's cleanup ran waits for it too.
            await clearExpiryTimer();
            if (stopping) await parked();
            const choice = raw.trim();
            // decision C146: the answer the composer speaks for — this gate, named as this command.
            // decision C211: the workflow — the way back in after a late answer whose expiry ended
            // the run reads resume's rule over it.
            // F9: `before`, the record this prompt read before the answer.
            const answered = {
              gateId: g.gate_id,
              via: 'run' as const,
              workflow: definition,
              before: run,
            };
            // The project's code can have changed while the question waited.
            ({ registry } = await load({ run }));
            const respondResult = await engineCall(() =>
              submitHumanResponse(store, definition, {
                runId,
                gateId: g.gate_id,
                choice,
                // decision C151: an expiry this late answer carries out names `realm workflow run`.
                caller: 'run',
                // Thread the resolved project registry so a gate-completed run fires its
                // finalizers with project handlers (same registry passed to executeChain below).
                registry,
                // issue #625: this program, named on the cleanup steps the answer drains. Never a
                // `claim_token`: a dev-mode prompt shows the gate on this terminal, not a reply.
                ...(driver !== undefined ? { driver } : {}),
                // #627 W (§5.8): the CLI door's route; a terminal is not a server door.
                route: 'cli',
                principal: { absent: 'not_a_server_door' },
              }),
            );
            // #715 (b) (D6-17, Amendment 4): the lines about the record after the answer are judged
            // on the snapshot the engine judged its reply on — never a second load. A reply that
            // carries none loaded no run: nothing is said about the record; the loop's next pass
            // reads it for itself (issue #468's convergence).
            const judged = judgedSnapshotOf(respondResult);
            if (judged === undefined) {
              console.error(
                `  ✗ ${respondResult.errors.join(', ') || respondResult.context_hint}\n`,
              );
              holdSnapshot(await store.get(runId));
              continue;
            }
            holdSnapshot(judged);
            if (respondResult.status === 'ok') {
              // issue #625: what the answer's write settled is said BEFORE the state line — the
              // guard that ended the run (its sentence, `Reason:`, each finalizer's outcome) or
              // one passed line per guard; for an answer the gate's expiry beat, the expiry
              // sentence comes first. One composer with `realm run respond` and the Slack notifier.
              for (const line of describeAnswerEnding(respondResult, run, {
                ...answered,
                now: runAt,
              })) {
                console.log(`  ${line}`);
              }
              if (answerLinesSayEnding(respondResult)) endingSaid = true;
              const late = lateAnswerOutcome(respondResult, run);
              const beatenOk = respondResult.outcome;
              if (late !== undefined) {
                // The call succeeded and the answer was NOT recorded (this process's own timer
                // enacted the expiry first, with the same choice): never `✓ →`.
                console.log(
                  `  ✗ not recorded — gate settled by timeout with choice '${late.choice}' → ${writerCtx().word(late.phase, RUN_PHASE_WORDS)}\n`,
                );
              } else if (beatenOk !== undefined && beatenOk.by.kind === 'answer') {
                // #729 PR-6a (B6): the same choice another person's answer recorded first — nothing
                // was recorded, so never `✓ →`: whose answer stands, from the reply's `outcome`.
                console.log(`  ✗ ${renderOutcome(beatenOk, PEOPLE_DOOR_WORDS)}\n`);
              } else {
                console.log(`  ✓ → ${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)}\n`);
              }
            } else {
              // issue #468 — a FRESH read, not a break: most of this arm's members are a live
              // gate re-asking (a typo, a stale choice) — rl.question blocks, no hot spin. The
              // members that are NOT retryable (the gate/run moved or terminalized elsewhere) are
              // exactly what this read converges: the next iteration sees the real state and
              // either re-prompts honestly or reaches the stall/tail. Mirrors the ok arm above.
              // #715 (b): that read is the engine's own, after the refusal — the snapshot its reply
              // was judged on (held above).
              // issue #625: a refused LATE answer (the expiry settled the other choice, or ended the
              // run) says what the run is doing now — which call carried out the expiry (decision
              // C146), the refusal, what the expiry's guards did, then the state.
              const late = lateAnswerOutcome(respondResult, run);
              if (respondResult.answer_recorded === false) {
                for (const line of describeAnswerEnding(respondResult, run, {
                  ...answered,
                  now: runAt,
                })) {
                  console.error(`  ${line}`);
                }
                if (answerLinesSayEnding(respondResult)) endingSaid = true;
                console.error(
                  late !== undefined
                    ? `  ✗ not recorded — gate settled by timeout with choice '${late.choice}' → ${writerCtx().word(late.phase, RUN_PHASE_WORDS)}\n`
                    : `  ✗ not recorded → ${writerCtx().word(deriveRunPhase(run), RUN_PHASE_WORDS)}\n`,
                );
              } else if (respondResult.outcome?.by.kind === 'answer') {
                // #729 PR-6a (B6): another person's answer, with another choice, stands — whose.
                console.error(`  ✗ ${renderOutcome(respondResult.outcome, PEOPLE_DOOR_WORDS)}\n`);
              } else {
                console.error(`  ✗ ${respondResult.errors.join(', ')}\n`);
                // #625 A1b-2: the refusal of an answer to a run that has ended says how it ended.
                if (respondResult.error_code === 'STATE_RUN_TERMINAL') endingSaid = true;
              }
            }
            continue;
          }

          // decision C64 (the census): dev mode answers an `auto` step with the typed output, so an
          // input refusal is the operator's to fix at the prompt. A precondition, trust or capability
          // refusal is not — no typed output changes it, and prompting would loop forever. Such a
          // step is not offered — an agent step refused for trust or precondition included
          // (decision C82); when nothing else is eligible, the run cannot go on from here. Issue
          // #688: neither is the input refusal of a step that consumes its `input_map` — its schema
          // checks what the map builds, which no typed answer changes.
          const cannotPrompt = new Set(
            stepsThatCannotRun(describePending(definition, runSnap, registry))
              .filter((e) => {
                if (e.refused_by !== 'input_schema') return true;
                const step = definition.steps[e.step];
                return step !== undefined && consumesInputMap(step);
              })
              .map((e) => e.step),
          );
          const eligibleSteps = findEligibleSteps(definition, run).filter(
            (step) => !cannotPrompt.has(step),
          );

          // decision C173: a step another process holds (`realm run advance`, an `execute_step`
          // call) is in flight, not stalled — the loop watches the record and goes on when it
          // changes, as `realm agent` does (D6.2); after the same watch with no change it names the
          // step and the way out, then hands the run back.
          const inFlight =
            eligibleSteps.length === 0
              ? run.in_progress_steps.filter((step) => step !== run.pending_gate?.step_name)
              : [];
          if (inFlight.length > 0) {
            // decision C182: what it waits for and who holds it, said once for each claim it waits on.
            for (const step of inFlight) {
              const claim = run.claims?.[step];
              const key = `${step}\u0000${claim?.token ?? claim?.since ?? ''}`;
              if (waitingSaid.has(key)) continue;
              waitingSaid.add(key);
              console.log(
                `  ${waitingLine(step, describeClaimHolder(claim, store.persistsClaims === true, leaseFactOf(runSnap, claim)), inFlightWatchMs, writerCtx())}`,
              );
            }
            const fresh = await recordChange(store, runId, run.version, inFlightWatchMs);
            if (stopping) await parked();
            if (fresh !== undefined) {
              // The changed record, judged at the loop's reading as before, with its own facts.
              holdSnapshot(writtenSnapshot(fresh.record, runAt, fresh.lease_facts));
              continue;
            }
            // decision C188: the watch ended with the record unchanged — C173's own hand-back, never
            // the stall branch below (the run is in flight, not stalled). A last read: a record that
            // changed after the watch's last read goes on, as a change inside the watch does.
            const read = await store.get(runId);
            const { record } = read;
            if (record.version !== run.version) {
              // As above: the loop's reading, the record's own facts.
              holdSnapshot(writtenSnapshot(record, runAt, read.lease_facts));
              continue;
            }
            // #922 P2-2: each held step's state and what frees it, from the ways composed at this
            // last read.
            const held = heldEntriesOf(
              composeWaysAt(record, read.at, {
                definition,
                persistsClaims: store.persistsClaims === true,
                lease_facts: read.lease_facts,
              }),
            );
            // #729 CW-5c: the steps a `realm agent` drive takes back, from this last read.
            const takesBack = stepsTakenBack(record, definition, held);
            const drive = drivePlaceholders(definition, record);
            for (const entry of held) {
              const claim = record.claims?.[entry.facts.step];
              console.error(
                inFlightLine(
                  entry,
                  describeClaimHolder(
                    claim,
                    store.persistsClaims === true,
                    leaseFactOf(read, claim),
                  ),
                  inFlightWatchMs,
                  writerCtx(),
                  takesBack,
                  drive,
                ),
              );
            }
            console.error(renderInFlightHandBack(record, held, takesBack, drive));
            // process.exit SKIPS the finally (the catch's own rule, below), so close explicitly.
            rl.close();
            exitProcess(1);
          }

          if (eligibleSteps.length === 0 && cannotPrompt.size > 0) {
            // The steps that cannot run, and the way out — the CLI renderer's lines over the ways
            // core composes (decision C64; #729 PR-0, A-10).
            const read = await store.get(runId);
            const { record, at: recordAt } = read;
            const cannotGoOn = cannotGoOnLines(
              composeWaysAt(record, recordAt, {
                definition,
                registry,
                persistsClaims: store.persistsClaims === true,
                lease_facts: read.lease_facts,
              }),
              record.id,
              deriveRunPhase(record),
              writerCtx(),
            );
            if (cannotGoOn.length > 0) {
              console.error('\nWorkflow stalled: nothing else can run.');
              for (const line of cannotGoOn) console.error(line);
              rl.close();
              exitProcess(1);
            }
          }
          if (eligibleSteps.length === 0) {
            // decision C188: reached with nothing in flight elsewhere (a step another process holds is
            // waited for above, and handed back there).
            // issue #468 — hands the run back with a truthful map instead of silently exiting 0.
            // A fresh read: the loop's own snapshot is already current here (nothing awaited
            // since the last read reached this branch in the same iteration), but the fresh read
            // is the doctrine this file already keeps for every detach point (#447) — kept for
            // consistency, not because a staleness gap is constructible in this spot.
            const read = await store.get(runId);
            const { record, at: recordAt } = read;
            const pending = describePending(definition, read, registry);
            // F16 (review G1-R1): with engine work owed — a guard, for one: this command runs only the
            // steps it prompts — the run is not stalled. The headline says what the engine owes, which
            // this command does not run; the map below names the call that runs it.
            const owed = pending.owed.length > 0;
            console.error(
              owed
                ? `\nThe engine owes ${owedItems({ verb: 'advance', conditions: [], run_id: runId, owed: pending.owed }).join(', ')}, which this command does not run.`
                : `\nNo eligible steps in phase '${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)}'. Workflow stalled.`,
            );
            console.error(
              renderDetachMap(
                record,
                recordAt,
                promptStep,
                { pending, workflow: definition, persistsClaims: store.persistsClaims === true },
                {
                  headline: owed ? 'Engine work owed' : 'Workflow stalled',
                  driveFlags,
                  endingSaid,
                },
                read,
              ),
            );
            // process.exit SKIPS the finally (the catch's own rule, below), so close explicitly.
            rl.close();
            exitProcess(1);
          }

          // Take the first eligible step (linear workflow for dev mode)
          const stepName = eligibleSteps[0]!;
          const stepDef: StepDefinition = definition.steps[stepName]!;

          // decision C179: an agent step's claim is held while its prompt waits, so another driver
          // sees it taken and asks no model. Another process that took it first is said as taken.
          if (stepDef.execution === 'agent') {
            const hold = await holdStepClaim(store, runId, stepName, definition, driver);
            if (hold === undefined) {
              // Another process took or ran the step first: said as the house says it. Anything else
              // that made the step not ready (the run ended, a question opened) the next pass shows.
              holdSnapshot(await store.get(runId));
              const keeps = store.persistsClaims === true;
              const ran = ranElsewherePhrase(run, stepName, writerCtx());
              if (run.in_progress_steps.includes(stepName)) {
                console.log(
                  `${takenLine(stepName, describeClaimHolder(run.claims?.[stepName], keeps, leaseFactOf(runSnap, run.claims?.[stepName])), writerCtx(), false)}\n`,
                );
              } else if (ran !== undefined) {
                console.log(`• Step '${stepName}' was ${ran}; not run here.\n`);
              }
              continue;
            }
            heldClaim = hold;
            // The claim's record, judged at the loop's reading as before, with its own facts.
            holdSnapshot(writtenSnapshot(hold.run, runAt, hold.snapshot.lease_facts));
          }

          console.log(`→ [${stepDef.execution}] ${stepName}: ${stepDef.description}`);

          // Build dispatcher output based on execution type
          let userOutput: Record<string, unknown>;
          // decision C165: the step's prompt closes, as a question's does (C158), when the step stops
          // waiting for this answer — another process took it or ran it (`realm run advance`, an
          // `execute_step` call), or the run ended — and says what the record shows; never `✓` for
          // work done elsewhere. Any other rejection is the operator's cancel (#447), rethrown.
          // decision C179: for an agent step, whose claim this prompt holds, the step stops waiting
          // when that claim is no longer this prompt's (taken over, or removed), or the run ended.
          const holding = heldClaim !== undefined;
          const ownToken = heldClaim?.token;
          const stepGone = new AbortController();
          const stopStepWatch = watchRun(
            store,
            runId,
            (r) =>
              r.terminal_state === true ||
              (holding
                ? !r.in_progress_steps.includes(stepName) ||
                  (ownToken !== undefined && r.claims?.[stepName]?.token !== ownToken)
                : !findEligibleSteps(definition, r).includes(stepName)),
            () => stepGone.abort(),
          );
          promptStep = stepName;
          try {
            if (stepDef.execution === 'agent') {
              userOutput = await askJsonObject(
                { question: ask },
                '  Agent output JSON (Enter for {}): ',
                stepGone.signal,
              );
            } else if (isRecallStep(stepDef)) {
              // Gap 3, unit 3b: Realm looks the memory up itself; an answer typed here would be ignored.
              userOutput = {};
            } else {
              // auto step
              const hint =
                stepDef.handler !== undefined
                  ? `handler: ${stepDef.handler}`
                  : stepDef.uses_service !== undefined
                    ? `service: ${stepDef.uses_service}`
                    : 'auto';
              userOutput = await askJsonObject(
                { question: ask },
                `  Mock output (${hint}) — JSON (Enter for {}): `,
                stepGone.signal,
              );
            }
          } catch (err) {
            if (stopping) await parked();
            if (!stepGone.signal.aborted) throw err;
            await releaseHeldClaim();
            holdSnapshot(await store.get(runId));
            console.log(
              `  ${stepClosedLine(run, stepName, store.persistsClaims === true, ownToken, writerCtx(), runSnap)}\n`,
            );
            continue;
          } finally {
            stopStepWatch();
          }
          // decision C179: the answer goes to the engine, which claims the step for it.
          await releaseHeldClaim();

          // #729 PR-3 (RECORD 01 #15): the input the ENGINE passes — `_debug` stripped (recorded
          // apart as `debug_output`) — never the closed-over answer.
          const dispatcher: StepDispatcher = async (_command, input) => input;

          ({ registry } = await load({ run })); // as after a question
          const result = await engineCall(() =>
            executeChain(store, definition, {
              runId,
              command: stepName,
              // decision C151: an expiry this call carries out names `realm workflow run`.
              caller: 'run',
              input: userOutput,
              dispatcher,
              registry,
              traceBufferStore,
              // issue #625 (holder slice): after `traceBufferStore` — the #207 source-text cell reads
              // this call with a lazy `\}\)` and a spread ending in `{})` ahead of it ends the match.
              ...(driver !== undefined ? { driver } : {}),
              // issue #197 PR-2: a FRESH nonce per step-attempt (never a caller-fixed value —
              // reusing one across attempts converts the honest caveat into false self-attribution).
              ...(mintWriterNonce ? { writerNonce: crypto.randomUUID() } : {}),
              // #729 PR-4 (01): a question this call opens is minted with the writer's private set.
              ...((set) => (set !== undefined ? { disclosure: set } : {}))(writerSetFor('private')),
            }),
          );

          // #715 (b) (D6-17, Amendment 4): the snapshot the engine judged its reply on — what every
          // line below about the record after the call is judged on, and the held snapshot from here
          // on; never a second load. A reply that carries none loaded no run: nothing is said about
          // the record — the engine's failure line, and the next pass reads the run for itself
          // (issue #468's convergence).
          const judged = judgedSnapshotOf(result);
          if (judged === undefined) {
            console.error(`${renderStepFailureLine(result, stepName)}\n`);
            holdSnapshot(await store.get(runId));
            continue;
          }
          // F7: a reply that is neither `ok` nor a question, read by core's classifier against the
          // record the engine judged it on — the one rule for "another program got there first".
          const keeps = store.persistsClaims === true;
          const replyRecord =
            result.status === 'blocked' || result.status === 'error' ? judged.record : undefined;
          const stop =
            replyRecord === undefined ? undefined : classifyStop(result, stepName, replyRecord);
          // decision C179: another process took or ran the step before the engine's own claim for this
          // answer (rows 1–2: `taken`) — the answer typed here was not recorded; `takenLine` when the
          // record names no one to say it of.
          const notRun =
            isRaceStop(stop) && stop.kind === 'held_elsewhere' && !stop.ran_here
              ? (answerNotRunLine(replyRecord!, stepName, keeps, writerCtx(), judged) ??
                takenLine(
                  stepName,
                  describeClaimHolder(
                    replyRecord!.claims?.[stepName],
                    keeps,
                    leaseFactOf(judged, replyRecord!.claims?.[stepName]),
                  ),
                  writerCtx(),
                  // #729 CW-4b correction 1: the waiting line from the same read says the lease.
                  false,
                ))
              : undefined;
          // The `✓` line of a step this call finished, with its entry's hash and duration. #729 PR-3
          // correction 4 (I-9b): the hash of an output the law hid anything inside is shown as its
          // type and size.
          const doneLine = (ev: EvidenceSnapshot | undefined): string => {
            const hash =
              ev !== undefined
                ? digestSpan(ev.evidence_hash.slice(0, 8), ev.output_summary)
                : 'n/a';
            const dur = ev !== undefined ? `${ev.duration_ms}ms` : 'n/a';
            return `  ✓ → ${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)} | hash: ${hash}... | ${dur}\n`;
          };
          if (
            result.status === 'ok' &&
            // #729 PR-0 (D-8 row 2): an `ok` reply's own action word is `stop` only on a run that
            // has ended (Amendment 12's anchors).
            result.intrinsic_action === 'stop' &&
            result.evidence.length === 0
          ) {
            // decision C165: the run ended before this answer reached the engine (another process
            // finished it) — the call ran nothing, so no `✓`: the engine's own words say why.
            holdSnapshot(judged);
            console.log(`  Not run here: ${result.context_hint}\n`);
          } else if (notRun !== undefined) {
            // decision C179: another process took or ran the step before the engine's own claim for
            // the answer (for an agent step, after this prompt let its claim go) — said; never `✗`
            // with no reason, never `✓`.
            holdSnapshot(judged);
            console.log(`  ${notRun}\n`);
          } else if (isRaceStop(stop)) {
            // F7: the step's own settle of the answer was refused (`ran_here`: another process settled
            // it, took it over, removed its claim, or ended the run) — the line `realm run advance`
            // prints, never `✗`. A claim refused because the run ended, a question opened or the step
            // stopped being eligible ran nothing here: no line of its own — the next pass says what
            // the record shows.
            holdSnapshot(judged);
            if (stop.ran_here) {
              console.log(
                // #729 CW-4b correction 1: the waiting line from the same read says the lease.
                `  ${outcomeNotRecordedLine(stop.kind as NotRecordedKind, run, stepName, keeps, writerCtx(), runSnap, false)}\n`,
              );
            }
          } else if (result.status === 'ok') {
            holdSnapshot(judged);
            // #625 A1a: after a chain, the step's own entry (`own_act`), never the last step's.
            console.log(
              doneLine(result.own_act !== undefined ? result.own_act.evidence : result.evidence[0]),
            );
          } else if (result.status === 'confirm_required' && result.gate !== undefined) {
            // Gate opened as part of this step — it will be handled at loop top.
            holdSnapshot(judged);
            // #625 A1a: a question the chain reached after this step: this step is done (`own_act`).
            if (result.own_act !== undefined) console.log(doneLine(result.own_act.evidence));
            console.log(`  Gate opened for '${result.gate.step_name}'.\n`);
          } else if (
            stop?.kind === 'capability_missing' &&
            result.stopped_step !== undefined &&
            result.stopped_step !== stepName
          ) {
            // decision C64 (the census): this step completed; the chain after it reached a step
            // this runner lacks the code for, and the reply is that step's block. The step is said
            // as completed; the next pass names the blocked step (it is never offered at the prompt).
            // Keyed on `stopped_step` (decision C73): a value other than this step means the engine
            // ran that step after this one, so this one settled — no record is read to guess it.
            holdSnapshot(judged);
            const ev = [...evidenceToday(run)].reverse().find((e) => e.step_id === stepName);
            // I-9b, as above.
            const hash =
              ev !== undefined
                ? digestSpan(ev.evidence_hash.slice(0, 8), ev.output_summary)
                : 'n/a';
            const dur = ev !== undefined ? `${ev.duration_ms}ms` : 'n/a';
            console.log(
              `  ✓ → ${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)} | hash: ${hash}... | ${dur}\n`,
            );
          } else {
            console.error(`${renderStepFailureLine(result, stepName)}\n`);
            for (const line of programs.afterFailure(judged.record)) console.error(line);
            // #625 A1b-2: the `✗` line of the step whose failure ended the run says how it ended.
            if (judged.record.terminal_state) endingSaid = true;
            // issue #468 — a FRESH read, not a break: below the validation-exhaustion threshold
            // the step is still eligible and this re-prompts it honestly; AT the threshold the
            // run just terminalized in the store, and only a fresh read lets the while condition
            // see that and exit to the tail — a bare continue would re-ask a dead run forever
            // (verified: the mock chain exhausts and the answer never lands anywhere real).
            // #715 (b): that read is the engine's own, after its failure — the judged snapshot.
            holdSnapshot(judged);
          }
        }
        // Loop-head invariant (issue #468): exactly two exits from here — the while condition
        // (terminal) and the stall (mapped + exit 1). Every ✗ arm above re-reads then
        // continues; no `break` remains in this loop.
      } catch (err) {
        if (stopping) await parked();
        // issue #447 — the operator cancelled the prompt. Ctrl-D at a pending `rl.question`
        // rejects with an AbortError carrying `code: 'ABORT_ERR'`. Before #715 (a) correction 1
        // nothing awaited `program.parse()`; the entry now awaits `parseAsync()` and rethrows every
        // error it does not name, so an AbortError left here still surfaces as an
        // unhandled-rejection stack: a saved run that looks like a crash.
        //
        // BOTH Ctrl-D and Ctrl-C land here in EVERY wiring now (issue #458): readline's raw/
        // terminal mode is keyed on stdin's TTY-ness at the `createInterface` call above — the
        // #426 guard makes that an invariant `true` here, and terminal mode is the only route
        // into node's fixed ABORT_ERR abort path (nodejs/node#54030). Before #458, terminal mode
        // defaulted to `output.isTTY` instead, so a piped stdout left the pty cooked — history,
        // not the present: ^C died on the raw ISIG signal path (measured then: exit 130, no map)
        // and ^D drained the loop silently to a false exit 0 (the non-terminal case node closed
        // not_planned, nodejs/node#60344) — both dead now, in every wiring.
        //
        // One timing caveat, worth recording because it produced a confident wrong answer during
        // this work: the pty is COOKED until readline switches it, so a ^C delivered before that
        // switch takes the cooked ISIG path and kills the process before any JS runs. A scripted
        // `printf '\x03' | …` hits that window; the same harness with the byte delayed a second
        // rejects ABORT_ERR-coded as expected. Cooked-mode ^D persists in the stream as EOF and
        // still ends up ABORT_ERR-coded, which is exactly why it looked like a valid control and
        // was not. No claim here about anyone typing that fast.
        //
        // Keyed on the CODE alone, never the message, which names the trigger and varies.
        //
        // The classification is precise TODAY and the precision is not free: a handler that
        // out-throws something that is not this realm's WorkflowError is re-coded
        // (execution-loop.ts): ENGINE_RELEASE_LINE_MISMATCH for another realm version's
        // WorkflowError, ENGINE_HANDLER_FAILED otherwise (a same-named class with no release
        // mark keeps that code and gains a clause) — never its own code. Every engine throw
        // is WorkflowError-coded and none uses ABORT_ERR, and the gate-expiry timer contains
        // its own errors. So ABORT_ERR reaching here means the prompt, and only the prompt.
        // ADDING ANY AbortSignal-CONSUMING AWAIT TO THIS LOOP REQUIRES RE-ESTABLISHING THAT.
        if ((err as { code?: string })?.code === 'ABORT_ERR') {
          // decision C179: the claim an agent step's prompt held is let go first, so the map's
          // `Drive it` line finds the step ready.
          await releaseHeldClaim();
          // A FRESH read, not the loop's `run`: while this process sat blocked on the prompt,
          // another terminal's `realm run respond` or an expiry enactment may have moved it —
          // the #291 race. The map is only as good as the state it forks on.
          let read: Snapshot;
          try {
            read = await store.get(runId);
          } catch (getErr) {
            // The same concurrent-writer reality that makes the fresh read necessary can also
            // make it FAIL — a record purged from another terminal mid-prompt. Without this arm
            // the new cancel path would crash with exactly the stack this feature exists to
            // remove. `inspect` still earns its line: it is the only read surface, and its own
            // answer for a missing record is a clean not-found rather than a stack.
            const message = getErr instanceof Error ? getErr.message : String(getErr);
            console.error(
              // #729 PR-0 (E1 (j)): the command ends its line (no stop after it); the stored error
              // text is printed after its label, as written, with no stop added.
              `Prompt cancelled — detached from run '${runId}'; its record could not be re-read. To read it: ${CLI_COMMANDS.inspect({ verb: 'inspect', conditions: [], run_id: runId }, undefined, writerHost())}\n  Error: ${message}`,
            );
            rl.close();
            exitProcess(1);
          }
          const { record, at: recordAt } = read;
          const first = await registerFirstLine((await home()).workflowStore, record, inputPath);
          console.error(
            renderDetachMap(
              record,
              recordAt,
              promptStep,
              {
                pending: describePending(definition, read, registry),
                workflow: definition,
                persistsClaims: store.persistsClaims === true,
              },
              { driveFlags, endingSaid, ...(first !== undefined ? { first } : {}) },
              read,
            ),
          );
          // process.exit SKIPS the finally, so close explicitly. (rl.close is idempotent, so
          // the double-close on any path that reaches both is harmless — probed.)
          rl.close();
          // Exit 1, not 130: readline consumed the keypress and the process was never signalled,
          // so 130 would claim a death that did not happen.
          exitProcess(1);
        }
        await releaseHeldClaim();
        if (err instanceof StepOutcomeUnknown || isCodeRefused(err)) {
          console.error(`  ✗ ${errorWithCommand(err, writerCtx())}`);
          rl.close();
          exitProcess(1);
        }
        throw err;
      } finally {
        // A stop under way ends the process itself.
        if (stopping) await parked();
        process.stdin.removeListener('keypress', onKey);
        rl.close();
      }

      // issue #468 — the exit code tells the truth. `run` is declared outside the try, so by the
      // time control reaches here the finally above has already closed `rl` on every path that
      // gets this far (the catch's ABORT_ERR arm exits directly and never falls through to here).
      // Only the while condition being false gets here — the stall exits from inside the try
      // above — so `run.terminal_state` is always true at this point.
      // decision C211 (walk c14 W3-4's class): cleanup steps the ending left pending — the command
      // that runs them, under the last line.
      sayRememberedNothing();
      sayReplaced();
      const cleanup = pendingCleanupLine(run, runAt);
      if (deriveRunPhase(run) === 'completed') {
        console.log(`Run complete. Phase: ${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)}`);
        if (cleanup !== undefined) console.log(cleanup);
        // NATURAL RETURN — never process.exit(0): three declared controls (run-detach.test.ts's
        // R1/R2/R3) pin the completed path as an unwrapped, un-exited resolution.
        // completed-with-failed-steps (the #302 world) exits 0 too, here — outcome-keyed,
        // consistent with the engine's own seal ruling; #304's run-health finding +
        // terminal_reason are the disclosure channel, not this exit code.
        return;
      }
      console.log(`Run complete. Phase: ${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)}`);
      // decision C205 (round 27 finding 3): a run that ended with a failed step `realm run resume`
      // takes gets the way back in, as the detach map gives it.
      const resume = resumeLine(run, definition, writerCtx(), endingSaid);
      if (resume !== undefined) console.log(resume);
      if (cleanup !== undefined) console.log(cleanup);
      exitProcess(1);
    },
  );
