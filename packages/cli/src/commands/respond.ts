// respond command — submits a human gate response for a gate-waiting run.
import { Command } from 'commander';
import type { RunStore } from '@sensigo/realm';
import type { WorkflowRegistrar } from '@sensigo/realm';
import type {
  ExtensionRegistry,
  Attributed,
  AnswerArrival,
  AnswerView,
  EngineReply,
  RunRecord,
  Snapshot,
  WorkflowDefinition,
} from '@sensigo/realm';
import {
  WorkflowError,
  lookAtProgramOf,
  programLinesNow,
  replacedBuiltInLinesIn,
  boundStatedName,
  identityRefusalLine,
  submitHumanResponse,
  getWorkflowForRun,
  describeAnswerEnding,
  describeEndedBy,
  lateAnswerOutcome,
  deriveRunPhase,
  describePending,
  composeWaysAt,
  judgedSnapshotOf,
  deriveRunPhase as derivePhase,
  sentenceEnd,
  pendingCleanupLine,
  pendingCleanupWay,
  endedRunWayOutOf,
  runEndingOf,
} from '@sensigo/realm';
import { renderOutcome } from '@sensigo/realm-mcp';
import {
  loadProjectExtensions,
  type LoadedProjectExtensions,
} from '../extensions/load-project-extensions.js';
import { notLoadedLine } from '../extensions/run-code.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { setSettingsDoor } from '../lib/settings-in.js';
import {
  PEOPLE_DOOR_WORDS,
  accountPhrase,
  answererPhrase,
  namedAnswerer,
  recordedAnswer,
  recordedArrival,
  stepsTakenBack,
} from '../lib/holder-render.js';
import { drivePlaceholders } from '../lib/steps-to-come.js';
import {
  CLI_COMMANDS,
  cannotGoOnLines,
  heldEntriesOf,
  owedItems,
  writerHost,
} from './ways-renderer.js';
import {
  agentReadyReason,
  attendingLine,
  inFlightReasons,
  laterAdvanceCodeWhere,
  projectLoadOf,
  projectNotUsedLine,
  PROJECT_OPTION_HELP,
  type ProjectLoad,
} from './run-advance.js';
import { RUN_PHASE_WORDS, exitProcess, writerCtx } from '../output/writer.js';
import { relayIfLogged } from '../output/relay.js';
import { openCliHome } from '../lib/home.js';
import { rememberedNothingLines } from '../lib/remembered-lines.js';

/**
 * issue #625: the last line for an answer the gate's expiry beat — never `Responded:`. The choice
 * and the phase come from the run record (`lateAnswerOutcome`), never from the reply's text.
 */
function notRecordedLine(runId: string, late: { choice: string; phase: string }): string {
  return `Not recorded: ${runId} | gate settled by timeout with choice '${late.choice}' | state '${writerCtx().word(late.phase, RUN_PHASE_WORDS)}'`;
}

/**
 * What the run owes after an answer, in the CLI's words (decisions C11, C96, C62, C64, C135): the
 * one command that runs the engine's owed work — with where its project code comes from and that its
 * environment is its shell's (decision C98) —, the ready line for an agent step, and each engine step
 * that cannot run with the way out; with none of these, each step in flight in another program, to
 * wait for (decision C205). The same lines after `Responded:` and after `Not recorded:`: an
 * answer the expiry beat leaves the run owing what an on-time answer would have.
 */
