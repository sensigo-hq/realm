// ways-renderer.ts — issue #729 PR-0 (PR0-CONTRACT §5; D2 §5, D3 A-10, A-14, A-27, D4 T-7, T-17,
// T-20): the CLI door's ONE renderer of the ways. Core composes what can be done next as data
// (`ways`, `unavailable`); this module turns each into the command an operator types and the lines
// a CLI command prints about a run that cannot go on. No CLI command composes those words itself.
//
// The renderer law (§5, A-27): an entry takes ONE way (or the entries of one composition), its basis
// stamp and the host's static settings — never a record, view, definition, registry, clock or
// snapshot. The import census and a source-text ban on the clock witness it. Values through
// `shellWord`; a `Slot` printed as its one value or `<one of: …>` with each member quoted (T-7); no
// full stop after a printed command (C212).
import {
  HELD_WORDS,
  NAMES_SHOWN,
  PROGRESS_VERBS,
  cannotGoOnFrom,
  cannotGoOnUntilCorrected,
  cannotRunParts,
  capText,
  heldIsAhead,
  heldIsPast,
  heldStateOf,
  heldWordsStateOf,
  libraryCannotRunWords,
  addMissingCodeWords,
  missingCodeKind,
  listWords,
  oneOf,
  preconditionHint,
  preconditionRefusal,
  reclaimConditionWords,
  sentenceEnd,
  shellWord,
  withFullStop,
  type Basis,
  type ComposedWays,
  type ForWay,
  type RunPhase,
  type Unavailable,
  type WayOf,
  type WayOn,
  type WayRenderer,
} from '@sensigo/realm';
import { DRIVE_PLACEHOLDERS } from '../lib/steps-to-come.js';
import { PLAIN, RUN_PHASE_WORDS, writerCtx, type RenderCtx } from '../output/writer.js';

/**
 * The CLI door's static settings. `driveFlags`: the flags a drive was started with, as shell words —
 * built by the ONE function `buildReattachFlags` (`agent.ts`) and read by every printer of a drive
 * command; empty when the printer has none (`DRIVE_PLACEHOLDERS` are printed then).
 */
export interface CliHost {
  driveFlags: string;
  /**
   * #729 PR-3 (L-2): how the command is marked. A print site passes the writer's context, so the
   * command is a verified span the writer prints whole (I9); a non-print consumer (the MCP person
   * block, a stored string) passes none — plain text with no mark (I13).
   */
  ctx?: RenderCtx;
}

/** A host with no drive flags and no marks. */
export const NO_DRIVE_FLAGS: CliHost = { driveFlags: '' };

/** A print site's host: the drive flags given, and the writer's context. */
export function writerHost(driveFlags = ''): CliHost {
  // eslint-disable-next-line no-restricted-syntax -- the print sites' own helper: `writerHost()` is called only inside print calls, where the rule holds (#729 PR-3, L-2).
  return { driveFlags, ctx: writerCtx() };
}

/** The host a composer passes the command renderers, from its own context. */
function hostOf(ctx: RenderCtx): CliHost {
  return ctx === PLAIN ? NO_DRIVE_FLAGS : { driveFlags: '', ctx };
}

/**
 * The CLI door's command for each verb (PR0-CONTRACT §5, Amendment 4) — what an operator types to
 * take the way, from the way alone; `null` where no realm command takes it:
 * - `respond`: `realm run respond <run> --gate <gate> --choice <Slot>` (C206, T-7);
 * - `run_step`: an agent step is driven by `realm agent --run-id <run>` with the drive's flags; an
 *   engine step's input supplied by an operator (T-17's lever) has no command (PR0-CONTRACT
 *   Amendment 14: a fact line, `operatorInputLine`);
 * - `advance`, `inspect`, `abandon`: `realm run <verb> <run>`;
 * - `register`: `realm workflow register <file>` — the file's path when the registry knows it;
 * - `present` (#627 W): `null` — showing a question again as a form in a chat app is the MCP door's
 *   alone (its party is the agent, whom this door does not serve: `door_cannot_enact` here); a person
 *   at a terminal reads the question with `realm run inspect`.
 */
