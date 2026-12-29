// render-reply.ts — issue #729 PR-0 (PR0-CONTRACT §5; D2 §5, D3 A-1, A-2, A-17, D4 P-2, P-6): the MCP
// door's ONE renderer. It turns the engine's reply (`EngineReply`: the ways as data) into what an
// agent reads over MCP (`McpEnvelope`): `next_actions` from the progress ways the door serves the
// agent, an `also` list (reading and ending the run — never counted as callable), `elsewhere`
// entries for the ways only an operator can take, `agent_action` from core's one derivation, the
// pace of a wait, and the words of what comes next. The ways themselves (`ways`, `unavailable`,
// `error.remedy`) are rendered, never published (Amendment 5).
//
// The renderer law (PR0-CONTRACT §5, A-27): a way's entry is rendered from that way, its basis stamp
// and the host's static settings — never a record, view, definition, registry, clock or snapshot.
// The import census and a source-text ban on the clock witness it.
import {
  agentActionOf,
  formatInstantWords,
  parseStamp,
  agentRenderedList,
  cannotGoOnFrom,
  cannotGoOnUntilCorrected,
  cannotRunSummary,
  doorWithholdsAnswers,
  generateSchemaSkeleton,
  libraryCannotRunWords,
  addMissingCodeWords,
  missingCodeKind,
  listWords,
  narrowForDoor,
  quotedNames,
  raceClausesOf,
  reclaimConditionWords,
  heldAgentWords,
  heldRerunOf,
  heldIsPast,
  heldStateOf,
  heldWordsStateOf,
  HELD_WORDS,
  withFullStop,
  answersRowOf,
  endsWithCutSentence,
  AUTHOR_TEXT_LABEL,
  DOOR_SERVES,
  NAMES_SHOWN,
  PROGRESS_VERBS,
  TERMINAL_PHASES,
  WAY_PARTIES,
  type AgentAction,
  type Basis,
  type DoorAnswers,
  type DoorFormFacts,
  type DoorPolicy,
  type EngineReply,
  type ForWay,
  type GateInfo,
  type InspectWay,
  type Narrowed,
  type ProgressVerb,
  type RegisterWay,
  type RenderedList,
  type RespondWay,
  type Source,
  type Unavailable,
  type WayOf,
  type WayOn,
  type WayRenderer,
  type WayVerb,
  getWorkflowForRun,
} from '@sensigo/realm';
import { createHash } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  MODEL_CHOICE_TABLE,
  buildDisclosureSet,
  disclose,
  discloseLeaf,
  failureTextMarkOf,
  failureTextShape,
  ownWordsRow,
  replacedBuiltInLinesIn,
  STEP_CODE_KINDS,
  holdsShapedFailureMessage,
  holdsShapedQuestion,
  noteHidingFailureWords,
  withPreconditionHidingFailureText,
  shapeOf,
  discloseReply,
  discloseSplit,
  stripSpanMarks,
  tierFor,
  withheldCauseOf,
  watchedSet,
  weakestDeclared,
  withDeclaredStanding,
  EVIDENCE_TABLE,
  GATE_INFO_TABLE,
  type ClassTable,
  type DisclosureClass,
  type DisclosureSet,
  missingProgramLines,
  oldCodeSentence,
  programSentences,
  type ExtensionRegistry,
  type RunRecord,
  type RunStore,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { sseJsonStringify } from './sse-json.js';
import type {
  WorkflowRegistrar,
  AnswerView,
  AttemptView,
  CacheRequestedEntry,
  CodeSource,
  CostCacheRequested,
  CostModels,
  CostView,
  DriveFailureCost,
  EngineRunnable,
  FactProducers,
  FailureView,
  Money,
  Outcome,
  PreconditionFacts,
  RememberedView,
  RunHealthFinding,
  StepCodeSource,
  ModelChoice,
  ModelChoiceView,
  WorkflowCheckEntry,
} from '@sensigo/realm';
import type { WorkflowProtocol } from './protocol/generator.js';
import type { ABANDON_RUN_TABLE, AbandonRunSummary } from './tools/abandon-run.js';
import type { APPEND_TRACE_TABLE, AppendTraceOkResult } from './tools/append-trace.js';
import type {
  CACHE_REQUESTED_ENTRY_TABLE,
  CODE_SOURCE_FROM_TABLE,
  COST_CACHE_REQUESTED_TABLE,
  COST_MODELS_TABLE,
  COST_VIEW_TABLE,
  DRIVE_FAILURE_COST_TABLE,
  ENGINE_RUNNABLE_TABLE,
  MONEY_TABLE,
  NOT_PRICED_TABLE,
  STEP_ANSWER_TABLE,
  STEP_ANSWERER_TABLE,
  STEP_ATTEMPT_TABLE,
  STEP_CODE_SOURCE_TABLE,
  MODEL_CHOICE_VIEW_TABLE,
  STEP_DRIVER_TABLE,
  STEP_REMEMBERED_TABLE,
  PRECONDITION_FACTS_TABLE,
  RUN_STATE_SUMMARY_TABLE,
  RunStateSummary,
} from './tools/get-run-state.js';
import type { WORKFLOW_PROTOCOL_TABLE } from './tools/get-workflow-protocol.js';
import type { WORKFLOW_SCHEMA_TABLE, WorkflowSchemaResult } from './tools/get-workflow-schema.js';
import type {
  LIST_WORKFLOWS_TABLE,
  ListedWorkflow,
  ListWorkflowsResult,
  UnreadableWorkflowEntry,
} from './tools/list-workflows.js';
import type { START_RUN_BATCH_TABLE, StartRunBatchResult } from './tools/start-run-batch.js';
import type { START_RUN_TABLE, StartRunReply } from './tools/start-run.js';
import type { ELICIT_TABLE } from './server.js';
import type { ElicitFn } from './form-path.js';

// ─── What the agent reads ────────────────────────────────────────────────────────────────────────

/** One callable instruction: the tool, its parameters, and a ready-to-use argument object. */
export interface McpInstruction {
  tool: string;
  params: Record<string, unknown>;
  /**
   * Ready-to-use flat argument object for calling the tool. Agent-supplied params appear as
   * placeholder strings (e.g. "<YOUR_PARAMS>", "<approve|reject>"). Copy this object, replace the
   * placeholder(s), and call the tool.
   */
  call_with: Record<string, unknown>;
}

/**
 * #627 W (the await entry): a question this door hands to the person — what it is, never a way to
 * answer it (no claim token, no tool). Built from the `respond` way minus its `proof`.
 */
export interface McpAwaiting {
  run_id: string;
  gate_id: string;
  step: string;
  choices: string[];
  /** The question's stored deadline, when it has one. */
  expires_at?: string;
}

/** One entry of `next_actions` (a progress way the agent can take) or of `also`. */
export interface McpNextAction {
  instruction: McpInstruction | null;
  /**
   * #627 W: set instead of `instruction` (which is `null`) on an await entry — a question the person
   * answers outside this conversation. Its text says what to tell the user and how to pace.
   */
  awaiting?: McpAwaiting;
  human_readable: string;
  /** Current state orientation — what state the run is in. */
  orientation: string;
  /** The step's declared input schema — use this to structure the params of your execute_step call. */
  input_schema?: Record<string, unknown>;
  /** Template-resolved step prompt, delivered to the agent at step entry. */
  prompt?: string;
  /**
   * Caching 3-B (B1): where the received `prompt` stops repeating between runs, so an agent can cache
   * the same head Realm caches. Cut the `prompt` you RECEIVED at `chars` UTF-16 code units: the
   * SHA-256 of that head (its UTF-8 bytes) is `sha256`. Absent when Realm cannot vouch for it.
   */
  stable_prefix?: McpStablePrefix;
}

/** Caching 3-B (B1): the boundary of a `run_step` entry's cacheable head. */
export interface McpStablePrefix {
  /** The head's length in the received `prompt`, in UTF-16 code units. */
  chars: number;
  unit: 'utf16';
  /** The SHA-256 of the head's UTF-8 bytes: 64 lowercase hex characters, no prefix. */
  sha256: string;
}

/**
 * Caching 3-B (B2): the key a `run_step` entry carries from its step's brief to {@link toolContentOf}:
 * the brief's boundary in the RAW prompt. Internal: `toolContentOf` turns it into `stable_prefix` and
 * removes it from every entry before the walk — the walk passes a key no table classes unchanged, so
 * this removal is the only thing that keeps it from the agent.
 */
export const BRIEF_STABLE_CHARS = 'brief_stable_chars';

/**
 * Gap 2, unit (iv-a2-i): the mark a `run_step` entry carries when its step's brief holds a failure
 * message core showed as its shape (`holdsShapedFailureMessage`), so {@link toolContentOf} lists the
 * entry's `prompt` in the receipt. A symbol: never serialized, never walked.
 */
export const FAILURE_MESSAGE_PROMPT: unique symbol = Symbol('realm.mcp.failure_message_prompt');

/** A way the agent may read about but never counts as a next step: reading the run, ending it (A-1). */
export interface McpAlsoEntry extends McpNextAction {
  verb: 'inspect' | 'abandon';
}

/**
 * Every verb an `also` entry's `verb` can hold, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d2a).
 */
export const ALSO_VERBS = ['inspect', 'abandon'] as const satisfies readonly McpAlsoEntry['verb'][];
type MissingAlsoVerbs = Exclude<McpAlsoEntry['verb'], (typeof ALSO_VERBS)[number]>;
const _everyAlsoVerbsListed: [MissingAlsoVerbs] extends [never] ? true : MissingAlsoVerbs = true;
void _everyAlsoVerbsListed;

/**
 * A way this door cannot enact (D2 §5; the conservation law): its verb, its step, the party that can
 * take it, and why — never a command (P-6: an operator's command is rendered only in the block
 * addressed to the person, and only when the launching door injected an operator route).
 */
export interface McpElsewhereEntry {
  verb: WayVerb;
  step?: string;
  instruction: null;
  for: 'operator';
  reason: 'door_cannot_enact';
  human_readable: string;
}

/**
 * What an MCP tool replies (PR0-CONTRACT §2, Amendment 9): the engine's reply minus the ways — which
 * are rendered — plus the rendered fields. Published as data: `basis`, `outcome`, `races`,
 * `expiry`, `poll_after_ms` and `until` (on an `await` reply), `error.about`, and `error_details`
 * (the code's typed facts where it has them, else the untyped `details`, Amendment 11). Never
 * published: `ways`, `unavailable`, `error.remedy`, `intrinsic_action`, `reply_kind`, `refusal`,
 * `names_next`.
 */
export type McpEnvelope = Omit<
  EngineReply,
  | 'ways'
  | 'unavailable'
  | 'error'
  | 'intrinsic_action'
  | 'reply_kind'
  | 'refusal'
  | 'names_next'
  | 'blocked_reason'
  | 'gate'
  | 'own_act'
> & {
  /** #625 A1a: the called step's (or start_run's) own act was recorded; its evidence is left out. */
  own_act?: { command: string; recorded: true };
  next_actions: McpNextAction[];
  /** #872 (b1): how many `next_actions` entries the reply ceiling left out (an exact count). */
  next_actions_more?: number;
  /** #872 (b1) correction 1 (H6): how many `defaulted_steps` the reply ceiling left out. */
  defaulted_steps_more?: number;
  /** #872 (b1) correction 1 (H6): how many `guards` the reply ceiling left out. */
  guards_more?: number;
  /** #872 (b1) correction 1 (H6): how many `chained_auto_steps` the reply ceiling left out. */
  chained_auto_steps_more?: number;
  agent_action?: AgentAction;
  /** issue #729 PR-0 (A-1): reading and ending the run — never counted as a next step. */
  also?: McpAlsoEntry[];
  /** issue #729 PR-0 (D2 §5): ways only an operator can take, with why — never a command. */
  elsewhere?: McpElsewhereEntry[];
  /** issue #729 PR-0 (P-2): on every `await` reply — call get_run_state no sooner than this. */
  poll_after_ms?: number;
  /**
   * #715 (b) (03 §C, D6-71): which deadline set `poll_after_ms` — a question's expiry that changes
   * the run (`gate_expiry`), a claim's deadline (`claim_deadline`), or none (`fixed`, 30 s).
   */
  poll_reason?: PollReason;
  /** issue #729 PR-0 (P-2): on an `await` reply, the deadline the record states for the blocker. */
  until?: string;
  /** issue #729 PR-0 (T-1): the step a stop is about, when not the call's own. */
  error?: { about: string };
  /** #872 (b1) correction 1 (H6): at most ten `eligible_steps`; `eligible_steps_more` counts the rest. */
  blocked_reason?: { eligible_steps: string[]; eligible_steps_more?: number; suggestion?: string };
  gate?: GateInfo;
  /** #627 W (W-e1): set on the reply Realm held back — repeating the call is never the remedy. */
  retryable?: false;
};

// ─── The host ───────────────────────────────────────────────────────────────────────────────────

/**
 * An operator route a launching program gives the MCP server, so a reply's person block can name
 * the command an operator runs (`RealmMcpServerOptions.operatorRoute`). `realm mcp` and `realm
 * serve` hand the CLI's renderer; the standalone `realm-mcp` bin gives none.
 * @public
 */
export interface OperatorRoute {
  /** Renders an operator's way as the command that enacts it, or `null` when no command does. */
  render: (way: WayOn, basis: Basis | undefined) => string | null;
  source: Source;
}

/** The MCP door's static settings. */
export interface McpHost {
  operatorRoute?: OperatorRoute;
  /**
   * #627 W: this server's gate answers — the effective value with its source, and whether this
   * session's client shows forms. Absent ⇒ the door narrows as PR-0 did (the agent's `respond` kept).
   */
  answers?: DoorAnswers;
  /**
   * #627 W (§5.2b): what this server process has sent for a question (`sent_here`, the come-back
   * count, the asks left) — per gate, never on the run record. Read by `narrowForDoor` to judge
   * `present`, and by the await entry's words.
   */
  formFacts?: (gateId: string) => DoorFormFacts | undefined;
  /**
   * #627 W (correction 1, E4): the run version this call read before it acted, when the tool knows
   * it (a read). W-e1 says "it changed nothing" only when the reply's version is still that one.
   */
  readVersion?: number;
  /**
   * #819 correction 1 (02 W1): set by {@link renderReply} when the reply's own `gate` carries no
   * `display` — a gate with no message whose step has no prompt — so no entry tells the agent to
   * show a field the reply does not have.
   */
  replyGateWithoutDisplay?: true;
  /**
   * Gap 2, unit (iv-b2a): this server's failure-text setting. Under `hidden`, {@link renderReply}
   * shows the text core marked as a failure's words (a failed step's `errors[0]` and
   * `error_details`, a handler's abort in `context_hint`) as its shape. Absent ⇒ `shown`.
   */
  failureText?: 'shown' | 'hidden';
}

/**
 * P-2: how long an agent waits before reading the run again on an `await` reply whose wait has no
 * deadline after which the run changes (#715 (b), D6-71 (c): an agent-held step) — the fixed pace.
 */
export const MCP_POLL_AFTER_MS = 30_000;

/** #715 (b) (03 §C, D6-71 (b)): the shortest deadline-paced `poll_after_ms` (a deadline due now, or past). */
export const POLL_FLOOR_MS = 1_000;

/**
 * #715 (b) (03 §C, D6-71 (d)): the longest `poll_after_ms`. A deadline further away hands the agent
 * the instant (`until`, and the await entry's "this question expires …, too far to wait for here")
 * — never a longer interval (Amendment 12b).
 */
export const POLL_CAP_MS = 300_000;

/** #715 (b) (03 §C): which deadline set `poll_after_ms`. */
export type PollReason = 'gate_expiry' | 'claim_deadline' | 'fixed';

/**
 * Every reason an `await` reply's `poll_reason` can give, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d1b).
 */
export const POLL_REASONS = [
  'gate_expiry',
  'claim_deadline',
  'fixed',
] as const satisfies readonly PollReason[];
type MissingPollReasons = Exclude<PollReason, (typeof POLL_REASONS)[number]>;
const _everyPollReasonsListed: [MissingPollReasons] extends [never] ? true : MissingPollReasons =
  true;
void _everyPollReasonsListed;

/** #715 (b) (03 §C, D6-71): an `await` reply's pace — the interval, why, and the instant it names. */
export interface Pace {
  poll_after_ms: number;
  poll_reason: PollReason;
  until?: string;
}

/**
 * #715 (b) (03 §C, D6-71, the owner 2026-10-21): the pace of an `await` reply, from the record's
 * deadlines AFTER WHICH THE RUN CHANGES — a question's `expires_at` when it declares `on_expiry` (the
 * form path's split) and a held claim's deadline — the earliest that parses: `poll_after_ms = until −
 * at`, clamped to [{@link POLL_FLOOR_MS}, {@link POLL_CAP_MS}] (a deadline at or before `at` is due:
 * the floor; the next call carries it out). `at` is the reply's ONE reading (`basis.as_of`; a read's
 * snapshot `at`), so `until − as_of = poll_after_ms` whenever it is not clamped. No such deadline (an
 * agent-held step), or no reading: the fixed {@link MCP_POLL_AFTER_MS} — and a question whose deadline
 * only reports its expiry keeps that deadline as `until` ("when until passes, tell the user") without
 * pulling the pace in. A deadline that does not parse paces nothing and is no `until`.
 */
export function paceOf(narrowed: Narrowed | undefined, at: Date | undefined): Pace {
  const paced: { stamp: string; ms: number; reason: PollReason }[] = [];
  const reportOnly: { stamp: string; ms: number }[] = [];
  for (const u of narrowed?.unavailable ?? []) {
    if (u.code !== 'held_elsewhere' || u.clears_at === undefined) continue;
    const ms = parseStamp(u.clears_at);
    if (ms !== undefined) paced.push({ stamp: u.clears_at, ms, reason: 'claim_deadline' });
  }
  for (const w of handedOffWays(narrowed)) {
    if (w.expires_at === undefined) continue;
    const ms = parseStamp(w.expires_at);
    if (ms === undefined) continue;
    if (w.on_expiry !== undefined) paced.push({ stamp: w.expires_at, ms, reason: 'gate_expiry' });
    else reportOnly.push({ stamp: w.expires_at, ms });
  }
  const earliest = <T extends { ms: number }>(xs: readonly T[]): T | undefined =>
    xs.reduce<T | undefined>((min, x) => (min === undefined || x.ms < min.ms ? x : min), undefined);
  const next = earliest(paced);
  if (next === undefined || at === undefined) {
    const shown = next ?? earliest(reportOnly);
    return {
      poll_after_ms: MCP_POLL_AFTER_MS,
      poll_reason: 'fixed',
      ...(shown !== undefined ? { until: shown.stamp } : {}),
    };
  }
  const wait = next.ms - at.getTime();
  return {
    poll_after_ms: Math.min(POLL_CAP_MS, Math.max(POLL_FLOOR_MS, wait)),
    poll_reason: next.reason,
    until: next.stamp,
  };
}