function nextLines(
  runId: string,
  workflow: WorkflowDefinition,
  // #715 (b) (D6-17): the snapshot the reply was judged on — every line judges its record at its
  // reading. #729 CW-1b part 2: with its lease facts.
  snap: Snapshot,
  registry: ExtensionRegistry,
  project: ProjectLoad,
  // #922: whether the store keeps claims (a held step's reclaim way is offered only then).
  persistsClaims: boolean,
): string[] {
  const { record: run, at: now } = snap;
  const pending = describePending(workflow, snap, registry);
  // #729 PR-0 (A-10): the run's ways, composed by core and rendered by the CLI's one renderer.
  const ways = composeWaysAt(run, now, {
    definition: workflow,
    registry,
    persistsClaims,
    lease_facts: snap.lease_facts,
  });
  // decisions C62, C64: when the answer leaves nothing that can run from here, each engine step
  // that cannot run and the way out — the renderer's lines, never a copy.
  const cannotGoOn = cannotGoOnLines(ways, runId, derivePhase(run), writerCtx());
  const drive = drivePlaceholders(workflow, run);
  const ready = agentReadyReason(runId, pending.agent_steps, undefined, drive);
  const advance = ways.ways.find((w) => w.verb === 'advance');
  const commands = [
    ...(advance !== undefined && advance.verb === 'advance'
      ? (() => {
          // decision C207: with several owed, where the call stops — never a promise that all run.
          const items = owedItems(advance);
          const one = items.length === 1;
          const until = one ? '' : ' until a step opens a question, fails or ends the run';
          return [
            `Owed to the engine: ${items.join(', ')} — ${CLI_COMMANDS.advance(advance, undefined, writerHost())} runs ${one ? 'it' : 'them'}${until}, with ${laterAdvanceCodeWhere(workflow, project.hasCode, project.asOf)}, in the environment of the shell it runs in.`,
          ];
        })()
      : []),
    // decision C212: the ready line ends with its command — no full stop.
    ...(ready !== undefined
      ? [sentenceEnd(`${ready.charAt(0).toUpperCase()}${ready.slice(1)}`)]
      : []),
  ];
  return [
    ...commands,
    // decision C164: a `realm workflow run` or `realm agent` waiting on this run goes on by itself,
    // and the record cannot tell whether one is (`realm agent` writes nothing while it waits, nor
    // does `realm workflow run` at a question or an `auto` step's prompt; decision C179's claim is
    // held at an agent step's prompt, and that step is then not ready here) — so the line says both
    // cases, and the commands above are not run beside it.
    ...(commands.length > 0 ? [attendingLine(commands.length)] : []),
    ...cannotGoOn,
    // decision C205: with no command and nothing that cannot run, a step in flight in another
    // program — wait for it. (A run the answer ended with a failed step `realm run resume` takes:
    // the way back in ends the reply's own sentence, printed above by `describeAnswerEnding`.)
    ...(commands.length === 0 && cannotGoOn.length === 0
      ? // #729 CW-5c: with the steps a `realm agent` drive takes back, from this read.
        inFlightReasons(
          ways,
          undefined,
          stepsTakenBack(run, workflow, heldEntriesOf(ways)),
          drive,
        ).map((reason) => sentenceEnd(reason))
      : []),
  ];
}

/**
 * decision C211 (walk c14 W3-4's class): the answer's ending lines, with the command that runs the
 * cleanup steps the ending left pending — once: after a guard's ending the composer's lines carry
 * it already (after each cleanup step's outcome); an answer that ended the run otherwise gets it here.
 */
function withCleanupLine(lines: string[], run: RunRecord, now: Date): string[] {
  const cleanup = pendingCleanupLine(run, now);
  // F11: said once — a line that already names the command that runs them (the refusal of a late
  // answer whose run completed with a cleanup step pending says it) gets no second line.
  const command = pendingCleanupWay(run, now)?.command;
  return cleanup === undefined ||
    lines.includes(cleanup) ||
    (command !== undefined && lines.some((l) => l.includes(`'${command}'`)))
    ? lines
    : [...lines, cleanup];
}

/**
 * #729 PR-0 correction (C5; A-2 row 6, Table rows 33–34): the way on from an answer that names a
 * gate which is not the open one — the refusal's typed remedy (`error.remedy`), worded by the CLI's
 * one renderer, as the MCP door words it: the open question's answer; the advance that carries out
 * the open question's expiry when its time is up (Q18 (a)); with no question open, reading the run.
 * The lead comes from the refusal's facts (`open_gate`), never from which verb the remedy names.
 * C212: each line ends with its command, with no stop after it.
 */