export const CLI_COMMANDS: WayRenderer<string, CliHost> = {
  // #729 PR-3 (L-2): the choice travels inside its command (R3-2), marked with it.
  respond: (way, _basis, host) =>
    (host.ctx ?? PLAIN).cmd(
      `realm run respond ${way.run_id} --gate ${way.gate_id} --choice ${oneOf(way.choice.one_of)}`,
    ),
  run_step: (way, _basis, host) => {
    // T-17 / Amendment 14: no realm command supplies an engine step's input.
    if (way.brief.execution !== 'agent') return null;
    // C89: the drive's own flags (`buildReattachFlags` builds them with the model), else the model's
    // placeholders — on the printing line, as the drive-command witness reads it.
    return (host.ctx ?? PLAIN).cmd(
      `realm agent --run-id ${way.run_id} ${host.driveFlags !== '' ? host.driveFlags : DRIVE_PLACEHOLDERS}`,
    );
  },
  advance: (way, _basis, host) => (host.ctx ?? PLAIN).cmd(`realm run advance ${way.run_id}`),
  inspect: (way, _basis, host) => (host.ctx ?? PLAIN).cmd(`realm run inspect ${way.run_id}`),
  abandon: (way, _basis, host) => (host.ctx ?? PLAIN).cmd(`realm run abandon ${way.run_id}`),
  // Correction 2 (3.2): `path` is the registered COPY that cannot be used — `register` takes a source,
  // so the command for it reads why the copy cannot be used and its way out. #616 PR-2c c10a-4c: a
  // copy in a database has no path, so `copy` says the same of it.
  register: (way, _basis, host) =>
    (host.ctx ?? PLAIN).cmd(
      way.path !== undefined || way.copy === 'unusable'
        ? `realm workflow validate --registered ${shellWord(way.workflow_id)}`
        : 'realm workflow register <file>',
    ),
  // #627 W: no realm command shows a question as a chat app's form (see above).
  present: () => null,
  // #922: the claim's stamp when it carries one (the fence), the step flag from the one helper.
  reclaim: (way, _basis, host) =>
    (host.ctx ?? PLAIN).cmd(
      `realm run reclaim ${way.run_id} ${reclaimStepFlag(way.step)}${way.claimed_at !== undefined ? ` --claimed-at ${shellWord(way.claimed_at)}` : ''} --force`,
    ),
  move: (way, _basis, host) => (host.ctx ?? PLAIN).cmd(`realm run move ${way.run_id} --force`),
};

/** #922: the ONE step flag of a reclaim command — `--step=<name>` for a name that starts with `-`
 *  (else the flag would read it as another flag), `--step <name>` otherwise. */
export function reclaimStepFlag(step: string): string {
  return step.startsWith('-') ? `--step=${shellWord(step)}` : `--step ${shellWord(step)}`;
}

/** One way's command on this door, or `null` when no command takes it. */
export function cliCommandOf(
  way: WayOn,
  basis?: Basis,
  host: CliHost = NO_DRIVE_FLAGS,
): string | null {
  const render = CLI_COMMANDS[way.verb] as (
    w: WayOn,
    b: Basis | undefined,
    h: CliHost,
  ) => string | null;
  return render(way, basis, host);
}

/** The command of the first way of `verb` in a composition (narrowed or not), or `undefined`. */
function commandOfVerb(
  ways: readonly (WayOn | ForWay)[],
  verb: WayOn['verb'],
  host: CliHost = NO_DRIVE_FLAGS,
): string | undefined {
  // #729 PR-3: a composer's host carries its context.
  const way = ways.find((w) => w.verb === verb);
  return way === undefined ? undefined : (cliCommandOf(way, undefined, host) ?? undefined);
}

// ─── A step that cannot run (C36, C41, C53, C82; T-17; T-20) ────────────────────────────────────

/** The entries of a composition for steps that cannot run: refused before their claim, or a capability. */
export function cannotRunEntries(composed: Pick<ComposedWays, 'unavailable'>): Unavailable[] {
  return composed.unavailable.filter(
    (u) =>
      u.verb === 'run_step' &&
      (u.code === 'refused_before_claim' || u.code === 'capability_missing'),
  );
}