/** The MCP door's policy (A-3, A-23, P-10): it serves the agent and the person a question is asked of. */
export function mcpDoorPolicy(host: McpHost): DoorPolicy {
  return {
    door: 'mcp',
    serves: DOOR_SERVES.mcp,
    route: 'mcp',
    source: { kind: 'default', ref: 'the MCP door' },
    ...(host.operatorRoute !== undefined
      ? { operator_route: { renderer: 'cli', source: host.operatorRoute.source } }
      : {}),
    ...(host.answers !== undefined ? { answers: host.answers } : {}),
  };
}

// ─── The words of one way ───────────────────────────────────────────────────────────────────────

/**
 * Where the question's text is, for a reply that carries no `gate` object (decision C125): the
 * opening reply's `gate.display` is the gate's message as minted when it opened (#729 PR-4: the
 * declared tier, cut to the view budget when longer) — the text the record keeps; a gate that
 * declares no message carries no `display`.
 */
const QUESTION_TEXT_WHERE =
  "The question's text, when its gate declares a message, is get_run_state's pending_gate.resolved_message.";

/**
 * The token, for a reply that carries no `gate` object (decision C134): such a reply never carries
 * the claim token (only the opening reply does), so its instruction says who passes one back.
 */
const OPENER_PASSES_TOKEN =
  'The conversation that opened the question passes back the claim_token it was given then, when it was given one.';

/** decision C207: where one advance call stops, said after several owed items. */
const OWED_UNTIL = ' until a step opens a question, fails or ends the run';

/** #872 (b1) correction 1 (H2): names in a sentence — at most ten, then how many more (core's H1). */
const quoteList = (names: readonly string[]): string => quotedNames(names, NAMES_SHOWN);

/** The owed work of an `advance` way, as every line names it: a due expiry first, then each step. */
function owedItems(way: WayOf<'advance'>): string[] {
  return way.owed.map((o) =>
    'expiry' in o
      ? `the expired question on '${o.expiry.step}' (its declared ${o.expiry.on_expiry})`
      : `'${o.step}'`,
  );
}

/**
 * #603 A3b (G5): the slot `call_with` offers for the person's own name. It is wrapped whole in `<` `>`
 * as every placeholder there is, so an assistant that copies it unchanged states no name
 * ({@link statesNoName}).
 */
export const RESPONDED_BY_PLACEHOLDER = "<the person's name, as they gave it; leave out if none>";

/**
 * #603 A3b (G5): a `responded_by` (after its trim) wrapped whole in `<` … `>` — the placeholder copied
 * unchanged, or a near-copy — is recorded as no name stated.
 */
export function statesNoName(respondedBy: string): boolean {
  return respondedBy.length >= 2 && respondedBy.startsWith('<') && respondedBy.endsWith('>');
}

/** #603 A3b (G5): the respond instruction's last sentence. */
const PASS_THE_NAME =
  "Pass the person's own name as responded_by when they gave one; never a guess.";

/**
 * The MCP door's words for each verb (PR0-CONTRACT §5, Amendment 4): the instruction an agent
 * calls, from the way alone. `register` is an operator's way — on MCP never an instruction (`null`;
 * it is rendered as an elsewhere entry).
 */
export const MCP_WAYS: WayRenderer<McpNextAction, McpHost> = {
  respond: (way) => {
    // A-17: `proof` is the one carrier of a claim's token — passed back as `claim_token`, and only
    // on the reply whose own call opened the question.
    const token = way.proof !== undefined ? { claim_token: way.proof.claim_token } : {};
    const choices = way.choice.one_of;
    return {
      instruction: {
        tool: 'submit_human_response',
        params: { run_id: way.run_id, gate_id: way.gate_id, ...token },
        call_with: {
          run_id: way.run_id,
          gate_id: way.gate_id,
          choice: `<${choices.join('|')}>`,
          ...token,
          responded_by: RESPONDED_BY_PLACEHOLDER,
        },
      },
      human_readable:
        way.presented === 'with_gate'
          ? `Human review required for step '${way.step}'. Present gate.display to the user, wait for their choice from gate.response_spec.choices, then call submit_human_response${
              way.proof !== undefined
                ? ' with call_with, passing claim_token back unchanged — it shows that this answer comes from the conversation that opened the question.'
                : '.'
            } ${PASS_THE_NAME}`
          : `Human review required for step '${way.step}'. Ask the user to choose one of: ${choices.join(', ')}, then call submit_human_response with their choice. ${QUESTION_TEXT_WHERE} ${OPENER_PASSES_TOKEN} ${PASS_THE_NAME}`,
      // #729 PR-0 (Part B, W-CENSUS-06): the choices are the way's data; no prose repeats them.
      orientation: `Run is paused at gate '${way.gate_id}'.`,
    };
  },
  run_step: (way) => {
    const brief = way.brief;
    return {
      // #516: a handler-bearing step's handler is a fact kept as data; until #516 decides its
      // meaning, its entry names the handler as the tool, as before PR-0.
      instruction:
        brief.handler !== undefined
          ? { tool: brief.handler, params: {}, call_with: {} }
          : {
              tool: 'execute_step',
              params: { run_id: way.run_id, command: way.step },
              call_with: {
                run_id: way.run_id,
                command: way.step,
                params:
                  brief.input_schema !== undefined
                    ? generateSchemaSkeleton(brief.input_schema)
                    : {},
              },
            },
      ...(brief.input_schema !== undefined ? { input_schema: brief.input_schema } : {}),
      human_readable: `Execute step '${way.step}': ${brief.description}`,
      orientation: `Run is active. Next step ready: '${way.step}'.`,
      ...(brief.prompt !== undefined ? { prompt: brief.prompt } : {}),
      // caching 3-B (B2): the brief's boundary rides to the door under its internal key.
      ...(brief.prompt !== undefined && brief.stable_prefix !== undefined
        ? { [BRIEF_STABLE_CHARS]: brief.stable_prefix.chars }
        : {}),
      ...(brief.prompt !== undefined && holdsShapedFailureMessage(brief)
        ? { [FAILURE_MESSAGE_PROMPT]: true }
        : {}),
    } as McpNextAction;
  },
  advance: (way) => {
    const items = owedItems(way);
    const expiry = way.owed.find((o) => 'expiry' in o);
    const instruction: McpInstruction = {
      tool: 'advance_run',
      params: { run_id: way.run_id },
      call_with: { run_id: way.run_id },
    };
    if (expiry !== undefined) {
      const words = items[0]!;
      return {
        instruction,
        human_readable: `Call advance_run to carry out ${words}, then run what it leaves owed${OWED_UNTIL}. It runs with this server's extensions and environment.`,
        orientation: `Run is active. Engine work is owed: ${words}.`,
      };
    }
    const one = items.length === 1;
    return {
      instruction,
      // #872 (b1) correction 1 (H2): the owed items in words — at most ten, then how many more.
      human_readable: `Call advance_run to run ${one ? 'the step' : 'the steps'} the engine owes: ${listWords(items, NAMES_SHOWN)}. It runs ${one ? 'it' : 'them'} with this server's extensions and environment${one ? '' : OWED_UNTIL}.`,
      orientation: `Run is active. Engine work is owed: ${listWords(items, NAMES_SHOWN)}.`,
    };
  },
  inspect: (way) => ({
    instruction: {
      tool: 'get_run_state',
      params: { run_id: way.run_id },
      call_with: { run_id: way.run_id },
    },
    human_readable: `Read the run's record: call get_run_state with run_id '${way.run_id}'.`,
    orientation: 'Reading the run changes nothing.',
  }),
  abandon: (way) => ({
    instruction: {
      tool: 'abandon_run',
      params: { run_id: way.run_id },
      call_with: { run_id: way.run_id, reason: '<why the run ends>' },
    },
    human_readable: `End the run: call abandon_run with run_id '${way.run_id}' — only when the user asks to end it.`,
    orientation: 'Ending the run is final.',
  }),
  // An operator's way: never an agent's instruction on this door (A-10; an elsewhere entry).
  register: () => null,
  // #922: a person's act — on MCP never an instruction (`null`; an elsewhere entry and, with an
  // operator route, the person block's command).
  reclaim: () => null,
  move: () => null,
  // #627 W (§5.2b): show the waiting question again, as a form in the user's app — offered only on
  // the `asked`-with-forms row (`narrowForDoor`'s door verdict). Its words are the tool's own (W-q1).
  present: (way) => ({
    instruction: {
      tool: 'present_question',
      params: { run_id: way.run_id, gate_id: way.gate_id },
      call_with: { run_id: way.run_id, gate_id: way.gate_id },
    },
    human_readable: PRESENT_QUESTION_DESCRIPTION,
    orientation: `Run is paused at gate '${way.gate_id}'.`,
  }),
};

/** #627 W (W-q1): `present_question`'s description, and the words of its call entry. */
export const PRESENT_QUESTION_DESCRIPTION =
  "Send the waiting question to the user's app as a form. Call it when the question has not been sent in this session yet, or when the user asks to see it again. You cannot answer the question yourself.";

/** #627 W (W-a3): the orientation of a question answered outside this conversation. */
function handedOffOrientation(way: Pick<RespondWay, 'gate_id' | 'step'>): string {
  return `Run is paused at gate '${way.gate_id}' on step '${way.step}', waiting for an answer outside this conversation.`;
}

/**
 * #627 W: the await entry's pacing clause; its time clause iff the question has a deadline (cell 15).
 * #715 (b) (03 §C (d), D6-71; Amendment 12b): one instant per noun. The clause is keyed on whether the
 * question's own stored stamp IS the reply's `until` (string equality: both are the stored stamp,
 * never re-formatted) — `until` is the earliest deadline that paces the reply (`paceOf`), which a
 * held step's or another question's deadline may set:
 * 1. no deadline, or one that does not parse: the pace alone;
 * 2. the question's stamp is `until`: (a) "when until passes (<words>)"; (b) the hand-over, when the
 *    question declares `on_expiry` and expires further away than {@link POLL_CAP_MS} — "this question
 *    expires <words>, too far to wait for here: tell the user to come back then";
 * 3. it is not: "this question's own deadline is <words>, not the instant in until" — never the
 *    hand-over (another deadline paces the poll; the hand-over appears when the question becomes the
 *    pace).
 * <words>: the one formatter at the reply's reading; with no reading, the stored stamp itself (2a keeps
 * no parenthesis then, as before).
 */
function pacingClause(
  way: Pick<RespondWay, 'expires_at' | 'on_expiry'>,
  basis: Basis | undefined,
  until: string | undefined,
): string {
  const deadlineMs = way.expires_at !== undefined ? parseStamp(way.expires_at) : undefined;
  if (way.expires_at === undefined || deadlineMs === undefined) {
    return 'Check again no sooner than poll_after_ms.';
  }
  const asOf = basis !== undefined ? parseStamp(basis.as_of) : undefined;
  const at = asOf !== undefined ? new Date(asOf) : undefined;
  const words = at !== undefined ? formatInstantWords(way.expires_at, 'deadline', at) : undefined;
  if (way.expires_at !== until) {
    return `Check again no sooner than poll_after_ms; this question's own deadline is ${words ?? way.expires_at}, not the instant in until: when it passes, tell the user.`;
  }
  const handsOver =
    way.on_expiry !== undefined && at !== undefined && deadlineMs - at.getTime() > POLL_CAP_MS;
  return handsOver
    ? `Check again no sooner than poll_after_ms; this question expires ${words ?? way.expires_at}, too far to wait for here: tell the user to come back then.`
    : `Check again no sooner than poll_after_ms; when until passes${words !== undefined ? ` (${words})` : ''}, tell the user.`;
}

/** `1 time`, `2 times`. */
const times = (n: number): string => `${n} ${n === 1 ? 'time' : 'times'}`;

/**
 * #627 W: the await entry — a question this door hands to the person (its `respond` serves the asked
 * person, never the agent). Under `asked` with forms it says what this server SENT (W-a1f, from the
 * door's facts, never what the person saw); under `withheld`, W-a1 on a reply that carries the
 * question's `gate`, else W-a2. No text names a tool that answers, or a command; no claim token.
 * Under `asked` without forms one sentence more names the place a person answers (PR #1167
 * correction 1, item 10).
 */
function awaitEntryOf(
  way: RespondWay,
  basis: Basis | undefined,
  host: McpHost,
  until: string | undefined,
): McpNextAction {
  const awaiting: McpAwaiting = {
    run_id: way.run_id,
    gate_id: way.gate_id,
    step: way.step,
    choices: [...way.choice.one_of],
    ...(way.expires_at !== undefined ? { expires_at: way.expires_at } : {}),
  };
  const pacing = pacingClause(way, basis, until);
  let words: string;
  if (answersRowOf(host.answers) === 'asked_forms') {
    const facts = host.formFacts?.(way.gate_id);
    const sent = facts?.sent_here ?? 'never';
    if (sent === 'never') {
      words = `The question on step '${way.step}' of run ${way.run_id} has not been sent to the user in this session. Call present_question to send it to their app as a form. An answer given in this chat is not recorded.`;
    } else if (sent === 'open') {
      words = `A form for the question on step '${way.step}' of run ${way.run_id} was sent to the user's app, and Realm is waiting for the answer. It may not be on their screen. An answer given in this chat is not recorded.`;
    } else {
      const left = facts?.asks_left ?? 0;
      const again =
        left > 0
          ? ` If the user wants to answer, call present_question (${left} left in this session).`
          : '';
      words = `The form for step '${way.step}' of run ${way.run_id} ended without an answer ${times(facts?.came_back ?? 0)}.${again} An answer given in this chat is not recorded.`;
    }
  } else {
    // #819 (T1): where the question's text is, by whether the gate declares a message — never "where
    // they answer it", which Slack and `realm agent` do not show; no answer way is named (K1).
    // #819 correction 1: (02 W1) a reply whose gate carries no display is told what has no text;
    // (W2) the words say what the record holds, not what the definition declares.
    const show =
      way.presented === 'with_gate' && host.replyGateWithoutDisplay !== true
        ? 'Show the user gate.display and tell them it is waiting for their answer'
        : way.has_message === true
          ? "Show the user the question: get_run_state's pending_gate.resolved_message, and tell them it is waiting for their answer outside this conversation"
          : `get_run_state carries no question text for this gate: tell the user the run is waiting at step '${way.step}' for their answer, outside this conversation`;
    // #819 (T2): the start line's "the agent tells the user the run id" is asked for here; #819
    // correction 1 (02 W3): a Slack thread's answer needs no run id — a terminal's does. #819
    // follow-up 2 (reader B's M2): "may", and no place named (K1: no text naming an answer way).
    // PR #1167 correction 1 (item 10; the owner's (a), c9e89f1a): under `asked` without forms the
    // entry names where a person answers — the place, never the command (an agent with a shell would
    // run it). `withheld`'s entry is unchanged.
    const where =
      host.answers?.value === 'asked'
        ? ' A person answers it in a terminal on the computer that runs the Realm server.'
        : '';
    words = `The question on step '${way.step}' of run ${way.run_id} is answered outside this conversation.${where} ${show}; an answer they give here is not recorded. Give the user this run id (${way.run_id}); they may need it to answer.`;
  }
  return {
    instruction: null,
    awaiting,
    human_readable: `${words} ${pacing}`,
    orientation: handedOffOrientation(way),
  };
}

/** One way, by its verb's renderer. */
function renderWay(way: WayOn, basis: Basis | undefined, host: McpHost): McpNextAction | null {
  const render = MCP_WAYS[way.verb] as (
    w: WayOn,
    b: Basis | undefined,
    h: McpHost,
  ) => McpNextAction | null;
  return render(way, basis, host);
}

/** A held step's entry in a reply's `unavailable` (code `held_elsewhere`, verb `run_step`). */
type HeldEntry = Unavailable & { code: 'held_elsewhere' };

/** #922 P2-1: a narrowed reply's held steps — the entries the held words are read from. */
function heldOf(narrowed: Narrowed | undefined): HeldEntry[] {
  return (narrowed?.unavailable ?? []).filter(
    (u): u is HeldEntry => u.verb === 'run_step' && u.code === 'held_elsewhere',
  );
}

/** What brings a run to a corrected workflow: a person's command, since no tool moves a run. */
function moveWords(way: WayOf<'move'>): string {
  return `Run ${way.run_id} stays on one version of its workflow. Once a corrected one is registered, a person moves it: \`realm run move ${way.run_id} --force\`.`;
}

/**
 * The ways this door cannot enact, as `elsewhere` shows them. Registering the workflow again, and
 * moving the run, are left out when all they could mend is a wrong name of code this program lacks:
 * the hint says that, with its condition.
 */
function elsewhereEntriesOf(narrowed: Narrowed | undefined): Unavailable[] {
  const all = narrowed?.unavailable ?? [];
  const mends = all.some(
    (u) => u.code === 'refused_before_claim' || u.code === 'definition_absent',
  );
  return all.filter(
    (u) =>
      u.code === 'door_cannot_enact' && (mends || (u.verb !== 'register' && u.verb !== 'move')),
  );
}

/** The words of an elsewhere entry: the operator's way and why this door cannot enact it. */
function elsewhereWords(entry: Unavailable, host: McpHost, narrowed: Narrowed | undefined): string {
  const way = entry.remedy[0];
  if (way?.verb === 'register') {
    const asks = [...(narrowed?.ways ?? []), ...(narrowed?.unavailable ?? [])];
    return registerWords(
      way,
      host,
      asks.some((a) => a.verb === 'respond'),
    );
  }
  if (way?.verb === 'move') return moveWords(way);
  if (way?.verb === 'reclaim') {
    // #922 P2-1 (walk O1): a step whose deadline passed says so first — its entry has no deadline of
    // its own (`door_cannot_enact`), so the state is read off the reply's held entry for the step.
    // #729 CW-3a: a claim whose lease no program held leads with the not-held line.
    const heldEntry = heldOf(narrowed).find((u) => u.step === way.step);
    // #922 (B, b7f72a42): the conditions' words come before any command that frees the step; #729
    // CW-4a: a leased claim's, with what its lease check found (the held entry's fact).
    const words = way.conditions.flatMap(
      (c) => reclaimConditionWords(c, heldEntry?.facts.lease) ?? [],
    );
    const lead = heldEntry !== undefined ? HELD_WORDS.leadLine(heldStateOf(heldEntry)) : undefined;
    const past = lead !== undefined ? [lead] : [];
    return [
      `An operator can free step '${way.step}', outside this conversation.`,
      ...past,
      ...words,
    ].join(' ');
  }
  if (way?.verb === 'run_step') {
    // PR0-CONTRACT Amendment 14 (Q12): a fact, never a schedule.
    return `'${way.step}' takes its input from an operator, checked against its input_schema; no realm command supplies it.`;
  }
  return `An operator can take this way (${entry.verb}), outside this conversation.`;
}