function gateMismatchLines(result: EngineReply): string[] {
  const refusal = result.refusal;
  if (refusal === undefined || refusal.code !== 'gate_not_open') return [];
  const open = refusal.facts.open_gate;
  return (result.error?.remedy ?? []).flatMap((way) => {
    if (way.verb === 'respond') {
      return [
        `The open question is on step '${way.step}' — answer it: ${CLI_COMMANDS.respond(way, undefined, writerHost())}`,
      ];
    }
    if (way.verb === 'advance' && open !== undefined) {
      return [
        `The open question on step '${open.step}' can no longer be answered: its time is up — to carry out its expiry: ${CLI_COMMANDS.advance(way, undefined, writerHost())}`,
      ];
    }
    if (way.verb === 'inspect' && open === undefined) {
      return [
        `No question is open on this run — to read it: ${CLI_COMMANDS.inspect(way, undefined, writerHost())}`,
      ];
    }
    return [];
  });
}

/**
 * #706 walk W8-R1 (decision C11): the answerer clause of the `Responded:` line. It reads the RECORD
 * — `answer` is the answer the run record holds for the question's step after this call
 * (`recordedAnswer`) — never this command's own `--by`: a repeat of the recorded choice records
 * nothing, so its line names whoever's answer the record keeps. A name, or a recorded name that
 * cannot be printed, is always said (`as stated`, through the one {@link answererPhrase}); no name
 * stated is said as `(not stated)` only when `--by` was given (`byGiven`) — with no `--by` and no
 * name, no clause, as before. No answer, or the gate's expiry's (no one answered): no clause.
 */
export function answererClause(
  answer: AnswerView | undefined,
  byGiven: boolean,
  via?: AnswerArrival['via'],
): string {
  if (answer === undefined) return '';
  const by = namedAnswerer(answer.answered_by);
  if (by === undefined) return '';
  // #603 A3b: an account the channel reported is said as a name is (its route's label).
  const account = via !== undefined ? accountPhrase(answer, via) : undefined;
  if (
    by.by === null &&
    by.absent_cause !== 'name_unreadable' &&
    account === undefined &&
    !byGiven
  ) {
    return '';
  }
  return ` | answered by ${answererPhrase(by, 'as stated', account)}`;
}

/**
 * #729 PR-6a (B5): the sentence for an answer another person's answer beat — with a different choice
 * (the refusal) or the same one (an `ok` reply that recorded nothing) — from the reply's `outcome`,
 * never a read of the run (T-19 (c)), through the one sentence-maker in the people's words.
 * `undefined` for every other reply.
 */
function beatenSentence(result: EngineReply): string | undefined {
  const outcome = result.outcome;
  if (outcome === undefined || outcome.by.kind !== 'answer' || result.answer_recorded === false) {
    return undefined;
  }
  return renderOutcome(outcome, PEOPLE_DOOR_WORDS);
}

/**
 * #625 A1b-2 (A1b-1's fix 2 on the MCP side): an answer another person's answer beat, on a run that
 * has ended, says how it ended — once, after the sentence that says whose answer stands: the one
 * ending composer's sentence, its stored values through `ctx.escaped`. The sentence alone otherwise.
 */
function beatenOnEndedRun(
  beaten: string,
  judged: Snapshot | undefined,
  workflow: WorkflowDefinition,
): string {
  const ctx = writerCtx();
  const ending =
    judged === undefined
      ? undefined
      : runEndingOf(judged.record, workflow, { quote: (escaped) => ctx.escaped(escaped) });
  return ending === undefined ? beaten : `${beaten} ${ending.sentence}`;
}

/**
 * #729 PR-6a (B2 (3), B5): an answer after an `on_expiry: abort` that ANOTHER call carried out —
 * the reply says what the question met (`outcome`: its expiry, no choice) and carries no `expiry`
 * receipt (this call carried nothing out).
 */
function abortedByOtherCall(result: EngineReply): boolean {
  const outcome = result.outcome;
  return (
    result.answer_recorded === false &&
    result.expiry === undefined &&
    outcome !== undefined &&
    outcome.by.kind === 'timeout' &&
    outcome.choice === undefined
  );
}