/**
 * The parts of a step-that-cannot-run entry, as every line names them: core's one bounded renderer
 * (#872 (a); every step and requirement name through `capText`), re-exported for `inspect`.
 */
export { cannotRunParts };

/**
 * `'<s>' cannot run (<check>): <refusal>` — one step that cannot run, as every line names it (C36):
 * core's one clause (`libraryCannotRunWords` — the capability's present tense with its way out
 * (C53), or its past tense judged from the run's own marker (C41)); #872 (a) correction 1 (C3): this
 * door composes only a precondition's line, whose value it renders per context.
 */
export function cannotRunClause(entry: Unavailable, ctx: RenderCtx = PLAIN): string {
  // #729 PR-3 (R3-3, D3/08 S1): a precondition's line is core's one sentence, composed from its
  // facts with the value as this context renders it (a shape on broadcast) — never the stored
  // `refusal`, which carries the value as text.
  if (
    entry.code === 'refused_before_claim' &&
    entry.facts.check === 'precondition' &&
    entry.facts.precondition !== undefined
  ) {
    const step = cannotRunParts(entry)!.step;
    const { expression, value } = entry.facts.precondition;
    // F27: the fact holds the value escaped and bounded; a shape describes the value it escapes.
    return `'${step}' cannot run (precondition): ${preconditionRefusal(preconditionHint(step), expression, ctx.escaped(value))}`;
  }
  return libraryCannotRunWords(entry) ?? `'${entry.step ?? ''}' cannot run`;
}

/**
 * The way out of a capability judged from the run's marker (C53): run the step from a program that
 * has the extension — ` — from a program that has it: realm run advance <id>`. None for a run that keeps
 * its code: every program runs it with that code.
 */
export function capabilityMarkerWayOut(
  entry: Unavailable,
  runId: string,
  ctx: RenderCtx = PLAIN,
): string {
  if (entry.code === 'capability_missing' && entry.facts.keeps_code === true) return '';
  return ` — from a program that has it: ${CLI_COMMANDS.advance({ verb: 'advance', conditions: [], run_id: runId, owed: [] }, undefined, hostOf(ctx))}`;
}

/**
 * The fact line of T-17's lever (PR0-CONTRACT Amendment 14, Q12): an engine step whose input an
 * operator may supply, checked against its `input_schema` — a fact, with no command (no realm
 * command supplies it). `undefined` for an entry with no lever.
 */
export function operatorInputLine(entry: Unavailable): string | undefined {
  const lever = entry.remedy.find(
    (w): w is WayOf<'run_step'> => w.verb === 'run_step' && w.brief.execution !== 'agent',
  );
  return lever === undefined
    ? undefined
    : `'${lever.step}' takes its input from an operator, checked against its input_schema; no realm command supplies it`;
}

/**
 * One refused step's own way (F15, T-13, T-20 (v)): a trust or precondition refusal is corrected in
 * the workflow; an input refusal in its schema (or its map, #688) — and, when a run with other params
 * could change the input, a new run with params that fit, naming the param the map reads.
 */
function refusedStepWay(entry: Unavailable & { code: 'refused_before_claim' }): string {
  if (entry.facts.check !== 'input_schema') return 'correct the workflow and register it again';
  const start =
    entry.no_remedy?.cause === 'operator_command_untyped' && entry.no_remedy.command === 'start';
  const param = entry.facts.param !== undefined ? ` (its param '${entry.facts.param}')` : '';
  const lever = entry.remedy.some((w) => w.verb === 'run_step');
  if (!lever) {
    return `${start ? `start a run with params that fit${param}, or ` : ''}correct its input_map or its input_schema and register the workflow again`;
  }
  return start
    ? `start a run with params that fit${param}, or correct its input_schema and register the workflow again`
    : 'the engine gives it no input, so correct its input_schema and register the workflow again';
}

/** The refused-before-claim entries of a composition (never a capability), in its order. */
function refusedBeforeClaim(
  composed: Pick<ComposedWays, 'unavailable'>,
): (Unavailable & { code: 'refused_before_claim' })[] {
  return cannotRunEntries(composed).filter(
    (u): u is Unavailable & { code: 'refused_before_claim' } => u.code === 'refused_before_claim',
  );
}