/**
 * #922 (D3 §4, m4): the elsewhere entries a reply shows — every entry but the reclaim ways, and at
 * most `NAMES_SHOWN` of those, in their composed order (past → unknown → ahead); `more` counts the
 * rest, which the run's `inspect` way lists.
 */
function boundedElsewhere(entries: readonly Unavailable[]): {
  shown: Unavailable[];
  more?: { count: number; inspect: InspectWay };
} {
  const reclaims = entries.filter((u) => u.remedy[0]?.verb === 'reclaim');
  if (reclaims.length <= NAMES_SHOWN) return { shown: [...entries] };
  const cut = new Set(reclaims.slice(NAMES_SHOWN));
  const runId = (reclaims[0]!.remedy[0] as WayOf<'reclaim'>).run_id;
  return {
    shown: entries.filter((u) => !cut.has(u)),
    more: { count: cut.size, inspect: { verb: 'inspect', conditions: [], run_id: runId } },
  };
}

/** #922 correction 1: "1 more held step", "<n> more held steps". */
const moreHeld = (n: number): string => `${n} more held step${n === 1 ? '' : 's'}`;

/** #922: a reply's `elsewhere` — the bounded entries, then the line naming how many more. */
function elsewhereOf(
  entries: readonly Unavailable[],
  host: McpHost,
  narrowed: Narrowed | undefined,
): McpElsewhereEntry[] {
  const { shown, more } = boundedElsewhere(entries);
  const listed: McpElsewhereEntry[] = shown.map((u) => ({
    verb: u.verb,
    ...(u.step !== undefined ? { step: u.step } : {}),
    instruction: null,
    for: 'operator',
    reason: 'door_cannot_enact',
    human_readable: elsewhereWords(u, host, narrowed),
  }));
  if (more === undefined) return listed;
  const tool = MCP_WAYS.inspect(more.inspect, undefined, host)!.instruction!.tool;
  // correction 1: the reclaim ways left out are what this door cannot enact for the operator
  return [
    ...listed,
    {
      verb: 'reclaim',
      instruction: null,
      for: 'operator',
      reason: 'door_cannot_enact',
      human_readable: `and ${moreHeld(more.count)} — ${tool}'s in_progress_steps names them.`,
    },
  ];
}

/**
 * Correction 2 (3.1, 3.2): a `register` way's words — the operator's repair, outside this
 * conversation. A copy that cannot be used is named as such, never as a file to register from. On a
 * door that hands questions to the person, the question then waits for an answer outside this
 * conversation too.
 */
function registerWords(way: RegisterWay, host: McpHost, question = true): string {
  // #616 PR-2c c10a-4c: a copy in a database has no file, and is still a copy that cannot be used.
  const unusable = way.path !== undefined || way.copy === 'unusable';
  const named = way.path !== undefined ? ` (${way.path})` : '';
  const repair = unusable
    ? `Workflow '${way.workflow_id}''s registered copy${named} cannot be used; an operator repairs it, outside this conversation.`
    : `An operator registers workflow '${way.workflow_id}' again, outside this conversation.`;
  if (!(question || unusable) || !doorWithholdsAnswers(mcpDoorPolicy(host))) return repair;
  return unusable
    ? `${repair} Once the copy is repaired, the question waits for an answer outside this conversation.`
    : `${repair} Once it is registered, the question waits for an answer outside this conversation.`;
}

// ─── The lists a reply renders ──────────────────────────────────────────────────────────────────

const isProgress = (w: ForWay): w is ForWay & { verb: ProgressVerb } =>
  (PROGRESS_VERBS as readonly string[]).includes(w.verb);
const forAgent = (w: ForWay): boolean => w.for.includes('agent');

/** The progress ways this door serves the agent, in `next_actions` order: steps, the answer, the act. */
function agentProgressWays(narrowed: Narrowed | undefined): ForWay[] {
  const ways = (narrowed?.ways ?? []).filter((w) => isProgress(w) && forAgent(w));
  const rank = (w: ForWay): number => (w.verb === 'run_step' ? 0 : w.verb === 'respond' ? 1 : 2);
  return [...ways].sort((a, b) => rank(a) - rank(b));
}

/**
 * #627 W: the questions this door hands to the person — a `respond` whose `for` holds the asked
 * person and not the agent (§5.2's rows 2 and 4). Each renders as an await entry.
 */
function handedOffWays(narrowed: Narrowed | undefined): (ForWay & RespondWay)[] {
  return (narrowed?.ways ?? []).filter(
    (w): w is ForWay & RespondWay =>
      w.verb === 'respond' && !forAgent(w) && w.for.includes('asked_person'),
  );
}

/** #627 W: the `present` ways the door offers the agent (only on the `asked`-with-forms row). */
function presentWays(narrowed: Narrowed | undefined): ForWay[] {
  return (narrowed?.ways ?? []).filter((w) => w.verb === 'present' && forAgent(w));
}

/**
 * `next_actions`: the agent's progress entries in their order — steps, the answer, the act — with
 * #627 W's await entry (a handed-off question) in the answer's place and its `present_question`
 * entry right after it.
 */
function nextActionsOf(
  narrowed: Narrowed | undefined,
  basis: Basis | undefined,
  host: McpHost,
  until: string | undefined,
): McpNextAction[] {
  const progress = agentProgressWays(narrowed);
  const entries: { rank: number; entry: McpNextAction | null }[] = [
    ...progress.map((w) => ({
      rank: w.verb === 'run_step' ? 0 : w.verb === 'respond' ? 1 : 3,
      entry: renderWay(w, basis, host),
    })),
    ...handedOffWays(narrowed).map((w) => ({
      rank: 1,
      entry: awaitEntryOf(w, basis, host, until),
    })),
    ...presentWays(narrowed).map((w) => ({ rank: 2, entry: renderWay(w, basis, host) })),
  ];
  return entries
    .sort((a, b) => a.rank - b.rank)
    .map((e) => e.entry)
    .filter((e): e is McpNextAction => e !== null);
}

/** The narrowed ways of a reply, or none when it judged none. */
function narrowReply(reply: EngineReply, host: McpHost): Narrowed | undefined {
  if (reply.basis === undefined) return undefined;
  return narrowForDoor(
    { ways: reply.ways, unavailable: reply.unavailable, basis: reply.basis },
    mcpDoorPolicy(host),
    host.formFacts,
  );
}

/** What the door rendered, as D-8 reads it (A-2 rows 4–6; T-22's tail) — core's one reading. */
function renderedListOf(
  reply: EngineReply,
  narrowed: Narrowed | undefined,
  _progress: readonly ForWay[],
): RenderedList {
  // The run has ended when the reply says so, or when its ways do (every verb listed `run_ended`) —
  // a read (`get_run_state`) renders ways with no reply phase of its own.
  const ended =
    (reply.run_phase !== undefined && TERMINAL_PHASES.has(reply.run_phase)) ||
    reply.unavailable.some((u) => u.code === 'run_ended');
  return agentRenderedList(narrowed ?? { ways: [], unavailable: [] }, ended);
}

// ─── The words of what comes next (Table rows 20–29; decisions C34, C51, C57, C94, C205) ────────

/**
 * #872 (a) correction 1 (C1): where to read the steps — this door's words (the renderer law). #872
 * (b1) correction 1 (C5): it points, never claiming every entry — the reply ceiling can cut
 * `engine_runnable` (with its exact `engine_runnable_more`).
 */
const CAPABILITY_LIST_POINTER = 'See engine_runnable in get_run_state.';

/**
 * #872 (a) correction 1 (C1): the MCP door's ONE producer of the capability sentence. No step that
 * cannot run for a capability: `''`. One: core's one-step clause. Two or more: core's counted
 * summary, then this door's pointer to the full list.
 */
function capabilityHintWords(entries: readonly Unavailable[]): string {
  const caps = entries.filter((u) => u.verb === 'run_step' && u.code === 'capability_missing');
  if (caps.length === 0) return '';
  if (caps.length === 1) return withFullStop(libraryCannotRunWords(caps[0]!) ?? '');
  return `${withFullStop(cannotRunSummary(caps))} ${CAPABILITY_LIST_POINTER}`;
}

/**
 * The ways on when the run stops on a step whose code is not here: for a run that keeps its code, adding
 * it and the move; then the correction of a workflow that names the code wrongly. Empty in every other
 * state.
 */
function wrongNameWords(narrowed: Narrowed | undefined, ended: boolean): string {
  if (ended || narrowed === undefined) return '';
  if (!cannotGoOnFrom(narrowed) || cannotGoOnUntilCorrected(narrowed)) return '';
  const caps = cannotRunEntries(narrowed);
  const next = thenAdvance(caps[0]);
  const add = addMissingCodeWords(caps);
  return `${add !== undefined ? ` ${add}, ${next}.` : ''} If the workflow names the wrong ${missingCodeKind(caps)}: correct it and register it again, ${next.startsWith('call') ? 'then ' : ''}${next}.`;
}

/** A run_step entry for a step that cannot run (C82): refused before its claim, or a capability. */
function cannotRunEntries(narrowed: Narrowed | undefined): Unavailable[] {
  return (narrowed?.unavailable ?? []).filter(
    (u) =>
      u.verb === 'run_step' &&
      (u.code === 'refused_before_claim' || u.code === 'capability_missing'),
  );
}

/**
 * One refused step's own way out (F15, T-13, T-20 (v)), from its entry: a trust or precondition
 * refusal is corrected in the workflow; an input refusal is corrected in its schema (or its map),
 * and — when a run with other params could change the input — a new run with params that fit,
 * naming the param the map reads.
 */
function refusedStepWay(entry: Unavailable & { code: 'refused_before_claim' }): string {
  if (entry.facts.check !== 'input_schema') return 'correct the workflow and register it again';
  const start =
    entry.no_remedy?.cause === 'operator_command_untyped' && entry.no_remedy.command === 'start';
  const param = entry.facts.param !== undefined ? ` (its param '${entry.facts.param}')` : '';
  const lever = entry.remedy.some((w) => w.verb === 'run_step');
  if (!lever) {
    // the step consumes its input_map (#688): no caller input reaches it.
    return `${start ? `start a run with params that fit${param}, or ` : ''}correct its input_map or its input_schema and register the workflow again`;
  }
  return start
    ? `start a run with params that fit${param}, or correct its input_schema and register the workflow again`
    : 'the engine gives it no input, so correct its input_schema and register the workflow again';
}

/** #872 (b1) correction 1 (H3): at most this many refusal groups (clauses, ways) are said; the rest are counted. */
const REFUSAL_GROUPS_SHOWN = 10;

/** H3: what stands for a step's id where its refusal's own producer wrote it (never a step id). */
const STEP_SENTINEL = '\u0000';

/**
 * #872 (b1) correction 1 (H3): the group key of a step refused before its claim — from its
 * structured facts, never a replace-all of its id (a literal that equals an id stays). A
 * precondition: its check, the failed expression and the value it read. Any other check: its check
 * and its refusal text with ONLY its producer's own step-id insertion masked — an input refusal's
 * lead `Invalid input for step '<id>'` (core's `validateInputSchema`, kept by the mapped re-mint);
 * a trust refusal's finding words name no step (`buildTrustRefusal`'s `finding` surface).
 */
function refusalGroupKey(entry: Unavailable & { code: 'refused_before_claim' }): string {
  const { check, refusal, precondition, step } = entry.facts;
  if (check === 'precondition' && precondition !== undefined) {
    return JSON.stringify([check, precondition.expression, precondition.value]);
  }
  const lead = (id: string): string => `Invalid input for step '${id}'`;
  const masked =
    check === 'input_schema' && refusal.startsWith(lead(step))
      ? `${lead(STEP_SENTINEL)}${refusal.slice(lead(step).length)}`
      : refusal;
  return JSON.stringify([check, masked]);
}

/**
 * #872 (b1) correction 1 (H3): the steps refused before their claim, grouped by
 * {@link refusalGroupKey} in first-entry order.
 */
function refusalGroupsOf(
  entries: readonly Unavailable[],
): Array<Array<Unavailable & { code: 'refused_before_claim' }>> {
  const groups = new Map<string, Array<Unavailable & { code: 'refused_before_claim' }>>();
  for (const entry of entries) {
    if (entry.code !== 'refused_before_claim') continue;
    const key = refusalGroupKey(entry);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [entry]);
    else group.push(entry);
  }
  return [...groups.values()];
}

/**
 * H3: one group's sentence — its first entry's clause without its full stop, then the other steps
 * refused the same way (`(also 'b', 'c' and 97 more)`), then one full stop. One entry: its clause.
 */
function refusalGroupWords(
  group: ReadonlyArray<Unavailable & { code: 'refused_before_claim' }>,
): string {
  const clause = libraryCannotRunWords(group[0]!) ?? '';
  if (group.length === 1) return withFullStop(clause);
  const bare = clause.endsWith('.') ? clause.slice(0, -1) : clause;
  return `${bare} (also ${quotedNames(
    group.slice(1).map((entry) => entry.facts.step),
    2,
  )}).`;
}

/** When the run cannot go on until its workflow is corrected (C44, C51, C82): core's one predicate. */
function cannotGoOnWithRefusal(narrowed: Narrowed | undefined, ended: boolean): boolean {
  return !ended && narrowed !== undefined && cannotGoOnUntilCorrected(narrowed);
}

/**
 * What takes a run on after its workflow was corrected and registered again: `advance_run`, and first,
 * for a run that stays on its version (core's `move` way on the refused step), the move, which no tool
 * does.
 */
function thenAdvance(entry: Unavailable | undefined, on = ''): string {
  const move = entry?.remedy.find((w) => w.verb === 'move');
  return move?.verb === 'move'
    ? `have someone run \`realm run move ${move.run_id} --force\`, then call advance_run${on}`
    : `call advance_run${on}`;
}

/**
 * What a reply says before the ways back: that a step failed in the older code its run keeps
 * ({@link oldCodeSentence}), and that a program the workflow lists is another one now, or isn't there
 * ({@link programSentences}). Empty in every other case.
 */
export async function oldCodeTail(
  registry: ExtensionRegistry | undefined,
  definition: WorkflowDefinition,
  before: RunRecord,
  after: RunRecord | undefined,
  isStart = false,
): Promise<string> {
  const inDoor = (command: string): string => `, have someone run \`${command}\`.`;
  const said = await oldCodeSentence(registry, definition, before, after, inDoor);
  const programs = new Set([
    ...(isStart ? missingProgramLines(definition, before) : []),
    ...programSentences(registry, definition, before, after),
  ]);
  return [...(said !== undefined ? [said] : []), ...programs].map((one) => ` ${one}`).join('');
}

/**
 * The way out for a caller that speaks the tools (C51, C57): each refused step's own way, then the
 * run's. T-20 (i): when a way is a new run with params that fit, the run's way says that THIS run
 * stays open — advanced after a fix — or how to end it ("then, after a fix, call advance_run" read
 * as if it applied to the old run); otherwise the words are as before.
 */
function wayOutWords(narrowed: Narrowed): string {
  const refused = cannotRunEntries(narrowed).filter(
    (u): u is Unavailable & { code: 'refused_before_claim' } => u.code === 'refused_before_claim',
  );
  if (refused.every((u) => u.facts.check !== 'input_schema')) {
    const next = thenAdvance(refused[0]);
    return `Correct the workflow and register it again, ${next.startsWith('call') ? 'then ' : ''}${next}; or end the run with abandon_run.`;
  }
  // #872 (b1) correction 1 (H3): steps whose way has the same words share it — at most ten ways, in
  // first-entry order, each naming three steps and how many more; the steps of any further way are
  // counted, with where to read them.
  const byWay = new Map<string, string[]>();
  for (const u of refused) {
    const way = refusedStepWay(u);
    const steps = byWay.get(way);
    if (steps === undefined) byWay.set(way, [u.facts.step]);
    else steps.push(u.facts.step);
  }
  const groups = [...byWay.entries()];
  const later = groups.slice(REFUSAL_GROUPS_SHOWN).flatMap(([, steps]) => steps);
  const ways = [
    ...groups
      .slice(0, REFUSAL_GROUPS_SHOWN)
      .map(([way, steps]) => `for ${quotedNames(steps, 3)}, ${way}`),
    ...(later.length > 0
      ? [
          `for ${later.length} more ${later.length === 1 ? 'step' : 'steps'}, see engine_runnable and agent_refused in get_run_state`,
        ]
      : []),
  ].join('; ');
  const newRun = refused.some(
    (u) => u.no_remedy?.cause === 'operator_command_untyped' && u.no_remedy.command === 'start',
  );
  const run = newRun
    ? `this run stays open — after a fix, ${thenAdvance(refused[0], ' on it')}; or end it with abandon_run.`
    : `then, after a fix, ${thenAdvance(refused[0])}; or end the run with abandon_run.`;
  return `${ways.charAt(0).toUpperCase()}${ways.slice(1)}; ${run}`;
}

/**
 * The sentence of what comes next (decisions C34, C82, C103, C205, C207, C211): the open question
 * and the steps it holds, the agent's steps, the engine's owed work, each step that cannot run, and
 * — when the run cannot go on until its workflow is corrected — the way out; else, a step in flight
 * elsewhere (wait, then read the run), or that no step is ready.
 */