/** What `respondToGate` hands the command to print (issue #625). */
export interface RespondOutcome {
  choice: string;
  newState: string;
  /**
   * `false` when the gate's expiry had already settled it, so this answer was NOT recorded even
   * though the call succeeded (its choice matched the one the expiry enacted). The command then
   * prints `Not recorded:` as its last line, never `Responded:`.
   */
  recorded: boolean;
  /**
   * What the answer's write settled, one line each, printed BEFORE the last line: the guard that
   * ended the run (its sentence, `Reason:`, each finalizer's outcome), or one passed line per
   * guard; for a late answer the expiry sentence comes first. Empty when the write settled no
   * guard and the answer was recorded.
   */
  lines: string[];
  /** The last line to print: `Responded: …` or `Not recorded: …`. */
  lastLine: string;
}

/**
 * Submits a human choice response for a gate-waiting run.
 * @param runId         The run awaiting a gate response.
 * @param options       `gate` is the gate_id; `choice` is the selected option.
 * @param runStore      Store holding run records.
 * @param workflowStore Registrar for workflow definitions.
 * @param registry      Project registry (the command passes the one it resolved).
 * @param driver        The program making this call (issue #625) — named on the cleanup steps the
 *                      answer drains, never as the answerer.
 * @returns The choice submitted, the new run state after the gate advances, and the lines the
 *          command prints (issue #625). A refused answer THROWS; its message is every line the
 *          command prints on stderr, one per line.
 */