/** When nothing can run from here (C64, C82): core's one predicate over the ways. */
export function cannotGoOnHere(composed: Pick<ComposedWays, 'ways' | 'unavailable'>): boolean {
  return cannotGoOnFrom(composed);
}

/** When the run cannot go on until its workflow is corrected (C44, C51): core's one predicate. */
export function cannotGoOnWithRefusal(
  composed: Pick<ComposedWays, 'ways' | 'unavailable'>,
): boolean {
  return cannotGoOnUntilCorrected(composed);
}

/**
 * What takes a run on after its workflow was corrected and registered again: its next step, and first
 * the move for a run that stays on its version (core's `move` way on the refused step).
 */
function thenGoOn(entry: Unavailable | undefined, runId: string, ctx: RenderCtx): string {
  const move = commandOfVerb(entry?.remedy ?? [], 'move', hostOf(ctx));
  return `${move !== undefined ? `${move} and ` : ''}${ctx.cmd(`realm run advance ${runId}`)}`;
}

/**
 * The one way out for a run that stops on a step refused before its claim (C44; F15; T-20 (i)): the
 * run stays open — its phase said — then the fix and the alternative (abandon). Every refusal for
 * trust or precondition: the one fix; otherwise each step's own way, then, after a fix, advance — or
 * end it.
 */
export function cannotRunWayOut(
  composed: Pick<ComposedWays, 'ways' | 'unavailable'>,
  runId: string,
  phase: RunPhase,
  ctx: RenderCtx = PLAIN,
): string {
  const head = `Run ${runId} stays open (phase '${ctx.word(phase, RUN_PHASE_WORDS)}'): `;
  const abandon = ctx.cmd(`realm run abandon ${runId}`);
  const refused = refusedBeforeClaim(composed);
  const advance = thenGoOn(refused[0], runId, ctx);
  if (refused.every((e) => e.facts.check !== 'input_schema')) {
    return `${head}correct the workflow, register it again, then ${advance} — or end it: ${abandon}`;
  }
  const ways = refused.map((e) => `for '${e.facts.step}', ${refusedStepWay(e)}`);
  return `${head}${ways.join('; ')}; then, after a fix, ${advance} — or end it: ${abandon}`;
}

/**
 * The ways on when a run stops on a step whose code is not here: for a run that keeps its code, adding
 * it and the move; then the correction of a workflow that names the code wrongly. None in every other
 * state.
 */
export function wrongNameLines(
  composed: Pick<ComposedWays, 'ways' | 'unavailable'>,
  runId: string,
  ctx: RenderCtx = PLAIN,
): string[] {
  if (!cannotGoOnHere(composed) || cannotGoOnWithRefusal(composed)) return [];
  const blocked = cannotRunEntries(composed);
  const add = addMissingCodeWords(blocked);
  const move = ctx.cmd(`realm run move ${runId} --force`);
  return [
    ...(add !== undefined
      ? [`${add}, then ${move} and ${ctx.cmd(`realm run advance ${runId}`)}`]
      : []),
    `If the workflow names the wrong ${missingCodeKind(blocked)}: correct it, register it again, then ${thenGoOn(blocked[0], runId, ctx)}`,
  ];
}

/**
 * What an operator surface prints when the run cannot go on from here (C62, C64, C82): one line per
 * step that cannot run — `'<s>' cannot run (<check>): <refusal>.`, a marker's capability refusal
 * with its own way out, an operator's lever as its fact line (Amendment 14) — then the run's way
 * out: {@link cannotRunWayOut} when a step is refused before its claim, otherwise {@link wrongNameLines}
 * and the alternative to running the step elsewhere (abandon). Empty in every other state. `realm run respond`, `realm run
 * drain`, `realm run resume`, `realm workflow run` and `realm listen`'s sweeper print these lines;
 * none composes its own.
 */