function nextSentence(narrowed: Narrowed | undefined, ended: boolean): string {
  const progress = agentProgressWays(narrowed);
  let sentence = '';
  const respond = progress.find((w): w is ForWay & WayOf<'respond'> => w.verb === 'respond');
  if (respond !== undefined) {
    const waiting = respond.holds;
    const waitingWords =
      waiting.length === 0
        ? ''
        : `; ${quoteList(waiting)} ${waiting.length === 1 ? 'waits' : 'wait'} for its answer`;
    sentence += ` Waiting on the question on step '${respond.step}' (choices: ${respond.choice.one_of.join(', ')}) — answer it with submit_human_response${waitingWords}.`;
  }
  // #627 W: a question handed to the person is waited on, never answered here (W-a3's words).
  const handedOff = respond === undefined ? handedOffWays(narrowed)[0] : undefined;
  if (handedOff !== undefined) sentence += ` ${handedOffOrientation(handedOff)}`;
  const steps = progress.filter((w): w is ForWay & WayOf<'run_step'> => w.verb === 'run_step');
  if (steps.length > 0) sentence += ` Ready for the agent: ${quoteList(steps.map((w) => w.step))}.`;
  const advance = progress.find((w): w is ForWay & WayOf<'advance'> => w.verb === 'advance');
  if (advance !== undefined) {
    const items = owedItems(advance);
    const expiry = advance.owed.find(
      (o): o is { expiry: { on_expiry: string } } & typeof o => 'expiry' in o,
    );
    const runs =
      expiry !== undefined
        ? 'expiry' in expiry && expiry.expiry.on_expiry === 'settle_default'
          ? `; then it runs what that leaves owed${OWED_UNTIL}`
          : ''
        : items.length === 1
          ? ''
          : `; it runs them${OWED_UNTIL}`;
    sentence += ` Owed to the engine: ${listWords(items, NAMES_SHOWN)} — call advance_run${runs}.`;
  }
  // #872 (a): the steps that cannot run for a capability are said once, in this door's one
  // capability sentence, in the place of the first of them (one step: its own clause). #872 (b1)
  // correction 1 (H3): steps refused before their claim the same way share one clause, said at its
  // first step's place — at most ten clauses; the steps of any further ones are counted in one
  // sentence, at the place of the first of them.
  const cannotRun = cannotRunEntries(narrowed);
  const groups = refusalGroupsOf(cannotRun);
  const groupAt = new Map<Unavailable, number>(groups.map((group, i) => [group[0]!, i]));
  let capabilitySaid = false;
  for (const entry of cannotRun) {
    if (entry.code === 'capability_missing') {
      if (!capabilitySaid) sentence += ` ${capabilityHintWords(cannotRun)}`;
      capabilitySaid = true;
      continue;
    }
    const at = groupAt.get(entry);
    if (at === undefined || at > REFUSAL_GROUPS_SHOWN) continue;
    if (at < REFUSAL_GROUPS_SHOWN) {
      sentence += ` ${refusalGroupWords(groups[at]!)}`;
      continue;
    }
    const later = groups.slice(REFUSAL_GROUPS_SHOWN).flatMap((group) => group);
    sentence += ` ${later.length} more ${later.length === 1 ? 'step' : 'steps'} cannot run: ${quotedNames(
      later.map((u) => u.facts.step),
      3,
    )}. See engine_runnable and agent_refused in get_run_state.`;
  }
  if (cannotGoOnWithRefusal(narrowed, ended) && narrowed !== undefined) {
    sentence += ` ${wayOutWords(narrowed)}`;
  }
  sentence += wrongNameWords(narrowed, ended);
  if (sentence.length > 0) return sentence;
  // #922 P2-1 (R13): each held step's state, grouped, from the one held-words table — an agent is
  // told to wait only for a step that can still finish.
  const held = heldOf(narrowed);
  if (held.length > 0 && narrowed !== undefined) {
    return ` No step is ready: ${heldAgentWords(held, narrowed.basis.store.persists_claims)}`;
  }
  return ' No step is ready.';
}

/**
 * The way clause of a by-name refusal whose reason names a question (C104), joined to core's reason
 * inside its sentence as before PR-0 (`… — answer it with submit_human_response.`); empty for every
 * other reason (what comes next follows as the next sentence).
 */
function withRefusalWayClause(
  hint: string,
  refusal: Unavailable,
  narrowed: Narrowed | undefined,
): string {
  if (refusal.code === 'held_elsewhere') return withHeldClause(hint, refusal, narrowed);
  // Amendment 16: a clause names the chain's END only when the agent can call it — never a way the
  // reply lists as unavailable (guardrail 7: the claim never exceeds its guard).
  const clause =
    (refusal.code === 'gated_step' || refusal.code === 'question_open') &&
    callableForAgent(narrowed, 'respond')
      ? ' — answer it with submit_human_response'
      : refusal.code === 'question_due' && callableForAgent(narrowed, 'advance')
        ? ' — call advance_run to carry it out'
        : '';
  return clause !== '' && hint.endsWith('.') ? `${hint.slice(0, -1)}${clause}.` : hint;
}

/**
 * #922 P2-1: a by-name refusal of a held step — core's reason (its state), then the state's clause,
 * joined inside its sentence: freeing a live claim always carries the "runs twice" warning (B,
 * b7f72a42). A step with no reclaim way (the call's own claim) gets no clause; on a store that keeps
 * no claims, that store's words. A past step whose rerun may not be safe adds the condition's sentence.
 */
function withHeldClause(
  hint: string,
  refusal: Unavailable & { code: 'held_elsewhere' },
  narrowed: Narrowed | undefined,
): string {
  if (narrowed === undefined || !hint.endsWith('.')) return hint;
  const persists = narrowed.basis.store.persists_claims;
  if (persists && !refusal.remedy.some((w) => w.verb === 'reclaim')) return hint;
  const state = heldWordsStateOf(refusal, persists);
  const rerun = heldIsPast(state) ? heldRerunOf(refusal) : undefined;
  const after = rerun !== undefined ? ` ${HELD_WORDS.rerun(rerun, false)}` : '';
  return `${hint.slice(0, -1)}${HELD_WORDS.clause(state)}.${after}`;
}

/** Whether the door rendered a way of this verb callable by the agent. */
function callableForAgent(narrowed: Narrowed | undefined, verb: ProgressVerb): boolean {
  return (narrowed?.ways ?? []).some((w) => w.verb === verb && w.for.includes('agent'));
}

/** The tail of an answer refused for its gate id (C118): the open question, or its due expiry. */
function gateMismatchTail(refusal: Unavailable, narrowed: Narrowed | undefined): string {
  const open = refusal.code === 'gate_not_open' ? refusal.facts.open_gate : undefined;
  if (open === undefined) return ' No question is open on this run.';
  const due = (narrowed?.unavailable ?? []).find(
    (u): u is Unavailable & { code: 'question_due' } =>
      u.verb === 'respond' && u.code === 'question_due',
  );
  if (due !== undefined) {
    // Amendment 16: advance is named only when the agent can call it (a failed load lists it).
    const act = callableForAgent(narrowed, 'advance')
      ? ` — call advance_run to carry out its declared ${due.facts.on_expiry}`
      : '';
    return ` The question on step '${due.facts.step}' (gate '${due.facts.gate_id}') can no longer be answered: its time is up${act}.`;
  }
  const answer = callableForAgent(narrowed, 'respond') ? ' — answer it as next_actions says' : '';
  return ` The open question is on step '${open.step}' (gate '${open.gate_id}')${answer}.`;
}

/**
 * The sentence an error's remedy adds (an answer, reading the run, the act). #627 W: a `respond`
 * remedy is narrowed by the door's one predicate — where the door hands questions to the person, it
 * is waited on (W-a3), never answered with a tool.
 */
function remedyWords(remedy: readonly WayOn[], replyRunId: string, host: McpHost): string {
  const handedOff = doorWithholdsAnswers(mcpDoorPolicy(host));
  return remedy
    .map((way) => {
      switch (way.verb) {
        case 'respond':
          return handedOff
            ? ` ${handedOffOrientation(way)}`
            : ` Answer it: submit_human_response {run_id: '${way.run_id}', gate_id: '${way.gate_id}', choice: <one of: ${way.choice.one_of.join(', ')}>}.`;
        case 'advance':
          return ` Call advance_run with run_id '${way.run_id}'.`;
        case 'inspect':
          return way.run_id === replyRunId ? '' : ` Read run '${way.run_id}' with get_run_state.`;
        case 'register':
          return ` ${registerWords(way, host)}`;
        case 'move':
          return ` ${moveWords(way)}`;
        default:
          return '';
      }
    })
    .join('');
}

/** The reply's `context_hint`: what happened (core's), then the door's words of what comes next. */
function hintOf(
  reply: EngineReply,
  narrowed: Narrowed | undefined,
  ended: boolean,
  host: McpHost,
): string {
  let hint = reply.context_hint;
  const refusal = reply.refusal;
  if (refusal !== undefined && refusal.code === 'gate_not_open') {
    return hint + gateMismatchTail(refusal, narrowed);
  }
  if (refusal !== undefined && reply.status === 'blocked' && reply.names_next === true) {
    // decision C104: the refusal's own way, then — unless the run ended or a question is open —
    // what comes next, without repeating "No step is ready".
    hint = withRefusalWayClause(hint, refusal, narrowed);
    const question =
      (narrowed?.ways ?? []).some((w) => w.verb === 'respond') ||
      (narrowed?.unavailable ?? []).some((u) => u.verb === 'respond');
    const tail = ended || question ? '' : nextSentence(narrowed, ended);
    return tail.startsWith(' No step is ready') ? hint : hint + tail;
  }
  if (
    refusal !== undefined &&
    refusal.code === 'refused_before_claim' &&
    refusal.step === reply.command &&
    cannotGoOnWithRefusal(narrowed, ended) &&
    narrowed !== undefined
  ) {
    // C66, #688: a by-name refusal the caller cannot change ends with the person's way out. #729 Q3
    // correction 1 (the architect's ruling, Amendment 16's chain law): an input refusal's own
    // `run_step` lever would withhold it only when THIS caller may take that lever. At this door it
    // never may: the operator's lever rides `elsewhere`, never the agent's ways, so no input refusal
    // withholds the way out here and the assistant is always told the end of the chain. (#729 PR-3
    // ride-along: the sub-clause that tested for an agent-side lever could never hold, and is gone.)
    hint += ` ${wayOutWords(narrowed)}`;
  }
  if (reply.names_next === true) {
    const next = ended
      ? ` Call get_run_state with run_id '${reply.run_id}' to retrieve the full evidence record.`
      : nextSentence(narrowed, ended);
    // decision C25: a loop's race clauses end the hint, after what comes next — as before PR-0.
    const races = raceClausesOf(reply.races ?? []);
    hint =
      races !== '' && hint.endsWith(races)
        ? `${hint.slice(0, hint.length - races.length)}${next}${races}`
        : hint + next;
  }
  if (reply.status === 'error' && refusal === undefined && reply.error !== undefined) {
    hint += remedyWords(reply.error.remedy, reply.run_id, host);
  }
  // issue #729 (the Q3 unit, C1; R3): a step this program lacks the code for failed at its dispatch —
  // core says what is so (blocked, not terminated); the way out is this door's, in its one producer
  // of the capability words (the words `advance_run`'s reply prints for the same step).
  if (reply.status === 'error' && reply.stopped_step !== undefined) {
    const blocked = reply.unavailable.find(
      (u) =>
        u.verb === 'run_step' && u.step === reply.stopped_step && u.code === 'capability_missing',
    );
    // #872 (a) correction 1 (C5): the attempted step's own clause when it is the only step that
    // cannot run here; with two or more, the one sentence that counts them all (the attempted step
    // among them), so the agent learns the whole set from the first attempt.
    if (blocked !== undefined) {
      hint += ` ${capabilityHintWords(reply.unavailable)}${wrongNameWords(narrowed, ended)}`;
    }
  }
  return hint;
}

/** `blocked_reason.suggestion` (C94, C104, C136, C149), from the refusal and the rendered list. */
function suggestionOf(
  reply: EngineReply,
  progress: readonly ForWay[],
  narrowed: Narrowed | undefined,
): string {
  const refusal = reply.refusal;
  if (refusal?.code === 'refused_before_claim' && refusal.facts.precondition !== undefined) {
    // E1 (b): the value read, through the one escaped, bounded value renderer.
    const p = refusal.facts.precondition;
    return `Precondition failed: '${p.expression}'. Resolved value: ${p.value}.`;
  }
  if (reply.error_code === 'STATE_STEP_ALREADY_CLAIMED') {
    return 'Step is already in progress. Wait for it to complete.';
  }
  const handedOff = handedOffWays(narrowed)[0];
  if (progress.length === 0 && handedOff !== undefined && presentWays(narrowed).length === 0) {
    // #627 W (W-a5): only the await entry remains.
    return `Nothing can be called now: the question on step '${handedOff.step}' is answered outside this conversation, as next_actions says.`;
  }
  if (progress.length === 0) return 'No other step can be called now.';
  if (progress.some((w) => w.verb === 'respond')) {
    return 'Answer the open question first, as next_actions says.';
  }
  const steps = progress.some((w) => w.verb === 'run_step');
  if (!steps) return 'Call advance_run, as next_actions says.';
  if (progress.some((w) => w.verb === 'advance')) {
    return 'Call one of the steps indicated in next_actions, or advance_run, instead.';
  }
  return 'Call one of the steps indicated in next_actions instead.';
}

/** The wire's `error_details` (Amendments 9, 11): the code's typed facts where it has them, else `details`. */
function errorDetailsOf(reply: EngineReply): Record<string, unknown> | undefined {
  if (reply.error?.facts !== undefined)
    return reply.error.facts as unknown as Record<string, unknown>;
  return reply.error_details;
}

// ─── The one composition ────────────────────────────────────────────────────────────────────────

/** What `renderReply` returns: the envelope, and the block addressed to the person, when there is one. */
export interface RenderedReply {
  envelope: McpEnvelope;
  /** P-6: the text of the content block addressed to the person (`audience: ["user"]`). */
  person?: string;
}

/**
 * The MCP door's ONE composition of a reply (PR0-CONTRACT §5): `next_actions` from the progress ways
 * whose `for` holds the agent; `also` (reading, ending the run); `elsewhere` entries for the ways
 * this door cannot enact; `agent_action` by core's ordered table (D-8); `poll_after_ms`/`until` on an
 * `await` reply (P-2); `blocked_reason.suggestion` and the way sentence from the rendered list; and
 * the person block with an operator's commands, only when the launching door injected an operator
 * route (P-6). One egress assertion at the exit: no claim token outside the opening reply's answer.
 */
export function renderReply(replyIn: EngineReply, hostIn: McpHost): RenderedReply {
  // Gap 2, unit (iv-a2-i): under `hidden`, a refused step's precondition that read a failure message
  // is composed from core's shaped twins (its value and its sentence), everywhere the reply says it.
  const swapped = hostIn.failureText === 'hidden' ? preconditionsHidingFailureText(replyIn) : [];
  const reply = swapped.length > 0 ? withSwappedPreconditions(replyIn) : replyIn;
  // #819 correction 1 (02 W1): whether the reply's own question has text to show
  const host: McpHost =
    reply.gate !== undefined && reply.gate.display === undefined
      ? { ...hostIn, replyGateWithoutDisplay: true }
      : hostIn;
  const narrowed = narrowReply(reply, host);
  const progress = agentProgressWays(narrowed);
  // #715 (b) (03 §C, D6-71): the pace from the record's deadlines, at the reply's one reading — its
  // `until` keys each await entry's clause (Amendment 12b), so it is the one the reply carries.
  const asOf = narrowed !== undefined ? parseStamp(narrowed.basis.as_of) : undefined;
  const paceAtReading = paceOf(narrowed, asOf !== undefined ? new Date(asOf) : undefined);
  const next_actions = nextActionsOf(narrowed, reply.basis, host, paceAtReading.until);
  // #627 W: an await entry is paced wherever it renders — on a `confirm_required` reply too, whose
  // `agent_action` D-8 leaves unset (its text tells the agent to wait poll_after_ms).
  const awaits = handedOffWays(narrowed).length > 0;
  const also = (narrowed?.ways ?? [])
    .filter((w) => (w.verb === 'inspect' || w.verb === 'abandon') && forAgent(w))
    .map((w) => ({ verb: w.verb as 'inspect' | 'abandon', ...renderWay(w, reply.basis, host)! }));
  const elsewhereEntries = elsewhereEntriesOf(narrowed);
  const elsewhere = elsewhereOf(elsewhereEntries, host, narrowed);
  const ended = reply.run_phase !== undefined && TERMINAL_PHASES.has(reply.run_phase);
  const rendered = renderedListOf(reply, narrowed, progress);
  const agentAction = agentActionOf(reply.intrinsic_action, reply.reply_kind, rendered);
  const paced = agentAction === 'await' || awaits;
  const pace = paced ? paceAtReading : undefined;
  const details = errorDetailsOf(reply);
  const {
    ways: _ways,
    unavailable: _unavailable,
    error,
    intrinsic_action: _intrinsic,
    reply_kind: _kind,
    refusal: _refusal,
    names_next: _next,
    blocked_reason,
    error_details: _details,
    gate,
    own_act,
    ...rest
  } = reply;
  const envelope: McpEnvelope = {
    ...rest,
    ...(details !== undefined ? { error_details: details } : {}),
    ...(agentAction !== undefined ? { agent_action: agentAction } : {}),
    context_hint: hintOf(reply, narrowed, ended, host),
    next_actions,
    ...(also.length > 0 ? { also } : {}),
    ...(elsewhere.length > 0 ? { elsewhere } : {}),
    ...(pace !== undefined
      ? {
          poll_after_ms: pace.poll_after_ms,
          poll_reason: pace.poll_reason,
          ...(pace.until !== undefined ? { until: pace.until } : {}),
        }
      : {}),
    ...(error?.about !== undefined ? { error: { about: error.about } } : {}),
    // #625 A1a: the act's own evidence stays with library callers, as `data` and `evidence` do.
    ...(own_act !== undefined ? { own_act: { command: own_act.command, recorded: true } } : {}),
    ...(blocked_reason !== undefined
      ? {
          // #872 (b1) correction 1 (H6): at most ten eligible steps, then the exact count left out.
          blocked_reason: {
            eligible_steps: blocked_reason.eligible_steps.slice(0, NAMES_SHOWN),
            ...(blocked_reason.eligible_steps.length > NAMES_SHOWN
              ? { eligible_steps_more: blocked_reason.eligible_steps.length - NAMES_SHOWN }
              : {}),
            suggestion: suggestionOf(reply, progress, narrowed),
          },
        }
      : {}),
    ...(gate !== undefined ? { gate: withAuthorLabel(gate) } : {}),
  };
  if (tokenStrayed(envelope, narrowed)) return heldBackReply(reply, host);
  // Gap 2, unit (iv-b2a): under `hidden`, the text core marked as a failure's words, shaped where it
  // stands, after every other part of the envelope is composed (the hint's tails included).
  const shown =
    host.failureText === 'hidden'
      ? withCopiesShaped(hidingFailureText(reply, envelope), reply, swapped)
      : envelope;
  const person = [
    personBlockOf(elsewhereEntries, reply.basis, host, narrowed),
    cutWayOf(reply, host),
  ]
    .filter((part): part is string => part !== undefined)
    .join('\n');
  return { envelope: shown, ...(person !== '' ? { person } : {}) };
}

/**
 * Gap 2, unit (iv-b2a): `envelope` with the text core marked on `reply` (`failureTextMarkOf`) shown
 * as its shape, each field only while it still holds the marked text: `errors[0]` while it equals
 * core's message; `error_details` while the reply carries the marked details object (or its error's
 * own facts); in `context_hint`, the abort's span alone, everything around it kept. The shaped
 * top-level paths ride the envelope under {@link FAILURE_TEXT_SHAPED}, for the receipt.
 */
function hidingFailureText(reply: EngineReply, envelope: McpEnvelope): McpEnvelope {
  const mark = failureTextMarkOf(reply);
  if (mark === undefined) return envelope;
  const paths: string[] = [];
  let next: McpEnvelope = envelope;
  if (mark.message !== undefined && envelope.errors[0] === mark.message) {
    next = { ...next, errors: [failureTextShape(mark.message), ...envelope.errors.slice(1)] };
    paths.push('errors');
  }
  const details = envelope.error_details;
  const facts = reply.error?.facts as unknown;
  if (details !== undefined && (details === mark.details?.object || details === facts)) {
    const words = details === mark.details?.object ? mark.details.words : 'failing_code';
    next = { ...next, error_details: detailsHidingFailureText(details, words) };
    paths.push('error_details');
  }
  const hint = next.context_hint;
  const at = mark.abort !== undefined ? hint.indexOf(mark.abort.text) : -1;
  if (mark.abort !== undefined && at >= 0) {
    next = {
      ...next,
      context_hint: `${hint.slice(0, at)}${mark.abort.shaped}${hint.slice(at + mark.abort.text.length)}`,
    };
    paths.push('context_hint');
  }
  if (paths.length === 0) return next;
  const marked: McpEnvelope & { [FAILURE_TEXT_SHAPED]?: readonly string[] } = {
    ...next,
    [FAILURE_TEXT_SHAPED]: paths,
  };
  return marked;
}