export async function respondToGate(
  runId: string,
  options: {
    gate: string;
    choice: string;
    project?: string;
    extensionsModule?: string;
    /** Who made the choice, as the caller states it (issue #625) — recorded as `responded_by`. */
    by?: string;
  },
  runStore: RunStore,
  workflowStore: WorkflowRegistrar,
  registry?: ExtensionRegistry,
  driver?: Attributed,
  // decision C209: what the command's load of the project read — the later advance's words.
  load?: ProjectLoad,
): Promise<RespondOutcome> {
  const { record: run } = await runStore.get(runId);
  // issue #456: code-keyed one-time-register remedy, shared with every other run-context site.
  const workflow = await getWorkflowForRun(workflowStore, run, {
    retryVerb: 'respond again',
    verb: 'respond',
  });

  // Resolve the project registry (unless a caller/test injected one) so that resolving a gate
  // which COMPLETES the run fires its finalizers with project handlers — consistent with
  // `realm run`. Same options/cwd handling as run.ts; reuses loadProjectExtensions so the
  // orphan-manifest topology guard is honoured (no hand-rolled registry).
  // Production always passes `registry` now (issue #466's action hoist) — this fallback is the
  // test/direct-caller seam, kept for callers that resolve their own (none in production today).
  const override = options.extensionsModule !== undefined;
  const loaded =
    registry === undefined
      ? await loadProjectExtensions(workflow, {
          ...(override ? { overrideModule: options.extensionsModule } : {}),
          projectDir: options.project ?? process.cwd(),
          forRun: { run },
        })
      : undefined;
  const effectiveRegistry = registry ?? loaded!.registry;

  // decisions C107, C209: whether the project the later advance loads holds any code — a declared
  // module or a realm.yaml; with --extensions-module this answer did not load the project's
  // modules, so it is read from the workflow and the realm.yaml (`projectLoadOf`).
  const project =
    load ?? projectLoadOf(workflow, loaded ?? { registry: effectiveRegistry }, override, run);

  const result = await submitHumanResponse(runStore, workflow, {
    runId,
    gateId: options.gate,
    choice: options.choice,
    registry: effectiveRegistry,
    // issue #625: a PERSON's name is never derived (an OS account and REALM_OPERATOR name a
    // PROGRAM): the answer names its answerer only when `--by` is given. No `claimToken` — the
    // CLI never passes one, by design.
    ...(options.by !== undefined ? { respondedBy: options.by } : {}),
    ...(driver !== undefined ? { driver } : {}),
    // decision C151: an expiry this late answer carries out names this command.
    caller: 'respond',
    // #627 W (§5.8): the CLI door's route, and its principal's absence — a terminal is not a server
    // door, so no transport authenticated anyone.
    route: 'cli',
    principal: { absent: 'not_a_server_door' },
  });

  // #828 unit 3c: the lines this reply carries about code that replaced a built-in, on every ending
  // of a call that ran such code — after what the refusal or the answer's lines say.
  const replaced = replacedBuiltInLinesIn(result.warnings, result.replaced_built_ins).map(
    (line) => `⚠ ${line}`,
  );

  if (result.status !== 'ok') {
    // issue #625: a refusal says everything the refused answer's own call did. A late answer on a
    // gate whose expiry settled a choice enacts that expiry itself, and the expiry's write may
    // have settled guards — passed, or ended the run. A person who wanted the other choice must
    // learn what the run is doing now: refusal → guard lines → `Not recorded:`. Every other
    // refusal prints exactly what it printed before (plus the ending, should the reply carry one),
    // and an answer naming a gate that is not the open one its way on (#729 PR-0 correction, C5).
    // #729 PR-6a (B5): an answer another person's answer beat says whose answer stands.
    // #715 (b) (D6-17, Amendment 4): the lines about the record after the answer are judged on the
    // snapshot the engine judged its reply on — never a second load; a reply with none gets none.
    const judged = judgedSnapshotOf(result);
    const beatenRefusal = beatenSentence(result);
    const refusal =
      beatenRefusal !== undefined
        ? beatenOnEndedRun(beatenRefusal, judged, workflow)
        : (result.errors[0] ?? 'Gate response failed');
    let lines = [refusal, ...gateMismatchLines(result), ...describeEndedBy(result)];
    if (abortedByOtherCall(result)) {
      // #729 PR-6a (B5): the question's time limit ended the run before this answer — said through
      // the one sentence-maker, then the way out of the ended run (today's wording, C170).
      const wayOut = judged !== undefined ? endedRunWayOutOf(judged, workflow) : undefined;
      lines = [
        renderOutcome(result.outcome!, PEOPLE_DOOR_WORDS),
        ...(wayOut !== undefined ? [`${wayOut.charAt(0).toUpperCase()}${wayOut.slice(1)}`] : []),
      ];
    } else if (result.answer_recorded === false && judged !== undefined) {
      const { record: lateRun, at: lateAt } = judged;
      const late = lateAnswerOutcome(result, lateRun);
      // decision C146: the composer starts with which call carried out the question's expiry
      // (this one, or another), then the refusal and what the expiry's guards did.
      lines = [
        ...withCleanupLine(
          describeAnswerEnding(result, lateRun, {
            gateId: options.gate,
            via: 'respond',
            workflow,
            // F9: the record this command read before its answer.
            before: run,
            now: lateAt,
          }),
          lateRun,
          lateAt,
        ),
        ...(late !== undefined
          ? [
              notRecordedLine(runId, late),
              // Gap 3, unit 1b-ii (correction 1): what this call's expiry kept nothing of.
              ...rememberedNothingLines(workflow, run)(lateRun),
              // decision C135: after `Not recorded:`, what the run owes — the on-time answer's lines.
              ...nextLines(
                runId,
                workflow,
                judged,
                effectiveRegistry,
                project,
                runStore.persistsClaims === true,
              ),
            ]
          : []),
      ];
    }
    lines = [...lines, ...replaced];
    throw new WorkflowError(lines.join('\n'), {
      code: 'STATE_BLOCKED',
      category: 'STATE',
      agentAction: 'report_to_user',
      retryable: false,
    });
  }

  // #715 (b) (D6-17, Amendment 4): judged on the snapshot the engine judged its reply on — never a
  // second load. An `ok` reply always carries one (it loaded the run); were it ever absent, nothing
  // is said about the record after the answer: the `Responded:` line without its record clauses.
  const judged = judgedSnapshotOf(result);
  if (judged === undefined) {
    return {
      choice: options.choice,
      newState: result.run_phase ?? '',
      recorded: result.answer_recorded !== false,
      lines: replaced,
      lastLine: `Responded: ${runId} | choice '${options.choice}'`,
    };
  }
  const { record: updatedRun, at: updatedAt } = judged;
  const look = lookAtProgramOf(effectiveRegistry);
  const programs = look ? await programLinesNow(workflow, updatedRun, look, updatedAt) : [];
  const lines = [
    ...withCleanupLine(
      describeAnswerEnding(result, updatedRun, {
        gateId: options.gate,
        via: 'respond',
        workflow,
        // F9: the record this command read before its answer.
        before: run,
        now: updatedAt,
      }),
      updatedRun,
      updatedAt,
    ),
    ...replaced,
    ...programs.map((line) => `⚠ ${line}`),
  ];
  // issue #625: an `ok` reply is not always a recorded answer — when the gate's expiry had
  // already settled it with the same choice, the call succeeds and the answer was NOT recorded.
  // The typed fact decides the last line; the reply's prose is never matched.
  const late = lateAnswerOutcome(result, updatedRun);
  if (late !== undefined) {
    return {
      choice: options.choice,
      newState: late.phase,
      recorded: false,
      // decision C146: the composer's lines start with which call carried out the expiry.
      lines,
      // decision C135: after `Not recorded:`, what the run owes — the on-time answer's lines.
      lastLine: [
        notRecordedLine(runId, late),
        // Gap 3, unit 1b-ii (correction 1): what this call's expiry kept nothing of.
        ...rememberedNothingLines(workflow, run)(updatedRun),
        ...nextLines(
          runId,
          workflow,
          judged,
          effectiveRegistry,
          project,
          runStore.persistsClaims === true,
        ),
      ].join('\n'),
    };
  }
  // #729 PR-6a (B5): the same choice another person's answer recorded first — recorded nothing: the
  // sentence that says whose answer stands takes the place of `Responded:`, and what the run owes
  // follows as on a recorded answer. Exit 0: the outcome asked for holds (a retry is told the same).
  const beaten = beatenSentence(result);
  if (beaten !== undefined) {
    return {
      choice: options.choice,
      newState: deriveRunPhase(updatedRun),
      recorded: false,
      lines,
      lastLine: [
        beatenOnEndedRun(beaten, judged, workflow),
        ...nextLines(
          runId,
          workflow,
          judged,
          effectiveRegistry,
          project,
          runStore.persistsClaims === true,
        ),
      ].join('\n'),
    };
  }
  // issue #625 PR-2a (decision C11): the answerer the record holds — read after the call, for the
  // question's step (the reply's `command`, on the recording path and on a repeat alike), never this
  // command's `--by` (#706 walk W8-R1) —, the DERIVED phase, and — when the answer left engine work
  // owed — the one command that runs it, with where its project code comes from and that its
  // environment is its shell's (decision C98); when it left an agent step ready, the same ready line
  // `realm run advance` prints (decision C96).
  const phase = deriveRunPhase(updatedRun);
  const answeredBy = answererClause(
    recordedAnswer(updatedRun, result.command),
    options.by !== undefined,
    recordedArrival(updatedRun, result.command).via,
  );
  return {
    choice: options.choice,
    newState: phase,
    recorded: true,
    lines,
    lastLine: [
      `Responded: ${runId} | choice '${options.choice}'${answeredBy} | new state '${writerCtx().word(phase, RUN_PHASE_WORDS)}'`,
      // Gap 3, unit 1b-ii: each entry since the read before the answer that remembered nothing.
      ...rememberedNothingLines(workflow, run)(updatedRun),
      ...nextLines(
        runId,
        workflow,
        judged,
        effectiveRegistry,
        project,
        runStore.persistsClaims === true,
      ),
    ].join('\n'),
  };
}