export function cannotGoOnLines(
  composed: Pick<ComposedWays, 'ways' | 'unavailable'>,
  runId: string,
  phase: RunPhase,
  ctx: RenderCtx = PLAIN,
): string[] {
  if (!cannotGoOnHere(composed)) return [];
  const lines: string[] = [];
  for (const entry of cannotRunEntries(composed)) {
    const marker =
      entry.code === 'capability_missing' && entry.facts.basis === 'marker'
        ? capabilityMarkerWayOut(entry, runId, ctx)
        : '';
    // C212: a line that ends with a command ends without a full stop.
    lines.push(sentenceEnd(cannotRunClause(entry, ctx) + marker));
    const lever = operatorInputLine(entry);
    if (lever !== undefined) lines.push(withFullStop(lever));
  }
  lines.push(
    ...wrongNameLines(composed, runId, ctx),
    cannotGoOnWithRefusal(composed)
      ? cannotRunWayOut(composed, runId, phase, ctx)
      : `To end the run instead: ${commandOfVerb(composed.ways, 'abandon', hostOf(ctx)) ?? ctx.cmd(`realm run abandon ${runId}`)}`,
  );
  return lines;
}

// ─── What the engine owes, and the stop reasons (C202, C207, C211) ─────────────────────────────

/** decision C207: where one advance call stops, said after several owed items. */
const OWED_UNTIL = ' until a step opens a question, fails or ends the run';

/** The owed items of an `advance` way: a due expiry first (C95), then each owed step quoted. */
export function owedItems(way: WayOf<'advance'>): string[] {
  return way.owed.map((o) =>
    'expiry' in o
      ? `the expired question on '${o.expiry.step}' (its declared ${o.expiry.on_expiry})`
      : `'${o.step}'`,
  );
}

/**
 * Issue #923: the code the owed work needs, as the words an observer's owed line says before its
 * command — `from a program that has handler 'stamp', adapter 'crm'` — or `''` when the way carries
 * no `enactor_has` condition. Decision C33 (design D1 rule 7): an `advance` offered by a door that
 * judged with no registry (`realm run inspect`, `realm run drain`, `realm run resume`) carries its
 * capability basis, never a runnable claim; such a door loads no project code, so it cannot know
 * whether the program that runs the command has that code, and says so as a condition. Core leaves
 * Realm's own built-ins out of the condition (PR0-CONTRACT Amendment 26). Each requirement once, in
 * the way's order, through core's one bounded list (`listWords`, ten shown) with each name through
 * `capText`. From the way alone (the renderer law): every observer door calls this one producer, and
 * joins it to its own frame (` — <words>: ` on inspect, `, <words>` before the `:` on drain and
 * resume).
 */
export function advanceNeedsWords(way: WayOf<'advance'>): string {
  const needs: string[] = [];
  for (const c of way.conditions) {
    if (c.code !== 'enactor_has') continue;
    const words = `${c.kind} '${capText(c.name)}'`;
    if (!needs.includes(words)) needs.push(words);
  }
  return needs.length === 0 ? '' : `from a program that has ${listWords(needs, NAMES_SHOWN)}`;
}

/**
 * Decisions C207, C211, C212: what `realm run advance <id>` does with the owed work, as the words
 * that follow the command on a line that names it — ` runs them until a step opens a question,
 * fails or ends the run` for several, ` carries it out, then runs what that leaves owed until …` for
 * an expired question's declared default, empty for one item or a declared abort.
 */
export function owedCallWords(way: WayOf<'advance'>): string {
  const expiry = way.owed.find((o): o is Extract<typeof o, { expiry: unknown }> => 'expiry' in o);
  if (expiry !== undefined) {
    return expiry.expiry.on_expiry === 'settle_default'
      ? ` carries it out, then runs what that leaves owed${OWED_UNTIL}`
      : '';
  }
  return way.owed.length > 1 ? ` runs them${OWED_UNTIL}` : '';
}

/**
 * Decisions C207, C211: the clause a line that names the owed work and the call that runs it ends
 * with — `; it runs them until …` for several items, `; then it runs what that leaves owed until …`
 * after an expired question's declared default, empty for one item or a declared abort. From the
 * `advance` way alone (#729 PR-0, Part B: core's `owedRunsClause` died with its PR-0 callers).
 */
export function owedRunsWords(way: WayOf<'advance'>): string {
  const expiry = way.owed.find((o): o is Extract<typeof o, { expiry: unknown }> => 'expiry' in o);
  if (expiry !== undefined) {
    return expiry.expiry.on_expiry === 'settle_default'
      ? `; then it runs what that leaves owed${OWED_UNTIL}`
      : '';
  }
  return way.owed.length > 1 ? `; it runs them${OWED_UNTIL}` : '';
}