/** Gap 2, unit (iv-a2-i): the shaped values of the refused steps' preconditions in `reply` that
 *  read a failure message (core's twins), in the order the reply holds them. */
function preconditionsHidingFailureText(reply: EngineReply): string[] {
  const entries = [
    ...(reply.refusal !== undefined ? [reply.refusal] : []),
    ...(reply.unavailable ?? []),
  ];
  return entries.flatMap((u) => {
    if (u.code !== 'refused_before_claim') return [];
    const shaped = withPreconditionHidingFailureText(u.facts);
    return shaped?.precondition !== undefined ? [shaped.precondition.value] : [];
  });
}

/** Gap 2, unit (iv-a2-i): whether `text` holds one of the shaped values swapped into its reply, so
 *  its path is listed in the receipt. */
export function holdsShapedValue(text: string | undefined, swapped: readonly string[]): boolean {
  return text !== undefined && swapped.some((value) => text.includes(value));
}

/** `entry` with its precondition's shaped twins, when core noted them; else `entry` itself. */
function swappedEntry(entry: Unavailable): Unavailable {
  if (entry.code !== 'refused_before_claim') return entry;
  const facts = withPreconditionHidingFailureText(entry.facts);
  return facts !== undefined ? { ...entry, facts } : entry;
}

/** `reply` with every refused step's precondition swapped for core's shaped twins. */
function withSwappedPreconditions(reply: EngineReply): EngineReply {
  return {
    ...reply,
    ...(reply.refusal !== undefined ? { refusal: swappedEntry(reply.refusal) } : {}),
    ...(reply.unavailable !== undefined
      ? { unavailable: reply.unavailable.map(swappedEntry) }
      : {}),
  };
}

/**
 * Gap 2, unit (iv-a2-i): `envelope` with the paths of the copies of a failure's message it shows as
 * their shape added for the receipt: the gated step's instructions core shaped (`gate.agent_hint`),
 * the question core showed as its twin (`gate.display`, unit (iv-a2-ii)),
 * and the fields composed from a swapped precondition (`blocked_reason.suggestion`, `context_hint`)
 * while they hold its shaped value. A `run_step` entry's prompt is listed by `toolContentOf`.
 */
function withCopiesShaped(
  envelope: McpEnvelope,
  reply: EngineReply,
  swapped: readonly string[],
): McpEnvelope {
  const holds = (text: string | undefined): boolean => holdsShapedValue(text, swapped);
  const paths = [
    ...(holdsShapedFailureMessage(reply.gate) && envelope.gate?.agent_hint !== undefined
      ? ['gate.agent_hint']
      : []),
    // Unit (iv-a2-ii): the question core showed as its twin, or as its whole shape.
    ...(holdsShapedQuestion(reply.gate) && envelope.gate?.display !== undefined
      ? ['gate.display']
      : []),
    ...(holds(envelope.blocked_reason?.suggestion) ? ['blocked_reason.suggestion'] : []),
    ...(holds(envelope.context_hint) ? ['context_hint'] : []),
  ];
  if (paths.length === 0) return envelope;
  const before: McpEnvelope & { [FAILURE_TEXT_SHAPED]?: readonly string[] } = envelope;
  const marked: McpEnvelope & { [FAILURE_TEXT_SHAPED]?: readonly string[] } = {
    ...envelope,
    [FAILURE_TEXT_SHAPED]: [...(before[FAILURE_TEXT_SHAPED] ?? []), ...paths],
  };
  return marked;
}

/**
 * Gap 2, unit (iv-b2a): a failed step's `error_details` with its failure's words as their shape, every
 * key kept. `last_error` (details core minted: the retry wrap's, a model failure's): only `lastError`
 * is. `failing_code` (the failing code's own, Realm's own on that path included): a number in
 * `status` or `retry_after` stays; every other value is shown as its shape (fail closed).
 */
function detailsHidingFailureText(
  details: Readonly<Record<string, unknown>>,
  words: 'last_error' | 'failing_code',
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(details).map(([key, value]) => {
      if (words === 'last_error') return [key, key === 'lastError' ? shapeOf(value) : value];
      const kept = (key === 'status' || key === 'retry_after') && typeof value === 'number';
      return [key, kept ? value : shapeOf(value)];
    }),
  );
}

/**
 * #729 PR-4 (C6 (d)): when the reply's question was cut when it opened (its stored text ends with the
 * cut sentence), the way to the step's whole output — the `inspect` way through the injected operator
 * route — for the block addressed to the person only, never the agent's text. None without a route.
 */
function cutWayOf(reply: EngineReply, host: McpHost): string | undefined {
  const display = reply.gate?.display;
  if (host.operatorRoute === undefined || display === undefined || !endsWithCutSentence(display)) {
    return undefined;
  }
  const way: InspectWay = { verb: 'inspect', conditions: [], run_id: reply.run_id };
  const command = host.operatorRoute.render(way, reply.basis);
  return command === null
    ? undefined
    : `This question was cut when it opened. The step's whole output, the operator's command: ${command}`;
}

/**
 * #627 W (F31, W-t1): the gate's `agent_hint` is the workflow author's text (the gated step's
 * `instructions`), forwarded marked as the author's under every answers value.
 */
function withAuthorLabel(gate: GateInfo): GateInfo {
  return gate.agent_hint !== undefined
    ? { ...gate, agent_hint: `${AUTHOR_TEXT_LABEL} ${gate.agent_hint}` }
    : gate;
}

/**
 * #627 W (W-e1, W-e2): the reply Realm returns in place of one that would have carried a claim token
 * it never sends — the egress assertion's outcome, no longer a throw. It says whether the call wrote
 * only where the reply shows it: a `respond` way with `proof` is carried only by the reply whose own
 * call opened the question (a write, at `run_version`); otherwise it claims neither. The log line
 * names the tool and the run, never the token.
 */
function heldBackReply(reply: EngineReply, host: McpHost): RenderedReply {
  const opened = reply.ways.some((w) => w.verb === 'respond' && w.proof !== undefined);
  // Correction 1 (E4): W-e1's two arms — the opening reply's write, or a read whose version is
  // unchanged; otherwise neither is claimed.
  const wrote = opened
    ? ` and changed the run (version ${reply.run_version})`
    : host.readVersion !== undefined && host.readVersion === reply.run_version
      ? '; it changed nothing'
      : '';
  // Correction 1 (E4): the clause by row — "a question this session cannot answer" only where the
  // door withholds answers; elsewhere the token strayed outside the opening reply's answer.
  const withholds = doorWithholdsAnswers(mcpDoorPolicy(host));
  const where = withholds
    ? 'for a question this session cannot answer, which this server never sends'
    : 'outside the answer instruction of the reply that opened the question';
  console.error(
    `realm: held back a ${reply.command} reply for run ${reply.run_id}: it carried a claim_token ${withholds ? 'on a handed-off question' : 'outside the answer instruction of the reply that opened the question'}. This is a bug in Realm or in the program embedding it; please report it with this line.`,
  );
  return {
    envelope: {
      command: reply.command,
      run_id: reply.run_id,
      run_version: reply.run_version,
      status: 'error',
      data: {},
      evidence: [],
      // #828 unit 3b: the call ran — a step it ran in place of a built-in is still said.
      warnings: replacedBuiltInLinesIn(reply.warnings, reply.replaced_built_ins),
      ...(reply.replaced_built_ins !== undefined
        ? { replaced_built_ins: reply.replaced_built_ins }
        : {}),
      errors: [],
      error_code: 'ENGINE_INTERNAL',
      agent_action: 'report_to_user',
      retryable: false,
      context_hint: `Realm held back this reply: it carried a claim token ${where}. The call itself ran${wrote}. This is a fault in Realm or in the program that embeds it, and it was logged. Do not repeat this call: tell the user, and call get_run_state to see where the run stands.`,
      next_actions: [],
    },
  };
}

/**
 * P-6: the block addressed to the person — each operator way with the command that enacts it, from
 * the injected operator route. None without a route, and none when no way has a command.
 */