export const respondCommand = new Command('respond')
  .description('Submit a human gate response to advance a gate-waiting run')
  .argument('<run-id>', 'ID of the run waiting at a gate')
  .requiredOption('--gate <gate-id>', 'Gate ID from the confirm_required response')
  .requiredOption('--choice <choice>', 'The choice to submit (e.g. approve, reject)')
  .option('--project <dir>', PROJECT_OPTION_HELP)
  .option(
    '--extensions-module <path>',
    "CODE override: module that REPLACES the workflow's declared 'extensions' modules (repair tool)",
  )
  .option(
    '--by <name>',
    'Who made the choice, as you state it — recorded with the answer, not verified, and shown with ' +
      'it: to anyone whose later answer is not recorded, and in Slack when the question closes. At ' +
      'most 200 characters, no control characters. Optional: the answer names its answerer only ' +
      'when this is given.',
  )
  .action(
    async (
      runId: string,
      opts: {
        gate: string;
        choice: string;
        project?: string;
        extensionsModule?: string;
        by?: string;
      },
    ) => {
      // issue #625 (holder slice): both names are checked at the START, before the run is read, and
      // a name that cannot be used prints ONE line and exits 1 with nothing recorded.
      // The checked name (spaces at either end removed) is what is passed on and stored.
      let by: string | undefined;
      if (opts.by !== undefined) {
        try {
          by = boundStatedName(opts.by, '--by');
        } catch (err) {
          console.error(identityRefusalLine('--by', err, 'nothing was recorded'));
          exitProcess(1);
          return;
        }
      }
      // U1b Unit 2 (D1): in log mode the work runs in a second process, which this one relays and
      // masks — decided after the `--by` refusal (it needs no identity and prints once either way)
      // and before the identity and the store; this process then never returns from it.
      await relayIfLogged();
      setSettingsDoor('asks');
      // `REALM_OPERATOR` here names the PROGRAM on the cleanup steps this answer drains — never
      // the person who answered; the answer itself never carries it. It is checked before the run
      // is read, so it refuses on a workflow with no cleanup steps too — the refusal says both, so
      // its sentence is true for every workflow.
      const driver = resolveProgramIdentity(
        'respond',
        "it is written as the program's name on any cleanup steps the answer lets run, and respond checks it before reading the run, so nothing was recorded",
      );
      // #616 PR-2a (iii): the one door, opened once.
      const home = await openCliHome();
      const runStore = home.runStore;
      const workflowStore = home.workflowStore;
      try {
        // issue #466 — the run/workflow fetches stay OUTSIDE the sentence-try: a bad run-id is
        // respond's most common operator error, and it must never wear the extensions sentence
        // (the naked catch below is its home, #477). Only the extension resolution itself is
        // wrapped, in place, mirroring run.ts's exact arm.
        const { record: run } = await runStore.get(runId);
        // issue #456: code-keyed one-time-register remedy, shared with every other run-context
        // site.
        const workflow = await getWorkflowForRun(workflowStore, run, {
          retryVerb: 'respond again',
          verb: 'respond',
        });
        let loaded: LoadedProjectExtensions;
        try {
          loaded = await loadProjectExtensions(workflow, {
            ...(opts.extensionsModule !== undefined
              ? { overrideModule: opts.extensionsModule }
              : {}),
            projectDir: opts.project ?? process.cwd(),
            forRun: { run },
          });
        } catch (err) {
          console.error(notLoadedLine(err));
          exitProcess(1);
          return;
        }
        // decisions C108, C121, C209: a `--project` the workflow's own project overrides is said,
        // first — with what is loaded from that project (its code, or with --extensions-module its
        // realm.yaml), from what this load read.
        const { registry } = loaded;
        const load = projectLoadOf(workflow, loaded, opts.extensionsModule !== undefined, run);
        const notUsed = projectNotUsedLine(workflow, opts, load);
        if (notUsed !== undefined) console.log(notUsed);
        const { by: _rawBy, ...rest } = opts;
        const outcome = await respondToGate(
          runId,
          { ...rest, ...(by !== undefined ? { by } : {}) },
          runStore,
          workflowStore,
          registry,
          driver,
          load,
        );
        // issue #625: what the answer's write settled is said FIRST — the guard that ended the
        // run (with its reason and each finalizer's outcome), or each guard that passed — then
        // the one line that says whether the answer was recorded. Exit 0: the call succeeded.
        for (const line of outcome.lines) console.log(line);
        console.log(outcome.lastLine);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        exitProcess(1);
      }
    },
  );