/**
 * Decision C211: the steps an open question holds, as a line names them — `'z' waits for its answer`,
 * `'z', 'x' wait for its answer` — from the `respond` way's `holds`; `undefined` when it holds none
 * (#729 PR-0, Part B: core's `waitingWords` died with its PR-0 caller).
 */
export function heldByAnswerWords(holds: readonly string[]): string | undefined {
  if (holds.length === 0) return undefined;
  return `${holds.map((s) => `'${s}'`).join(', ')} ${holds.length === 1 ? 'waits' : 'wait'} for its answer`;
}

/**
 * The one ready line for agent steps (decisions C55, C59, C89, C96): `an agent step is ready: '<s>'
 * — drive it with realm agent --run-id <id> --provider <provider> --model <model>`, plural for two or
 * more; `undefined` when none is ready. Since #676 `realm agent` refuses to start without a model, so
 * the line carries the placeholders the other printers use: `drive`, the door's `drivePlaceholders`.
 */
export function agentReadyLine(
  runId: string,
  agentSteps: readonly string[],
  ctx: RenderCtx = PLAIN,
  drive: string = DRIVE_PLACEHOLDERS,
): string | undefined {
  if (agentSteps.length === 0) return undefined;
  const ready =
    agentSteps.length === 1
      ? `an agent step is ready: '${agentSteps[0]}' — drive it`
      : `agent steps are ready: ${agentSteps.map((s) => `'${s}'`).join(', ')} — drive them`;
  return `${ready} with ${ctx.cmd(`realm agent --run-id ${runId} ${drive}`)}`;
}

/** #922 P2-2: one step held by another program, as core composed it — its state and its reclaim way. */
export type HeldEntry = Extract<Unavailable, { code: 'held_elsewhere' }>;

/** #922 P2-2: the held steps of a composition, in its order (never `advance`'s copy of one). */
export function heldEntriesOf(composed: Pick<ComposedWays, 'unavailable'>): HeldEntry[] {
  return composed.unavailable.filter(
    (u): u is HeldEntry => u.verb === 'run_step' && u.code === 'held_elsewhere',
  );
}

/** A held entry's reclaim way; `undefined` on a store that keeps no claims (its entry offers none). */
function reclaimWayIn(entry: HeldEntry): WayOf<'reclaim'> | undefined {
  return entry.remedy.find((w): w is WayOf<'reclaim'> => w.verb === 'reclaim');
}

/**
 * #922 P2-2 (the owner's B): what frees a held step — each condition's words, said before the
 * command (core's one table, `reclaimConditionWords`), then `To free it, run: <command>` (`To free it
 * anyway, run:` while its deadline is ahead or its program held its lease, #729 CW-3a), the claim's
 * stamp in the command when it carries one.
 */
function freeingParts(entry: HeldEntry, way: WayOf<'reclaim'>, ctx: RenderCtx): string[] {
  const anyway = heldIsAhead(heldStateOf(entry).state) ? ' anyway' : '';
  return [
    // #729 CW-4a: a leased claim's condition says what its lease check found (the entry's own fact).
    ...way.conditions.flatMap((c) => reclaimConditionWords(c, entry.facts.lease) ?? []),
    `To free it${anyway}, run: ${CLI_COMMANDS.reclaim(way, undefined, hostOf(ctx))}`,
  ];
}

/**
 * #729 CW-5c: the end of a held step's lines where a `realm agent` drive takes the step back (the
 * steps in `takesBack`, which the door built with `stepsTakenBack`); the person's way stays before
 * it. Empty for every other step. `drive`: the command's placeholders (`drivePlaceholders`).
 */
function takeBackParts(
  entry: HeldEntry,
  way: WayOf<'reclaim'>,
  ctx: RenderCtx,
  takesBack: ReadonlySet<string> | undefined,
  drive: string,
): string[] {
  if (takesBack?.has(entry.facts.step) !== true) return [];
  return [
    `Or let ${ctx.cmd(`realm agent --run-id ${way.run_id} ${drive}`)} take it back and run it (this step's one automatic take-back until a person reclaims it).`,
  ];
}