function personBlockOf(
  entries: readonly Unavailable[],
  basis: Basis | undefined,
  host: McpHost,
  narrowed: Narrowed | undefined,
): string | undefined {
  const route = host.operatorRoute;
  if (route === undefined) return undefined;
  const { shown, more } = boundedElsewhere(entries);
  const lines = shown
    .map((u) => {
      const way = u.remedy[0];
      if (way === undefined || !WAY_PARTIES[way.verb].includes('operator')) return undefined;
      const command = route.render(way, basis);
      return command === null
        ? undefined
        : `${elsewhereWords(u, host, narrowed)} The operator's command: ${command}`;
    })
    .filter((line): line is string => line !== undefined);
  const inspect = more !== undefined ? route.render(more.inspect, basis) : null;
  if (more !== undefined && inspect !== null) {
    lines.push(`and ${moreHeld(more.count)} — ${inspect} lists them.`);
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/**
 * A-17's egress assertion, as it checks: a claim token is never in the gate object, never on an
 * `also` entry, and — on a reply whose own call did not open the question for the agent — never on
 * any `next_actions` entry. On the opening reply (a `respond` way with its `proof`, for the agent) it
 * does not check which `next_actions` entry carries the token (correction 2, 8.6 (b)). The opening
 * reply is read from the NARROWED ways: on a row that hands the question to the person (#627 W) the
 * agent has no `respond`, so there is no opening reply and any carrier strays (W's guard). True when
 * a token strayed; the reply is then held back (W-e1).
 *
 * Correction 1 (E5): the two carriers W had added beside PR-0's are gone — an await entry never
 * copies `proof` (`awaitEntryOf`), and only a `respond` way carries one, so neither could fire.
 * Exported for the cell that pins the narrowed opening on a constructed envelope.
 */
export function tokenStrayed(envelope: McpEnvelope, narrowed: Narrowed | undefined): boolean {
  const opening = (narrowed?.ways ?? []).some(
    (w) => w.verb === 'respond' && w.proof !== undefined && forAgent(w),
  );
  const carries = (a: McpNextAction): boolean =>
    a.instruction !== null && 'claim_token' in a.instruction.params;
  const carriers = envelope.next_actions.filter(carries);
  return (
    (envelope.gate !== undefined && 'claim_token' in (envelope.gate as object)) ||
    (envelope.also ?? []).some(carries) ||
    (!opening && carriers.length > 0)
  );
}

// ─── Replies that are not an engine reply ───────────────────────────────────────────────────────

/** The rendered `next_actions`, `also` and `elsewhere` of one composition, for a view that is not a reply. */
export function renderWaysOf(
  composed: Pick<EngineReply, 'ways' | 'unavailable' | 'basis'>,
  host: McpHost,
): {
  narrowed: Narrowed | undefined;
  next_actions: McpNextAction[];
  also: McpAlsoEntry[];
  elsewhere: McpElsewhereEntry[];
  rendered: RenderedList;
  /** #715 (b) (03 §C): the pace an `await` read gets, at the composition's reading (`basis.as_of`). */
  pace: Pace;
  person?: string;
  next_sentence: string;
  /** Gap 2, unit (iv-a2-i), correction 1: the shaped values of the refused steps' preconditions
   *  swapped in under `hidden` ({@link holdsShapedValue} tells a caller which text holds one). */
  swapped: readonly string[];
} {
  const built = {
    ...composed,
    command: 'get_run_state',
    run_id: '',
    run_version: 0,
    status: 'ok',
    reply_kind: 'ok',
    data: {},
    evidence: [],
    warnings: [],
    errors: [],
    context_hint: '',
  } as EngineReply;
  // Gap 2, unit (iv-a2-i), correction 1: under `hidden`, the one swap `renderReply` makes, before
  // narrowing, so the sentence of what comes next says core's shaped twins too.
  const swapped = host.failureText === 'hidden' ? preconditionsHidingFailureText(built) : [];
  const reply = swapped.length > 0 ? withSwappedPreconditions(built) : built;
  const narrowed = narrowReply(reply, host);
  const progress = agentProgressWays(narrowed);
  // #715 (b) (03 §C; Amendment 12b): the pace at the composition's reading (`basis.as_of`); its
  // `until` keys each await entry's clause.
  const asOf = composed.basis !== undefined ? parseStamp(composed.basis.as_of) : undefined;
  const pace = paceOf(narrowed, asOf !== undefined ? new Date(asOf) : undefined);
  const next_actions = nextActionsOf(narrowed, composed.basis, host, pace.until);
  const also = (narrowed?.ways ?? [])
    .filter((w) => (w.verb === 'inspect' || w.verb === 'abandon') && forAgent(w))
    .map((w) => ({
      verb: w.verb as 'inspect' | 'abandon',
      ...renderWay(w, composed.basis, host)!,
    }));
  const elsewhereEntries = elsewhereEntriesOf(narrowed);
  const elsewhere = elsewhereOf(elsewhereEntries, host, narrowed);
  const rendered = renderedListOf(reply, narrowed, progress);
  const person = personBlockOf(elsewhereEntries, composed.basis, host, narrowed);
  return {
    narrowed,
    next_actions,
    also,
    elsewhere,
    rendered,
    pace,
    ...(person !== undefined ? { person } : {}),
    next_sentence: nextSentence(narrowed, false),
    swapped,
  };
}

/**
 * P-6: the person block rides a handler's reply under this symbol — never serialized (JSON ignores
 * symbol keys), so a handler can return the envelope and its tool wrapper still finds the block.
 */
export const PERSON_BLOCK: unique symbol = Symbol('realm.mcp.person_block');

/**
 * #872 (b1): a reply's plan rides it under this symbol — never serialized, and kept by object spread
 * (an own enumerable symbol key), so every `{ ...mcpReplyOf(rendered), … }` still carries it to
 * {@link toolContentOf}. Attached by {@link mcpReplyOf} for every envelope reply.
 */
export const REPLY_PLAN: unique symbol = Symbol('realm.mcp.reply_plan');

/**
 * Gap 2, unit (iv-b1): the dotted paths of the fields a composer showed as their shape under the
 * door's failure-text setting `hidden` ride its reply under this symbol — never serialized, kept by
 * object spread. {@link toolContentOf} hands them to the walk, which lists each it meets in the
 * receipt's `shaped` and says `failure_text: 'withheld'`; the walk shapes nothing more.
 */
export const FAILURE_TEXT_SHAPED: unique symbol = Symbol('realm.mcp.failure_text_shaped');

/** A handler's reply: the envelope, the person block when there is one, and its plan. */
export type WithPersonBlock<T> = T & {
  [PERSON_BLOCK]?: string;
  [REPLY_PLAN]?: ReplyPlan;
  [FAILURE_TEXT_SHAPED]?: readonly string[];
};

/** The envelope of a rendered reply, carrying its person block under {@link PERSON_BLOCK}. */
/**
 * A rendered reply with sentences a tool adds after the door's own next sentence (decisions C205,
 * C211: the ended run's ways back in; `start_run`'s supersede sentence) — the order the reply had
 * before #729 PR-0, when the next sentence was core's and these followed it.
 */
export function withHintTail(rendered: RenderedReply, tail: string): RenderedReply {
  if (tail === '') return rendered;
  const hint = rendered.envelope.context_hint;
  return {
    ...rendered,
    envelope: {
      ...rendered.envelope,
      context_hint: hint.length > 0 ? `${hint}${tail}` : tail.trimStart(),
    },
  };
}

export function mcpReplyOf(rendered: RenderedReply): WithPersonBlock<McpEnvelope> {
  // #872 (b1): every envelope reply carries the envelope's plan — `next_actions` beyond the first.
  return {
    ...rendered.envelope,
    [REPLY_PLAN]: ENVELOPE_PLAN,
    ...(rendered.person !== undefined ? { [PERSON_BLOCK]: rendered.person } : {}),
  };
}

// ─── The disclosure step (#729 PR-3; RECORD 01 #9, #10; D3/03) ──────────────────────────────────
//
// Every reply leaves through {@link toolContentOf}, which walks it by its class table with the
// reply's disclosure set, adds the `disclosure` receipt and serializes it. Every reshaping
// (`withHintTail`, the spreads, abandon's respread) happens before it; after the walk, only #916's
// ceiling adds its overflow line (`withOverflowLine`) to a walked reply. The library's `handle*`
// results stay raw (D9): only this door masks.

/** How a reply field reaches the agent (#729 PR-0, A-13): the envelope table's second column. */
export type ReplyRoute =
  | { mcp: 'published' }
  | { mcp: 'rendered'; into: readonly string[] }
  | { mcp: 'withheld'; reason: string };

/** One row of the envelope table: the field's disclosure class, and its route where PR-0 gave one. */
export interface EnvelopeRow {
  readonly class: DisclosureClass;
  readonly route?: ReplyRoute;
}

/** Caching 3-B (B3): `stable_prefix`'s leaves are Realm's own facts — a count, a closed word, a
 *  digest of text in which every hidden value is already replaced (no `deriveOf` row: MA 1's ruling,
 *  C3). */
const STABLE_PREFIX_TABLE = {
  // A count Realm computes (the head's length): its producer is `count`, which the producers entry
  // cannot name — `FactProducers` takes one only for a row that can hold a string.
  chars: 'fact',
  unit: 'fact',
  sha256: 'fact',
} as const satisfies Record<keyof McpStablePrefix, DisclosureClass>;

export const NEXT_ACTION_TABLE = {
  instruction: 'fact',
  // #627 W: an await entry's facts — the run, the gate, the step, its choices, its deadline.
  awaiting: 'fact',
  human_readable: 'fact',
  orientation: 'fact',
  input_schema: 'fact',
  // The template-resolved step prompt carries the run's values (D1 §3.3: the brief, every tier).
  prompt: 'value',
  // Caching 3-B (B3): computed by `toolContentOf` from the disclosed head, before the walk.
  stable_prefix: { nested: STABLE_PREFIX_TABLE },
} as const satisfies Record<keyof McpNextAction, DisclosureClass>;

export const ALSO_TABLE = {
  ...NEXT_ACTION_TABLE,
  verb: 'fact',
} as const satisfies Record<keyof McpAlsoEntry, DisclosureClass>;

/** #729 PR-3 correction 2 (G4): who settled a question. A name the answerer gave is their own text,
 *  not a word from a closed set: a diagnostic copy. */
export const OUTCOME_BY_TABLE = {
  kind: 'fact',
  name: 'bounded',
  // #729 PR-6a (B2 (2)): why the winner's stated name is not shown — realm's own word.
  name_absent: 'fact',
  // #603 A3b: the account the channel reported is text from outside, bounded as a stated name is —
  // never a fact; why it is not shown is realm's own word.
  account: 'bounded',
  account_absent: 'fact',
  basis: 'fact',
  cause: 'fact',
  step: 'fact',
} as const satisfies Record<keyof Merged<Outcome['by']>, DisclosureClass>;

/** G4: a question's outcome, field by field: realm's words, the author's choice and step, times. */
export const OUTCOME_TABLE = {
  choice: 'fact',
  // #729 PR-6a (B2 (1)): this call's own choice, as the caller sent it — bounded, like `by.name`.
  attempted_choice: 'bounded',
  by: { nested: OUTCOME_BY_TABLE },
  at: 'fact',
  step: 'fact',
  expiry: 'fact',
  attempted: 'fact',
  via: 'fact',
} as const satisfies Record<keyof Outcome, DisclosureClass>;

/**
 * #625 PR-2b A2a: who answered an answer reply's question. The name is the answerer's own text — a
 * stated name, bounded as `outcome.by.name` is; how it is known and why there is none are realm's
 * own words.
 */
export const GATE_CLAIM_ANSWERED_BY_TABLE = {
  by: 'bounded',
  by_source: 'fact',
  absent_cause: 'fact',
} as const satisfies Record<
  keyof Merged<NonNullable<NonNullable<EngineReply['gate_claim']>['answered_by']>>,
  DisclosureClass
>;

/**
 * #625 PR-2b A2a: an answer reply's `gate_claim`, field by field — realm's own words and the programs'
 * names (facts, as the row was before), and who answered ({@link GATE_CLAIM_ANSWERED_BY_TABLE}).
 */
export const GATE_CLAIM_TABLE = {
  proof: 'fact',
  cause: 'fact',
  opened_by: 'fact',
  carried_on: 'fact',
  not_carried_on_because: 'fact',
  chain_stopped: 'fact',
  continued_by: 'fact',
  answered_by: { nested: GATE_CLAIM_ANSWERED_BY_TABLE },
} as const satisfies Record<keyof NonNullable<EngineReply['gate_claim']>, DisclosureClass>;

/**
 * #828 unit 3b: one `replaced_built_ins` entry, field by field — the step and the built-in's name are
 * the workflow's own names (facts), the kind Realm's own word — so a driver whose values are withheld
 * still sees which built-in was replaced, while the `warnings` line naming the code arrives as its shape.
 */
const REPLACED_BUILT_IN_TABLE = {
  step: 'fact',
  kind: ownWordsRow(STEP_CODE_KINDS),
  name: 'fact',
} as const satisfies Record<
  keyof NonNullable<EngineReply['replaced_built_ins']>[number],
  DisclosureClass
>;

/** The MCP envelope's rows: what the agent reads, field by field. */
export const MCP_ENVELOPE_ROWS = {
  command: { class: 'fact' },
  run_id: { class: 'fact' },
  run_version: { class: 'fact' },
  status: { class: 'fact' },
  data: { class: 'value' },
  evidence: { class: { nested: EVIDENCE_TABLE } },
  warnings: { class: 'bounded' },
  diagnostics: { class: 'bounded' },
  errors: { class: 'bounded' },
  error_code: { class: 'fact' },
  error_details: { class: 'bounded' },
  retry_after: { class: 'fact' },
  // #627 W: a refusal that a retry cannot fix says so (`false`).
  retryable: { class: 'fact' },
  context_hint: { class: 'bounded' },
  run_phase: { class: 'fact' },
  basis: { class: 'fact', route: { mcp: 'published' } },
  outcome: { class: { nested: OUTCOME_TABLE }, route: { mcp: 'published' } },
  races: { class: 'fact', route: { mcp: 'published' } },
  expiry: { class: 'fact', route: { mcp: 'published' } },
  chained_auto_steps: { class: 'fact' },
  // #828 unit 3b: published as data; no plan part and no `_more` row — like `warnings`, it is never
  // cut (at most one entry per step of the workflow).
  replaced_built_ins: { class: { nested: REPLACED_BUILT_IN_TABLE }, route: { mcp: 'published' } },
  adopted_own: { class: 'fact' },
  adopted_anonymous: { class: 'fact' },
  preserved_foreign: { class: 'fact' },
  settled_by_default: { class: 'fact' },
  defaulted_steps: { class: 'fact' },
  guards: { class: 'fact' },
  // #872 (b1) correction 1 (H6): counts the reply ceiling left out (numbers: no F5 producer).
  defaulted_steps_more: { class: 'fact' },
  guards_more: { class: 'fact' },
  chained_auto_steps_more: { class: 'fact' },
  ended_by: { class: { nested: { arm: 'fact', step: 'fact', reason: 'bounded' } } },
  stopped_step: { class: 'fact' },
  // #625 A1a: the called step's name (an author's) and realm's own `true`.
  own_act: {
    class: { nested: { command: 'fact', recorded: 'fact' } },
    route: { mcp: 'published' },
  },
  answer_recorded: { class: 'fact' },
  gate_claim: { class: { nested: GATE_CLAIM_TABLE } },
  next_actions: { class: { nested: NEXT_ACTION_TABLE } },
  // #872 (b1): a count (no F5 producer for a number).
  next_actions_more: { class: 'fact' },
  agent_action: { class: 'fact' },
  also: { class: { nested: ALSO_TABLE } },
  elsewhere: { class: 'fact' },
  poll_after_ms: { class: 'fact' },
  poll_reason: { class: 'fact' },
  until: { class: 'fact' },
  // `about` published as `error.about`; the remedy worded into the hint; typed facts as error_details.
  error: {
    class: 'fact',
    route: { mcp: 'rendered', into: ['error', 'context_hint', 'error_details'] },
  },
  blocked_reason: {
    class: {
      nested: { eligible_steps: 'fact', eligible_steps_more: 'fact', suggestion: 'bounded' },
    },
  },
  gate: { class: { nested: GATE_INFO_TABLE } },
} as const satisfies Record<keyof McpEnvelope, EnvelopeRow>;

/** The class column of a rows table, its literal classes kept in the type (F5). */
export type ClassColumn<Rows extends Record<string, EnvelopeRow>> = {
  readonly [K in keyof Rows]: Rows[K]['class'];
};

/** A class table from rows. */
function classColumn<Rows extends Record<string, EnvelopeRow>>(rows: Rows): ClassColumn<Rows> {
  return Object.fromEntries(
    Object.entries(rows).map(([key, row]) => [key, row.class]),
  ) as ClassColumn<Rows>;
}

/** The MCP envelope's class table (RECORD 01 #6). */
export const MCP_ENVELOPE_TABLE = classColumn(MCP_ENVELOPE_ROWS) satisfies Record<
  keyof McpEnvelope,
  DisclosureClass
>;

/** What the door masks a reply with. `audience` is always `agent` here (RECORD 05 "audiences"). */
export interface ToolDisclosure {
  set: DisclosureSet;
  audience: 'agent';
  table: ClassTable;
}

/**
 * One reply's tool result. CP-2: `structuredContent` is set on `get_run_state`'s results only
 * ({@link toolContentWithTwinOf}): the very object the first text block serializes.
 */
export type ToolResult = {
  content: Array<{ type: 'text'; text: string; annotations?: { audience: ['user'] } }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

// ─── The reply ceiling (#872 (b1)) ──────────────────────────────────────────────────────────────

/**
 * #872 (b1): every reply's agent text is kept at or under this many characters — UTF-16 code units
 * (JS `.length`), the unit Claude Code and Gemini CLI count (Codex counts bytes or tokens; its docs
 * line says so). Gemini CLI moves a tool reply over 40,000 characters into a file, Claude Code one
 * over 50,000. The person block (`audience: ['user']`, the second content block) is outside the
 * measure.
 */
export const REPLY_CEILING_CHARS = 40_000;

/**
 * #872 (b1): a tool's plan — which lists of its reply the composer may shorten, in which order. Given
 * the reply the composer holds, the object its last walk showed for that reply (the plan measures
 * on it: raw sizes drift under masking and withholding) and how many characters the reply is past
 * the ceiling, `next` returns a cut COPY of that reply — every key it does not cut, symbols
 * included, as it was handed — or `undefined` when nothing is left to cut. A plan never closes over
 * an earlier reply.
 */
export interface ReplyPlan {
  /**
   * #872 (b1) correction 1 (C3): the plan's own keys — every part's key (list and omit), every list
   * part's `moreKey`, and every key its `marks` set. The overflow line's field arm never names one:
   * the plan cuts it.
   */
  readonly keys: readonly string[];
  next(
    reply: Readonly<Record<string, unknown>>,
    shown: Readonly<Record<string, unknown>>,
    over: number,
  ): Record<string, unknown> | undefined;
}

/**
 * One part of a plan: a list (an array, or a map keyed by ids) shortened to its first items, with the
 * exact count of what it left out in `moreKey` (and, for a list read page by page, the keys `marks`
 * sets from the kept ids, declared in `markKeys`); or a field replaced whole by `omitted` — one cut,
 * never halved.
 */
export type PlanPart =
  | {
      kind: 'list';
      key: string;
      moreKey: string;
      marks?: (keptIds: readonly string[]) => Record<string, unknown>;
      /** correction 1 (C3): the keys `marks` sets — the plan's own keys. */
      markKeys?: readonly string[];
      /**
       * correction 2 (A): the call's payload — what it was asked for. It takes no part in either phase
       * while any other part that can still shed comes before it in the plan ({@link replyPlanOf}).
       */
      payload?: true;
    }
  | { kind: 'omit'; key: string; omitted: (raw: unknown) => Record<string, unknown> };

/** The size a value takes where it sits in the serialized reply: at depth `depth` (2 spaces each). */
export function sizeInPlace(value: unknown, depth: number): number {
  const text = sseJsonStringify(value);
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) lines += 1;
  return text.length + (lines - 1) * 2 * depth;
}

/** A list's first `k` items, an array's or a map's (key order kept). */
function headOf(list: unknown, k: number): unknown {
  if (Array.isArray(list)) return list.slice(0, k);
  return Object.fromEntries(Object.entries(list as Record<string, unknown>).slice(0, k));
}

/** How many items a list has, an array's or a map's; `undefined` for anything else. */
function countOf(list: unknown): number | undefined {
  if (Array.isArray(list)) return list.length;
  if (list !== null && typeof list === 'object') return Object.keys(list).length;
  return undefined;
}

/** The ids a list's first `k` items are read by: a map's keys; an array's indexes as text. */
function idsOf(list: unknown, k: number): string[] {
  if (Array.isArray(list)) return list.slice(0, k).map((_, i) => String(i));
  return Object.keys(list as Record<string, unknown>).slice(0, k);
}

/**
 * #872 (b1): a plan over `parts`, in their order — the composer's fit loop calls `next` until the
 * reply fits or it returns `undefined`. Phase 1: the first part not yet cut whose CUTTABLE size (its
 * size in place minus its floor's — one item; for an omitted field, minus the omitted form's) can
 * close the gap with its own marker; a list keeps the largest count that fits — correction 1 (C2):
 * the largest k in [1, n − 1] whose shed covers the gap and its marker, found by a binary search
 * (the shed does not grow with k; the marker moves by a few characters with its digits, so the
 * search is followed by a step down while the test fails and a step up while the next count still
 * passes). Phase 2, when no part can close it alone: the first part not yet cut, to its floor. A cut
 * part is never cut again (its marker is on the reply), so a reply takes at most one walk per part
 * after the first.
 *
 * Correction 2 (A): a PAYLOAD part (`payload: true`, the call's own answer) is shed last, truly. It
 * takes no part in phase 1 or phase 2 while any other SHEDDABLE part comes before it — a list not yet
 * cut with more than one item, or an omit part not yet omitted whose omission saves characters
 * (omitting `params: {}` would add them, so it never counts). Every earlier part is shed first: in
 * phase 1 when one alone closes the gap, else floored in phase 2. Then the payload is treated like
 * any other part: the largest count that fits, else its floor, last.
 */
export function replyPlanOf(parts: readonly PlanPart[]): ReplyPlan {
  const keys = parts.flatMap((part) =>
    part.kind === 'omit' ? [part.key] : [part.key, part.moreKey, ...(part.markKeys ?? [])],
  );
  return {
    keys,
    next(reply, shown, over) {
      const open = parts.filter((part) => {
        if (!(part.key in reply) || !(part.key in shown)) return false;
        if (part.kind === 'omit') {
          const raw = reply[part.key];
          return !(
            raw !== null &&
            typeof raw === 'object' &&
            (raw as { omitted?: unknown }).omitted === true
          );
        }
        if (part.moreKey in reply) return false;
        const n = countOf(reply[part.key]);
        return n !== undefined && n > 1;
      });
      // Correction 2 (A): what an omit part sheds, and SHEDDABLE — defined once, for phase 2 and the
      // payload rule alike.
      const omitShed = (part: PlanPart & { kind: 'omit' }): number =>
        sizeInPlace(shown[part.key], 1) - sizeInPlace(part.omitted(reply[part.key]), 1);
      const sheddable = (part: PlanPart): boolean =>
        open.includes(part) && (part.kind === 'list' || omitShed(part) > 0);
      // A payload part waits while any sheddable part comes before it in the plan.
      const active = open.filter(
        (part) =>
          part.kind !== 'list' ||
          part.payload !== true ||
          !parts.slice(0, parts.indexOf(part)).some(sheddable),
      );
      const cutOf = (part: PlanPart, k?: number): Record<string, unknown> => {
        if (part.kind === 'omit') return { ...reply, [part.key]: part.omitted(reply[part.key]) };
        const raw = reply[part.key];
        const n = countOf(raw)!;
        const kept = k ?? 1;
        return {
          ...reply,
          [part.key]: headOf(raw, kept),
          [part.moreKey]: n - kept,
          ...(part.marks !== undefined ? part.marks(idsOf(raw, kept)) : {}),
        };
      };
      const markerOf = (part: PlanPart & { kind: 'list' }, n: number, k: number): number =>
        sizeInPlace(
          {
            [part.moreKey]: n - k,
            ...(part.marks !== undefined ? part.marks(idsOf(reply[part.key], k)) : {}),
          },
          0,
        );
      // Phase 1: the first part that can close the gap alone.
      for (const part of active) {
        if (part.kind === 'omit') {
          if (omitShed(part) >= over) return cutOf(part);
          continue;
        }
        const n = countOf(reply[part.key])!;
        const whole = sizeInPlace(shown[part.key], 1);
        const shedAt = (k: number): number => whole - sizeInPlace(headOf(shown[part.key], k), 1);
        const fits = (k: number): boolean => shedAt(k) >= over + markerOf(part, n, k);
        if (!fits(1)) continue;
        // C2: the largest count that fits.
        let lo = 1;
        let hi = n - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (fits(mid)) lo = mid;
          else hi = mid - 1;
        }
        let k = lo;
        while (k > 1 && !fits(k)) k -= 1;
        while (k + 1 <= n - 1 && fits(k + 1)) k += 1;
        return cutOf(part, k);
      }
      // Phase 2: the first part not yet cut that has something to shed, to its floor.
      for (const part of active) if (sheddable(part)) return cutOf(part, 1);
      return undefined;
    },
  };
}

/**
 * #872 (b1): the envelope's plan. Correction 1 (H6): the lists that grow with the run come first —
 * `defaulted_steps` (the run-completing reply), `guards` (every guard one write settles),
 * `chained_auto_steps` (every step one call's chain ran) — then `next_actions` beyond the first; each
 * with its exact count.
 */
export const ENVELOPE_PLAN: ReplyPlan = replyPlanOf([
  { kind: 'list', key: 'defaulted_steps', moreKey: 'defaulted_steps_more' },
  { kind: 'list', key: 'guards', moreKey: 'guards_more' },
  { kind: 'list', key: 'chained_auto_steps', moreKey: 'chained_auto_steps_more' },
  { kind: 'list', key: 'next_actions', moreKey: 'next_actions_more' },
]);

/** A count in the en-US thousands style (40,000). */
function countWords(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * #872 (b1) correction 1 (C3): the part of a planned reply that alone keeps it past the ceiling —
 * every top-level key of the walked reply except the plan's own keys, and, when `next_actions` is a
 * list of the plan, each field of its first entry (never cut) as `next_actions[0].<field>`. Each is
 * measured in place (depth 1; a first entry's field, depth 3). The LARGEST part at or over the
 * ceiling, the first in key order on a tie; `undefined` when none is.
 */
function fieldOver(
  shown: Readonly<Record<string, unknown>>,
  plan: ReplyPlan,
): { field: string; size: number } | undefined {
  const own = new Set(plan.keys);
  let best: { field: string; size: number } | undefined;
  // A key whose value is `undefined` is not in the serialized reply: never a part.
  const consider = (field: string, value: unknown, depth: number): void => {
    if (value === undefined) return;
    const size = sizeInPlace(value, depth);
    if (size >= REPLY_CEILING_CHARS && (best === undefined || size > best.size)) {
      best = { field, size };
    }
  };
  for (const [key, value] of Object.entries(shown)) {
    if (!own.has(key)) {
      consider(key, value, 1);
      continue;
    }
    const first = key === 'next_actions' && Array.isArray(value) ? value[0] : undefined;
    if (first !== null && typeof first === 'object') {
      for (const [field, part] of Object.entries(first as Record<string, unknown>)) {
        consider(`next_actions[0].${field}`, part, 3);
      }
    }
  }
  return best;
}

/** #872 (b1) correction 1 (C3): why a reply leaves over the ceiling — one arm per reply. */
export type OverflowCause =
  | { arm: 'text' }
  | { arm: 'guard'; wayOut?: string }
  | { arm: 'field'; field: string; size: number; floor: number }
  | { arm: 'floor'; floor: number };

/**
 * #872 (b1): the overflow line. Correction 1 (C3), its four arms, each true of its reply: a text
 * reply (sent whole); a reply with no plan (nothing in it is shortened, with the tool's own way out
 * when it passes one); a part no plan cuts, alone over the ceiling (named, with its size); every
 * part a plan can cut at its floor and still over. Correction 2 (C): the last two send the
 * floor-cut reply and say its size before the line.
 */
export function overflowLine(size: number, cause: OverflowCause): string {
  const ceiling = `past the ${countWords(REPLY_CEILING_CHARS)}-character ceiling`;
  if (cause.arm === 'text') {
    return `This reply was ${countWords(size)} characters, ${ceiling}; it is sent whole.`;
  }
  const lead = `This reply was ${countWords(size)} characters before this line, ${ceiling}`;
  // Correction 2 (C): the FIELD and FLOOR arms send the floor-cut reply; N is its size before the line.
  const least =
    'Everything Realm can shorten in it is cut to its least (each list to one item, with the count of the rest)';
  switch (cause.arm) {
    case 'guard':
      return `${lead}; nothing in this reply is shortened.${cause.wayOut ?? ''}`;
    case 'field':
      return `This reply was ${countWords(size)} characters, ${ceiling}: ${cause.field} alone is ${countWords(cause.size)}. ${least}; without this line it is now ${countWords(cause.floor)}.`;
    case 'floor':
      return `This reply was ${countWords(size)} characters, ${ceiling}. ${least}; without this line it is now ${countWords(cause.floor)}. Tell the user.`;
  }
}

/**
 * The MCP tool result for one reply (P-6): the reply walked by its table for the agent, with its
 * `disclosure` receipt, as JSON — and, when it carries one, a second content block addressed to the
 * person (`audience: ["user"]`) with an operator's commands. The person block is read FIRST, from
 * the reply as given, and is emitted as its own block: it holds facts (commands), never a value.
 *
 * #872 (b1), the one composer law: the agent's text is kept at or under {@link REPLY_CEILING_CHARS}
 * when shortening its lists can make it fit. Over it, the reply's plan (`plan`, else the one it
 * carries under {@link REPLY_PLAN}) cuts copies of it until it fits; every key the plan does not cut
 * leaves as the tool set it. Correction 1 (C3): when nothing can make it fit — no plan, a part no
 * plan cuts alone over the ceiling, or every planned part at its floor — the reply leaves with the
 * overflow line as the first item of `warnings`, its first key: uncut when it has no plan; correction
 * 2 (C): floor-cut for the other two ({@link overflowLine}'s arms;
 * `guardWayOut` is a plan-less tool's own way out, appended to its line). A text reply: its first
 * line.
 *
 * A string reply (a tool's plain-text error) is disclosed with every tier and sent as text; it has
 * no field to carry a receipt.
 */
export function toolContentOf(
  reply: string | WithPersonBlock<Record<string, unknown>> | WithPersonBlock<McpEnvelope>,
  disclosure: ToolDisclosure,
  plan?: ReplyPlan,
  guardWayOut?: string,
): ToolResult {
  if (typeof reply === 'string') {
    // The filter-mask fix (B3): the span marks stripped BEFORE the mask (a planted mark would part a
    // hidden value and defeat the match).
    const text = disclose(stripSpanMarks(reply), disclosure.set, 'all').text;
    return {
      content: [
        {
          type: 'text' as const,
          text:
            text.length > REPLY_CEILING_CHARS
              ? `${overflowLine(text.length, { arm: 'text' })}\n${text}`
              : text,
        },
      ],
    };
  }
  return { content: composed(reply, disclosure, plan, guardWayOut).content };
}

/**
 * CP-2: what a result's twin passes before it leaves. `carried` is the object the result carries (the
 * twin itself; a test may replace it); `refused` returns `undefined` when it fits the tool's listed
 * schema, else the plain sentence the error result starts with.
 */
export interface TwinFloor {
  carried(twin: Record<string, unknown>): Record<string, unknown>;
  refused(twin: Record<string, unknown>): string | undefined;
}

/**
 * CP-2: {@link toolContentOf}'s result for an object reply, with `structuredContent` — the very object
 * its first text block serializes: the reply walked once by the door and, over the ceiling, the cut
 * copy the text sends (with the overflow line in `warnings[0]` when nothing fits), never the uncut
 * one. An explicit opt-in at a result site (`get_run_state`'s); no other tool's result carries it.
 * When `floor` refuses the twin, the result is an error result with no `structuredContent`: its first
 * block is the floor's sentence, a newline, then the same JSON text; the person block follows as before.
 */
export function toolContentWithTwinOf(
  reply: WithPersonBlock<Record<string, unknown>> | WithPersonBlock<McpEnvelope>,
  disclosure: ToolDisclosure,
  plan: ReplyPlan | undefined,
  floor: TwinFloor,
): ToolResult {
  const { content, twin: shown } = composed(reply, disclosure, plan, undefined);
  const twin = floor.carried(shown);
  const line = floor.refused(twin);
  if (line === undefined) return { content, structuredContent: twin };
  const [agent, ...rest] = content;
  return {
    content: [{ type: 'text' as const, text: `${line}\n${agent!.text}` }, ...rest],
    isError: true,
  };
}

/** An object reply's content blocks, and the object its agent text serializes. */
function composed(
  reply: WithPersonBlock<Record<string, unknown>> | WithPersonBlock<McpEnvelope>,
  disclosure: ToolDisclosure,
  plan: ReplyPlan | undefined,
  guardWayOut: string | undefined,
): { content: ToolResult['content']; twin: Record<string, unknown> } {
  const person = reply[PERSON_BLOCK];
  // Caching 3-B (B2): each `run_step` entry's boundary, computed on the RAW reply before the first
  // walk, so the ceiling's cut copies (`fitted`) inherit it; the internal key goes from every entry.
  const raw = withStablePrefixes(reply, disclosure) as Record<string, unknown>;
  // Gap 2, unit (iv-b1): the fields the composer shaped under the failure-text setting, read from the
  // reply as given; every walk (the ceiling's cut copies too) lists those it meets. Unit (iv-a2-i):
  // with every `run_step` entry's prompt core shaped, at any depth.
  const shapedPaths = [...(reply[FAILURE_TEXT_SHAPED] ?? []), ...shapedPromptPaths(raw, '')];
  const walkOptions = shapedPaths.length > 0 ? { failureTextShaped: new Set(shapedPaths) } : {};
  const walk = (r: Readonly<Record<string, unknown>>): Record<string, unknown> =>
    discloseReply(r, disclosure.set, disclosure.audience, disclosure.table, walkOptions) as Record<
      string,
      unknown
    >;
  const shown = walk(raw);
  let twin = shown;
  let text = sseJsonStringify(shown);
  if (text.length > REPLY_CEILING_CHARS) {
    ({ text, shown: twin } = fitted(
      raw,
      shown,
      text.length,
      walk,
      plan ?? reply[REPLY_PLAN],
      guardWayOut,
    ));
  }
  return {
    content: [
      { type: 'text' as const, text },
      ...(person !== undefined
        ? [{ type: 'text' as const, text: person, annotations: { audience: ['user'] as ['user'] } }]
        : []),
    ],
    twin,
  };
}

/** A reply the agent receives: its JSON text, and the object that text serializes (CP-2). */
interface Sent {
  text: string;
  shown: Record<string, unknown>;
}

/**
 * Gap 2, unit (iv-a2-i): the dotted paths, in the walk's spelling (`next_actions[0].prompt`,
 * `started[1].next_actions[0].prompt`), of the prompt of every `run_step` entry in `node` that carries
 * {@link FAILURE_MESSAGE_PROMPT}, at any depth.
 */
function shapedPromptPaths(node: unknown, path: string): string[] {
  if (Array.isArray(node))
    return node.flatMap((item, i) => shapedPromptPaths(item, `${path}[${i}]`));
  if (node === null || typeof node !== 'object') return [];
  const own = node as Record<string | symbol, unknown>;
  const at = (key: string): string => (path === '' ? key : `${path}.${key}`);
  return [
    ...(own[FAILURE_MESSAGE_PROMPT] === true ? [at('prompt')] : []),
    ...Object.keys(own).flatMap((key) => shapedPromptPaths(own[key], at(key))),
  ];
}

/**
 * Caching 3-B (B2): `node` with every object that carries {@link BRIEF_STABLE_CHARS} — a `run_step`
 * entry, at any depth: the envelope's `next_actions`, `get_run_state`'s, `start_run_batch`'s
 * `started[].next_actions` — given its `stable_prefix` (when {@link stablePrefixOf} vouches for one)
 * and stripped of the internal key. Copy on write: an unchanged subtree is returned as it is, a
 * changed object keeps its own properties (symbol keys included). Exported for the ceiling cells,
 * which measure the walk the door makes: the walk of this function's result.
 */
export function withStablePrefixes(node: unknown, disclosure: ToolDisclosure): unknown {
  if (Array.isArray(node)) {
    let changed = false;
    const out = node.map((item) => {
      const next = withStablePrefixes(item, disclosure);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : node;
  }
  if (node === null || typeof node !== 'object') return node;
  const own = node as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  const writable = (): Record<string, unknown> =>
    (copy ??= Object.defineProperties({}, Object.getOwnPropertyDescriptors(own)) as Record<
      string,
      unknown
    >);
  for (const key of Object.keys(own)) {
    const next = withStablePrefixes(own[key], disclosure);
    if (next !== own[key]) writable()[key] = next;
  }
  if (Object.hasOwn(own, BRIEF_STABLE_CHARS)) {
    const entry = writable();
    const chars = entry[BRIEF_STABLE_CHARS];
    delete entry[BRIEF_STABLE_CHARS];
    const prompt = entry['prompt'];
    if (typeof chars === 'number' && typeof prompt === 'string') {
      const stable = stablePrefixOf(prompt, chars, disclosure);
      if (stable !== undefined) entry['stable_prefix'] = stable;
    }
  }
  return copy ?? node;
}

/**
 * Caching 3-B (B2, F-B1; D4.6-1…4): the boundary of `prompt`'s disclosed head, cut at the brief's
 * `chars` (raw coordinates; the door strips no span marks) with the walk's own set at the agent's
 * tier. Published ONLY when the agent receives exactly `disclose`'s text: the set withholds
 * nothing, and the walk's leaf transforms the prompt no further than
 * `disclose` does (`discloseLeaf(prompt) === head + tail`). Otherwise `undefined`: the boundary is
 * never published for text the agent does not receive.
 */
function stablePrefixOf(
  prompt: string,
  chars: number,
  disclosure: ToolDisclosure,
): McpStablePrefix | undefined {
  // The door's audience is the agent (`ToolDisclosure`); a withholding set shapes the prompt.
  if (withheldCauseOf(disclosure.set) !== undefined) return undefined;
  const tier = tierFor('agent');
  const { head, tail } = discloseSplit(prompt, chars, disclosure.set, tier);
  if (discloseLeaf(prompt, disclosure.set, tier) !== head + tail) return undefined;
  return {
    chars: head.length,
    unit: 'utf16',
    sha256: createHash('sha256').update(head, 'utf8').digest('hex'),
  };
}

/**
 * #872 (b1) correction 1 (C3): a walked reply (the uncut one for the guard arm; correction 2 (C): the
 * floor-cut one for the field and floor arms) with the overflow line as `warnings[0]`, and `warnings`
 * — created or existing — as its FIRST key; every other key in its order (the line is Realm's own
 * fact text, added after the walk).
 */
function withOverflowLine(shown: Readonly<Record<string, unknown>>, line: string): Sent {
  const { warnings, ...rest } = shown;
  const others = Array.isArray(warnings) ? (warnings as unknown[]) : [];
  const lined = { warnings: [line, ...others], ...rest };
  return { text: sseJsonStringify(lined), shown: lined };
}

/**
 * #872 (b1): the fit loop — the reply cut by its plan until it fits; else the overflow line
 * ({@link withOverflowLine}). Correction 1 (C3): the arm is the first that holds — no plan (guard),
 * a part no plan cuts alone over the ceiling (field), else the plan run to its end (floor). M is the
 * size of the uncut walked reply. Correction 2 (C): the guard arm sends the uncut reply (nothing can
 * be cut); the field and floor arms send the FLOOR-CUT reply — every part the plan can still shed at
 * its floor, the payload included ({@link floorOf}) — and say its size, N, before the line joins.
 */
function fitted(
  reply: Record<string, unknown>,
  shown: Record<string, unknown>,
  size: number,
  walk: (r: Readonly<Record<string, unknown>>) => Record<string, unknown>,
  plan: ReplyPlan | undefined,
  guardWayOut: string | undefined,
): Sent {
  if (plan === undefined) {
    return withOverflowLine(
      shown,
      overflowLine(size, {
        arm: 'guard',
        ...(guardWayOut !== undefined ? { wayOut: guardWayOut } : {}),
      }),
    );
  }
  const field = fieldOver(shown, plan);
  if (field !== undefined) {
    const floor = floorOf(reply, shown, size, walk, plan);
    return withOverflowLine(
      floor.shown,
      overflowLine(size, { arm: 'field', ...field, floor: floor.size }),
    );
  }
  let held = reply;
  let heldShown = shown;
  let heldSize = size;
  for (;;) {
    const cut = plan.next(held, heldShown, heldSize - REPLY_CEILING_CHARS);
    if (cut === undefined) break;
    held = cut;
    heldShown = walk(held);
    const text = sseJsonStringify(heldShown);
    if (text.length <= REPLY_CEILING_CHARS) return { text, shown: heldShown };
    heldSize = text.length;
  }
  const floor = floorOf(reply, shown, size, walk, plan);
  return withOverflowLine(floor.shown, overflowLine(size, { arm: 'floor', floor: floor.size }));
}

/**
 * #872 (b1): the reply with every part its plan holds at its floor (the plan's phase 2, in its
 * order, the payload last), walked, and its size. Correction 2 (C): the field and floor arms SEND
 * this walk — never a re-cut.
 */
function floorOf(
  reply: Record<string, unknown>,
  shown: Record<string, unknown>,
  size: number,
  walk: (r: Readonly<Record<string, unknown>>) => Record<string, unknown>,
  plan: ReplyPlan,
): { shown: Record<string, unknown>; size: number } {
  let held = reply;
  let heldShown = shown;
  let heldSize = size;
  for (;;) {
    // An over no part can close alone: phase 2 only, every part to its floor in order.
    const cut = plan.next(held, heldShown, Number.POSITIVE_INFINITY);
    if (cut === undefined) return { shown: heldShown, size: heldSize };
    held = cut;
    heldShown = walk(held);
    heldSize = sseJsonStringify(heldShown).length;
  }
}

/**
 * The door's disclosure for a reply (M-3): the set for what the reply is about, built per reply. The
 * door passes the definition, and the run when there is one (D-11): the provider reports that
 * project's declared state and cause; the declared members stay the process-wide union.
 */
export interface DoorDisclosure {
  setFor(definition: WorkflowDefinition | undefined, run?: RunRecord): Promise<DisclosureSet>;
}

/** The option every tool registration reads its disclosure from. */
export interface WithDoorDisclosure {
  doorDisclosure?: DoorDisclosure;
}

/** The environment's set for the agent, with no declared part, for `cause`. */
export function environmentSet(
  cause: 'embedder_none' | 'load_failed',
  notSecret?: readonly string[],
): DisclosureSet {
  return buildDisclosureSet({
    env: process.env,
    cwd: process.cwd(),
    declared: {},
    declaredState: 'unknown',
    declaredCause: cause,
    audience: 'agent',
    ...(notSecret !== undefined ? { notSecret } : {}),
  }).set;
}

/**
 * The door's disclosure from a host's options: its provider's set per reply; with no provider, the
 * environment's set read per reply, cause `embedder_none`; a provider that throws gives the
 * environment's set with cause `load_failed`, and the throw is logged through the masked stderr.
 * Gap 2, unit (iv-a2-i): under the failure-text setting `hidden`, every arm's set is handed out as
 * the door's own copy, marked for core's renders (`noteHidingFailureWords`): a prompt and a gated
 * step's instructions show a failure message as its shape. The provider's object is never marked, so
 * a `shown` server sharing it is unchanged; under `shown` the set is handed out as it is. Watcher W2:
 * under `limits.watch`, every arm's set is first handed out as a copy carrying the watch mark
 * (core's `watchedSet`), the one place the mark is stamped.
 */
export function doorDisclosureOf(
  options?: {
    disclosureProvider?: (
      definition: WorkflowDefinition | undefined,
      run?: RunRecord,
    ) => Promise<DisclosureSet>;
    disclosure?: { notSecret?: string[] };
    limits?: { watch?: true };
  },
  failureText: 'shown' | 'hidden' = 'shown',
): DoorDisclosure {
  const notSecret = options?.disclosure?.notSecret;
  const provider = options?.disclosureProvider;
  const watch = options?.limits?.watch === true;
  const handedOut = (given: DisclosureSet): DisclosureSet => {
    const set = watch ? watchedSet(given) : given;
    return failureText === 'hidden' ? noteHidingFailureWords({ ...set }) : set;
  };
  return {
    async setFor(definition, run) {
      if (provider === undefined) return handedOut(environmentSet('embedder_none', notSecret));
      try {
        return handedOut(await provider(definition, run));
      } catch (err) {
        logMasked(`realm-mcp: the disclosure provider failed: ${String(err)}`);
        return handedOut(environmentSet('load_failed', notSecret));
      }
    },
  };
}

/** What a reply is about (D-11): its workflow, and its run when the call names one. */
export interface ReplySubject {
  definition?: WorkflowDefinition;
  run?: RunRecord;
}

/**
 * F11: reads, after the call, what its reply is about — the run the call named and its workflow, or
 * the workflow it named. Best effort: a read that fails leaves the part out (the provider then
 * reports what it can), and never changes the reply.
 */
export async function replySubject(
  stores:
    | { runStore?: RunStore; workflowStore?: Pick<WorkflowRegistrar, 'get' | 'getVersion'> }
    | undefined,
  ids: { runId?: string | undefined; workflowId?: string | undefined },
): Promise<ReplySubject> {
  let run: RunRecord | undefined;
  if (ids.runId !== undefined && stores?.runStore !== undefined) {
    run = (await stores.runStore.get(ids.runId).catch(() => undefined))?.record;
  }
  const workflows = stores?.workflowStore;
  let definition: WorkflowDefinition | undefined;
  if (workflows !== undefined && run !== undefined) {
    // A run's own version: the values it declares secret are the ones to hide.
    definition = await getWorkflowForRun(workflows, run, {
      retryVerb: 'retry',
      verb: 'retry',
      terminalOk: true,
    }).catch(() => undefined);
  } else if (workflows !== undefined && ids.workflowId !== undefined) {
    definition = await workflows.get(ids.workflowId).catch(() => undefined);
  }
  return {
    ...(definition !== undefined ? { definition } : {}),
    ...(run !== undefined ? { run } : {}),
  };
}

/** The set for a subject. */
export async function setForSubject(
  door: DoorDisclosure,
  subject: ReplySubject,
): Promise<DisclosureSet> {
  return door.setFor(subject.definition, subject.run);
}

/**
 * F11 (D-11): the set for a reply covering several workflows (`list_workflows`): the members of the
 * set for no one workflow (the process-wide union), with the weakest declared standing of the
 * workflows' own (core's `weakestDeclared`).
 */
export async function setForWorkflows(
  door: DoorDisclosure,
  definitions: readonly WorkflowDefinition[],
): Promise<DisclosureSet> {
  // The workflows' own reads first: each may add its manifest's declared values to the union, and
  // the base is taken after them, so a fresh process's first list hides what they added (G5).
  const sets = await Promise.all(definitions.map((d) => door.setFor(d)));
  const base = await door.setFor(undefined);
  if (definitions.length === 0) return base;
  return withDeclaredStanding(
    base,
    weakestDeclared(
      sets.map((set) => ({
        declared: set.declared,
        ...(set.declaredCause !== undefined ? { declaredCause: set.declaredCause } : {}),
      })),
    ),
  );
}

/** The disclosure a tool registration uses: its host's, or the default. */
export function disclosureOfTool(opts: WithDoorDisclosure | undefined): DoorDisclosure {
  return opts?.doorDisclosure ?? doorDisclosureOf();
}

/** `text` masked with the environment's set for a log. Throws when the set cannot be built. */
function maskedForLog(text: string): string {
  const set = buildDisclosureSet({
    env: process.env,
    cwd: process.cwd(),
    declared: {},
    declaredState: 'unknown',
    declaredCause: 'embedder_none',
    audience: 'log',
  }).set;
  // The filter-mask fix (B3): the span marks stripped BEFORE the mask.
  return disclose(stripSpanMarks(text), set, 'all').text;
}

/** Writes one line to stderr, masked with the environment's set for a log (never a raw error). */
export function logMasked(text: string): void {
  try {
    process.stderr.write(`${maskedForLog(text)}\n`);
  } catch {
    process.stderr.write('realm-mcp: an error could not be logged.\n');
  }
}

/**
 * CP-W: a warning to the client as the protocol's log notification (level `warning`, logger
 * `realm`), its text masked as `logMasked` masks stderr — the one place the door's notification
 * leaves (#729 PR-3, M-5). Best-effort and never throws: the SDK's send is async, and a send with
 * no transport (before `connect`, after close) or through one that fails rejects, so the promise is
 * caught here; the SDK sends only when the server declared `logging`, and drops a message below the
 * client's level.
 */
export function sendWarningLogMasked(
  server: Pick<McpServer, 'sendLoggingMessage'>,
  text: string,
): void {
  let data: string;
  try {
    data = maskedForLog(text);
  } catch {
    return;
  }
  try {
    server.sendLoggingMessage({ level: 'warning', logger: 'realm', data }).catch(() => {
      // A transport that cannot send loses the notification; the line is on stderr.
    });
  } catch {
    // Nothing more can be sent.
  }
}

/** The reply when a tool's own error path throws (M-2). It names no value. Worded per tool (F34): a
 *  tool that names a run points at `get_run_state`; a runless tool and `get_run_state` itself do not. */
export const SAFE_TOOL_CONSTANT =
  'Realm could not compose a reply to this call. The error was logged on the server; call get_run_state to read the run.';
/** The constant for a tool with no run, and for `get_run_state`. */
export const SAFE_TOOL_CONSTANT_RUNLESS =
  'Realm could not compose a reply to this call. The error was logged on the server; try the call again.';

/**
 * Every tool's handler (M-2): the body, then on a throw its `onError`; when `onError` throws too,
 * a constant text, and the error is logged through the masked stderr. No raw error text escapes.
 */
export function safeTool<A extends unknown[]>(
  body: (...args: A) => Promise<ToolResult>,
  onError: (err: unknown, ...args: A) => Promise<ToolResult> | ToolResult,
  constant: string = SAFE_TOOL_CONSTANT,
): (...args: A) => Promise<ToolResult> {
  return async (...args: A) => {
    try {
      return await body(...args);
    } catch (err) {
      try {
        return await onError(err, ...args);
      } catch (inner) {
        // F34: the error's text is read inside its own guard — an error whose text cannot be read
        // must not escape to the SDK, which would send its raw message to the client.
        let described: string;
        try {
          described = String(inner);
        } catch {
          described = 'an error whose text could not be read';
        }
        logMasked(`realm-mcp: a tool's error path failed: ${described}`);
        return { content: [{ type: 'text' as const, text: constant }], isError: true };
      }
    }
  };
}

// ── F5 (the door's half): what produces each `fact` row that can hold a string ─────────────────
// Compile-forced beside the tables, under core's `FactProducers`: a `fact` row over text with no
// producer here fails the compile, and so does an entry for a row that is not such a row. Keyed on
// `MCP_ENVELOPE_ROWS`, and covering every table in `tools/` (imported for their types only).

/** The keys of every member of a union, each with the union of its types. */
export type Merged<U> = {
  [K in U extends unknown ? keyof U : never]: U extends unknown
    ? K extends keyof U
      ? U[K]
      : never
    : never;
};

export const DOOR_FACTS = {
  envelope: {
    command: 'author_literal',
    run_id: 'id',
    status: 'enum',
    error_code: 'enum',
    run_phase: 'enum',
    basis: 'enum',
    races: 'enum',
    expiry: 'enum',
    chained_auto_steps: 'author_literal',
    defaulted_steps: 'author_literal',
    guards: 'author_literal',
    stopped_step: 'author_literal',
    agent_action: 'enum',
    elsewhere: 'enum',
    until: 'time',
    poll_reason: 'enum',
    error: 'enum',
  } satisfies FactProducers<typeof MCP_ENVELOPE_TABLE, McpEnvelope>,
  // #729 PR-3 correction 2 (G4): start_run's reply is the envelope plus the run it reran.
  start_run: {
    command: 'author_literal',
    run_id: 'id',
    status: 'enum',
    error_code: 'enum',
    run_phase: 'enum',
    basis: 'enum',
    races: 'enum',
    expiry: 'enum',
    chained_auto_steps: 'author_literal',
    defaulted_steps: 'author_literal',
    guards: 'author_literal',
    stopped_step: 'author_literal',
    agent_action: 'enum',
    elsewhere: 'enum',
    until: 'time',
    poll_reason: 'enum',
    error: 'enum',
    rerun_of: 'id',
  } satisfies FactProducers<typeof START_RUN_TABLE, StartRunReply>,
  outcome: {
    choice: 'author_literal',
    at: 'time',
    step: 'author_literal',
    expiry: 'time',
    via: 'enum',
  } satisfies FactProducers<typeof OUTCOME_TABLE, Outcome>,
  outcome_by: {
    kind: 'enum',
    name_absent: 'enum',
    account_absent: 'enum',
    basis: 'enum',
    cause: 'enum',
    step: 'author_literal',
  } satisfies FactProducers<typeof OUTCOME_BY_TABLE, Merged<Outcome['by']>>,
  next_action: {
    instruction: 'command_span',
    awaiting: 'id',
    human_readable: 'author_literal',
    orientation: 'author_literal',
    input_schema: 'author_literal',
  } satisfies FactProducers<typeof NEXT_ACTION_TABLE, McpNextAction>,
  also: {
    instruction: 'command_span',
    awaiting: 'id',
    human_readable: 'author_literal',
    orientation: 'author_literal',
    input_schema: 'author_literal',
    verb: 'enum',
  } satisfies FactProducers<typeof ALSO_TABLE, McpAlsoEntry>,
  // Caching 3-B (B3): the nested table both `next_action` and `also` carry; `chars` is a number,
  // so it takes no producer.
  stable_prefix: { unit: 'enum', sha256: 'hash' } satisfies FactProducers<
    typeof STABLE_PREFIX_TABLE,
    McpStablePrefix
  >,
  own_act: { command: 'author_literal' } satisfies FactProducers<
    (typeof MCP_ENVELOPE_ROWS)['own_act']['class']['nested'],
    NonNullable<McpEnvelope['own_act']>
  >,
  // #828 unit 3b: the step and the built-in's name, as the workflow and the registry name them.
  replaced_built_in: { step: 'author_literal', name: 'author_literal' } satisfies FactProducers<
    typeof REPLACED_BUILT_IN_TABLE,
    NonNullable<McpEnvelope['replaced_built_ins']>[number]
  >,
  // #625 PR-2b A2a: the answer's verdict and carry-on in realm's own words; the programs' names.
  gate_claim: {
    proof: 'enum',
    cause: 'enum',
    not_carried_on_because: 'enum',
    chain_stopped: 'enum',
    opened_by: 'id',
    continued_by: 'id',
  } satisfies FactProducers<typeof GATE_CLAIM_TABLE, NonNullable<McpEnvelope['gate_claim']>>,
  gate_claim_answered_by: { by_source: 'enum', absent_cause: 'enum' } satisfies FactProducers<
    typeof GATE_CLAIM_ANSWERED_BY_TABLE,
    Merged<NonNullable<NonNullable<McpEnvelope['gate_claim']>['answered_by']>>
  >,
  ended_by: { arm: 'enum', step: 'author_literal' } satisfies FactProducers<
    (typeof MCP_ENVELOPE_ROWS)['ended_by']['class']['nested'],
    NonNullable<McpEnvelope['ended_by']>
  >,
  blocked_reason: { eligible_steps: 'author_literal' } satisfies FactProducers<
    (typeof MCP_ENVELOPE_ROWS)['blocked_reason']['class']['nested'],
    NonNullable<McpEnvelope['blocked_reason']>
  >,
  abandon_run: {
    run_id: 'id',
    run_phase: 'enum',
    note: 'enum',
  } satisfies FactProducers<typeof ABANDON_RUN_TABLE, AbandonRunSummary>,
  append_trace: { status: 'enum' } satisfies FactProducers<
    typeof APPEND_TRACE_TABLE,
    AppendTraceOkResult
  >,
  run_state: {
    run_id: 'id',
    workflow_id: 'author_literal',
    run_phase: 'enum',
    rerun_of: 'id',
    sealed_by_arm: 'enum',
    sealed_by_step: 'author_literal',
    // #625 PR-2b, the actor unit: the command or tool that ended the run, realm's word.
    sealed_by_door: 'enum',
    completed_steps: 'author_literal',
    in_progress_steps: 'author_literal',
    failed_steps: 'author_literal',
    skipped_steps: 'author_literal',
    last_step: 'author_literal',
    created_at: 'time',
    updated_at: 'time',
    next_actions_status: 'enum',
    agent_action: 'enum',
    until: 'time',
    poll_reason: 'enum',
    elsewhere: 'enum',
    basis: 'enum',
    stuck_claims: 'author_literal',
    step_claims: 'author_literal',
    capability_blocks: 'author_literal',
    // #872 (b1): the cursor is the last shown step's own id.
    next_cursor: 'author_literal',
    defaulted_steps: 'author_literal',
    pending_guards: 'author_literal',
    resumable: 'command_span',
    cleanup_pending: 'command_span',
    waiting_on_answer: 'author_literal',
  } satisfies FactProducers<typeof RUN_STATE_SUMMARY_TABLE, RunStateSummary>,
  run_health: {
    kind: 'enum',
    step: 'author_literal',
    since: 'time',
  } satisfies FactProducers<
    (typeof RUN_STATE_SUMMARY_TABLE)['run_health']['nested'],
    RunHealthFinding
  >,
  // Q1 (#592) unit b: a failure's step is the author's name; its words and why it has none are
  // realm's words (a newer Realm's word is carried as recorded and named in `unknown`). Gap 2, unit
  // (ii-b1): so is the failure's kind.
  failures: {
    step: 'author_literal',
    code: 'enum',
    category: 'enum',
    stop_reason: 'enum',
    agent_action: 'enum',
    failure_kind: 'enum',
    absent: 'enum',
    unknown: 'enum',
  } satisfies FactProducers<
    (typeof RUN_STATE_SUMMARY_TABLE)['failures']['nested'],
    Merged<FailureView>
  >,
  // #625 PR-2b, the actor unit: how the ending program's name is known, its channel and why there is
  // none are realm's words; the name itself is bounded.
  sealed_by_actor: {
    by_source: 'enum',
    channel: 'enum',
    absent_cause: 'enum',
  } satisfies FactProducers<
    (typeof RUN_STATE_SUMMARY_TABLE)['sealed_by_actor']['nested'],
    Merged<NonNullable<RunStateSummary['sealed_by_actor']>>
  >,
  sealed_by_adjudicated: { by: 'id', at: 'time', previous_arm: 'enum' } satisfies FactProducers<
    (typeof RUN_STATE_SUMMARY_TABLE)['sealed_by_adjudicated']['nested'],
    NonNullable<RunStateSummary['sealed_by_adjudicated']>
  >,
  engine_runnable: {
    step: 'author_literal',
    runnable_here: 'enum',
    refused_by: 'enum',
    basis: 'enum',
    // #872 (a): one producer per row (`FactProducer`), as `capability_blocks`': the handler or
    // adapter the author named.
    requirement: 'author_literal',
  } satisfies FactProducers<typeof ENGINE_RUNNABLE_TABLE, EngineRunnable>,
  precondition: { expression: 'author_literal' } satisfies FactProducers<
    typeof PRECONDITION_FACTS_TABLE,
    PreconditionFacts
  >,
  money: {
    sources: 'path_fact',
    source_totals: 'path_fact',
  } satisfies FactProducers<typeof MONEY_TABLE, Money>,
  not_priced: { cause: 'enum' } satisfies FactProducers<
    typeof NOT_PRICED_TABLE,
    NonNullable<Money['not_priced']>[number]
  >,
  drive_failure_cost: {
    at: 'time',
    step: 'author_literal',
    error_class: 'enum',
  } satisfies FactProducers<typeof DRIVE_FAILURE_COST_TABLE, DriveFailureCost>,
  // Watcher W2: the step view's and a cost view's facts that can hold text — Realm's words (read
  // against their lists, or worked out when the run is read), the author's names, and times.
  cost_view: {
    endpoints: 'enum',
    cache_head: 'enum',
    misses: 'enum',
  } satisfies FactProducers<typeof COST_VIEW_TABLE, CostView>,
  cost_models: { absent_cause: 'enum' } satisfies FactProducers<
    typeof COST_MODELS_TABLE,
    Merged<CostModels>
  >,
  cost_cache_requested: { absent_cause: 'enum' } satisfies FactProducers<
    typeof COST_CACHE_REQUESTED_TABLE,
    Merged<CostCacheRequested>
  >,
  cache_requested_entry: { auto: 'enum', provider: 'enum' } satisfies FactProducers<
    typeof CACHE_REQUESTED_ENTRY_TABLE,
    CacheRequestedEntry
  >,
  step_driver: { by_source: 'enum', channel: 'enum', absent_cause: 'enum' } satisfies FactProducers<
    typeof STEP_DRIVER_TABLE,
    Merged<AttemptView['driven_by']>
  >,
  step_answerer: { by_source: 'enum', absent_cause: 'enum' } satisfies FactProducers<
    typeof STEP_ANSWERER_TABLE,
    Merged<AnswerView['answered_by']>
  >,
  step_remembered: {
    as: 'author_literal',
    expires_at: 'time',
    key_name: 'author_literal',
  } satisfies FactProducers<typeof STEP_REMEMBERED_TABLE, Merged<RememberedView>>,
  step_attempt: {
    started_at: 'time',
    completed_at: 'time',
    started_at_absent: 'enum',
    cost_unrecorded: 'enum',
    remembered_absent: 'enum',
  } satisfies FactProducers<typeof STEP_ATTEMPT_TABLE, AttemptView>,
  // #828 unit 3a-ii, correction 1: a code source's facts that can hold text — the workflow's own
  // handler, adapter and service names, and the three hashes. Its words are `ownWordsRow` rows,
  // which name no producer.
  step_code_source: { name: 'author_literal', service: 'author_literal' } satisfies FactProducers<
    typeof STEP_CODE_SOURCE_TABLE,
    Merged<StepCodeSource>
  >,
  // A vendor's word, `module:` and the file name of the provider module the runner was given, or `name:`
  // and a name of `realm.yaml`.
  model_choice: { vendor: 'author_literal' } satisfies FactProducers<
    typeof MODEL_CHOICE_TABLE,
    ModelChoice
  >,
  model_choice_view: { absent_cause: 'enum' } satisfies FactProducers<
    typeof MODEL_CHOICE_VIEW_TABLE,
    Merged<ModelChoiceView>
  >,
  code_source_from: {
    entry_hash: 'hash',
    folder_tree_hash: 'hash',
    code_text_sha256: 'hash',
  } satisfies FactProducers<typeof CODE_SOURCE_FROM_TABLE, Merged<CodeSource>>,
  step_answer: {
    choice: 'author_literal',
    at: 'time',
    claim_proof: 'enum',
    claim_proof_absent: 'enum',
    account_absent: 'enum',
    admitted_by: 'enum',
    admitted_by_absent: 'enum',
    remembered_absent: 'enum',
  } satisfies FactProducers<typeof STEP_ANSWER_TABLE, AnswerView>,
  workflow_protocol: {
    workflow_id: 'author_literal',
    name: 'author_literal',
    description: 'author_literal',
    params_schema: 'author_literal',
    steps: 'author_literal',
    agent_steps_summary: 'author_literal',
    rules: 'enum',
    error_handling: 'enum',
    quick_start: 'command_span',
  } satisfies FactProducers<typeof WORKFLOW_PROTOCOL_TABLE, WorkflowProtocol>,
  // CP-3a-ii: the part's name is one of a closed set; the document is Realm's own, built from its word
  // lists and key tables (`rules`' producer: Realm's fixed text).
  workflow_schema: {
    status: 'enum',
    part: 'enum',
    schema: 'enum',
  } satisfies FactProducers<typeof WORKFLOW_SCHEMA_TABLE, WorkflowSchemaResult>,
  list_workflows: {
    status: 'enum',
    hint: 'enum',
    error_code: 'enum',
    error_details: 'path_fact',
    agent_action: 'enum',
  } satisfies FactProducers<typeof LIST_WORKFLOWS_TABLE, Merged<ListWorkflowsResult>>,
  // CP-3b: a listed workflow's id and name are the author's; its check's words are closed sets, the
  // version string Realm's own, the time a stamp.
  list_workflows_entry: { id: 'author_literal', name: 'author_literal' } satisfies FactProducers<
    (typeof LIST_WORKFLOWS_TABLE)['workflows']['nested'],
    ListedWorkflow
  >,
  list_workflows_check: {
    standing: 'enum',
    realm: 'id',
    verdict: 'enum',
    not_run: 'enum',
    checked_at: 'time',
  } satisfies FactProducers<
    (typeof LIST_WORKFLOWS_TABLE)['workflows']['nested']['check']['nested'],
    Merged<WorkflowCheckEntry>
  >,
  list_workflows_unreadable: {
    file: 'path_fact',
    // #616 PR-2c c5a: the id arm's name for the workflow (the SQLite registry's entries).
    workflow_id: 'author_literal',
    class: 'enum',
    errno: 'enum',
    repair: 'command_span',
  } satisfies FactProducers<
    (typeof LIST_WORKFLOWS_TABLE)['unreadable']['nested'],
    UnreadableWorkflowEntry
  >,
  start_run_batch_started: {
    run_id: 'id',
    run_phase: 'enum',
  } satisfies FactProducers<
    (typeof START_RUN_BATCH_TABLE)['started']['nested'],
    StartRunBatchResult['started'][number]
  >,
  start_run_batch_failed: { error_code: 'enum' } satisfies FactProducers<
    (typeof START_RUN_BATCH_TABLE)['failed']['nested'],
    StartRunBatchResult['failed'][number]
  >,
  elicit: { mode: 'enum', requestedSchema: 'author_literal' } satisfies FactProducers<
    typeof ELICIT_TABLE,
    Parameters<ElicitFn>[0]
  >,
} as const;