/**
 * #729 CW-5b: what frees a held step, without its opening ({@link freeingParts}) — `realm agent`'s
 * line for a step it may not take back again ends with it. Empty on a store that keeps no claims.
 */
export function heldFreeingParts(entry: HeldEntry, ctx: RenderCtx = PLAIN): string[] {
  const way = reclaimWayIn(entry);
  return way === undefined ? [] : freeingParts(entry, way, ctx);
}

/**
 * #922 P2-2 (R13): the ONE CLI line for a held step, read by every CLI door that names one — its
 * state's opening (core's `HELD_WORDS.cli`), then what frees it ({@link freeingParts}), then, for a
 * step in `takesBack` (#729 CW-5c), the `realm agent` command that takes it back
 * ({@link takeBackParts}); on a store that keeps no claims, the opening alone. Facts and conditions
 * only (rule 10).
 */
export function heldLine(
  entry: HeldEntry,
  ctx: RenderCtx = PLAIN,
  takesBack?: ReadonlySet<string>,
  drive: string = DRIVE_PLACEHOLDERS,
): string {
  const way = reclaimWayIn(entry);
  const held = heldStateOf(entry);
  const at =
    held.state === 'ahead' || held.state === 'past'
      ? held.deadline
      : typeof entry.facts.claimed_at === 'string'
        ? entry.facts.claimed_at
        : undefined;
  const opening = HELD_WORDS.cli(heldWordsStateOf(entry, way !== undefined), entry.facts.step, at);
  return way === undefined
    ? opening
    : [
        opening,
        ...freeingParts(entry, way, ctx),
        ...takeBackParts(entry, way, ctx, takesBack, drive),
      ].join(' ');
}

/**
 * #922 P2-2: the lines under a held step on the screens that list each one (`realm run reclaim
 * <id>`, `realm run inspect`) — the state's lead line first (`HELD_WORDS.leadLine`: a step past its
 * deadline, or whose lease no program held, #729 CW-3a); then what frees it ({@link freeingParts}),
 * one line each. Empty on a store that keeps no claims.
 */
export function heldWayLines(
  entry: HeldEntry,
  ctx: RenderCtx = PLAIN,
  takesBack?: ReadonlySet<string>,
  drive: string = DRIVE_PLACEHOLDERS,
): string[] {
  const way = reclaimWayIn(entry);
  if (way === undefined) return [];
  const lead = HELD_WORDS.leadLine(heldStateOf(entry));
  return [
    ...(lead !== undefined ? [lead] : []),
    ...freeingParts(entry, way, ctx),
    // #729 CW-5c: the `realm agent` command, for a step a drive takes back.
    ...takeBackParts(entry, way, ctx, takesBack, drive),
  ];
}

/**
 * #922 P2-2 (m-I): what `realm run inspect` and `realm run drain` print in place of the held lines
 * on a run whose workflow definition cannot be read — the dry run, which lists each one's command.
 */
export function heldWithoutDefinitionLine(runId: string, ctx: RenderCtx = PLAIN): string {
  return `Its workflow definition cannot be read here; ${ctx.cmd(`realm run reclaim ${runId}`)} lists each held step's command.`;
}

/**
 * #922 P2-2 (ladder row 4): whether the only thing a run waits on is steps held past their deadline
 * (or, #729 CW-3a, whose lease no program held) — no progress way offered (no owed engine work, no ready agent step, no question to answer), and
 * every progress-verb entry listed is a held step past its deadline (`advance`'s copy of one
 * included). `realm run advance` exits 1 then.
 */
export function waitsOnlyOnPastHeld(composed: Pick<ComposedWays, 'ways' | 'unavailable'>): boolean {
  const progress = (verb: string): boolean => (PROGRESS_VERBS as readonly string[]).includes(verb);
  if (composed.ways.some((w) => progress(w.verb))) return false;
  const blockers = composed.unavailable.filter((u) => progress(u.verb));
  return (
    blockers.length > 0 &&
    blockers.every((u) => u.code === 'held_elsewhere' && heldIsPast(heldStateOf(u).state))
  );
}

/**
 * Every reason that holds for the run to stop where it is (D4.4's order; a failed step is the
 * caller's to add, first), from the run's ways (A-10, T-14): the run ended · a question is open —
 * with its answer command, or where to read it when its time is up · each step that cannot run ·
 * engine work still owed, with the call that runs it (C202) · agent steps ready · each step in flight
 * elsewhere (C43) · and, when none of these holds, `nothing is ready to run now`.
 */
export function stopReasons(
  composed: Pick<ComposedWays, 'ways' | 'unavailable'>,
  runId: string,
  phase: RunPhase,
  ctx: RenderCtx = PLAIN,
  takesBack?: ReadonlySet<string>,
  drive: string = DRIVE_PLACEHOLDERS,
): string[] {
  if (composed.unavailable.some((u) => u.code === 'run_ended')) {
    return [`the run has ended (${ctx.word(phase, RUN_PHASE_WORDS)})`];
  }
  const respond = composed.ways.find((w): w is WayOf<'respond'> => w.verb === 'respond');
  const listedQuestion = composed.unavailable.find((u) => u.verb === 'respond');
  if (respond !== undefined || listedQuestion !== undefined) {
    // decision C211 (walk c14 W2-2): the steps the question holds are named.
    const waiting = heldByAnswerWords(respond?.holds ?? []);
    const open = waiting === undefined ? 'a question is open' : `a question is open (${waiting})`;
    return [
      respond !== undefined
        ? // decision C206: the one answer command (`--choice <one of: a, b>`, or the one choice).
          `${open} — ${CLI_COMMANDS.respond(respond, undefined, hostOf(ctx))}`
        : `${open} — see ${commandOfVerb(composed.ways, 'inspect', hostOf(ctx)) ?? ctx.cmd(`realm run inspect ${runId}`)}`,
    ];
  }
  const reasons = cannotRunEntries(composed).map((e) => cannotRunClause(e, ctx));
  const advance = composed.ways.find((w): w is WayOf<'advance'> => w.verb === 'advance');
  if (advance !== undefined) {
    const items = owedItems(advance);
    const one = items.length === 1;
    reasons.push(
      `the engine still owes ${items.join(', ')} — to run ${one ? 'it' : 'them'}${one ? '' : OWED_UNTIL}: ${CLI_COMMANDS.advance(advance, undefined, hostOf(ctx))}`,
    );
  }
  const agentSteps = composed.ways
    .filter((w): w is WayOf<'run_step'> => w.verb === 'run_step' && w.brief.execution === 'agent')
    .map((w) => w.step);
  const ready = agentReadyLine(runId, agentSteps, ctx, drive);
  if (ready !== undefined) reasons.push(ready);
  // #922 P2-2: each held step's state and what frees it, from its composed entry.
  for (const held of heldEntriesOf(composed)) reasons.push(heldLine(held, ctx, takesBack, drive));
  return reasons.length > 0 ? reasons : ['nothing is ready to run now'];
}

/**
 * The answer lines of an open question at the run prompt (`realm workflow run`'s hand-back): one per
 * choice, each the command that records it (C206; T-7: the choice through `shellWord`).
 */
export function respondLines(
  way: WayOf<'respond'>,
  ctx: RenderCtx = PLAIN,
): { choice: string; command: string }[] {
  return way.choice.one_of.map((choice) => ({
    choice,
    command: CLI_COMMANDS.respond(
      { ...way, choice: { one_of: [choice] } },
      undefined,
      hostOf(ctx),
    )!,
  }));
}

/**
 * The operator route the CLI hands an MCP server it launches (D2 §5, D4 P-6): `realm mcp` and `realm
 * serve` inject it, so the block of a reply addressed to the person names the command an operator
 * runs for a way only an operator can take — never a structured entry the model reads. The
 * standalone `realm-mcp` bin injects none. `ref` names the launching command.
 */
export function cliOperatorRoute(ref: 'realm mcp' | 'realm serve'): {
  render: (way: WayOn, basis: Basis | undefined) => string | null;
  source: { kind: 'default'; ref: string };
} {
  return {
    // PLAIN (I13): the person block leaves this process, so it carries no mark.
    render: (way, basis) => cliCommandOf(way, basis, NO_DRIVE_FLAGS),
    source: { kind: 'default', ref },
  };
}
