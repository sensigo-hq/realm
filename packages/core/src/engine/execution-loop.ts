// Central execution loop — orchestrates eligibility check, claim, dispatcher, evidence capture,
// run state update, and EngineReply construction for the DAG execution model.
// Includes: step claiming, step-level retry, step timeouts, human gate mechanics,
// auto-chaining with fan-out, and registry-based dispatch for adapter and handler steps.
import type {
  RunRecord,
  RunPhase,
  EvidenceSnapshot,
  AgentTraceEntry,
  TraceNormalizationSummary,
  PendingGate,
  StructuredOutputMeta,
  StepDiagnostics,
  UsageRecord,
  ModelText,
  ModelAttempt,
  ModelChoice,
  StepCacheDetail,
  SealArm,
  OutputSource,
  Principal,
  ClaimableErrorClass,
} from '../types/run-record.js';
import { answerAccountOf, answerViaOf, principalOf } from './answer-facts.js';
import { isBareAutoStep as isBareAutoStepDef } from './output-source.js';
import { boundRequestFacts } from './request-facts.js';
import { overdueOf } from './instants.js';
import {
  admitWay,
  respondWayOfGate,
  classifyStop,
  composeWaysOn,
  heldFacts,
  heldStateOf,
  HELD_WORDS,
  uncheckedLeaseOf,
  isHeldUnder,
  waysStoreOf,
  isRaceStop,
  type NotRecordedKind,
  type Party,
  type RaceStop,
  type Unavailable,
  type UnavailableCode,
  type WayOn,
  type WaysContext,
} from './ways.js';
import {
  attachJudged,
  loadSnapshot,
  noteErrorSnapshot,
  snapshotOfBasis,
  writtenSnapshot,
  type Snapshot,
} from './snapshot.js';
import type { ToolCallRecord } from '../types/mcp-types.js';
import {
  isIdentityToRecord,
  isRunsOwnCode,
  lastExecutionIdentity,
  keepsItsCode,
} from '../types/extension-identity.js';
import type {
  EngineReply,
  ExpiryReceipt,
  Outcome,
  RaceEntry,
  ReplyError,
} from '../types/response-envelope.js';
import { WorkflowError } from '../types/workflow-error.js';
import type { WorkflowDefinition, StepDefinition } from '../types/workflow-definition.js';
import { isGateTrust } from '../types/workflow-definition.js';
import type { RunStore, StoreSettlement } from '../store/store-interface.js';
import type { LeaseFacts } from '../store/lease-facts.js';
import type { LeaseHold } from '../store/lease-port.js';
import { persistsField } from '../store/store-fidelity.js';
import type { TraceBufferStore, BufferedEntry } from '../store/trace-buffer-store.js';
import { storeDeclaresSeal, storeDeclaresNonceCarriage } from '../store/trace-buffer-store.js';
import { partitionBufferedEntries, type BufferedEntryPartition } from './trace-adoption.js';
import { computeGateDueState } from './gate-timing.js';
import {
  describeClaimHolder,
  readDrivenBy,
  composeGateClaimSentence,
  readStatedAnswerer,
  judgeCarryOn,
  type Attributed,
  type ActorAbsent,
  type NotCarriedOnReason,
} from './holder.js';
import { answererOf } from './step-view.js';
import {
  buildGuardDelta,
  renderFailCause,
  failureMessagesWithOverlay,
  handlerAbortHint,
} from './settlement.js';
import {
  carriesFailureWords,
  failureTextShape,
  hidesFailureWords,
  noteFailureText,
  noteShapedFailureMessage,
  noteShapedQuestion,
  questionHidingFailureText,
} from './failure-text.js';
import type {
  SettleStepDelta,
  SettlementResult,
  MarkFinalizerResult,
  OpenGateDelta,
  OpeningGate,
  SettleGateDelta,
  SettleGuardDelta,
  ReleaseStepDelta,
} from '../types/settlement.js';
import { captureEvidence } from '../evidence/snapshot.js';
import { failureWordsOf, stopReasonOf } from './failure-words.js';
import { validateOutputSchema, validateTraceSchema } from '../validation/input-schema.js';
import { validationFactsOfError } from '../validation/validation-problems.js';
import { normalizeTrace } from './trace-normalizer.js';
import type { NormalizeTraceResult } from './trace-normalizer.js';
import { TERMINAL_PHASES, DRAIN_CEILING_SECONDS } from './lifecycle.js';
import {
  omitClaim,
  shouldEnforceTimeout,
  DEFAULT_EXECUTION_TIMEOUT_SECONDS,
  resolveCapMs,
  sleepWouldExceedCap,
} from './claim-liveness.js';
import { computeBackoff } from './backoff.js';
import { evaluateAllPreconditions, evaluateGuardConditions } from './precondition.js';
import { ExtensionRegistry } from '../extensions/registry.js';
import { admitEntry } from '../admission.js';
import {
  ENTRY_CALLERS,
  type AdvanceCaller,
  type AnswerCaller,
  type ChainCaller,
  type EngineStepCaller,
  type StepCaller,
} from './callers.js';
import { describeThrown, describeUnrecognised, releaseLineError } from '../release-line.js';
import { createDefaultRegistry } from '../extensions/default-registry.js';
import { StepOutcomeUnknown } from '../extensions/outcome-unknown.js';
import { shellWord } from '../utils/shell-word.js';
import type { ServiceAdapter, ServiceResponse } from '../extensions/service-adapter.js';
import {
  renderTemplate,
  templateReadsFailureMessages,
  UnknownFilterError,
} from './render-template.js';
import { realmBlocks } from './template-blocks.js';
import {
  composeQuestionView,
  mintQuestionView,
  mintSubstitutions,
  questionViewSet,
  stripSpanMarks,
} from './question-view.js';
import { discloseGate } from '../utils/disclosure-tables.js';
import { tierFor, type DisclosureSet } from '../utils/redaction.js';
import {
  consumesInputMap,
  contextTextsOf,
  resolveStepInput,
  templateTextsOf,
  withNewTexts,
} from './input-map.js';
import { formatDuration, formatLagWords } from '../utils/duration.js';
import { keepNewTexts } from './workflow-context-loader.js';
import { gateChoicesOf } from '../workflow/yaml-loader.js';
import { withRememberedStamp } from './remember-stamp.js';
import { recalledEntries, recallKeyOf } from './recall.js';
import { checkBeforeSendOf } from './reserve.js';
import { isRecallStep } from '../workflow/recall-block.js';
import {
  findEligibleSteps,
  findEligibleGuardSteps,
  isWorkflowComplete,
  buildEvidenceByStep,
  propagateSkips,
  deriveRunPhase,
} from './eligibility.js';
import {
  requirementForStep,
  codeRequirementForStep,
  findCapabilityBlockedSteps,
} from './capability.js';
import {
  chosenCodeOf,
  chosenCodeSlot,
  notRegisteredCode,
  type ChosenCodeSlot,
} from './code-source.js';
import { replacedBuiltInLines, replacedBuiltInsOf } from './replaced-built-ins.js';
import {
  checkPreClaim,
  describePending,
  engineStepInput,
  stepsThatCannotRun,
  callableSteps,
  dueExpiry,
  dueExpiryWords,
  openQuestionWords,
  resumeWay,
  offeredResumeWay,
  guardEndingSentence,
  runEndingOf,
  NEW_RUN_SENTENCE,
  pendingCleanupSentence,
  heldLeaseWords,
  pendingCleanupLine,
  judgeProgramFit,
  type GuardOutcome,
  type PendingView,
  type PreClaimRefused,
} from './pending.js';
import {
  resolvePreExecutionAgentAction,
  resolvePostDispatchAgentAction,
} from './error-resolution.js';
import { evidenceToday } from './step-name.js';

/** The host's dispatcher for a step. issue #719 (C4): it may return the step's output as a plain
 *  value, as well as through a promise.
 * @public
 */
export type StepDispatcher = (
  stepName: string,
  input: Record<string, unknown>,
  run: RunRecord,
  signal?: AbortSignal,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

/**
 * What the driver observed about this step's attempt, passed to every place that captures evidence
 * (`ExecuteStepOptions.stepMeta`).
 *
 * `toolCalls` — produced by callStepWithTools. Absent on the callStep path (no tools configured).
 * Present (possibly []) when tools were declared.
 *
 * `structuredOutput` (issue #236) — the caller's own `structured_output: 'strict'` attempt
 * disclosure for THIS attempt.
 *
 * `usage` (issue #600) — what the provider said each WIRE REQUEST cost, in wire order.
 *
 * The three are INDEPENDENT: any one alone must still cause `stepMeta` to be passed. Named (not
 * inlined twice) so `ExecuteStepOptions` and `ExecuteChainOptions` cannot drift apart.
 * @public
 */
export interface StepMeta {
  toolCalls?: ToolCallRecord[];
  structuredOutput?: StructuredOutputMeta;
  usage?: UsageRecord[];
  /**
   * Gap 1, unit A1: the text of each model call of the attempt, or why there is none. Written on
   * the attempt's entry as `model_text`, as given: the engine neither masks nor cuts it, so mask
   * any secret value before passing it, as `realm agent` and `realm listen` do.
   */
  modelText?: ModelText;
  /**
   * Gap 2, unit (i-a): the failed tries of the attempt's model requests, in send order. Written on
   * the same entries as `modelText`, as `model_attempts`, each entry closed to its nine members:
   * numbers, closed words, `null` and the try's send time only. `realm agent` and `realm listen`
   * pass it for an agent step that declares `retry` (gap 2, unit (i-b)).
   */
  modelAttempts?: ModelAttempt[];
  /**
   * The model the step was sent to, and why that one, written on the same entries as `model_choice`.
   * Closed to its members and words; a value that does not fit is left out, and the step goes on.
   * `realm agent` and `realm listen` pass it.
   */
  modelChoice?: ModelChoice;
}

/**
 * What `executeStep` is given: the run, the step to run and its input, and the host's dispatcher,
 * registry and other settings.
 * @public
 */
export interface ExecuteStepOptions {
  runId: string;
  command: string;
  input: Record<string, unknown>;
  /**
   * issue #719: the host's dispatcher. Required when `command` names a step Realm calls it for (see
   * `callsHostDispatcher`): an agent step, an `auto` step with no handler, no service and no
   * `recall`, or a step whose `execution` is missing or unknown. Without it such a call rejects
   * `VALIDATION_OPTION_INVALID` before anything is read or written.
   */
  dispatcher?: StepDispatcher;
  /**
   * Extension registry for resolving service adapters and step handlers.
   * When omitted, the engine uses the built-in default registry (includes `FileSystemAdapter`).
   */
  registry?: ExtensionRegistry;
  /** @see StepMeta */
  stepMeta?: StepMeta;
  /**
   * Optional agent-submitted trace entries for this step.
   * Silently dropped for non-agent steps. When present on agent steps, the
   * normalizer canonicalizes and persists them in the EvidenceSnapshot.
   */
  trace?: AgentTraceEntry[];
  /**
   * Optional trace buffer store for incremental trace ingestion (B-lite).
   * When provided, WAL entries for (runId, stepId) are merged with any trace
   * submitted on execute_step before canonicalization.
   * When absent, behaviour is identical to the pre-B-lite path.
   */
  traceBufferStore?: TraceBufferStore;
  /**
   * Client-minted, opaque per-step-attempt writer identity (issue #197 PR-2, design §2) — pre-
   * validated at the tool/CLI layer (shape, presence-on-non-agent-step); the engine never
   * validates its shape, only uses it as an opaque comparison key. Honored ONLY when the
   * configured `traceBufferStore` declares `writer_nonce_carriage` (the activation gate,
   * design §3) — on a lesser store this is IGNORED entirely (the honest #185 adopt-all floor),
   * since that store's WAL entries are bare too and honoring a real nonce there would self-demote
   * the claimant's own bare evidence to "foreign". Absent ⇒ ⊥ (bare/anonymous writer class),
   * today's byte-identical behavior.
   */
  writerNonce?: string;
  /**
   * Issue #625 (the holder slice): the host PROGRAM taking this step — its name, how that name is
   * known, and the host's channel. Written on the step's claim as `holder` (beside the `since` the
   * store stamps) and on the evidence of every attempt this call runs as `driven_by`. A label for
   * people and replies: never compared, never a reason to refuse. A malformed value is refused
   * (`VALIDATION_ACTOR_INVALID`) before anything is read or written; absent ⇒ none recorded. Stored
   * as given; every reader shows `by` without spaces at either end.
   */
  driver?: Attributed;
  /**
   * Issue #625 PR-2a (decision C3): how a BARE `auto` step's output was obtained, recorded on its
   * evidence entry as `output_source`. The engine's own loop sets it for the steps it runs; any
   * other caller leaves it absent and a bare step it names records `'driven_step'` (its output is
   * what the caller's dispatcher returned). Ignored for every step that is not a bare `auto` step.
   */
  outputSource?: OutputSource;
  /**
   * The caller, naming itself (decision C151): the call the expiry line names (`this <caller> call
   * …`, `enacted_via`) when this call carries out an expired question first. Default
   * `'executeStep'` (a program's own call); the one other word is `'agent'` (round 20's finding 5
   * trimmed `executeEngineStep`, which no longer calls through here). With any other value the call
   * REJECTS `VALIDATION_CALLER_INVALID` before anything is read or written (the admission step).
   */
  caller?: StepCaller;
  /**
   * issue #729 (the Q3 unit): the party whose call this is, when the door knows it — the MCP
   * `execute_step` handler sets `'agent'`. Absent = the program itself (an embedder, the CLI, the
   * engine's own chain), and that absence is its identity on this axis: no judge treats an absent
   * party as a party. Read by the one admission (`admitWay`, `WaysContext.party`): an agent's
   * by-name call on an eligible engine step is refused and told to advance. Not one of
   * `PARTIES` ⇒ `VALIDATION_OPTION_INVALID` before anything is read or written.
   * @see WaysContext.party
   */
  party?: Party;
  /**
   * #729 PR-4: the host's disclosure set, when it has one. A gate this call opens mints its question
   * with it — span marks stripped, the declared values masked, and, when the set is complete (not
   * withheld, not partial), cut to the view budget. Core builds none: without it a gate's question is
   * stored as rendered, uncut.
   */
  disclosure?: DisclosureSet;
}

/**
 * What `submitHumanResponse` is given: the run, the question and the chosen answer, and who
 * answered, through which channel.
 * @public
 */
export interface SubmitGateOptions {
  runId: string;
  gateId: string;
  choice: string;
  /**
   * Extension registry for resolving finalizer handlers when resolving this gate completes
   * the run (the gate-completion terminal transition drains `complete`/`always` finalizers).
   * When omitted, the engine uses the default (filesystem-only) registry — a finalizer whose
   * handler is not in that registry is recorded as a non-fatal failure. Callers that resolve
   * gates on workflows with finalizers should thread their run registry here.
   */
  registry?: ExtensionRegistry;
  /**
   * Issue #279 (increment 2, PR-D; design record D-5): unenforced attribution passthrough — flows
   * into the `SettleGateDelta.respondedBy` field AND the gate_response evidence snapshot's own
   * `responded_by` field when supplied. RECORDED, not enforced (the bearer-gateId-as-sole-
   * credential model stays authoritative); no arm ever reads it.
   */
  respondedBy?: string;
  /**
   * Issue #625 (the holder slice): the claim token the caller was handed on the reply that opened
   * this question (`gate.claim_token`), passed back unchanged. JUDGED inside the answer's write and
   * reported on the reply's `gate_claim` and on the answer's evidence entry as `claim_proof` — it
   * NEVER decides whether the answer is recorded (the answer is decided by `gateId` alone). Only
   * "not passed" is absent: an empty string is a wrong value, not no value.
   */
  claimToken?: string;
  /**
   * Issue #625 (the holder slice): the host PROGRAM making this call — its name, how that name is
   * known, and the host's channel. Written as `driven_by` on the entry of every cleanup step this
   * answer drains — and only those: the answer's own entry names its person by `responded_by`,
   * never by this. A label for people and replies: never compared, never a reason to refuse. A
   * malformed value is refused (`VALIDATION_ACTOR_INVALID`) before anything is read or written;
   * absent ⇒ none recorded.
   */
  driver?: Attributed;
  /**
   * The caller, naming itself (decision C151): the call the expiry line names (`this <caller> call
   * …`, `enacted_via`) when this late answer carries out the question's expiry. Default
   * `'submitHumanResponse'` (a program's own call); the MCP tool passes `'submit_human_response'`,
   * `realm run respond` `'respond'`, `realm workflow run` `'run'`, `realm agent` `'agent'`. With any
   * other value the call REJECTS `VALIDATION_CALLER_INVALID` before anything is read or written
   * (the admission step).
   */
  caller?: AnswerCaller;
  /**
   * #627 W (§5.8): the route this answer arrived through, as the calling DOOR declares it — the MCP
   * answer tool passes `mcp`, its form `mcp_form`, `realm run respond` and the `realm run` prompt
   * `cli`. Recorded as `answer.route` on the answer's entry; absent ⇒ `route_not_declared` is
   * recorded. A route sent by a tool's caller never reaches this: the door passes its own.
   */
  route?: string;
  /** #627 W (§5.2): with route `mcp_form`, what showed the question (`shownViewEvidence`). */
  shown?: { renderer: string };
  /**
   * #627 W (§5.8, F29): what the door's transport authenticated — an API key's id, `realm serve`'s
   * shared token, or the door's typed absence. Absent ⇒ `principal_not_passed` is recorded. Never a
   * secret.
   */
  principal?: Principal;
  /**
   * #627 W (§5.2 row 3, F30): the answer came through the MCP fallback, whose answer tool asks the
   * client to have its user approve each call. Recorded as `client_prompt_requested`; admission never
   * waits on it (Realm cannot see the prompt).
   */
  clientPromptRequested?: boolean;
  /**
   * The filter-mask fix (Amendment 1): the door's disclosure set, used for the reply's ways and every
   * step the carry-on runs — a `run_step` way's prompt is rendered with each value masked before its
   * filters, at the set's audience tier. The MCP door passes its set (its reply shows the next step's
   * prompt to the client); the CLI and Slack pass none: none of them shows a step's prompt.
   */
  disclosure?: DisclosureSet;
  /**
   * #625 PR-2b A2a: the trace buffer store for the steps the carry-on runs, as `advanceRun` is given
   * it (`AdvanceRunOptions.traceBufferStore`).
   */
  traceBufferStore?: TraceBufferStore;
  /**
   * #625 PR-2b A2a: how much of this call's time is left, in milliseconds, measured by the caller on
   * its own clock. When the answer carries the run on, `remainingMs` is read before each next step is
   * claimed: at zero or below no further step starts — a step that has started runs to its end — and
   * the reply's `gate_claim.chain_stopped` is `'budget'`, with the steps still owed in its `advance`
   * way. Without it nothing bounds the carry-on: it runs to the run's next pause. The MCP answer tool
   * passes its 240 seconds from the tool call's start.
   */
  budget?: { remainingMs: () => number };
  /**
   * #603 A3a: the account the calling door says sent this answer, as its channel reports it, and the
   * forms that name that account (for Slack user `U1`: `U1` and `<@U1>`; default: `user` alone). With
   * it, the answer's write lets the account answer only when the question does (`judgeAnswerer`) —
   * otherwise `STATE_ANSWERER_MISMATCH`, and nothing is written — and records it, `forms` aside, as
   * `answer.channel_evidence` beside the route. Without it the answer is not compared.
   */
  channelEvidence?: {
    user: string;
    forms?: string[];
    team?: string;
    ts?: string;
    thread_ts?: string;
  };
  /** #603 A3a: the project's answerers, passed by the door with each answer — compared, with channel
   *  evidence, only for a question that names no one. */
  projectAnswerers?: string[];
}

/**
 * What `executeChain` is given; the same settings as `ExecuteStepOptions`, each documented there.
 * @public
 */
export interface ExecuteChainOptions {
  runId: string;
  command: string;
  input: Record<string, unknown>;
  /** @see ExecuteStepOptions.dispatcher */
  dispatcher?: StepDispatcher;
  /** @see ExecuteStepOptions.registry */
  registry?: ExtensionRegistry;
  /** @see StepMeta */
  stepMeta?: StepMeta;
  /** @see ExecuteStepOptions.trace */
  trace?: AgentTraceEntry[];
  /** @see ExecuteStepOptions.traceBufferStore */
  traceBufferStore?: TraceBufferStore;
  /** @see ExecuteStepOptions.writerNonce */
  writerNonce?: string;
  /** @see ExecuteStepOptions.driver */
  driver?: Attributed;
  /**
   * The caller, naming itself (decision C151): the call the expiry line names (`this <caller> call
   * …`, `enacted_via`) when this call carries out an expired question first — before its named step
   * or before a step it chains into. Default `'executeChain'` (a program's own call); the MCP tool
   * passes `'execute_step'`, `realm agent` `'agent'`, `realm workflow run` `'run'`. With any other
   * value the call REJECTS `VALIDATION_CALLER_INVALID` before anything is read or written (the
   * admission step).
   */
  caller?: ChainCaller;
  /**
   * @see ExecuteStepOptions.party — the named step's call carries it (the options spread into it);
   * the steps the chain runs after it are the engine's own and carry none.
   */
  party?: Party;
  /** @see ExecuteStepOptions.disclosure — the named step and every step the chain runs. */
  disclosure?: DisclosureSet;
  /**
   * #729, the claim window (CW-2b): the lease under which `claimStepForDrive` took the named agent
   * step's claim. The step is saved under that claim: no claim is taken, and every write is fenced on
   * the record's own token. When, at the save, the claim no longer names the lease, the answer is not
   * saved and the call is refused `STATE_CLAIM_LOST` (`claim_removed`). The steps the chain runs after
   * it take their own claims. For a step that is not an agent step it changes nothing. `executeStep`
   * does not take it.
   * @beta
   */
  heldClaim?: { hold: LeaseHold };
  /**
   * Gap 2, unit (ii-a): the named agent step failed because its model request failed, and it takes
   * its failure path. Core settles the step failed with one error evidence entry, written as a
   * validation-exhausted step's is: nothing is dispatched or validated, and `input` must be `{}`.
   * For a step that declares `on_model_failure: default` (gap 2, unit (iii)), core instead completes
   * it with its `validation_exhaustion.default_output` after that entry: a second entry, the default
   * answer, with `settled_by_default`, the same `failure_kind` and the step's count of refused
   * answers, and no usage, texts or tries (those stay on the error entry).
   * The caller passes facts only; core mints the code, its category, its action and `retryable`:
   * `STEP_RETRY_EXHAUSTED` when the step's `retry` used up its tries (`stop_reason: 'attempts'`) or
   * its time (`'total_timeout'`), otherwise `MODEL_REQUEST_FAILED`. Five pairs of `kind` and
   * `stop_reason` are admitted: `transient` with `attempts`, `total_timeout`, `non_retryable` (the
   * step's `retry` does not try it again) or `no_retry_policy` (the step has no `retry`);
   * `permanent` with `non_retryable`. Any other pair, a value outside its type, a step that is not
   * an agent step or a non-empty `input` is refused before anything is read or written. So are (gap
   * 2, unit (ii-b2)) a step that declares neither `on_model_failure: fail` nor `default` (or
   * `default` with no `validation_exhaustion.default_output`, unit (iii)), a `stop_reason` of
   * `attempts` or `total_timeout` for a step that declares no `retry`, and `no_retry_policy` for a
   * step that declares one. The entry's `diagnostics.failure_kind` is `kind`, which a later step reads as
   * `$settlement.<step>.failure_kind`.
   */
  modelFailure?: {
    /**
     * Whether a later try might pass (`transient`) or the request will fail the same way (`permanent`).
     * A `setup` failure (`classifyModelFailure`'s word for one an operator must fix first) is refused
     * here: its step stays open.
     */
    kind: 'transient' | 'permanent';
    /** Why the step stopped trying, as the caller judged it (no judging order applies here). */
    stop_reason: NonNullable<EvidenceSnapshot['stop_reason']>;
    /** The failure's text, as the caller would show it. Mask any secret first: core stores it as given. */
    message: string;
    /** The attempt the failure ended, a whole number above 0: the entry's `attempt`. */
    attempt: number;
    /** The failure's class, in a drive-failure entry's words. */
    error_class: ClaimableErrorClass;
    /** The HTTP status the request last got, or `null` when it got none. */
    status: number | null;
    /** The model client's own count of its tries, when the caller has it. */
    attempts_sdk?: number;
  };
  /** @see AdvanceRunOptions.onStep — called for each step this call runs after the named one. */
  onStep?: AdvanceRunOptions['onStep'];
  /** @see AdvanceRunOptions.onTaken — for each step this call finds another process holding. */
  onTaken?: AdvanceRunOptions['onTaken'];
  /** @see AdvanceRunOptions.onNotRecorded — for each step it ran whose outcome was not recorded. */
  onNotRecorded?: AdvanceRunOptions['onNotRecorded'];
  /**
   * @see AdvanceRunOptions.onGuard — for each guard the call lists in `chained_auto_steps`: those
   * the named step's own write decided, and those decided after it.
   */
  onGuard?: AdvanceRunOptions['onGuard'];
}

/** Gap 2, unit (ii-a): `executeChain`'s `modelFailure`, as its named step's body takes it. */
type ChainModelFailure = NonNullable<ExecuteChainOptions['modelFailure']>;

/** issue #625: the one line added to a reply when a store keeping claims dropped the claimant. */
const DROPPED_CLAIMANT_WARNING = 'this run store did not record who took the step';

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes `dispatch` with a cancellation signal. If `dispatch` does not complete within `ms`
 * milliseconds, the signal is aborted and a STEP_TIMEOUT WorkflowError is thrown.
 */
async function withTimeout<T>(
  dispatch: (signal: AbortSignal) => Promise<T>,
  ms: number,
  stepName: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new WorkflowError(`Step '${stepName}' timed out after ${ms}ms`, {
          code: 'STEP_TIMEOUT',
          category: 'ENGINE',
          agentAction: 'report_to_user',
          retryable: false,
          // issue #140: details gain `stepId` alongside the pre-existing `stepName` — additive,
          // never removes stepName (byte-identical shape for any existing consumer of that key).
          details: { stepName, stepId: stepName, timeout_ms: ms },
        }),
      );
    }, ms);
  });

  // issue #719: the call runs inside an async function, so a dispatcher that throws synchronously,
  // is not a function, or returns a plain value still settles `call` — and the `finally` clears the
  // timer on every path. Evaluating `dispatch(...)` among `Promise.race`'s arguments left the timer
  // running for a synchronous throw, and its STEP_TIMEOUT rejected unhandled up to an hour later.
  const call = (async () => await dispatch(controller.signal))();
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Issue #220: default per-step threshold for bounded validation-rejection exhaustion — the
 * multiple-of-(schemaRetries+1) alignment formula at k=2 (two full default `realm agent` repair
 * drives, schemaRetries defaulting to 2 ⇒ 3 attempts/drive ⇒ termination lands at drive
 * boundaries at defaults). Exported so `realm agent`'s drive-time coherence warn (run-agent.ts)
 * and a per-step `validation_exhaustion.threshold` override (yaml-loader.ts) share ONE source of
 * truth. Every countable agent step (see `countRejection` below) is auto-enrolled at this
 * threshold — there is no reachable default-off posture in PR-1.
 */
export const DEFAULT_VALIDATION_EXHAUSTION_THRESHOLD = 6;

/**
 * Resolves and calls the service adapter for an auto step with `uses_service`.
 *
 * @param rateLimiterRegistry - Stable registry for rate-limiter state. Must be the same
 *   instance across all retry attempts of this step so that pause/resume coordination
 *   is preserved. Created once per executeStep() invocation and shared here.
 * @param chosen - The attempt's slot for the code it chose (#828 unit 2c), filled at the lookup.
 */
async function callAdapter(
  stepDef: StepDefinition,
  definition: WorkflowDefinition,
  options: ExecuteStepOptions,
  pendingRun: RunRecord,
  rateLimiterRegistry: ExtensionRegistry,
  chosen: ChosenCodeSlot,
  signal?: AbortSignal,
  checkBeforeSend?: (signal?: AbortSignal) => Promise<void>,
): Promise<{
  output: Record<string, unknown>;
  resolvedParams: Record<string, unknown> | undefined;
}> {
  const serviceName = stepDef.uses_service!;
  const serviceDef = definition.services?.[serviceName];
  if (serviceDef === undefined) {
    throw new WorkflowError(`Service '${serviceName}' not found in workflow definition`, {
      code: 'ENGINE_ADAPTER_FAILED',
      category: 'ENGINE',
      agentAction: 'stop',
      retryable: false,
      stepId: options.command,
    });
  }

  // Adapter lookup: use the caller-provided registry for custom adapters; fall back to
  // the built-in default registry (FileSystemAdapter etc.) when none is provided.
  const lookupRegistry = options.registry ?? createDefaultRegistry();
  const adapter = lookupRegistry.getAdapter(serviceDef.adapter);
  // #828 unit 2c: the attempt's record takes the code chosen here, before the input map, the method
  // check, the rate-limit wait and the call. A hand-built service that names no adapter keeps
  // `not_looked_up`: there was no adapter name to look up.
  if (typeof serviceDef.adapter === 'string') {
    chosen.code =
      adapter === undefined
        ? notRegisteredCode('adapter', serviceDef.adapter, serviceName)
        : chosenCodeOf(lookupRegistry, 'adapter', serviceDef.adapter, adapter, serviceName);
  }
  if (adapter === undefined) {
    // UX hint: when the missing name is not among the registry's current names and the
    // definition declares no `extensions`, point at the deployment manifest.
    const extensionHint =
      !lookupRegistry.has('adapter', serviceDef.adapter) && definition.extensions === undefined
        ? `. Declare this adapter under 'adapters:' in realm.yaml at your deployment root.`
        : '';
    throw new WorkflowError(
      `Adapter '${serviceDef.adapter}' for service '${serviceName}' is not registered${extensionHint}`,
      {
        // #134 discriminator: minted at the NOT-REGISTERED site ONLY (not the service-not-found or
        // adapter-runtime throws), so Step 5 can settle this RECOVERABLY instead of terminal-burning.
        code: 'ENGINE_ADAPTER_NOT_REGISTERED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
        stepId: options.command,
      },
    );
  }

  // Credentials are bound at adapter CONSTRUCTION time via the deployment manifest
  // (realm.yaml) — the engine injects no auth. `auth.token_from` was removed in v0.14.0.
  const config: Record<string, unknown> = {
    adapter: serviceDef.adapter,
    trust: serviceDef.trust,
    ...(stepDef.config ?? {}),
  };

  const method = stepDef.service_method ?? 'fetch';
  const operation = stepDef.operation ?? options.command;

  const adapterParams = resolveStepInput(stepDef.input_map, options.input, pendingRun);

  // Guard: `delete` is optional on ServiceAdapter. If the adapter omits it, surface
  // ADAPTER_OP_UNSUPPORTED rather than allowing a TypeError from an undefined call.
  const adapterMethod = adapter[method as keyof ServiceAdapter];
  if (typeof adapterMethod !== 'function') {
    throw new WorkflowError(
      `Adapter '${serviceDef.adapter}' does not support service_method '${method}'`,
      {
        code: 'ADAPTER_OP_UNSUPPORTED',
        category: 'ENGINE',
        agentAction: 'report_to_user',
        retryable: false,
      },
    );
  }

  // Proactive rate limiting: acquire a token before calling the service.
  // rateLimiterRegistry is always defined (step-scoped; see executeStep).
  if (serviceDef.rate_limit?.requests_per_second !== undefined) {
    await rateLimiterRegistry
      .getOrCreateRateLimiter(serviceName, serviceDef.rate_limit)
      .acquire(signal);
  }

  // The last act before the call, so a step that never sent never counts as one that may have.
  await checkBeforeSend?.(signal);
  let response: ServiceResponse;
  try {
    response = await (adapterMethod as ServiceAdapter['fetch']).call(
      adapter,
      operation,
      adapterParams,
      config,
      signal,
    );
  } catch (err) {
    if (err instanceof StepOutcomeUnknown) throw err;
    if (err instanceof WorkflowError) {
      if (err.code === 'SERVICE_RATE_LIMITED') {
        // Resolve retry_after through the three-tier fallback chain:
        //   1. Header value (already on err.retry_after from the adapter)
        //   2. rate_limit.fallback_retry_seconds from YAML
        //   3. adapter.defaultRetryAfterSeconds constant
        // Apply min_retry_seconds as a floor — overrides short Retry-After header values.
        const rawRetryAfter =
          err.retry_after ??
          serviceDef.rate_limit?.fallback_retry_seconds ??
          adapter?.defaultRetryAfterSeconds;
        const minRetry = serviceDef.rate_limit?.min_retry_seconds;
        const resolvedRetryAfter =
          minRetry !== undefined ? Math.max(rawRetryAfter ?? 0, minRetry) : rawRetryAfter;

        // Pause the token bucket for the resolved retry window.
        // The cap (Math.min with max_retry_seconds) is applied before calling pause() so
        // that concurrent callers are never held longer than max_retry_seconds. The pause
        // fires before the fail-fast throw below — this is intentional: even when the
        // current step exits immediately, the bucket is paused to prevent a burst of
        // immediate retries from concurrent steps against an already-overloaded service.
        const maxRetry = serviceDef.rate_limit?.max_retry_seconds;
        if (
          serviceDef.rate_limit?.requests_per_second !== undefined &&
          resolvedRetryAfter !== undefined
        ) {
          const pauseDuration =
            maxRetry !== undefined ? Math.min(resolvedRetryAfter, maxRetry) : resolvedRetryAfter;
          if (pauseDuration > 0) {
            rateLimiterRegistry
              .getOrCreateRateLimiter(serviceName, serviceDef.rate_limit)
              .pause(pauseDuration);
          }
        }

        // Fail fast when the retry window exceeds max_retry_seconds.
        // The pause above has already fired with a capped duration — this throw
        // signals the retry loop to stop rather than wait the full retry window.
        if (
          maxRetry !== undefined &&
          resolvedRetryAfter !== undefined &&
          resolvedRetryAfter > maxRetry
        ) {
          throw new WorkflowError(err.message, {
            code: 'SERVICE_RATE_LIMITED',
            category: 'SERVICE',
            agentAction: 'report_to_user',
            retryable: false,
            retry_after: resolvedRetryAfter,
            ...(Object.keys(err.details).length > 0 ? { details: err.details } : {}),
          });
        }

        // Re-throw with the resolved retry_after (may differ from original).
        if (resolvedRetryAfter !== err.retry_after) {
          throw new WorkflowError(err.message, {
            code: 'SERVICE_RATE_LIMITED',
            category: 'SERVICE',
            agentAction: 'wait_and_proceed',
            retryable: true,
            ...(resolvedRetryAfter !== undefined ? { retry_after: resolvedRetryAfter } : {}),
            ...(Object.keys(err.details).length > 0 ? { details: err.details } : {}),
          });
        }
      }
      throw err;
    }
    // issue #620 PR-C: say which copy the error came from before wrapping it.
    const unrecognised = describeUnrecognised(err, WorkflowError);
    const message = `Adapter '${serviceDef.adapter}' threw: ${describeThrown(err)}`;
    if (unrecognised.kind !== 'not_realm') {
      throw releaseLineError(unrecognised, {
        role: `Adapter '${serviceDef.adapter}'`,
        message,
        thrown: describeThrown(err),
        code: 'ENGINE_ADAPTER_FAILED',
        stepId: options.command,
        foreignCode: readForeignCode(err),
      });
    }
    throw new WorkflowError(message, {
      code: 'ENGINE_ADAPTER_FAILED',
      category: 'ENGINE',
      agentAction: 'stop',
      retryable: false,
      stepId: options.command,
    });
  }

  const output =
    typeof response.data === 'object' && response.data !== null
      ? (response.data as Record<string, unknown>)
      : { data: response.data, status: response.status };
  return {
    output,
    resolvedParams: stepDef.input_map !== undefined ? adapterParams : undefined,
  };
}

/**
 * A thrown value's `code`, read inside a `try` (issue #620 PR-C): the value came from project code,
 * so its `code` may be a throwing getter.
 */
function readForeignCode(err: unknown): unknown {
  try {
    return (err as { code?: unknown }).code;
  } catch {
    return undefined;
  }
}

type HandlerCallResult =
  | { kind: 'data'; output: Record<string, unknown>; resolvedParams?: Record<string, unknown> }
  | {
      kind: 'warn';
      output: Record<string, unknown>;
      message: string;
      resolvedParams?: Record<string, unknown>;
    }
  | { kind: 'abort'; message: string };

/**
 * Resolves and calls the step handler for an auto step with a `handler` reference. `chosen` is the
 * attempt's slot for the code it chose (#828 unit 2c), filled at the lookup, before the input map
 * and the call.
 */
async function callHandler(
  stepDef: StepDefinition,
  options: ExecuteStepOptions,
  pendingRun: RunRecord,
  evidenceByStep: Record<string, Record<string, unknown>>,
  chosen: ChosenCodeSlot,
  signal?: AbortSignal,
  checkBeforeSend?: (signal?: AbortSignal) => Promise<void>,
): Promise<HandlerCallResult> {
  const handlerName = stepDef.handler!;
  const lookupRegistry = options.registry ?? createDefaultRegistry();
  const handler = lookupRegistry.getHandler(handlerName);
  chosen.code =
    handler === undefined
      ? notRegisteredCode('handler', handlerName)
      : chosenCodeOf(lookupRegistry, 'handler', handlerName, handler);
  if (handler === undefined) {
    throw new WorkflowError(`Handler '${handlerName}' is not registered`, {
      // #134 discriminator: minted at the NOT-REGISTERED site ONLY (not the ran-and-threw throw
      // below), so Step 5 can settle this RECOVERABLY instead of terminal-burning the step.
      code: 'ENGINE_HANDLER_NOT_REGISTERED',
      category: 'ENGINE',
      agentAction: 'stop',
      retryable: false,
      stepId: options.command,
    });
  }

  // issue #688: keyed on the map alone, never on `consumesInputMap` (input-map.ts). On executeStep's
  // one arm into here (`auto` with a `handler`) the two agree; the cleanup-step drains also call this,
  // with `input: {}`, and resolve a loader-bypassed finalizer's map here (the #519 residual class) —
  // an `auto`-only rule would silently drop it.
  const resolvedInput =
    stepDef.input_map !== undefined
      ? resolveStepInput(stepDef.input_map, options.input, pendingRun)
      : options.input;
  const handlerResolvedParams = stepDef.input_map !== undefined ? resolvedInput : undefined;

  // The last act before the call, as in `callAdapter`.
  await checkBeforeSend?.(signal);
  let result: Awaited<ReturnType<typeof handler.execute>>;
  try {
    result = await handler.execute(
      { params: resolvedInput },
      {
        run_id: options.runId,
        run_params: pendingRun.params,
        config: stepDef.config ?? {},
        resources: evidenceByStep,
      },
      signal,
    );
  } catch (err) {
    if (err instanceof WorkflowError || err instanceof StepOutcomeUnknown) throw err;
    // issue #620 PR-C: say which copy the error came from before wrapping it.
    const unrecognised = describeUnrecognised(err, WorkflowError);
    const message = `Handler '${handlerName}' threw: ${describeThrown(err)}`;
    if (unrecognised.kind !== 'not_realm') {
      throw releaseLineError(unrecognised, {
        role: `Handler '${handlerName}'`,
        message,
        thrown: describeThrown(err),
        code: 'ENGINE_HANDLER_FAILED',
        stepId: options.command,
        foreignCode: readForeignCode(err),
      });
    }
    throw new WorkflowError(message, {
      code: 'ENGINE_HANDLER_FAILED',
      category: 'ENGINE',
      agentAction: 'stop',
      retryable: false,
      stepId: options.command,
    });
  }

  if (result.abort !== undefined) {
    return { kind: 'abort', message: result.abort.message };
  }
  if (result.warn !== undefined) {
    return {
      kind: 'warn',
      output: result.data ?? {},
      message: result.warn.message,
      ...(handlerResolvedParams !== undefined ? { resolvedParams: handlerResolvedParams } : {}),
    };
  }
  return {
    kind: 'data',
    output: result.data ?? {},
    ...(handlerResolvedParams !== undefined ? { resolvedParams: handlerResolvedParams } : {}),
  };
}

/**
 * issue #729 PR-0 (PR0-CONTRACT §3, D2 D-9): what a reply's ways are judged with — the run's
 * definition, the enactor (this program with the caller's registry, or an observer when the caller
 * passed none: C33, a read never executes project code) and whether the store keeps claims (absent
 * ⇒ false, fail closed). `opening_token` only on the reply whose own call opened the question (A-17).
 */
function waysContext(
  store: Pick<RunStore, 'persistsClaims'> & Partial<Pick<RunStore, 'clock'>>,
  definition: WorkflowDefinition,
  registry: ExtensionRegistry | undefined,
  // issue #729 (the Q3 unit): `party` only at the admission (Step 2, `byNameRefusal`) — never on a
  // reply's composed ways (`waysOf`): the offer side is the door's (`narrowForDoor`).
  extra: Pick<
    WaysContext,
    'opening_token' | 'presented' | 'party' | 'held_claim' | 'disclosure'
  > = {},
): WaysContext {
  return {
    definition: { ok: definition },
    enactor: registry !== undefined ? { kind: 'this_program', registry } : { kind: 'observer' },
    // #715 (b) (02 §C.1): with what the reply's instant stands on.
    store: waysStoreOf(store),
    ...extra,
  };
}

/**
 * #729 CW-1b part 2: a settlement's run as the snapshot the store returned it in: its reading and the
 * lease facts the store attached (`StoreSettlement.lease_facts`).
 */
function settledSnapshot(result: { run: RunRecord; at: Date; lease_facts?: LeaseFacts }): Snapshot {
  return writtenSnapshot(result.run, result.at, result.lease_facts);
}

/**
 * issue #729 PR-0: a reply's ways — composed by `composeWaysOn` from ONE snapshot: the record the
 * reply describes, at the reading the call judged it with (the reading taken before the call's load,
 * which is also the instant its writes used — no clock read here). Never stored: a replayed call gets
 * fresh ways. #729 CW-1b part 2: the snapshot of the store call the record came from, its lease facts
 * included, so `held_elsewhere` reads them.
 */
function waysOf(
  store: Pick<RunStore, 'persistsClaims'>,
  definition: WorkflowDefinition,
  snap: Snapshot,
  registry: ExtensionRegistry | undefined,
  // The filter-mask fix (B2): the host's set — a `run_step` way's prompt masks each value before
  // its filters; absent, the prompt renders as before.
  disclosure: DisclosureSet | undefined,
  extra: Pick<WaysContext, 'opening_token' | 'presented' | 'held_claim'> = {},
): Pick<EngineReply, 'ways' | 'unavailable' | 'basis'> {
  return composeWaysOn(
    snap,
    waysContext(store, definition, registry, {
      ...extra,
      ...(disclosure !== undefined ? { disclosure } : {}),
    }),
  );
}

/**
 * #729 CW-2b: a call's reply ways — `waysOf` with the step the call holds under its lease
 * (`held_claim`, when it holds one), so a reply never tells the call that another program holds its
 * own step. Built once per `executeStep` body; every reply that carries ways composes them through it.
 */
type ReplyWays = (
  snap: Snapshot,
  extra?: Pick<WaysContext, 'opening_token' | 'presented'>,
) => Pick<EngineReply, 'ways' | 'unavailable' | 'basis'>;

/** #729 CW-2b: the {@link ReplyWays} of one call. */
function replyWaysOf(
  store: Pick<RunStore, 'persistsClaims'>,
  definition: WorkflowDefinition,
  registry: ExtensionRegistry | undefined,
  held: WaysContext['held_claim'],
  disclosure: DisclosureSet | undefined,
): ReplyWays {
  return (snap, extra = {}) =>
    waysOf(store, definition, snap, registry, disclosure, {
      ...extra,
      ...(held !== undefined ? { held_claim: held } : {}),
    });
}

/** issue #729 PR-0 (D3 A-1): whether a composition offers a way that moves the run on. */
function hasProgressWay(composed: Pick<EngineReply, 'ways'>): boolean {
  return composed.ways.some(
    (w) =>
      w.verb === 'respond' ||
      w.verb === 'advance' ||
      (w.verb === 'run_step' && w.brief.execution === 'agent'),
  );
}

/**
 * #715 (b) (Amendment 4, D6-17): an error reply about a record this call holds, composed with no ways
 * (so no `basis`), is handed the snapshot of that record — what a host that composes after the call
 * judges. A reply with a `basis` keeps the basis's. Returns the reply.
 */
function judgedOn<T extends EngineReply>(reply: T, snapshot: Snapshot): T {
  if (reply.basis === undefined && reply.error !== undefined)
    noteErrorSnapshot(reply.error, snapshot);
  return reply;
}

/** issue #729 PR-0: the ways of a reply that judges none (no run was read, or the run has stopped the call). */
function noWays(): Pick<EngineReply, 'ways' | 'unavailable'> {
  return { ways: [], unavailable: [] };
}

/**
 * issue #729 PR-0 (D3 A-6): `admitWay`'s verdict on the step this call names, on `snap` (#729 CW-1b
 * part 2: its lease facts included) — `undefined` when it is admitted.
 */
function byNameRefusal(
  store: Pick<RunStore, 'persistsClaims'>,
  definition: WorkflowDefinition,
  snap: Snapshot,
  options: Pick<ExecuteStepOptions, 'runId' | 'command' | 'registry' | 'party'>,
): Unavailable | undefined {
  const admission = admitWay(
    'run_step',
    snap,
    // issue #729 (the Q3 unit): the same judge as Step 2, with the call's party (R26: one judge).
    waysContext(store, definition, options.registry, {
      ...(options.party !== undefined ? { party: options.party } : {}),
    }),
    { run_id: options.runId, command: options.command },
  );
  return 'ok' in admission ? undefined : admission;
}

/**
 * issue #729 PR-0 (PR0-CONTRACT §2; Amendments 7, 11; T-1): the typed part of an error reply — its
 * remedies (judged ways), the step a stop is about when the error names one, and the error's typed
 * facts where its producer wrote them.
 */
function replyErrorOf(err: WorkflowError, remedy: WayOn[] = [...(err.remedy ?? [])]): ReplyError {
  return {
    remedy,
    ...(err.about !== undefined ? { about: err.about } : {}),
    ...(err.facts !== undefined ? { facts: err.facts } : {}),
  };
}

/**
 * issue #729 PR-0 (D-8 row 6; Table rows 33–34): an answer refused for its gate id — its own action
 * word stays the error's (`report_to_user`, fixed), and the reply carries the run's ways, the
 * refusal (`gate_not_open`, naming the open gate) and, as the error's remedy, the refusal's: the open
 * question's answer, what carries out its expiry when its time is up, or reading the run.
 */
function gateMismatchReply(
  reply: EngineReply,
  ways: Pick<EngineReply, 'ways' | 'unavailable' | 'basis'>,
  refusal: Unavailable | undefined,
): EngineReply {
  return {
    ...reply,
    ...ways,
    ...(refusal !== undefined ? { refusal } : {}),
    error: {
      ...(reply.error ?? { remedy: [] }),
      remedy: refusal !== undefined ? [...refusal.remedy] : [],
    },
  };
}

/**
 * issue #729 PR-0 (D3 A-6): the codes of a step named by its caller that is not callable now —
 * `admitWay`'s by-name verdicts (`judgeStepByName`), each implying the step is not eligible. A
 * `refused_before_claim` or `capability_missing` verdict is not one of them: the step is eligible,
 * and `checkPreClaim` and the dispatch answer it as before (decision C4: the capability refusal
 * stays the post-claim failure that records `capability_blocks`).
 */
const NOT_CALLABLE_CODES: ReadonlySet<UnavailableCode> = new Set<UnavailableCode>([
  'not_a_step',
  'run_ended',
  'step_settled',
  'step_engine_decided',
  'question_due',
  'gated_step',
  'question_open',
  'held_elsewhere',
  'upstream_cannot_run',
  'deps_unsettled',
  'not_eligible',
]);

/**
 * Why a step named by a caller cannot be called now (decision C104), as `context_hint` says it after
 * `Step '<s>' cannot be called now: ` — from the refusal's code and facts alone, and only what is so:
 * the way on is the door's to word (#729 PR-0, R3). Exported for its per-member cell (not part of the
 * package's index).
 */
export function notCallableWords(refusal: Unavailable): string {
  switch (refusal.code) {
    case 'not_a_step':
      return `it is not a step of workflow '${refusal.facts.workflow_id}'`;
    case 'run_ended':
      return `the run has ended (${refusal.facts.phase})`;
    case 'step_settled':
      return refusal.facts.outcome === 'completed'
        ? 'it has already completed'
        : refusal.facts.outcome === 'failed'
          ? 'it has already failed'
          : 'it was skipped';
    case 'step_engine_decided':
      return refusal.facts.execution === 'guard'
        ? 'it is a guard step: the engine runs it when the run reaches it'
        : refusal.facts.execution === 'finalizer'
          ? 'it is a cleanup step: the engine runs it when the run ends'
          : // issue #729 (the Q3 unit): only what is so; the call to make is the door's.
            'it is an automatic step: the engine runs it when it is owed';
    case 'question_due':
      return `it waits on ${dueExpiryWords(refusal.facts)}`;
    case 'gated_step':
      return `its question is open (choices: ${refusal.facts.choices.join(', ')})`;
    case 'question_open':
      return `it waits on ${openQuestionWords({ step: refusal.facts.question_step, gate_id: refusal.facts.gate_id, choices: [...refusal.facts.choices] })}`;
    case 'held_elsewhere':
      // #922 P2-1 (R13): the held step's state, from the one held-words table.
      // #729 CW-4a: a leased claim the check could not answer for says what it found.
      return HELD_WORDS.reason(heldStateOf(refusal), uncheckedLeaseOf(refusal.facts));
    case 'upstream_cannot_run':
      return `a step it depends on cannot run (${refusal.facts.upstream.map((s) => `'${s}'`).join(', ')})`;
    case 'deps_unsettled':
      return `its dependencies are not settled (${refusal.facts.deps.map((s) => `'${s}'`).join(', ')})`;
    default:
      return 'it is not eligible in the current run state';
  }
}

/**
 * A reply's `warnings` with the expiry line once (decision C110): the line the call's own expiry
 * enactment wrote, put first when the reply does not already carry it.
 */
function withExpiryLineOnce(
  reply: EngineReply,
  line: string | undefined,
  receipt?: ExpiryReceipt,
): EngineReply {
  // #729 PR-0 (T-2): the receipt rides the reply as data beside its line.
  const withReceipt =
    receipt !== undefined && reply.expiry === undefined ? { ...reply, expiry: receipt } : reply;
  if (line === undefined || withReceipt.warnings.includes(line)) return withReceipt;
  return { ...withReceipt, warnings: [line, ...withReceipt.warnings] };
}

/**
 * The warnings a chained reply ends with (decision C110): the final reply's own, then the warnings
 * carried forward — the named step's, each chained step's — except an entry the final reply already
 * carries (it IS that step's reply, or was rebuilt from it), so no line is listed twice.
 */
function foldChainWarnings(
  finalWarnings: readonly string[],
  carried: readonly string[],
  chained: readonly ChainedStepEntry[],
): string[] {
  const own = (entry: readonly string[]): boolean =>
    entry.length > 0 && entry.every((w, i) => finalWarnings[i] === w);
  return [
    ...carried,
    ...chained.flatMap((c) => (c.warnings !== undefined && !own(c.warnings) ? c.warnings : [])),
  ];
}

/**
 * Merges call-scoped trace-schema warnings with any number of optional extra warnings into a
 * single warnings array. Trace warnings are listed first (deterministic order); `extraWarnings`
 * entries are appended in call order, `undefined` entries skipped. Variadic since issue #207
 * PR-2 (the success-settle path now has TWO independent optional warnings to merge — a
 * handler-level warning and a WAL-cleanup warning — where every earlier call site had at most
 * one).
 */
function mergeWarnings(
  traceWarnings: string[],
  ...extraWarnings: (string | undefined)[]
): string[] {
  const defined = extraWarnings.filter((w): w is string => w !== undefined);
  if (traceWarnings.length === 0 && defined.length === 0) return [];
  return [...traceWarnings, ...defined];
}

/**
 * The compensating un-claim's own audit-evidence entry (issue #207 PR-2, D3 §5; extracted issue
 * #279, increment 2, PR-D, Deliverable 1e — the `:679` semantics both the legacy
 * `buildCompensatingUnclaim` below AND the migrated `release_step` delta's `evidence` field share
 * verbatim).
 */
function buildCompensatingUnclaimEvidence(
  stepName: string,
  definition: WorkflowDefinition,
  now: Date,
): EvidenceSnapshot {
  return captureEvidence({
    definition,
    stepId: stepName,
    startedAt: now,
    completedAt: now,
    input: {},
    output: {
      compensating_unclaim: true,
      reason: 'adoption-read failure after claim',
      unclaimed_at: now.toISOString(),
    },
  });
}

// The settle-time seal fence (issue #197 PR-2, deliverable 1f) is the `step_not_in_progress`
// predicate (issue #616 PR-0 — `store/fence-predicate.ts`), passed at all four settle sites: the
// trace buffer re-reads the run inside its own critical section and refuses the seal unless this
// step has actually LEFT `in_progress_steps` (i.e. our own settling `store.update` already
// landed) — the "purge-guard shape" (mirrors #184's terminal-re-verify-under-lock precedent). In
// the normal case it always passes: by the time a settle site calls `sealFenced`, the settling
// update has already committed just above it. A run genuinely gone (e.g. concurrently purged)
// surfaces as the run store's own typed `STATE_RUN_NOT_FOUND` — the predicate requires the run
// to exist, and that refusal propagates as an ordinary fence refusal, which the caller's uniform
// "a throw ⇒ warn + skip the delete" handling already covers correctly (residue-not-loss either
// way). The trace buffer's run reader must read the same runs as the run store `executeStep`
// writes — every host constructs it so (the MCP tool may open its own store over the same runs).

/**
 * Issue #185 Fix 1 (budget-priority): builds the merged, canonicalized trace for an agent step,
 * giving `traceInput` (the `execute_step` conclusion — unambiguously THIS execution's own)
 * priority into the truncation budget over `bufferEntries` (buffer/WAL lines, which may
 * originate from a prior or concurrent writer — see Fix 3 / `buffered_lines_adopted`).
 *
 * Previously the merge sorted `options.trace` last (chronologically) and handed the WHOLE set to
 * `normalizeTrace`, which keeps the FIRST N entries and drops the rest once truncated. When a
 * prior/concurrent attempt left more than the budget's worth of buffer lines, the winner's own
 * conclusion was the first thing dropped — canonical trace became majority-foreign plus a
 * truncation sentinel, with the real conclusion gone. This function establishes the invariant
 * that `traceInput`, when present, always survives, while keeping truncation accounting honest
 * (the OLDEST buffer lines are the ones actually reported as overflow).
 *
 * `normalizeTrace`'s global keep-first truncation semantics are UNCHANGED — every single-input
 * trace still depends on them, and this function calls it unmodified. Instead, THIS function
 * decides the ORDER entries reach `normalizeTrace`:
 *   1. A throwaway DRY pass processes candidates in PRIORITY order (the conclusion first, then
 *      buffer lines newest→oldest, using each entry's chronological RANK — not a timestamp
 *      comparison, so same-batch buffer entries sharing one `_internalTs` still resolve
 *      unambiguously) purely to learn how many entries the budget admits (`acceptedCount`).
 *   2. The REAL call then processes: the first `acceptedCount` priority-order candidates,
 *      re-sorted into TRUE CHRONOLOGICAL order (so `seq` still functions as a chronological
 *      proxy) — followed by the remaining priority-order tail, UNCHANGED. Because a fixed
 *      accepted set's total byte/count cost is order-invariant (see below), this reordered
 *      prefix is guaranteed to be accepted in full, and the tail then reproduces the EXACT SAME
 *      trip point (same running total, same next candidate) the dry pass already found — so the
 *      real call organically, honestly re-derives its own accurate sentinel/summary. No manual
 *      patching of `normalizeTrace`'s output is needed anywhere in this function.
 *
 * Why the reordered prefix can never re-trigger truncation before the tail: `normalizeTrace`
 * assigns `seq` sequentially as entries are accepted, so processing a FIXED accepted set in a
 * different order only relabels which member gets which number 1..N — the total serialized byte
 * cost of that field is therefore order-invariant, as is every other (content-derived) field. A
 * first-trigger scan's running total is a partial sum of non-negative terms, so it never exceeds
 * the set's own final total — and the dry pass already proved that final total fits. This also
 * means a reserved-prefix (`trace.*`) buffer entry landing inside the reordered prefix costs
 * nothing (skipped for free, as always) and is self-correcting: the real call simply accepts one
 * further tail entry to compensate, still preferring the next-newest buffer line — the "prefer
 * newest" invariant holds exactly, not just approximately.
 *
 * Pass-through (byte-identical to pre-#185 behavior) when `bufferEntries` is empty — the
 * regression guard this preserves.
 */
function buildPriorityMergedTrace(
  bufferEntries: BufferedEntry[],
  traceInput: AgentTraceEntry[] | undefined,
): NormalizeTraceResult {
  if (bufferEntries.length === 0) {
    return normalizeTrace(traceInput ?? []);
  }

  // Chronological rank: buffer entries keep their stored (append) order — read() returns them
  // oldest-first, across however many separate append() batches contributed. options.trace
  // entries (the execute_step conclusion) always rank after every buffer entry, mirroring the
  // pre-#185 merge's "conclusion sorts last" intent — a plain integer rank sidesteps same-batch
  // buffer entries sharing one `_internalTs` (a real, common case: one append() call stamps its
  // whole batch with a single timestamp), which a timestamp-only sort cannot resolve stably.
  type Ranked = AgentTraceEntry & { _rank: number };
  const rankedBuffer: Ranked[] = bufferEntries.map((entry, i) => {
    const { _internalTs: _drop, ...rest } = entry;
    return { ...rest, _rank: i };
  });
  const rankedTrace: Ranked[] = (traceInput ?? []).map((entry, i) => ({
    ...entry,
    _rank: bufferEntries.length + i,
  }));

  // Priority order: the conclusion first (always favored), then buffer lines newest→oldest.
  const priorityOrder: Ranked[] = [...rankedTrace, ...[...rankedBuffer].reverse()];

  const dryRun = normalizeTrace(priorityOrder.map(({ _rank: _drop, ...rest }) => rest));
  if (!dryRun.summary.truncated) {
    // Nothing exceeds the budget — chronological merge + a single normalize, byte-identical to
    // the pre-#185 merge shape (no selection needed).
    const chronological = [...priorityOrder]
      .sort((a, b) => a._rank - b._rank)
      .map(({ _rank: _drop, ...rest }) => rest);
    return normalizeTrace(chronological);
  }

  // stored_entries counts the dry pass's own sentinel too — subtract it to get the count of
  // genuinely-submitted candidates the budget actually admits, in priority order.
  const acceptedCount = dryRun.summary.stored_entries - 1;
  const survivorsChronological = priorityOrder
    .slice(0, acceptedCount)
    .sort((a, b) => a._rank - b._rank);
  const tail = priorityOrder.slice(acceptedCount); // unchanged priority-order tail — see doc above
  const reordered: AgentTraceEntry[] = [...survivorsChronological, ...tail].map(
    ({ _rank: _drop, ...rest }) => rest,
  );

  return normalizeTrace(reordered);
}

/**
 * Builds a minimal error EngineReply from primitive fields. issue #729 PR-0: the error's own action
 * word is the reply's `intrinsic_action` (D-8 row 1, Amendment 12), set here, once; its remedies,
 * the step it is about and its typed facts ride `error`.
 */
function errorEnvelope(
  command: string,
  runId: string,
  runVersion: number,
  err: WorkflowError,
  contextHint?: string,
  runPhase?: RunPhase,
): EngineReply {
  const error = replyErrorOf(err);
  // Gap 2, unit (iv-b2b): an error marked as a failure's words (the project's code failing to load,
  // carried over by the MCP tools' catch) marks the reply, so the door shapes `errors[0]`.
  if (carriesFailureWords(err)) noteFailureText(error, { message: err.message });
  return {
    command,
    run_id: runId,
    run_version: runVersion,
    status: 'error',
    data: {},
    evidence: [],
    warnings: [],
    errors: [err.message],
    error_code: err.code,
    ...(Object.keys(err.details).length > 0 ? { error_details: err.details } : {}),
    error,
    intrinsic_action: err.agentAction,
    reply_kind: 'error',
    ...(err.retry_after !== undefined ? { retry_after: err.retry_after } : {}),
    context_hint: contextHint ?? `Error during '${command}'.`,
    ...(runPhase !== undefined ? { run_phase: runPhase } : {}),
    ...noWays(),
  };
}

/**
 * Builds a EngineReply for errors caught in an MCP tool's outer catch block,
 * before any step execution has occurred. Translates provide_input and
 * resolve_precondition agent actions to report_to_user (pre-execution context).
 */
export function buildPreExecutionErrorEnvelope(
  command: string,
  runId: string,
  runVersion: number,
  err: WorkflowError,
  contextHint?: string,
): EngineReply {
  return {
    // A step that began, and whose end nobody knows: its own words, not that nothing began.
    ...errorEnvelope(
      command,
      runId,
      runVersion,
      err,
      'outcome_unknown' in err.details ? err.message : contextHint,
    ),
    intrinsic_action: resolvePreExecutionAgentAction(err),
  };
}

function makeErrorEnvelope(
  store: Pick<RunStore, 'persistsClaims'> | undefined,
  options: ExecuteStepOptions,
  // #715 (b) (01 §C.4): the record the reply is composed from, with the reading it was read or
  // written at — its ways are judged at that instant, never at a fresh reading.
  snapshot: Snapshot | null,
  err: WorkflowError,
  definition?: WorkflowDefinition,
  extraWarnings?: string[],
  // #729 CW-2b: the call's reply ways (its held step), when the call has them.
  ways?: ReplyWays,
): EngineReply {
  const run = snapshot?.record ?? null;
  const hint =
    run !== null ? `Error during '${options.command}'. Run phase: '${run.run_phase}'.` : undefined;
  const base = errorEnvelope(
    options.command,
    options.runId,
    run !== null ? run.version : 0,
    err,
    hint,
    run !== null ? run.run_phase : undefined,
  );
  // Apply pre-execution translation: provide_input / resolve_precondition cannot
  // apply before claimStep — translate them to report_to_user.
  const translatedBase =
    run === null ? { ...base, intrinsic_action: resolvePreExecutionAgentAction(err) } : base;
  const baseWithWarnings =
    extraWarnings !== undefined && extraWarnings.length > 0
      ? { ...translatedBase, warnings: extraWarnings }
      : translatedBase;
  if (
    snapshot !== null &&
    definition !== undefined &&
    store !== undefined &&
    err.agentAction !== 'stop'
  ) {
    return {
      ...baseWithWarnings,
      ...(ways !== undefined
        ? ways(snapshot)
        : waysOf(store, definition, snapshot, options.registry, options.disclosure)),
    };
  }
  return snapshot !== null ? judgedOn(baseWithWarnings, snapshot) : baseWithWarnings;
}

/**
 * The reply to a call whose first read of the run fails (decision C156): the store's own
 * `WorkflowError` as an error reply — `STATE_RUN_NOT_FOUND` for a run that does not exist — or,
 * for anything else it throws, `ENGINE_STORE_FAILED` naming the cause (`Failed to load run from
 * store: <its message>`). Never a throw: `executeStep` (and through it `executeEngineStep`,
 * `submitHumanResponse`), `executeChain` and `advanceRun` answer a run they cannot read alike. Such
 * a reply names no `run_phase`: no run was read.
 */
function firstReadRefusal(
  options: Pick<ExecuteStepOptions, 'command' | 'runId'>,
  err: unknown,
): EngineReply {
  return makeErrorEnvelope(undefined, options as ExecuteStepOptions, null, runReadError(err));
}

/**
 * The error a failed read of a run is answered with (decisions C156, C168, C172): the store's own
 * `WorkflowError` as it is, or anything else as `ENGINE_STORE_FAILED` naming its cause — `Failed to
 * load run from store: <its message>`. The library's entries and the MCP tools build their reply from
 * it, so a run that cannot be read is answered alike everywhere.
 */
export function runReadError(err: unknown): WorkflowError {
  return err instanceof WorkflowError
    ? err
    : new WorkflowError(`Failed to load run from store: ${describeThrown(err)}`, {
        code: 'ENGINE_STORE_FAILED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
      });
}

/**
 * decision C176: the text of the question a run's open gate asks, from every source the gate-opening
 * reply's `gate.display` takes it from — the gate's rendered `message` (on the record as
 * `pending_gate.resolved_message`), else the step's `prompt`, rendered with what the step had when the
 * gate opened (the run's evidence, the run's params, the workflow context); `undefined` when the step
 * has neither, or no gate is open. The run's evidence is the one source for the step's own output:
 * the write that opens the gate appends the step's evidence entry, whose `output_summary` is the
 * output the gate's `preview` holds, in the same write as `pending_gate` (`applyOpenGate`; until
 * #715 (b) also the legacy path's `update`) — round 23's answer to round 22's finding 10, which found a `preview`
 * override here equivalent.
 *
 * #729 PR-4: only `realm run inspect`'s labelled fallback reads this, for a gate opened before its
 * message was stored. Every surface that shows the question composes it through
 * `composeQuestionView` and never renders the prompt as a question ((f)); V-1's freeze retires this.
 */
export function pendingGateQuestion(
  definition: WorkflowDefinition,
  // #715 (b) (02 §D.4): the record and the reading the fallback is rendered at (a read, now).
  snapshot: Snapshot,
  // The filter-mask fix (B2): the host's set — each value masked before its filters, at the declared
  // tier (a question's); absent, the fallback renders as before.
  options: { disclosure?: DisclosureSet } = {},
): string | undefined {
  const run = snapshot.record;
  const gate = run.pending_gate;
  if (gate === undefined) return undefined;
  if (gate.resolved_message !== undefined) return gate.resolved_message;
  const prompt = definition.steps[gate.step_name]?.prompt;
  if (prompt === undefined) return undefined;
  return renderTemplate(
    prompt,
    {
      evidenceByStep: buildEvidenceByStep(run),
      runParams: run.params,
      ...templateTextsOf(run, definition),
    },
    {
      time: { at: snapshot.at },
      // Gap 2, unit (iv-a1): a failure message the fallback reads at `all`, as the question's.
      ...(options.disclosure !== undefined
        ? {
            disclosure: {
              set: options.disclosure,
              tier: 'declared' as const,
              failureMessagesAt: 'all' as const,
            },
          }
        : {}),
    },
  );
}

/**
 * The offer of `realm run resume` on a run an engine failure ended with a failed step it takes
 * (decisions C170, C204): `to make the failed step runnable again: <the command>` — the command from
 * {@link offeredResumeWay} (F2: never for a run an operator ended).
 */
function resumeOffer(command: string): string {
  // F6 (C212's form): the bare command ends the sentence — never wrapped in '…', which a quoted
  // value inside it would break — and nothing follows it.
  return `to make the failed step runnable again: ${command}`;
}

/**
 * The way out of a run that has ended, for its kind of ending (decisions C170, C204) — the way out
 * only, never how it ended (#625 A1b-1: the ending is {@link runEndingOf}'s sentence): a completed
 * run owes nothing, or owes the cleanup step its ending left `pending` (F11, said in
 * `pendingCleanupWay`'s words alone); an aborted one is never resumed (`realm run resume`
 * refuses it); an abandoned one is never offered the undo (F2): a new run runs the work again; a
 * failed one is resumed only from a failed step `realm run resume --from` takes —
 * {@link offeredResumeWay} (never a cleanup step). F3 (framework A.3 #10, R10: a destructive act
 * shows its blast radius first): the purge it names is the preview, `realm run purge <id>` with no
 * `--force`, which says what it would remove and removes nothing; never the `--force` form.
 */
function endedRunWayOut(
  run: RunRecord,
  workflow: Parameters<typeof resumeWay>[1],
  // F12: the call's own clock — a cleanup step under another drainer's lease is judged at it.
  now: Date,
): string {
  const phase = deriveRunPhase(run);
  const purge = `'realm run purge ${run.id}' previews what it would remove`;
  const resume = offeredResumeWay(run, workflow);
  const cleanup = pendingCleanupSentence(run, now).trim();
  return phase === 'completed'
    ? cleanup === ''
      ? 'nothing is owed.'
      : `${cleanup.charAt(0).toLowerCase()}${cleanup.slice(1)}`
    : phase === 'aborted'
      ? `an aborted run is never resumed; ${purge}.`
      : phase === 'abandoned'
        ? `to run the work again, start a new run; ${purge}.`
        : resume !== undefined
          ? // F6: the command ends the sentence, so the purge preview comes first.
            `${purge}; ${resumeOffer(resume.command)}`
          : run.failed_steps.length > 0
            ? `'realm run resume' takes none of the steps that failed (${[...new Set(run.failed_steps)].join(', ')}), so it has nothing to run again; ${purge}.`
            : `no step failed, so 'realm run resume' has nothing to run again; ${purge}.`;
}

/**
 * #729 PR-6a (B5): the way out of a run that has ended ({@link endedRunWayOut}), judged on the
 * snapshot it was read in — the sentence a refusal on an ended run ends with, for a surface that
 * words the refusal itself (`realm run respond` after a time limit ended the run).
 */
export function endedRunWayOutOf(
  snapshot: Snapshot,
  workflow: Parameters<typeof resumeWay>[1],
): string {
  return endedRunWayOut(snapshot.record, workflow, snapshot.at);
}

/**
 * F2: the sentence an ended run's reply ends with in place of a resume offer — the way out only
 * (#625 A1b-1): for an abandoned run, `To run the work again, start a new run.`; for one an engine
 * failure ended with a failed step `realm run resume` takes ({@link offeredResumeWay}), `To make
 * the failed step runnable again: <the command>`; `undefined` otherwise. The one composer
 * {@link withResumeOffer}, {@link endedRunWaysSentence} and {@link describeAnswerEnding} read.
 */
function endedRunOfferSentence(
  run: RunRecord,
  workflow: Parameters<typeof resumeWay>[1],
): string | undefined {
  if (deriveRunPhase(run) === 'abandoned') return NEW_RUN_SENTENCE;
  const resume = offeredResumeWay(run, workflow);
  if (resume === undefined) return undefined;
  // F6: the sentence ends with the bare command (C212) — no full stop a paste would carry.
  const offer = resumeOffer(resume.command);
  return `${offer.charAt(0).toUpperCase()}${offer.slice(1)}`;
}

/**
 * The refusal of an answer to a run that has ended (decision C170), #625 A1b-1: `Run '<id>' is
 * terminal (<phase>); cannot submit a gate response — <how it ended> <the way out>`
 * ({@link runEndingOf}, then {@link endedRunWayOut}). `withEnding: false` leaves how it ended out,
 * for a refusal whose own words already say it (an answer after a time limit another call carried
 * out: its `outcome`).
 */
function answerRefusalOnEndedRun(
  run: RunRecord,
  workflow: Parameters<typeof resumeWay>[1],
  now: Date,
  withEnding: boolean,
): string {
  const ending = withEnding ? runEndingOf(run, workflow) : undefined;
  const way = endedRunWayOut(run, workflow, now);
  return `Run '${run.id}' is terminal (${deriveRunPhase(run)}); cannot submit a gate response — ${
    ending === undefined ? way : `${ending.sentence} ${way.charAt(0).toUpperCase()}${way.slice(1)}`
  }`;
}

/**
 * The refusal of an answer to a run that has ended (decision C170; #625 A1b-1): `Run '<id>' is
 * terminal (<phase>); cannot submit a gate response — <how it ended> <the way out>`.
 */
export function terminalAnswerRefusalMessage(
  run: RunRecord,
  workflow: Parameters<typeof resumeWay>[1],
  now: Date,
): string {
  return answerRefusalOnEndedRun(run, workflow, now, true);
}

/**
 * decision C205: a reply on a run that has ended with a failed step `realm run resume` takes ends
 * with the way back in — ` To make the failed step runnable again: <the command>` ({@link
 * resumeOffer}, C170's words). Every other reply is returned unchanged. An answer's reply reads it
 * here — the recorded answer's and, decision C211, the late answer's whose expiry ended the run —
 * so `realm run respond`, the run prompt and the Slack notifier print it through {@link
 * describeAnswerEnding}; the MCP tools append {@link endedRunWaysSentence}.
 */
export function withResumeOffer(
  envelope: EngineReply,
  run: RunRecord,
  workflow: Parameters<typeof resumeWay>[1],
): EngineReply {
  if (!run.terminal_state) return envelope;
  // F2: an abandoned run is never offered the undo.
  const offer = endedRunOfferSentence(run, workflow);
  if (offer === undefined) return envelope;
  const hint = envelope.context_hint;
  return { ...envelope, context_hint: `${hint}${hint.length > 0 ? ' ' : ''}${offer}` };
}

/**
 * The sentences an MCP reply on a run that has ended ends with (decisions C205, C211), for a
 * composer that builds its own hint (`start_run`'s and `start_run_batch`'s hand-back of a run the
 * key matched) and for the tools' tails: the cleanup sentence, then the way out
 * ({@link endedRunOfferSentence}: ` To run the work again, start a new run.` for an abandoned run,
 * or ` To make the failed step runnable again: <the resume command>`, the command last); empty for
 * a run that has not ended, or has neither. #625 A1b-1: with `saysEnding`, how the run ended
 * ({@link runEndingOf}) comes first.
 */
export function endedRunWaysSentence(
  run: RunRecord,
  workflow: Parameters<typeof resumeWay>[1],
  now: Date,
  saysEnding = false,
): string {
  if (!run.terminal_state) return '';
  const ending = saysEnding ? runEndingOf(run, workflow) : undefined;
  // F6: the cleanup sentence first, so the resume offer's command ends the hint.
  const offer = endedRunOfferSentence(run, workflow);
  return `${ending === undefined ? '' : ` ${ending.sentence}`}${pendingCleanupSentence(run, now)}${
    offer === undefined ? '' : ` ${offer}`
  }`;
}

/**
 * #625 A1b-1 (ruled 2026-11-18): whether an engine reply about an ended run says how it ended — the
 * one "said once" rule. It does when someone other than this call ended the run: (i) it was
 * terminal at the call's first read (the chain's entry, `advanceRun`'s D5, both `ok` with `stop`);
 * or (ii) another program ended it during the call — a `run_ended` race (beside any expiry receipt),
 * the guard's run-already-terminal reply (`ok` with `stop`), or a write refused
 * `STATE_RUN_TERMINAL`. A reply whose own act ended the run carries none of these signals, and a
 * reply that already says how it ended (an `outcome`) never does. (`start_run`'s matched run and the
 * answer form's replies decide for themselves.)
 */
export function saysHowItEnded(
  reply: EngineReply,
  run: Pick<RunRecord, 'terminal_state'>,
): boolean {
  if (run.terminal_state !== true || reply.outcome !== undefined) return false;
  return (
    // `ok` with `stop`: the run was terminal at the call's first read (the chain's entry, D5), the
    // guard found the run already ended, or a `run_ended` race met the ended run (composeAfterRaces
    // sets `stop` exactly then).
    (reply.status === 'ok' && reply.intrinsic_action === 'stop') ||
    // The call's own step's write was refused because another program had ended the run.
    reply.error_code === 'STATE_RUN_TERMINAL'
  );
}

/**
 * Design record §6: a claim-time refusal envelope's advisory line when the fresh run carries
 * finalizer_ledger pendings — points the caller at the recovery verb. `undefined` when there is
 * nothing pending (the common case — never emits an empty/placeholder advisory).
 */
function finalizerDrainAdvisory(run: RunRecord): string | undefined {
  const pendingCount = Object.values(run.finalizer_ledger ?? {}).filter(
    (e) => e.status === 'pending',
  ).length;
  if (pendingCount === 0) return undefined;
  return `${pendingCount} finalizer(s) not yet delivered — realm run drain ${run.id}`;
}

/**
 * Re-arm disclosure (final-gate F10b, design record §6) — the settling caller's own comparison,
 * NEVER inside the frozen `applySettlement` transform: any finalizer that was `'voided'` (an
 * operator `--void`) in `before.finalizer_ledger` and is `'pending'` again in
 * `after.finalizer_ledger` was just RE-ARMED by mintFresh on THIS terminal edge (a later
 * fail-then-complete-differently — or any outcome that newly selects it — re-mints a clean pending
 * entry per §4's mint rule; mintFresh has no memory of a prior void, by design). Called only when
 * `result.transitioned === true` (mintFresh only ever runs on the terminal false→true edge).
 */
function computeReArmWarnings(
  before: RunRecord['finalizer_ledger'],
  after: RunRecord['finalizer_ledger'],
): string[] {
  const warnings: string[] = [];
  for (const [name, afterEntry] of Object.entries(after ?? {})) {
    const beforeEntry = before?.[name];
    if (beforeEntry?.status === 'voided' && afterEntry.status === 'pending') {
      warnings.push(`finalizer '${name}' was operator-voided; re-armed by this terminal edge`);
    }
  }
  return warnings;
}

/**
 * The `claim_removed` refusal (T-1; Amendment 15): the progress ways the reply offers on the record
 * the settle read — the step again when it is still eligible; when none is offered, why: another call
 * holds the step, it has settled, or (the run ended, or nothing else applies) the reply's own
 * `advance` entry's way on.
 */
function claimRemovedRefusal(step: string, run: RunRecord, reply: EngineReply): Unavailable {
  const progress = reply.ways.filter(
    (w) => w.verb === 'respond' || w.verb === 'run_step' || w.verb === 'advance',
  );
  const base = {
    verb: 'run_step' as const,
    step,
    code: 'claim_removed' as const,
    facts: { step },
    remedy: progress,
  };
  if (progress.length > 0) return base;
  if (run.in_progress_steps.includes(step)) {
    return { ...base, no_remedy: { cause: 'another_program_holds_it' } };
  }
  if ([...run.completed_steps, ...run.failed_steps, ...run.skipped_steps].includes(step)) {
    return { ...base, no_remedy: { cause: 'already_settled' } };
  }
  const advance = reply.unavailable.find((u) => u.verb === 'advance');
  return {
    ...base,
    remedy: advance?.remedy ?? [],
    ...(advance?.no_remedy !== undefined ? { no_remedy: advance.no_remedy } : {}),
  };
}

/**
 * The reply to a save whose claim was taken away before its outcome was written: `STATE_CLAIM_LOST`
 * with the `claim_removed` refusal (#729 PR-0, T-1; Amendment 15: its way on is the progress ways
 * offered on the record `at` holds — the step again, if it is still eligible; else why none exists:
 * another call holds the step, or it has settled). One composer (#729 CW-2b): the settle's own
 * `claim_lost` refusal, and Step 3 under a held claim that no longer names its lease.
 */
function claimLostReply(
  store: Pick<RunStore, 'persistsClaims'>,
  options: ExecuteStepOptions,
  definition: WorkflowDefinition,
  at: Snapshot,
  extraWarnings: string[] | undefined,
  evidence: EvidenceSnapshot[],
  ways?: ReplyWays,
): EngineReply {
  const err = new WorkflowError(
    `Step '${options.command}': this attempt's outcome was NOT recorded — the claim was lost ` +
      `(settled by another writer, or the run advanced).`,
    {
      code: 'STATE_CLAIM_LOST',
      category: 'STATE',
      agentAction: 'resolve_precondition',
      retryable: false,
      details: { runId: options.runId, step: options.command },
    },
  );
  const lost = makeErrorEnvelope(store, options, at, err, definition, extraWarnings, ways);
  return { ...lost, evidence, refusal: claimRemovedRefusal(options.command, at.record, lost) };
}

/**
 * Builds the EngineReply for a `settle_step`/`open_gate` REFUSAL (design record §7's
 * result/code table) — shared by the three migrated `settle_step` seal sites (issue #279,
 * increment 1, PR-B) AND the migrated gate-open site (issue #279, increment 2, PR-D; `kind:
 * 'open_gate'`). `allEvidence` is attached ONLY for `claim_lost`: the dispatch DID run and produce
 * evidence; it just was not recorded, so the caller should still see what happened. The reasons
 * both callers can actually return are enumerated explicitly; every OTHER `SettlementRefusalReason`
 * member is lease/mark/settle_gate/settle_guard/release_step-only and structurally unreachable
 * here (a `default` throws rather than silently mis-rendering one) — `choice_not_eligible` +
 * `gate_choice_conflict` + the settle_gate `gate_mismatch`/`run_terminal` variants are consumed at
 * 1b's own `errorEnvelope` (submitHumanResponse), never here; `gate_open_wait` is chain-consumed
 * (advanceRun's guard loop); `already_released` is site-handled at 1d/1e (never routed
 * through this shared builder).
 */
function buildSettlementRefusalEnvelope(
  store: Pick<RunStore, 'persistsClaims'>,
  options: ExecuteStepOptions,
  definition: WorkflowDefinition,
  // #715 (b): the refused settle's result, with the reading its write took (and its lease facts).
  result: Extract<SettlementResult, { applied: false }> & { at: Date; lease_facts?: LeaseFacts },
  allEvidence: EvidenceSnapshot[],
  traceWarnings: string[],
  kind: 'settle_step' | 'open_gate' = 'settle_step',
  // #729 CW-2b: the call's reply ways (its held step).
  ways?: ReplyWays,
): EngineReply {
  const refusedAt = settledSnapshot(result);
  const extraWarnings = traceWarnings.length > 0 ? traceWarnings : undefined;
  switch (result.reason) {
    case 'already_settled_by_other':
    case 'settled_outcome_divergence': {
      const persisted = result.run.settled?.[options.command]?.outcome;
      // N1 (design record §2/§11): neutral wording — never amplify a "by_other" white lie. When
      // the persisted entry's outcome is 'gate', the step was settled by a COMPLETED GATE (a
      // human decision resolved elsewhere), not literally "a different attempt".
      const settledByText = persisted === 'gate' ? 'by a completed gate' : 'by a different attempt';
      const err = new WorkflowError(
        `Step '${options.command}' was already settled` +
          (persisted !== undefined ? ` with outcome '${persisted}'` : '') +
          ` ${settledByText}.`,
        {
          code: 'STATE_STEP_ALREADY_SETTLED',
          category: 'STATE',
          agentAction: 'resolve_precondition',
          retryable: false,
          details: {
            runId: options.runId,
            step: options.command,
            reason: result.reason,
            ...(persisted !== undefined ? { persisted_outcome: persisted } : {}),
          },
        },
      );
      return makeErrorEnvelope(store, options, refusedAt, err, definition, extraWarnings, ways);
    }
    case 'claim_lost':
      // #729 PR-0 (T-1): the step's claim was removed before its outcome was written
      // (`claim_removed`, write-tagged: found by the settle).
      return claimLostReply(
        store,
        options,
        definition,
        refusedAt,
        extraWarnings,
        allEvidence,
        ways,
      );
    case 'run_terminal': {
      const err = new WorkflowError(
        `Run '${options.runId}' is terminal; cannot settle step '${options.command}'.`,
        {
          code: 'STATE_RUN_TERMINAL',
          category: 'STATE',
          agentAction: 'report_to_user',
          retryable: false,
          details: { runId: options.runId, run_phase: result.run.run_phase },
        },
      );
      return makeErrorEnvelope(store, options, refusedAt, err, definition, extraWarnings, ways);
    }
    case 'gate_mismatch': {
      // kind-discriminated (Deliverable 2): open_gate's gate_mismatch means a DIFFERENT step's
      // gate is open (this step stays claimed — L13); settle_step's means THIS step IS the open
      // gate and must be resolved via submit_human_response instead.
      // #729 PR-0: the way on — answering the open question — is the error's remedy, never a tool
      // named in the message.
      const message =
        kind === 'open_gate'
          ? `Step '${options.command}': a gate is open on another step — wait for its resolution; ` +
            `this step stays claimed.`
          : `Step '${options.command}' is the currently open gate; it is settled by its answer, ` +
            `not directly.`;
      const open = result.run.pending_gate;
      const err = new WorkflowError(message, {
        code: 'STATE_BLOCKED',
        category: 'STATE',
        agentAction: 'resolve_precondition',
        retryable: false,
        details: { runId: options.runId, step: options.command },
        ...(open !== undefined ? { remedy: [respondWayOfGate(options.runId, open)] } : {}),
      });
      return makeErrorEnvelope(store, options, refusedAt, err, definition, extraWarnings, ways);
    }
    default:
      // run_not_terminal / ledger_not_pending / lease_held / lease_lost / rank_blocked /
      // not_eligible / already_leased / already_marked / already_open / already_released /
      // gate_choice_conflict / choice_not_eligible / gate_open_wait are all consumed elsewhere
      // (lease_finalizer/mark_finalizer's own drain loop; open_gate's own NOOP arms at the 1a call
      // site; 1b's own errorEnvelope; 1d/1e's own site-handling; the guard chain) — settle_step and
      // open_gate never return them here (design record §7).
      throw new Error(
        `buildSettlementRefusalEnvelope: unreachable '${kind}' refusal reason '${result.reason}'`,
      );
  }
}

/**
 * Ok-shaped envelope for a `settle_step` NOOP (`already_settled`) — the idempotent-retry case
 * (design record §7: ok-shaped, calm context_hint, never `report_to_user`). Drain-aware: when the
 * fresh run still carries pending finalizers, this retry attempts the SAME post-commit drain a
 * fresh apply would have run — recovering an ambiguous-retry crash window (§6). A drain failure
 * degrades to a warning (never an error status) — the settle itself is not in question here.
 */
async function buildAlreadySettledEnvelope(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteStepOptions,
  result: Extract<SettlementResult, { applied: false }> & {
    reason: 'already_settled';
    at: Date;
    lease_facts?: LeaseFacts;
  },
  traceWarnings: string[],
  // #729 CW-2b: the call's reply ways (its held step).
  ways?: ReplyWays,
): Promise<EngineReply> {
  // #715 (b) (01 §C.4): the snapshot `run` comes from — the settle's, or the drain's (#729 CW-1b part
  // 2: with its lease facts).
  let snap = settledSnapshot(result);
  let drainWarnings: string[] = [];
  const hasPending = Object.values(snap.record.finalizer_ledger ?? {}).some(
    (e) => e.status === 'pending',
  );
  if (hasPending) {
    try {
      const drainOutcome = await drainFinalizers(
        store,
        definition,
        options.registry,
        options.runId,
        options.driver,
      );
      snap = drainOutcome.snapshot;
      drainWarnings = drainOutcome.warnings;
    } catch (err) {
      drainWarnings = [
        `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
      ];
    }
  }
  return {
    command: options.command,
    run_id: options.runId,
    run_version: snap.record.version,
    status: 'ok',
    reply_kind: 'ok',
    data: {},
    evidence: [],
    warnings: mergeWarnings(traceWarnings, ...drainWarnings),
    errors: [],
    context_hint: `Step '${options.command}' was already settled (a duplicate/retried attempt) — no action was taken.`,
    run_phase: snap.record.run_phase,
    ...(ways !== undefined
      ? ways(snap)
      : waysOf(store, definition, snap, options.registry, options.disclosure)),
  };
}

// The callers of the engine's entries (decisions C124, C133, C151) — each entry's closed list,
// checked at admission (`ENTRY_CALLERS`).
export type { AdvanceCaller, AnswerCaller, ChainCaller, EngineStepCaller, StepCaller };

/**
 * The call that carried out an expired question's declared `on_expiry`, as `enacted_via` names it.
 * It is the word the expiry's line ends with: the caller of the entry that carried it out
 * (`advanceRun`, `executeStep`, `executeChain`, `submitHumanResponse`, or the name the host passed:
 * an MCP tool, a CLI command), or `timer`, the waiting process's own timer (`realm agent`, `realm
 * workflow run`), which writes a line of its own.
 * @public
 */
export type EnactedVia =
  AdvanceCaller | StepCaller | EngineStepCaller | ChainCaller | AnswerCaller | 'timer';

/**
 * issue #729 PR-0 (T-2; A.3 #5): the receipt of an expired question's declared `on_expiry`, carried
 * out by the call that returns it — naming the call that did it and how
 * long the question's time had been up: `overdue`, read through the one parser at the call's reading
 * (`overdueOf`), or `{ absent: 'unparseable_stamp' }`. `undefined` when the question's time is not
 * known (no stamp) or not yet up at the reading — a question not yet due never reaches a receipt.
 */
export function expiryReceiptOf(
  gate: { gate_id: string; step: string; expires_at: string | undefined },
  outcome: { on_expiry: 'settle_default'; choice: string } | { on_expiry: 'abort' },
  via: EnactedVia,
  at: Date,
): ExpiryReceipt | undefined {
  if (gate.expires_at === undefined) return undefined;
  const overdue = overdueOf(gate.expires_at, at);
  if (overdue === undefined) return undefined;
  return {
    gate_id: gate.gate_id,
    step: gate.step,
    on_expiry: outcome.on_expiry,
    ...(outcome.on_expiry === 'settle_default' ? { choice: outcome.choice } : {}),
    enacted_via: via,
    expired_at: gate.expires_at,
    overdue,
  };
}

/**
 * The ONE line that says an expired question's declared `on_expiry` was carried out (decisions
 * C105, C122; #729 PR-0 T-2: rendered from the receipt's facts): how long before this call the
 * question's time was up (F1: `had expired 15s before this call (deadline 2026-10-27T14:03:07Z)`, from
 * {@link formatLagWords} — the lag, A.3 #5, with its deadline, #715 (b) D6-72 (c)), then by whom — this call: `this <call> call first carried out its declared
 * settle_default: the default choice '<c>' was recorded (enacted_via: <via>).` or `… abort: the run
 * ended …`. Every caller that carries an expiry out says it through this function. #715 (b)
 * (Amendment 3): the "another call had already carried out" form is gone — with the late answer in
 * one write no call reports another call's expiry; such an answer is answered as any answer to an
 * expired question is. `overdue` is the receipt's; `undefined` when the question's time is not known, and the
 * line then says `had expired before this call`; an unreadable stored deadline says so.
 */
export function expiryCarriedOutLine(
  gateId: string,
  step: string,
  outcome: { on_expiry: 'settle_default'; choice: string } | { on_expiry: 'abort' },
  via: EnactedVia,
  overdue: ExpiryReceipt['overdue'] | undefined,
  deadline?: string,
): string {
  const did =
    outcome.on_expiry === 'settle_default'
      ? `settle_default: the default choice '${outcome.choice}' was recorded`
      : 'abort: the run ended';
  // #715 (b) (03 §B.2 B1, D6-72 (c)): the lag through the one formatter, with its deadline beside it.
  const lagWords =
    overdue !== undefined && 'ms' in overdue && deadline !== undefined
      ? formatLagWords(deadline, overdue.ms)
      : undefined;
  const lag = overdue !== undefined && 'ms' in overdue ? `${formatDuration(overdue.ms)} ` : '';
  const unreadable =
    overdue !== undefined && 'absent' in overdue ? ' (its stored deadline cannot be read)' : '';
  const when = lagWords ?? `had expired ${lag}before this call${unreadable}`;
  return `gate '${gateId}' on '${step}' ${when} — this ${via} call first carried out its declared ${did} (enacted_via: ${via}).`;
}

/** issue #729 PR-0 (T-2): {@link expiryCarriedOutLine} of a receipt. */
export function expiryReceiptLine(receipt: ExpiryReceipt): string {
  return expiryCarriedOutLine(
    receipt.gate_id,
    receipt.step,
    receipt.on_expiry === 'settle_default'
      ? { on_expiry: 'settle_default', choice: receipt.choice ?? '' }
      : { on_expiry: 'abort' },
    receipt.enacted_via,
    receipt.overdue,
    receipt.expired_at,
  );
}

/**
 * issue #729 PR-0 (P-3, A-16, Amendment 6): what an answer that was NOT recorded met — read off the
 * record the settle returned: the choice recorded instead and how (`answer`, its stated name; or
 * `timeout`, the question's expiry), or the gate cancelled when a step aborted the run (`engine`, no
 * choice). `at` is the winning entry's `completed_at`; `step` and `expiry` are the question's, from
 * the call's read before any wait (`expiresAt`); `attempted`: whether this call tried to answer.
 * `undefined` when the record shows no settlement of `step`.
 */
/**
 * How a question was settled, read from the record that settled it (T-1's `outcome`): the winning
 * answer with its route (#627 W, cell 29), the expiry, or the engine's cancel on a sibling's abort;
 * `undefined` while the question is not settled. `step` and `expiresAt` are the question's, from a
 * snapshot taken before any wait (a settled record has no `pending_gate`); `attempted` says whether
 * the caller tried to answer. Exported for #627 W's form path, whose reply after a wait reads it from
 * a fresh snapshot (`renderOutcome`).
 *
 * #729 PR-6a (B2): `attemptedChoice` is this call's own choice; it becomes `attempted_choice` only
 * when `attempted` is true. The winner's name is read through `readStatedAnswerer`, the answer view's
 * own classification: no name or a blank one gives no `name`, a refused one `name_absent`.
 */
export function outcomeOf(
  run: RunRecord,
  step: string,
  expiresAt: string | undefined,
  attempted: boolean,
  attemptedChoice?: string,
): Outcome | undefined {
  const winning = [...evidenceToday(run)]
    .reverse()
    .find((e) => e.step_id === step && e.kind === 'gate_response');
  const base = {
    step,
    ...(expiresAt !== undefined ? { expiry: expiresAt } : {}),
    attempted,
    ...(attempted && attemptedChoice !== undefined ? { attempted_choice: attemptedChoice } : {}),
  };
  const at = winning !== undefined ? { at: winning.completed_at } : {};
  const settled = run.settled?.[step];
  // #627 W (cell 29): how the winning entry arrived — its route, else the record's own absence.
  const via = winning !== undefined ? { via: answerViaOf(winning) } : {};
  if (settled?.outcome === 'gate') {
    const choice = settled.choice !== undefined ? { choice: settled.choice } : {};
    if (settled.resolved_by === 'timeout')
      return {
        ...choice,
        by: { kind: 'timeout' },
        via: { absent: 'settled_by_expiry' },
        ...at,
        ...base,
      };
    const stated = readStatedAnswerer(winning?.responded_by);
    const name =
      stated.by !== null
        ? { name: stated.by }
        : stated.absent_cause === 'name_unreadable'
          ? { name_absent: 'name_unreadable' as const }
          : {};
    // #603 A3b: the account the channel reported, through the one reader of it.
    const reported = winning !== undefined ? answerAccountOf(winning) : undefined;
    const account =
      reported === undefined
        ? {}
        : 'user' in reported
          ? { account: reported.user }
          : reported.absent === 'account_unreadable'
            ? { account_absent: 'account_unreadable' as const }
            : {};
    return {
      ...choice,
      by: { kind: 'answer', ...name, ...account, basis: 'stated' },
      ...via,
      ...at,
      ...base,
    };
  }
  const skipped = run.skip_details?.[step];
  if (skipped?.kind === 'gate_expired')
    return { by: { kind: 'timeout' }, via: { absent: 'settled_by_expiry' }, ...at, ...base };
  if (skipped?.kind === 'gate_cancelled_by_abort') {
    const cancel = [...evidenceToday(run)]
      .reverse()
      .find((e) => e.step_id === step && e.output_summary?.['gate_cancelled_by_abort'] === true);
    return {
      by: {
        kind: 'engine',
        cause: 'gate_cancelled_by_abort',
        step: run.aborted_at?.step_id ?? step,
      },
      ...(cancel !== undefined ? { at: cancel.completed_at } : {}),
      ...base,
    };
  }
  return undefined;
}

/**
 * issue #291 (D1 "execute_step pre-refusal" enactment point — enact-then-proceed): if `run`
 * carries an expired, enactable gate (`expires_at` past, `on_expiry` frozen), enacts it through the
 * store's `settleStep` (`expire_gate`; #715 (b): the one write path) and returns the resulting
 * (possibly unchanged) run plus any disclosure line for the caller's `warnings` array. A
 * finding-only gate (no `on_expiry`) is a fast no-op — nothing to enact, never touched. Any
 * refusal from the enactment attempt (a benign race: `already_settled`/`not_expired`/
 * `gate_mismatch`/`run_terminal`) is absorbed silently — the caller's own subsequent eligibility
 * re-check against the returned `run` is what actually matters, and a NOOP correctly leaves `run`
 * as the fresh state the refusal matched against. [F4] advisory-not-crash: an external store's
 * OWN `settleStep` throwing on the `expire_gate` kind (a pre-#291 re-implementing store
 * honoring the union-openness contract's refuse-loud mandate) degrades to a console advisory and
 * proceeds with `run` UNCHANGED — never crashes the caller's verb.
 */
async function enactExpiredGateIfDue(
  store: RunStore,
  definition: WorkflowDefinition,
  // #729 CW-1b part 2: the run as the store returned it, at its reading, with its lease facts.
  snap: Snapshot,
  registry: ExtensionRegistry | undefined,
  // issue #625 (holder slice): the program whose call enacts the expiry — named on the cleanup
  // steps its drain runs.
  driver: Attributed | undefined,
  // issue #625 PR-2a (decisions C95, C124, C151): the call that carries the expiry out, named on the
  // disclosure line — the caller of the entry whose call this is (`executeStep`'s Step 1.5, or an
  // advance call): its library name, or the name its host passed.
  via: EnactedVia,
): Promise<{
  /**
   * #715 (b) (01 §C.4): the run, at the reading it was read or written at (`snap` itself when nothing
   * was written); #729 CW-1b part 2: with the lease facts of the store call that returned it.
   */
  snapshot: Snapshot;
  disclosure?: string;
  enacted: boolean;
  guards?: string[];
  receipt?: ExpiryReceipt;
}> {
  const { record: run, at: now } = snap;
  const gate = run.pending_gate;
  // decision C95: the one predicate the run's view reads too (`dueExpiry`), so the view never
  // offers an expiry this function would not carry out.
  if (gate === undefined || dueExpiry(gate, now) === undefined) {
    return { snapshot: snap, enacted: false };
  }

  const delta = { kind: 'expire_gate' as const, gateId: gate.gate_id };
  let expireOutcome: StoreSettlement;
  try {
    expireOutcome = await store.settleStep(run.id, delta, definition);
  } catch (err) {
    // decision C109: core prints nothing — the caller puts this line in its reply's `warnings`.
    return {
      snapshot: snap,
      enacted: false,
      disclosure: `gate '${gate.gate_id}' on '${gate.step_name}' had expired, but this ${via} call could not carry out its declared ${gate.on_expiry} (${err instanceof Error ? err.message : String(err)}); it went on with the run as it was.`,
    };
  }

  if (!expireOutcome.applied) {
    return { snapshot: settledSnapshot(expireOutcome), enacted: false };
  }

  let finalSnap = settledSnapshot(expireOutcome);
  const finalRun = finalSnap.record;
  const disclosureParts: string[] = [];
  // decision C105: this call carried it out, as its first act — and what it did: the default choice
  // it recorded, or that the run ended.
  const settledEntry = finalRun.settled?.[gate.step_name];
  const carriedOut =
    settledEntry?.resolved_by === 'timeout'
      ? {
          on_expiry: 'settle_default' as const,
          choice: settledEntry.choice ?? gate.default_choice ?? '',
        }
      : { on_expiry: 'abort' as const };
  // #729 PR-0 (T-2): the receipt, and the line rendered from it — judged at the write's own reading
  // (#715 (b): the expiry and its receipt share one `at`).
  const receipt = expiryReceiptOf(
    { gate_id: gate.gate_id, step: gate.step_name, expires_at: gate.expires_at },
    carriedOut,
    via,
    expireOutcome.at,
  );
  disclosureParts.push(
    receipt !== undefined
      ? expiryReceiptLine(receipt)
      : expiryCarriedOutLine(gate.gate_id, gate.step_name, carriedOut, via, undefined),
  );
  // issue #625: the expiry's own write settled the guards its default made eligible. This leg
  // builds no reply of its own (the reply is the commanded step's), so each guard is named here,
  // on the disclosure line: a passed line per guard that let the run go on, then the ending
  // sentence and its reason when one of them ended the run.
  const expiryEnding = guardEndingOf(expireOutcome);
  for (const g of expireOutcome.guards ?? []) {
    if (expiryEnding === undefined || g.step !== expiryEnding.step) {
      disclosureParts.push(guardPassedLine(g.step));
    }
  }
  disclosureParts.push(...describeGuardEndingLines(expireOutcome));

  if (expireOutcome.transitioned) {
    try {
      const drainOutcome = await drainFinalizers(store, definition, registry, run.id, driver);
      finalSnap = drainOutcome.snapshot;
      disclosureParts.push(...drainOutcome.warnings);
    } catch (err) {
      disclosureParts.push(
        `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // decision C109: core prints nothing (it is I/O-free) — every caller puts this line in its
  // reply's `warnings` (`executeStep` on every reply it returns, `advanceRun` on its own), and a
  // host that shows a person the outcome renders the reply's warnings.
  // decision C186: the guards the expiry's write decided — a caller that says what ran names them.
  const guards = (expireOutcome.guards ?? []).map((g) => g.step);
  return {
    snapshot: finalSnap,
    disclosure: disclosureParts.join(' '),
    enacted: true,
    ...(guards.length > 0 ? { guards } : {}),
    ...(receipt !== undefined ? { receipt } : {}),
  };
}

/**
 * Validates eligibility, claims the step, executes it through the dispatcher with retry
 * and timeout support, captures evidence, persists the updated run record, and returns
 * a EngineReply containing the outcome and the next eligible actions.
 */
/**
 * Issue #600 PR 1a — the ONE mint for every `StepDiagnostics` literal `executeStep` writes.
 *
 * DISCRIMINATED ON PURPOSE. The three settle sites differ BY DESIGN, not by accident, and a
 * flattening mint would change behaviour:
 *   - `attempt`        — the per-attempt dispatch capture. `validation_rejections` is
 *                        CONDITIONAL: only on a SUCCESS settle, and only when a positive count
 *                        accrued in PRIOR invocations (issue #220).
 *   - `default_settle` — the declared fail-open bypass. `settled_by_default: true` AND
 *                        `validation_rejections` UNCONDITIONALLY, from the exhaustion details —
 *                        a DIFFERENT source from the attempt arm's.
 *   - `exhausted`      — the terminalization bypass. `validation_rejections` unconditionally, and
 *                        NO `settled_by_default` (issue #220 PR-2: absent, never `false`).
 *
 * The `structured_output` conjunct — including its external-agent stamp [Rv6 + R2-3] — was
 * copy-pasted verbatim at all three sites and now appears ONCE.
 */
type StepDiagnosticsArm =
  | { kind: 'attempt'; attemptFailed: boolean; accruedRejections: number | undefined }
  | { kind: 'default_settle'; rejections: number }
  | { kind: 'exhausted'; rejections: number }
  // gap 2, unit (ii-a): the model-failure path's entry — `failure_kind`, no rejection count.
  | { kind: 'model_failure'; failureKind: 'transient' | 'permanent' }
  // gap 2, unit (iii): the default answer after that entry (`on_model_failure: default`) — the
  // answer, not a model call: no usage and no `structured_output` stamp; the step's real count.
  | { kind: 'model_failure_default'; failureKind: 'transient' | 'permanent'; rejections: number };

/**
 * Gap 2, unit (ii-a): the error core mints for an agent step whose model request failed and that
 * takes its failure path, from the facts its caller passed (`ExecuteChainOptions.modelFailure`): the
 * code, category, action and `retryable` are core's. `STEP_RETRY_EXHAUSTED` when the step's `retry`
 * used up its tries or its time, with its auto-step names and the failure's facts beside them;
 * `MODEL_REQUEST_FAILED` otherwise. The message is the caller's: the reply's `errors[]` holds it as
 * given, and the run's `terminal_reason` reads `Step '<s>' failed: <message>`, as on #220's path.
 */
function modelFailureErrorOf(step: string, failure: ChainModelFailure): WorkflowError {
  const sdk = failure.attempts_sdk !== undefined ? { attempts_sdk: failure.attempts_sdk } : {};
  if (failure.stop_reason === 'attempts' || failure.stop_reason === 'total_timeout') {
    return new WorkflowError(failure.message, {
      code: 'STEP_RETRY_EXHAUSTED',
      category: 'ENGINE',
      agentAction: 'report_to_user',
      retryable: false,
      details: {
        stepName: step,
        attempts: failure.attempt,
        lastError: failure.message,
        exhausted_by: failure.stop_reason,
        failure_kind: failure.kind,
        error_class: failure.error_class,
        status: failure.status,
        ...sdk,
      },
    });
  }
  return new WorkflowError(failure.message, {
    code: 'MODEL_REQUEST_FAILED',
    category: 'SERVICE',
    agentAction: 'report_to_user',
    retryable: false,
    details: {
      stepName: step,
      failure_kind: failure.kind,
      error_class: failure.error_class,
      status: failure.status,
      attempts: failure.attempt,
      ...sdk,
    },
  });
}

function buildStepDiagnostics(
  arm: StepDiagnosticsArm,
  facts: {
    inputTokenEstimate: number;
    preconditionTrace: StepDiagnostics['precondition_trace'];
    /** The step's own definition — the ONE place `structured_output` is read on this path. */
    stepDef: StepDefinition | undefined;
    /** `options.stepMeta?.structuredOutput` — what the driver reported, if anything. */
    structuredOutputMeta: StructuredOutputMeta | undefined;
    /**
     * `options.stepMeta?.usage` — one entry per wire request. Absent ⇒ nothing was RECORDED for
     * the step, which is not "no model call happened"; see `StepDiagnostics.cache`.
     */
    usage: UsageRecord[] | undefined;
  },
): StepDiagnostics {
  const diag: StepDiagnostics = {
    input_token_estimate: facts.inputTokenEstimate,
    precondition_trace: facts.preconditionTrace,
  };
  if (arm.kind === 'attempt') {
    // issue #220: success-settle stamp — a free diagnostic proving this step needed N prior
    // rejections before finally succeeding ("succeeded after N rejections"). Only stamped on a
    // SUCCESS settle. The count is the Step-1 read, so it reflects rejections accrued in PRIOR
    // invocations only — a rejection in THIS invocation never reaches this call site
    // (countRejection only runs from the Step 2b/2c catch, which always either returns or falls
    // through toward terminalization, never toward dispatch).
    if (!arm.attemptFailed && arm.accruedRejections !== undefined && arm.accruedRejections > 0) {
      diag.validation_rejections = arm.accruedRejections;
    }
  } else if (arm.kind === 'model_failure') {
    // gap 2, unit (ii-a): why the step's model request failed; no rejection was counted.
    diag.failure_kind = arm.failureKind;
  } else if (arm.kind === 'model_failure_default') {
    diag.settled_by_default = true;
    diag.failure_kind = arm.failureKind;
    diag.validation_rejections = arm.rejections;
    return diag;
  } else {
    if (arm.kind === 'default_settle') diag.settled_by_default = true;
    diag.validation_rejections = arm.rejections;
  }
  // issue #236: the attempt's structured_output disclosure. External-agent stamp [Rv6 + R2-3]: a
  // step that DECLARED structured_output but arrives with no options.stepMeta.structuredOutput at
  // all was driven by something other than run-agent (e.g. an external agent calling execute_step
  // over MCP directly) — realm cannot know whether strict was honored, so it says so rather than
  // staying silent.
  if (facts.stepDef?.structured_output !== undefined) {
    // gap 2, unit (ii-a): on a model failure's entry, only what the driver reported — a program drove
    // the step, so the external-agent stamp would be false there.
    if (arm.kind !== 'model_failure' || facts.structuredOutputMeta !== undefined) {
      diag.structured_output = facts.structuredOutputMeta ?? {
        requested: true,
        sent: false,
        downgrade_reason: 'external_agent',
      };
    }
  }
  // issue #600 PR 1a: PRESENT whenever the driver supplied usage — as `state: 'unobservable'` when
  // nothing was observed; ABSENT when nothing was recorded. Recorded-and-silent and not-recorded
  // are different facts, never collapsed — and not-recorded is NOT "no model call happened" (an
  // externally driven step, or a tool-calling step an older Realm recorded, both call models; see
  // `StepDiagnostics.cache`).
  if (facts.usage !== undefined) {
    diag.cache = deriveCacheDetail(facts.usage);
  }
  return diag;
}

/**
 * Issue #600 PR 1a — the per-step roll-up over one step's wire requests. Observation is tracked per
 * DIRECTION (read, write), never per object, because a provider can report one and withhold the
 * other (`cache_write_tokens` is optional on OpenAI's `prompt_tokens_details`; Anthropic types both
 * its counters `number | null`). Each state word may only claim a direction that was reported:
 *   - a read **> 0** ⇒ `engaged`. A read PROVES engagement whatever the write counter said;
 *   - read reported **0** and a write **> 0** ⇒ `write_only` — "only" claims both directions, so
 *     both must have been reported;
 *   - both directions reported, both **0** ⇒ `never_engaged` — an observed zero is a real fact;
 *   - one direction reported and the other not ⇒ `partially_observed`. There is no true four-word
 *     answer for that data: calling it `never_engaged` would assert a zero for a counter nobody
 *     reported, which is exactly the coercion this record's own doc forbids;
 *   - **no** direction reported anywhere ⇒ `unobservable`, `basis: 'unobservable'`. NEVER a zero.
 *
 * The two write counters are ALTERNATIVE SPELLINGS of one quantity across providers, never two
 * additive components — either one being present means the write direction was reported.
 *
 * Consults every persisted counter that can independently signal engagement —
 * `cache_creation_input_tokens`, `cache_write_tokens`, `cache_read_input_tokens` — but
 * deliberately does NOT consult `UsageRecord.cache_creation` (the per-TTL ephemeral split). That
 * is not an omission: the provider's own documented invariant, vendored in this repo at
 * `plans/issue-558/axes/sources/framework-decisions/anthropic-prompt-caching.md:841`, states
 * *"the current `cache_creation_input_tokens` field equals the sum of the values in the
 * `cache_creation` object"* — so the aggregate this function already reads is DEFINED as the sum
 * of the split, and re-reading the split here could only ever agree with (never override) what
 * `cache_creation_input_tokens` already says. A future reader tempted to "fix" this omission
 * should read that citation first.
 */
export function deriveCacheDetail(input: UsageRecord[]): StepCacheDetail {
  // issue #600 PR 2 (A3): the requests this returns — the ones the step's evidence stores — carry
  // their free text (`model`, `cache_requested`, `cache_requested_source`, `cache_requested_by`,
  // `provider`) bounded, and their `cache_auto` normalised (the lifetime unit).
  const requests = boundRequestFacts(input) as UsageRecord[];
  let readObserved = false;
  let writeObserved = false;
  let read = false;
  let wrote = false;
  // Whether EVERY request reported BOTH directions. The two words that claim something about both
  // — `write_only` ("read nothing, wrote something") and `never_engaged` ("did neither") — may only
  // be minted when that is true of every request, not merely somewhere in the step: with request 0
  // reporting a read of 0 and request 1 reporting a write, the global flags are both set while
  // request 1's read is UNKNOWN, and `write_only` then asserts a read nobody reported.
  let allBoth = true;
  for (const r of requests) {
    // `typeof === 'number'`, never `!== undefined`: `null` is one of the two absence spellings a
    // provider's own type allows (`UsageRecord`'s doc says so), and `null !== undefined` is TRUE —
    // so an `!== undefined` test counts a null as REPORTED and the comparison below then reads it as
    // a zero. That is the coercion this whole field exists to prevent, one altitude down.
    const readVal = r.cache_read_input_tokens;
    let readHere = false;
    if (typeof readVal === 'number') {
      readHere = true;
      readObserved = true;
      if (readVal > 0) read = true;
    }
    let writeHere = false;
    for (const w of [r.cache_creation_input_tokens, r.cache_write_tokens]) {
      if (typeof w === 'number') {
        writeHere = true;
        writeObserved = true;
        if (w > 0) wrote = true;
      }
    }
    if (!(readHere && writeHere)) allBoth = false;
  }
  if (!readObserved && !writeObserved)
    return { state: 'unobservable', basis: 'unobservable', requests };
  // A read above zero PROVES the cache was engaged whatever any write counter said or withheld, so
  // this arm needs no both-directions conjunct — the word claims only what the read establishes.
  if (read) return { state: 'engaged', basis: 'provider_reported', requests };
  if (allBoth) {
    if (wrote) return { state: 'write_only', basis: 'provider_reported', requests };
    return { state: 'never_engaged', basis: 'provider_reported', requests };
  }
  return { state: 'partially_observed', basis: 'provider_reported', requests };
}

/**
 * #828 unit 3b: where one public entry's call starts in the run's evidence. Set once, by the entry's
 * own first read (`openWindow`); a body run nested — a chain's named step, each step the advance loop
 * runs, an answer's carry-on — is passed none, so it never moves it. `executeEngineStep`'s `run`
 * option is the caller's record, not a read.
 */
interface CallWindow {
  start?: number;
}

/** #828 unit 3b: sets `window`'s start from the entry's first read, once. */
function openWindow(window: CallWindow | undefined, first: Snapshot | undefined): void {
  if (window !== undefined && window.start === undefined && first !== undefined) {
    window.start = first.record.evidence.length;
  }
}

/**
 * #828 unit 3b: an entry's final reply with the steps whose code replaced one of Realm's built-ins
 * during the call — the entries the run gained from the call's first read to the record the reply is
 * judged on, whoever wrote them (the claim is per step: another program can drive the run meanwhile) —
 * as `replaced_built_ins`, and one line each at the end of `warnings`. A reply with no judged snapshot
 * (it read no run, or found it unreadable), and one whose window holds none, is returned as it is.
 */
function withReplacedBuiltIns(reply: EngineReply, window: CallWindow): EngineReply {
  const judged = snapshotOfBasis(reply);
  if (judged === undefined || window.start === undefined) return reply;
  const replaced = replacedBuiltInsOf(evidenceToday(judged.record), window.start);
  if (replaced.length === 0) return reply;
  return {
    ...reply,
    replaced_built_ins: replaced,
    warnings: [...reply.warnings, ...replacedBuiltInLines(judged.record, replaced)],
  };
}

/**
 * Runs the one step `options.command` names with the caller's input and returns the engine's reply;
 * unlike `executeChain`, it does not go on to the `auto` steps after it.
 * @public
 */
export async function executeStep(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteStepOptions,
): Promise<EngineReply> {
  // The admission step (framework v1.27 §4): what the host handed in, checked before the first
  // read — a defect throws here instead of becoming the ENGINE_STORE_FAILED envelope below.
  admitEntry('executeStep', {
    store,
    storeKind: 'run store',
    registry: options?.registry,
    driver: options?.driver,
    caller: options?.caller,
    parts: { definition, options },
  });
  // #715 (b) (Amendment 4): the reply carries, privately, the snapshot it was judged on.
  const window: CallWindow = {};
  const reply = await executeStepAs(
    store,
    definition,
    options,
    options.caller ?? 'executeStep',
    'caller',
    undefined,
    undefined,
    window,
  );
  return attachJudged(withReplacedBuiltIns(reply, window));
}

/**
 * {@link executeStep} after the admission step, naming the call that carries out an expired question
 * as `via` (decision C151): its own caller, or — for the named step of `executeChain` and each step
 * the advance loop runs — the caller of the entry that admitted the call.
 */
async function executeStepAs(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteStepOptions,
  via: EnactedVia,
  // #729 PR-0 (G5-7): who supplies the step's input — the engine (`engineStepAs`) or the caller.
  inputBy: 'engine' | 'caller' = 'caller',
  // #729 CW-2b: `executeChain`'s `heldClaim`, for its named step only — never an option of the step.
  heldClaim?: { hold: LeaseHold },
  // gap 2, unit (ii-a): `executeChain`'s `modelFailure`, for its named step only, as `heldClaim`.
  modelFailure?: ChainModelFailure,
  // #828 unit 3b: the public entry's window, when this is that entry's own step (never nested).
  window?: CallWindow,
): Promise<EngineReply> {
  // decisions C109, C110: the line Step 1.5's expiry enactment writes rides EVERY reply this call
  // returns, once — core prints nothing, so a reply that dropped it would hide the enactment.
  const expiry: { line?: string; receipt?: ExpiryReceipt } = {};
  const reply = await executeStepBody(
    store,
    definition,
    options,
    expiry,
    via,
    inputBy,
    heldClaim,
    modelFailure,
    window,
  );
  return withExpiryLineOnce(reply, expiry.line, expiry.receipt);
}

/**
 * {@link executeStep}'s body, after the admission step; `expiry.line` receives Step 1.5's line and
 * `expiry.receipt` its receipt (#729 PR-0, T-2).
 */
async function executeStepBody(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteStepOptions,
  expiry: { line?: string; receipt?: ExpiryReceipt },
  via: EnactedVia,
  inputBy: 'engine' | 'caller',
  heldClaim: { hold: LeaseHold } | undefined,
  modelFailure?: ChainModelFailure,
  window?: CallWindow,
): Promise<EngineReply> {
  // #729, the claim window (CW-2b): the agent step this call holds under the lease `claimStepForDrive`
  // took its claim with (`executeChain`'s `heldClaim`). For any other step, `heldClaim` changes
  // nothing. `ways` composes every reply's ways with it, so no reply tells this call that another
  // program holds its own step.
  const held: WaysContext['held_claim'] =
    heldClaim !== undefined && definition.steps[options.command]?.execution === 'agent'
      ? { step: options.command, lease_id: heldClaim.hold.id }
      : undefined;
  /** #729 CW-2b: whether `record`'s claim of the step still names this call's lease. */
  const heldIn = (record: RunRecord): boolean =>
    held !== undefined && isHeldUnder(record, held.step, held.lease_id);
  const ways = replyWaysOf(store, definition, options.registry, held, options.disclosure);
  // Step 1: Load run — #729 PR-0 (A-9): through the one snapshot constructor, which takes the call's
  // reading BEFORE the load; every judgement this call makes about the run is made at it. #729 CW-1b
  // part 2: `snap` is the store's snapshot, its lease facts included; `run` and
  // `gateExpiryCheckNow` are set only through `hold`, from it.
  let snap!: Snapshot;
  let run!: RunRecord;
  let gateExpiryCheckNow!: Date;
  const hold = (next: Snapshot): void => {
    snap = next;
    run = next.record;
    gateExpiryCheckNow = next.at;
  };
  try {
    hold(await loadSnapshot(store, options.runId));
  } catch (err) {
    return firstReadRefusal(options, err);
  }
  openWindow(window, snap);

  // Step 1.5 (issue #291, D1 "execute_step pre-refusal" enactment point): if this run's gate has
  // expired with an enactable disposition, enact it BEFORE the eligibility check below — a
  // finding-only or non-expired gate is an immediate no-op (same `run` reference back). Level-
  // triggering: the requested step may become newly eligible right here (settle_default/abort
  // both clear `pending_gate`, un-blocking `findEligibleSteps`'s gate-serialization exclusion).
  let gateExpiryDisclosure: string | undefined;
  if (run.pending_gate !== undefined) {
    const enacted = await enactExpiredGateIfDue(
      store,
      definition,
      snap,
      options.registry,
      options.driver,
      via,
    );
    hold(enacted.snapshot);
    gateExpiryDisclosure = enacted.disclosure;
    if (enacted.disclosure !== undefined) expiry.line = enacted.disclosure;
    if (enacted.receipt !== undefined) expiry.receipt = enacted.receipt;
  }

  // Step 2: the one admission (#729 PR-0, D3 A-6; R26) — the first judgement after the load, on the
  // record as loaded (and as Step 1.5 left it). A step that is not callable now is refused with the
  // code `admitWay` names, its remedies the ways the run offers (decision C104 / C94: what can be
  // called instead, read with the caller's registry and clock). A step refused before its claim, or
  // one this program lacks the capability for, is eligible: `checkPreClaim` and the dispatch answer
  // it below, as before.
  const admission = admitWay(
    'run_step',
    snap,
    // issue #729 (the Q3 unit): the call's party rides into the one admission — an agent's by-name
    // call on an eligible engine step is refused here, before anything is claimed or written.
    waysContext(store, definition, options.registry, {
      ...(options.party !== undefined ? { party: options.party } : {}),
      // #729 CW-2b: the step this call holds is admitted — past another step's question too.
      ...(held !== undefined ? { held_claim: held } : {}),
    }),
    { run_id: options.runId, command: options.command, params: options.input },
  );
  if (!('ok' in admission) && NOT_CALLABLE_CODES.has(admission.code)) {
    const composed = ways(snap);
    return {
      command: options.command,
      run_id: options.runId,
      run_version: run.version,
      status: 'blocked',
      reply_kind: 'blocked',
      data: {},
      evidence: [],
      warnings: gateExpiryDisclosure !== undefined ? [gateExpiryDisclosure] : [],
      errors: [],
      context_hint: `Step '${options.command}' cannot be called now: ${notCallableWords(admission)}.`,
      run_phase: run.run_phase,
      ...composed,
      refusal: admission,
      names_next: true,
      blocked_reason: {
        eligible_steps: run.terminal_state
          ? []
          : callableSteps(definition, describePending(definition, snap, options.registry)),
      },
    };
  }

  const stepDef = definition.steps[options.command];
  // F4: the one predicate the output-source read uses too.
  const isBareAutoStep = isBareAutoStepDef(stepDef);

  // issue #508 (L2) — fail CLOSED, not merely fail-loud, on a trust value L1 would have refused
  // at load. This is the layer that closes the population L1 cannot reach: a definition already
  // sitting in the registry from before L1 shipped (`registrar.ts` reads back with ZERO
  // validation), or one an embedder hands to this function directly without ever routing it
  // through the loader at all. Guard/finalizer are excluded from `classifyStepTrust`'s 'refuse'
  // population by construction here — `eligibility.ts`'s `findEligibleSteps` keeps them out of
  // `executeStep` entirely, so `stepDef?.execution` this function ever sees is 'auto' or 'agent'
  // (a mutant hardcoding the kind here would be an EQUIVALENT MUTANT; #519 owns validating a
  // loader-bypassing definition's guard/finalizer steps structurally).
  //
  // MUST precede `store.claimStep` below (Step 3): `makeErrorEnvelope` is a pure builder that
  // never writes, so a guard placed after the claim would leave an ORPHAN CLAIM — every retry
  // then returns `STATE_STEP_ALREADY_CLAIMED` until the claim deadline expires, and the run-
  // health finding below goes silent too (the orphan claim removes the step from eligibility,
  // which is what the finding is keyed on) — the operator loses the recovery AND the
  // explanation at once. Placed AFTER Step 1.5's `enactExpiredGateIfDue` above, deliberately:
  // enacting a DIFFERENT step's already-expired gate is lawful and must not be blocked by this
  // step's own trust defect.
  // issue #625 PR-2a: the three write-free checks (trust, precondition, input schema) are ONE
  // function, `checkPreClaim` (pending.ts), which the run's view (`describePending`) calls too — so
  // the view never offers a step this function refuses. Computed once, here; each refusal is
  // returned where it was before, in the same order. No registry is passed: the capability check
  // stays the post-claim dispatch failure that writes `capability_blocks` (decision C4).
  //
  // The files this version of the workflow lists and the run has not read are read now and kept, so
  // that the check below judges the texts the step gets. One it is handed and that is not there
  // refuses it here: no claim, nothing written, and it can be tried again.
  try {
    hold(await keepNewTexts(store, definition, snap, options.registry, options.command));
  } catch (err) {
    if (!(err instanceof WorkflowError) || err.code !== 'RESOURCE_FETCH_FAILED') throw err;
    return makeErrorEnvelope(store, options, snap, err, definition, undefined, ways);
  }
  //
  // `_debug` is stripped first (pure) because the input-schema member validates the stripped input —
  // or, for a step that consumes its `input_map`, what the map builds (issue #688).
  //
  // #729 Q3 correction 1 (C1a): an engine step's input is the engine's at the agent's door too
  // (T-13): the pre-claim check judges what the view judged and what `advance_run` will run it
  // with — never the caller's params.
  const engineInputAtAgentDoor = options.party === 'agent' && stepDef?.execution === 'auto';
  let debugOutput: unknown;
  let effectiveInput = engineInputAtAgentDoor
    ? engineStepInput(definition, run, options.command)
    : options.input;
  if (!engineInputAtAgentDoor && Object.prototype.hasOwnProperty.call(options.input, '_debug')) {
    const { _debug, ...rest } = options.input;
    debugOutput = _debug;
    effectiveInput = rest;
  }
  const preClaimVerdict = checkPreClaim({
    definition,
    run,
    step: options.command,
    input: effectiveInput,
    inputBy: engineInputAtAgentDoor ? 'engine' : inputBy,
  });
  const preClaim: PreClaimRefused | undefined =
    preClaimVerdict !== undefined && 'refused_by' in preClaimVerdict ? preClaimVerdict : undefined;

  // issue #625 PR-2a (decision C94): a step refused before its claim — an invalid `trust` or a failed
  // precondition — tells its caller what it can do instead, from the run's ways: the view never offers
  // a step refused before its claim (decisions C13, C82), so a caller that follows them cannot loop on
  // it. Judged with the caller's registry and clock, as `get_run_state` judges. #729 PR-0: the reply
  // carries the refusal (`refused_before_claim`, its check, its remedies) and the ways; the door
  // derives `agent_action` from them (D-8 row 4) and words the way on.
  const refusalOf = (): Pick<EngineReply, 'ways' | 'unavailable' | 'basis' | 'refusal'> & {
    eligible_steps: string[];
  } => {
    const composed = ways(snap);
    const refusal = composed.unavailable.find(
      (u) =>
        u.verb === 'run_step' && u.step === options.command && u.code === 'refused_before_claim',
    );
    return {
      ...composed,
      ...(refusal !== undefined ? { refusal } : {}),
      eligible_steps: callableSteps(
        definition,
        describePending(definition, snap, options.registry),
      ),
    };
  };

  if (preClaim?.refused_by === 'trust') {
    const { eligible_steps, ...routing } = refusalOf();
    return {
      ...makeErrorEnvelope(store, options, snap, preClaim.error!),
      reply_kind: 'refusal',
      ...routing,
      blocked_reason: { eligible_steps },
    };
  }

  const evidenceByStep = buildEvidenceByStep(run);

  // Step 2a: Evaluate preconditions (checkPreClaim's precondition member).
  if (preClaim?.refused_by === 'precondition') {
    const { eligible_steps, ...routing } = refusalOf();
    return {
      command: options.command,
      run_id: options.runId,
      run_version: run.version,
      status: 'blocked',
      reply_kind: 'refusal',
      data: {},
      evidence: [],
      warnings: [],
      errors: [],
      context_hint: preClaim.hint!,
      run_phase: run.run_phase,
      ...routing,
      blocked_reason: { eligible_steps },
    };
  }

  const preconditionTrace = evaluateAllPreconditions(stepDef?.preconditions ?? [], evidenceByStep);

  // `_debug` was extracted above (before checkPreClaim) — never validated, hashed, or in output_summary.

  // All downstream consumers (handler, adapter, dispatcher, evidence) must see the
  // stripped input. effectiveOptions is identical to options when _debug was absent.
  const effectiveOptions: ExecuteStepOptions = { ...options, input: effectiveInput };

  let inputTokenEstimate = Math.ceil(JSON.stringify(effectiveInput).length / 4);

  // gap 2, unit (ii-a): the step's model request failed and it takes its failure path (`modelFailure`,
  // admitted before this call: an agent step, an admitted pair, an empty input). The path is armed by
  // the member, never by a count, and skips what #220's armed `exhaustion` skips: the schema judges
  // (2b, 2c) do not run, the trace check (2d) does not return, nothing is dispatched or retried.
  const modelFailureError =
    modelFailure !== undefined ? modelFailureErrorOf(options.command, modelFailure) : null;

  // issue #220: bounded validation-rejection exhaustion — locals shared by countRejection below
  // and by both its call sites (Step 2b/2c) and the trace enforce-gate further down. `exhaustion`
  // stays null unless/until a counted rejection's JUST-persisted count reaches its threshold;
  // once armed, EVERY subsequent validation return in this call YIELDS instead of returning.
  let exhaustion: WorkflowError | null = null;
  let counted = false; // at-most-once arm per invocation
  let persisted: number | undefined; // the count actually PERSISTED this invocation, if any
  const countWarnings: string[] = [];

  /**
   * issue #220 (design record §2) — the single chokepoint every counted rejection passes through.
   * Counts ONLY `{VALIDATION_INPUT_SCHEMA, VALIDATION_OUTPUT_SCHEMA}` on `execution: 'agent'`
   * steps (CLOSED set: for agent steps, Step 2b/2c validates `options.input`, which is
   * model-authored by construction — every counted rejection is model-attributable bytes.
   * `VALIDATION_TRACE_SCHEMA` is EXCLUDED v1 — a WAL-merged trace may carry preserved foreign
   * lines (#185/#197), so counting it would poison a step on someone else's bytes; the
   * nonce-refusal class is pre-engine today [structurally thrown in the MCP wrapper before this
   * function ever runs] — re-adjudicate this exclusion if that gate ever moves into core).
   * Read-modify-write from the Step-1 `run` through `store.update()`'s CAS, with the write's
   * return value DISCARDED — the envelope keeps building from the stale Step-1 `run`
   * (bump-and-report; this is the #217 repair-gate contract's own ordering guarantee — see
   * run-agent.ts's cross-ref comment at the repair gate). CAS failure retries ONCE on a fresh
   * `get()` (the extension-identity precedent above), re-checking countability on the FRESH
   * record [P-B1]: an unguarded retry could write onto a terminal/claimed/gate-waiting record,
   * worst case CAS-failing a concurrent VALID submission's settle into a human-judged claim
   * wedge. Any further failure — or a failed countability re-check — drops and swallows
   * (undercount-safe); envelope delivery is unconditional regardless of what this function does.
   */
  async function countRejection(
    err: WorkflowError,
  ): Promise<{ rejections: number; threshold: number } | undefined> {
    if (counted) return undefined; // at-most-once per invocation
    if (stepDef?.execution !== 'agent') return undefined; // non-agent steps are never counted
    if (err.code !== 'VALIDATION_INPUT_SCHEMA' && err.code !== 'VALIDATION_OUTPUT_SCHEMA') {
      return undefined;
    }
    counted = true;

    const threshold =
      stepDef.validation_exhaustion?.threshold ?? DEFAULT_VALIDATION_EXHAUSTION_THRESHOLD;
    const attempted = (run.validation_rejections?.[options.command] ?? 0) + 1;

    try {
      // FIRST CAS — expected version = the Step-1 read. Return value DISCARDED: the envelope
      // built at the call site keeps using the stale `run`, never this write's result.
      await store.update({
        ...run,
        validation_rejections: {
          ...(run.validation_rejections ?? {}),
          [options.command]: attempted,
        },
      });
      persisted = attempted;
    } catch {
      // CAS loser — retry ONCE on fresh state, WITH a countability re-check on the fresh record.
      try {
        const { record: fresh } = await store.get(options.runId);
        // #729 CW-2b (L13): under a held claim the step stays in progress under this call's lease, so
        // the count needs the run open and the claim still naming the lease; a question open on
        // another step does not stop it.
        if (
          held !== undefined
            ? !fresh.terminal_state && heldIn(fresh)
            : !fresh.terminal_state &&
              fresh.pending_gate === undefined &&
              findEligibleSteps(definition, fresh).includes(options.command)
        ) {
          const freshN = (fresh.validation_rejections?.[options.command] ?? 0) + 1;
          // CAS on fresh.version closes the re-check's own TOCTOU: a claim landing after the
          // re-check above but before this write fails THIS write too (caught below).
          await store.update({
            ...fresh,
            validation_rejections: {
              ...(fresh.validation_rejections ?? {}),
              [options.command]: freshN,
            },
          });
          persisted = freshN;
        } else {
          persisted = undefined; // drop-and-swallow (undercount-safe)
        }
      } catch {
        persisted = undefined; // double-CAS-failure swallow
      }
    }

    // [design record §2, P-S4] fires on the drop path AND the double-failure path alike — nothing
    // was persisted THIS invocation either way.
    if (persisted === undefined) {
      countWarnings.push(`rejection count not persisted — record remains at ${attempted - 1}`);
    }
    // [design record §1, softened per the final gate] a store round-tripping everything but not
    // declaring this field yet is not called broken definitively — "MAY be unavailable", not "is".
    if (!persistsField(store, 'validation_rejections')) {
      countWarnings.push(
        'rejection counting not declared durable on this store — exhaustion terminalization MAY ' +
          'be unavailable',
      );
    }
    // Countdown observable (Temporal-style) — `rejections` is the JUST-PERSISTED count when one
    // exists, else the attempted (unpersisted) value, so a caller always sees SOME number. issue
    // #759: RETURNED, never written into the error — the refusal's facts are readonly; the call
    // site carries the count on a copy (`withCount`).
    const countdown = { rejections: persisted ?? attempted, threshold };
    // issue #759: the refusal's list (capped) and its total — the exhaustion bag stays untyped
    // (Amendment 11: its owner types it); its keys ride beside the ones already there.
    const facts = validationFactsOfError(err);

    if (persisted !== undefined && persisted >= threshold) {
      exhaustion = new WorkflowError(
        `Step '${options.command}' exhausted its validation-rejection budget (${persisted}/${threshold})`,
        {
          code: 'VALIDATION_EXHAUSTED',
          category: 'VALIDATION',
          // observationally inert on this path (Step-5 terminal translation supplies 'stop');
          // kept for error-catalog coherence
          agentAction: 'stop',
          retryable: false,
          details: {
            step_id: options.command,
            rejections: persisted,
            threshold,
            last_error: err.message,
            last_ajv_errors: facts?.errors,
            last_error_count: facts?.error_count,
          },
        },
      );
    }
    return countdown;
  }

  /**
   * issue #759: the refusal as the reply carries it — a copy of the validator's error with the
   * countdown on its typed facts (`rejections`, `threshold`), every other option of the source
   * error kept (the constructor's list). The source error is never mutated. An error with no count
   * (not an agent step's counted rejection) or no facts is returned as it is — every error counted
   * here is one of the validator's two mints, which always carry their facts.
   */
  function withCount(
    err: WorkflowError,
    countdown: { rejections: number; threshold: number } | undefined,
  ): WorkflowError {
    const facts = validationFactsOfError(err);
    if (countdown === undefined || facts === undefined) return err;
    return new WorkflowError(err.message, {
      code: err.code,
      category: err.category,
      agentAction: err.agentAction,
      retryable: err.retryable,
      details: err.details,
      facts: { ...facts, ...countdown },
      ...(err.about !== undefined ? { about: err.about } : {}),
      ...(err.remedy !== undefined ? { remedy: err.remedy } : {}),
      ...(err.stepId !== undefined ? { stepId: err.stepId } : {}),
      attempt: err.attempt,
      ...(err.retry_after !== undefined ? { retry_after: err.retry_after } : {}),
      ...(err.warnings !== undefined ? { warnings: err.warnings } : {}),
      ...(err.errors !== undefined ? { errors: err.errors } : {}),
    });
  }

  // Step 2b: Validate input schema. Not under `modelFailure` (gap 2, unit (ii-a)): a failed model
  // request has no answer to judge, and judging `{}` would count a rejection the model never made.
  if (
    modelFailureError === null &&
    preClaim?.refused_by === 'input_schema' &&
    preClaim.error !== undefined
  ) {
    {
      const err = preClaim.error;
      const countdown = await countRejection(err);
      if (exhaustion === null) {
        const refused = makeErrorEnvelope(
          store,
          options,
          snap,
          withCount(err, countdown),
          definition,
          countWarnings.length > 0 ? countWarnings : undefined,
          ways,
        );
        // #729 PR-0 (C66, #688): an engine step's input is the engine's, so its refusal rides the
        // reply as data (an agent step's input is its own answer, C3: returned as it is). T-13 (a):
        // a step that builds its input with its map routes like every refusal before the claim —
        // and so does any engine step judged on the engine's input at the agent's door (#729 Q3
        // correction 1, C1b).
        if (stepDef === undefined || stepDef.execution === 'agent') return refused;
        const own = withOwnInputRefusal(refused, options.command);
        return (consumesInputMap(stepDef) || engineInputAtAgentDoor) && own.refusal !== undefined
          ? { ...own, reply_kind: 'refusal' }
          : own;
      }
      // FALL THROUGH — exhaustion armed; Step 2c below is gated on `exhaustion === null` (skipped
      // whole), and every downstream gate yields toward terminalization instead of returning.
    }
  }

  // Step 2c: Validate output schema (agent steps only). issue #220: the WHOLE block is gated on
  // `exhaustion === null` — once armed by Step 2b above, 2c does not run at all (no validation,
  // no catch), matching W5's own conjunct set exactly [P-S1]: a both-schemas step must never
  // double-count or report the wrong last_error.
  // For agent steps dispatch is a pass-through, so options.input IS the agent's
  // submitted output. Validating here (pre-claim) is equivalent to
  // "post-generation, pre-commit" — the standard output guardrail position.
  if (
    exhaustion === null &&
    modelFailureError === null &&
    stepDef?.execution === 'agent' &&
    stepDef.output_schema !== undefined
  ) {
    try {
      validateOutputSchema(effectiveInput, stepDef.output_schema, options.command);
    } catch (err) {
      const countdown = await countRejection(err as WorkflowError);
      if (exhaustion === null) {
        return makeErrorEnvelope(
          store,
          options,
          snap,
          withCount(err as WorkflowError, countdown),
          definition,
          countWarnings.length > 0 ? countWarnings : undefined,
          ways,
        );
      }
      // FALL THROUGH — exhaustion armed.
    }
  }

  // Step 2d: PRE-claim WAL read — issue #185 Fix 2: this read serves the enforce-gate ONLY.
  // Schema validation stays pre-claim so an invalid trace still doesn't consume a claim. The
  // trace actually CAPTURED into evidence is built from a fresh POST-claim re-read further below
  // (once the claim below freezes appends) — see that block's comment for why: a concurrent
  // append_trace landing in the narrow window between this read and the claim would otherwise
  // never be adopted, then be silently destroyed when the WAL is deleted at settlement (issue
  // #185 Finding 2). A rare line landing in exactly that window bypasses THIS enforce check —
  // documented, accepted (see the post-claim block).
  //
  // issue #220 carve-out: the ABOVE "stays pre-claim so an invalid trace doesn't consume a claim"
  // guarantee is for the COMMON case only — when validation exhaustion is already armed by an
  // earlier Step 2b/2c rejection, the enforce-gate below deliberately YIELDS its return instead
  // (still never deletes/consumes the WAL) so a persistently-invalid-trace agent under `enforce`
  // can be terminalized rather than wedging forever purely on this unrelated gate.
  //
  // walEntries is declared at this outer scope because it is REASSIGNED to the post-claim read
  // below and referenced at the captureEvidence call site further down this function.
  const traceWarnings: string[] = [];
  // issue #291: the Step-1.5 gate-expiry disclosure (if any) now rides every downstream envelope
  // this function's own `traceWarnings` threading already reaches.
  if (gateExpiryDisclosure !== undefined) traceWarnings.push(gateExpiryDisclosure);
  let preNormalizedTrace: NormalizeTraceResult | undefined;
  let walEntries: BufferedEntry[] = [];
  let preClaimSchemaResult:
    | {
        schema_applied: NonNullable<TraceNormalizationSummary['schema_applied']>;
        validation_mode: NonNullable<TraceNormalizationSummary['validation_mode']>;
        validation_errors: NonNullable<TraceNormalizationSummary['validation_errors']>;
      }
    | undefined;

  // issue #197 PR-2 (design §3, the activation gate): computed once — options.traceBufferStore
  // is invariant for this whole call. `carriageActive` also gates whether the NEW
  // adopted_own/adopted_anonymous/preserved_foreign fields are surfaced on the 'ok' envelope
  // (absent entirely on a bare-floor store, never just zeroed) — see the settle-site comment.
  const carriageActive =
    options.traceBufferStore !== undefined && storeDeclaresNonceCarriage(options.traceBufferStore);
  const effectiveClaimantNonce = carriageActive ? options.writerNonce : undefined;
  // Post-claim adoption partition (issue #197 PR-2) — lifted to this outer scope because it is
  // read again at the settle sites (seal-vs-delete decision) and at 'ok' envelope build, both far
  // below the post-claim block that computes it. `undefined` for a non-agent step (never computed
  // there) — the settle sites and envelope build both treat that as "nothing to preserve/report".
  let adoptionPartition: BufferedEntryPartition | undefined;

  if (stepDef?.execution === 'agent') {
    // issue #207 PR-2 (D3 §5): wrapped — a rejection here (e.g. lock contention under a fenced
    // trio's serialized reads) happens BEFORE claimStep, so no claim exists to compensate for;
    // return a typed, retryable envelope instead of letting the read throw uncaught.
    try {
      walEntries =
        options.traceBufferStore !== undefined
          ? await options.traceBufferStore.read(options.runId, options.command)
          : [];
    } catch (err) {
      return makeErrorEnvelope(
        store,
        options,
        snap,
        new WorkflowError('Failed to read trace buffer before claiming step', {
          code: 'ENGINE_STORE_FAILED',
          category: 'ENGINE',
          agentAction: 'stop',
          retryable: true,
          details: {
            step_id: options.command,
            cause: err instanceof Error ? err.message : String(err),
          },
        }),
        definition,
        undefined,
        ways,
      );
    }

    // issue #197 PR-2 (design §3, missing-leg advisory): a caller-supplied nonce this store
    // cannot carry is IGNORED for adoption purposes (carriageActive is false) — loudly, once per
    // call, so a minting client discovers the silent floor rather than assuming attribution.
    if (options.writerNonce !== undefined && !carriageActive) {
      traceWarnings.push(
        'writer_nonce ignored: the trace-buffer store does not declare writer_nonce_carriage — ' +
          'adoption falls back to the honest floor',
      );
    }

    const hasAnyTrace =
      walEntries.length > 0 || (options.trace !== undefined && options.trace.length > 0);

    if (hasAnyTrace) {
      // issue #197 PR-2 (design §2, ADOPTION_CONGRUENCE): the pre-claim enforce-gate validates
      // ONLY the adopted subset — a foreign-nonce-only WAL must never gate a (nonced) claimant.
      // Congruence with the post-claim partition below is mandatory: both call the SAME
      // `partitionBufferedEntries` helper against the SAME `effectiveClaimantNonce`.
      const prClaimPartition = partitionBufferedEntries(walEntries, effectiveClaimantNonce);
      // issue #185 Fix 1: budget-priority merge (see buildPriorityMergedTrace's own doc) — this
      // pre-claim pass exists only to feed validateTraceSchema below; its RESULT is discarded
      // (not stored into the outer preNormalizedTrace) once the enforce-gate decision is made.
      const preClaimNormalized = buildPriorityMergedTrace(prClaimPartition.adopted, options.trace);

      // Validate trace schema if configured (unchanged call site).
      if (stepDef.trace_schema !== undefined) {
        const mode = stepDef.trace_validation_mode ?? 'warn';
        if (mode === 'enforce') {
          try {
            validateTraceSchema(
              preClaimNormalized.entries,
              stepDef.trace_schema,
              options.command,
              'enforce',
            );
            preClaimSchemaResult = {
              schema_applied: true,
              validation_mode: 'enforce',
              validation_errors: 0,
            };
          } catch (err) {
            // On enforce rejection: do NOT delete the WAL — agent retries with WAL preserved.
            // gap 2, unit (ii-a): under `modelFailure` the gate yields too, as below.
            if (exhaustion === null && modelFailureError === null) {
              return makeErrorEnvelope(
                store,
                options,
                snap,
                err as WorkflowError,
                definition,
                undefined,
                ways,
              );
            }
            // issue #220: exhaustion is already armed by an earlier Step 2b/2c rejection — the
            // enforce-gate YIELDS its return (rather than returning) so a persistently-invalid
            // trace under `enforce` can still be terminalized instead of wedging forever on this
            // unrelated gate (the exact class #220 exists to kill). Re-run the WARN-shape pass
            // (never enforce) purely so `preClaimSchemaResult`/the summary still reflect what
            // actually happened to the trace; `validateTraceSchema('warn', ...)` never throws.
            const warnResult = validateTraceSchema(
              preClaimNormalized.entries,
              stepDef.trace_schema,
              options.command,
              'warn',
            );
            preClaimSchemaResult = {
              schema_applied: true,
              validation_mode: 'warn',
              validation_errors: warnResult.errorCount,
            };
            if (warnResult.errorCount > 0) {
              traceWarnings.push(warnResult.warning);
            }
          }
        } else {
          const result = validateTraceSchema(
            preClaimNormalized.entries,
            stepDef.trace_schema,
            options.command,
            'warn',
          );
          preClaimSchemaResult = {
            schema_applied: true,
            validation_mode: 'warn',
            validation_errors: result.errorCount,
          };
          if (result.errorCount > 0) {
            traceWarnings.push(result.warning);
          }
        }
      }
    }
  }

  // Step 3: Claim the step — adds to in_progress_steps under file lock.
  // #715 (b) (01 §C.4): the snapshot `pendingRun` was written in — the claim's, then each later
  // write's (#729 CW-1b part 2: its lease facts included); `pendingRun` is set only through
  // `holdPending`, from it.
  let pendingSnap!: Snapshot;
  let pendingRun!: RunRecord;
  const holdPending = (next: Snapshot): void => {
    pendingSnap = next;
    pendingRun = next.record;
  };
  try {
    if (held !== undefined) {
      // #729 CW-2b: the claim this call holds under its lease — no claim is taken. The run is read
      // fresh (the rejection count's own write may have moved its version); while the claim still
      // names the lease, its snapshot is held and every later write and settle is fenced on the
      // record's own token. Otherwise the answer is not saved: `STATE_CLAIM_LOST`, nothing written.
      const fresh = await store.get(options.runId);
      if (!heldIn(fresh.record)) {
        return claimLostReply(
          store,
          options,
          definition,
          fresh,
          traceWarnings.length > 0 ? traceWarnings : undefined,
          [],
          ways,
        );
      }
      holdPending(fresh);
    } else {
      // issue #625 (holder slice): the program taking the step is the claim's `holder`.
      const claimed = await store.claimStep(
        options.runId,
        options.command,
        definition,
        options.driver,
      );
      // On a store that keeps no texts, or none read later, this call goes on with those it read above.
      const has = contextTextsOf(claimed.record) ?? {};
      const lost = Object.entries(contextTextsOf(run) ?? {}).filter(
        ([n]) => !Object.hasOwn(has, n),
      );
      const record = withNewTexts(claimed.record, Object.fromEntries(lost));
      holdPending(lost.length === 0 ? claimed : { ...claimed, record });
    }
  } catch (err) {
    if (err instanceof WorkflowError) {
      if (err.code === 'STATE_STEP_ALREADY_CLAIMED') {
        // #715 (b): the fresh snapshot, or — when it cannot be read — the record this call already
        // holds at the reading it was judged at (never a fresh reading).
        const fresh = await store.get(options.runId).catch(() => snap);
        const freshRun = fresh.record;
        // Design record §6: append the drain advisory when the fresh run carries pendings.
        const claimedAdvisory = finalizerDrainAdvisory(freshRun);
        return {
          command: options.command,
          run_id: options.runId,
          run_version: freshRun.version,
          status: 'blocked',
          data: {},
          evidence: [],
          warnings: claimedAdvisory !== undefined ? [claimedAdvisory] : [],
          errors: [],
          // issue #625 PR-2a (D6.1): the code a driver keys on (never the sentence) when another
          // process took the step it was about to run.
          error_code: 'STATE_STEP_ALREADY_CLAIMED',
          reply_kind: 'blocked',
          context_hint: `Step '${options.command}' was already claimed by another process.`,
          run_phase: freshRun.run_phase,
          ...ways(fresh),
          // #729 PR-0 (T-1): the claim's refusal in the one vocabulary — `held_elsewhere`, or what
          // the fresh record now says of the step (it may have settled meanwhile).
          refusal: byNameRefusal(store, definition, fresh, options) ?? {
            verb: 'run_step',
            step: options.command,
            code: 'held_elsewhere',
            // #729 CW-1b: the one producer of these facts. This arm runs only when the fresh record
            // lets the step run by name, so the step is not in progress: its age is unknown and it
            // carries no lease fact.
            facts: heldFacts(fresh, options.command),
            remedy: [],
          },
          blocked_reason: {
            // decision C94: the steps that can be called, as the ways name them.
            eligible_steps: callableSteps(
              definition,
              describePending(definition, fresh, options.registry),
            ),
          },
        };
      }
      // Design record §6: STATE_STEP_NOT_ELIGIBLE (a claim-time eligibility re-check race) also
      // gets the drain advisory when the fresh run carries pendings — a fresh re-read since `run`
      // (Step 1's load) may be stale by the time claimStep's own re-check inside its lock raced.
      if (err.code === 'STATE_STEP_NOT_ELIGIBLE') {
        const freshSnap = await store.get(options.runId).catch(() => snap);
        const freshRun = freshSnap.record;
        const notEligibleAdvisory = finalizerDrainAdvisory(freshRun);
        const extraWarnings =
          notEligibleAdvisory !== undefined
            ? [...traceWarnings, notEligibleAdvisory]
            : traceWarnings.length > 0
              ? traceWarnings
              : undefined;
        return makeErrorEnvelope(store, options, freshSnap, err, definition, extraWarnings, ways);
      }
      return makeErrorEnvelope(
        store,
        options,
        snap,
        err,
        definition,
        traceWarnings.length > 0 ? traceWarnings : undefined,
        ways,
      );
    }
    return makeErrorEnvelope(
      store,
      options,
      snap,
      new WorkflowError('Failed to claim step', {
        code: 'ENGINE_STORE_FAILED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
      }),
      definition,
      traceWarnings.length > 0 ? traceWarnings : undefined,
      ways,
    );
  }

  // issue #625 (holder slice): the dropped-claimant warning — a program was named, the store keeps
  // claims, and the claim it returned does not carry the name (a `claimStep` forwarder that does not
  // pass the fourth argument on). Advisory only; the step runs.
  // #729 CW-2b: not under a held claim — this call took no claim; `claimStepForDrive` wrote its own.
  if (
    held === undefined &&
    options.driver !== undefined &&
    store.persistsClaims === true &&
    pendingRun.claims?.[options.command]?.holder === undefined
  ) {
    traceWarnings.push(DROPPED_CLAIMANT_WARNING);
  }

  // issue #185 Fix 2: POST-claim WAL re-read. Appends are frozen once a step is in_progress
  // (claimed above) — so THIS read is complete, unlike the pre-claim read further up, which only
  // served the enforce-gate. Re-running unconditionally (whether or not the pre-claim read found
  // anything) is required: Finding 2's race is exactly a concurrent append_trace landing AFTER
  // the pre-claim read but before/at the claim, meaning the pre-claim read alone could show
  // nothing while a line already exists by the time we reach here. This re-read — and the
  // re-normalized result built from it — is what is actually captured into evidence below; the
  // pre-claim result above is discarded once the enforce-gate decision was made.
  //
  // walEntries is REASSIGNED here (declared pre-claim above) — from this point on it denotes the
  // complete, post-claim set, which is also what the captureEvidence call site further below
  // keys its `stepDef?.execution === 'agent' && walEntries.length > 0` check on.
  if (stepDef?.execution === 'agent') {
    // issue #207 PR-2 (D3 §5): wrapped — a rejection here happens AFTER claimStep, so a claim IS
    // outstanding. COMPENSATING UN-CLAIM: built from `pendingRun` (our own claimStep result,
    // never a fresh get) and CAS'd against `pendingRun.version` — an intervening write (someone
    // else already resolved this claim) makes the CAS fail with STATE_SNAPSHOT_MISMATCH, in
    // which case we stop immediately and leave the claim exactly as it is. Either way (compensated
    // or left in place), the caller always gets the same typed retryable envelope — see
    // buildCompensatingUnclaim's own doc for the full contract.
    try {
      walEntries =
        options.traceBufferStore !== undefined
          ? await options.traceBufferStore.read(options.runId, options.command)
          : [];
    } catch (err) {
      // issue #279 (increment 2, PR-D, Deliverable 1e): the migrated path — settles this release
      // atomically against FRESH state via the store's own settleStep, evidence = the SAME
      // compensating_unclaim audit line (:679 semantics). LOG-ONLY for ALL results (applied / NOOP
      // / any refusal / a thrown infra error) — no envelope change on any settle outcome; the
      // ENGINE_STORE_FAILED envelope below is the disclosure regardless.
      // #729 CW-2b: under a held claim the claim is the drive's, so it is not released here: the
      // drive gives it back itself (`releaseDriveClaim`). The reply below is the same.
      if (held === undefined) {
        const unclaimToken = pendingRun.claims?.[options.command]?.token;
        const delta: ReleaseStepDelta = {
          kind: 'release_step',
          step: options.command,
          ...(unclaimToken !== undefined ? { claimToken: unclaimToken } : {}),
          // #715 (b): an EVENT instant — the store's clock, read when the un-claim's work ends.
          evidence: [
            buildCompensatingUnclaimEvidence(options.command, definition, store.clock.now()),
          ],
        };
        try {
          await store.settleStep(options.runId, delta, definition);
        } catch {
          // Log-only — see the comment above; never surfaces as its own error.
        }
      }
      const unclaimEnvelopeWarnings = mergeWarnings(traceWarnings);
      return makeErrorEnvelope(
        store,
        options,
        pendingSnap,
        new WorkflowError('Failed to read trace buffer after claiming step', {
          code: 'ENGINE_STORE_FAILED',
          category: 'ENGINE',
          agentAction: 'stop',
          retryable: true,
          details: {
            step_id: options.command,
            cause: err instanceof Error ? err.message : String(err),
          },
        }),
        definition,
        unclaimEnvelopeWarnings.length > 0 ? unclaimEnvelopeWarnings : undefined,
        ways,
      );
    }

    // issue #197 PR-2 (design §2): the SAME predicate as the pre-claim pass, now over the
    // complete post-claim set. Lifted to `adoptionPartition` (outer scope) — read again at the
    // settle sites (seal-vs-delete) and at 'ok' envelope build, both below this block.
    adoptionPartition = partitionBufferedEntries(walEntries, effectiveClaimantNonce);

    // issue #197 PR-2 (design §2, the "keying pin"): this condition stays keyed on the FULL
    // post-claim WAL set, NOT the adopted subset — a foreign-only WAL (adoptionPartition.adopted
    // empty) with no options.trace must still enter this block so foreign_lines_preserved below
    // is captured into trace_summary; otherwise that count is silently lost.
    if (walEntries.length > 0 || (options.trace !== undefined && options.trace.length > 0)) {
      // issue #185 Fix 1: same budget-priority merge as the pre-claim pass, now over the
      // complete post-claim ADOPTED subset only — a foreign line never reaches canonical
      // evidence (issue #197 PR-2, design §2).
      preNormalizedTrace = buildPriorityMergedTrace(adoptionPartition.adopted, options.trace);

      // Carry over the enforce-gate's schema-validation result (computed pre-claim against a
      // possibly-incomplete set) rather than re-validating here — Fix 2 deliberately keeps
      // validation pre-claim (see that block's comment); this just republishes its verdict onto
      // the summary that is actually captured.
      if (preClaimSchemaResult !== undefined) {
        preNormalizedTrace.summary.schema_applied = preClaimSchemaResult.schema_applied;
        preNormalizedTrace.summary.validation_mode = preClaimSchemaResult.validation_mode;
        preNormalizedTrace.summary.validation_errors = preClaimSchemaResult.validation_errors;
      }

      // issue #185 Fix 3 / issue #197 PR-2 (design §2/§6): the three-way honest split.
      // buffered_lines_adopted now counts ONLY the adopted-ANONYMOUS entries (bare-adopted by a
      // ⊥ claimant) — for all-bare traffic this is numerically IDENTICAL to before #197 (every
      // adopted line was, and still is, bare). attributed_lines_adopted counts own-nonce
      // adoptions — NO caveat (design §6 wording, verbatim below). foreign_lines_preserved counts
      // lines from a different writer, preserved (sealed where supported) but never adopted —
      // its accompanying pointer warning is the only way an agent learns to retrieve them.
      if (adoptionPartition.adopted_anonymous > 0) {
        preNormalizedTrace.summary.buffered_lines_adopted = adoptionPartition.adopted_anonymous;
      }
      if (adoptionPartition.adopted_own > 0) {
        preNormalizedTrace.summary.attributed_lines_adopted = adoptionPartition.adopted_own;
      }
      if (adoptionPartition.preserved_foreign > 0) {
        preNormalizedTrace.summary.foreign_lines_preserved = adoptionPartition.preserved_foreign;
        traceWarnings.push(
          `${adoptionPartition.preserved_foreign} buffered line(s) from a different writer were ` +
            'preserved, not adopted — retrieve via `realm run export`',
        );
      }

      // issue #197 PR-2 (design §6, the half-minted advisory): signature heuristics over the RAW
      // walEntries/foreign set (never the adopted subset — these two cases are both about
      // content this claimant did NOT adopt), neutral phrasing, values never echoed. Mutually
      // exclusive by claimant type (nonced vs ⊥), so an if/else-if is exact, not a simplification.
      if (
        effectiveClaimantNonce !== undefined &&
        walEntries.length > 0 &&
        walEntries.every((e) => e._nonce === undefined)
      ) {
        // A nonced claimant found nothing but bare lines — if those are this SAME attempt's own
        // earlier append() calls, the client minted inconsistently (nonce on execute_step but not
        // on the preceding append_trace calls, or vice versa).
        traceWarnings.push(
          `the ${walEntries.length} buffered line(s) were bare and were preserved, not adopted — ` +
            'if they are yours from this same attempt, you minted inconsistently (mint on both ' +
            'calls, or neither)',
        );
      } else if (effectiveClaimantNonce === undefined && adoptionPartition.foreign.length > 0) {
        const distinctForeignNonces = new Set(adoptionPartition.foreign.map((e) => e._nonce));
        if (distinctForeignNonces.size === 1) {
          // A bare claimant found every foreign line under exactly ONE other nonce — if that
          // nonce is this SAME attempt's own (minted on append_trace but the execute_step call
          // stayed bare), the client minted inconsistently.
          traceWarnings.push(
            `${adoptionPartition.foreign.length} line(s) under a different writer_nonce were ` +
              'preserved, not adopted — if these are yours from this same attempt, you minted ' +
              'inconsistently',
          );
        }
      }
    }
  }

  // issue #188 field-fidelity gate: advisory only, never blocks — the files were read again above, so
  // the CURRENT context is there regardless of what the store persists. This warns that the HISTORY of
  // snapshots won't survive on a store that doesn't declare the field (every future execution reads
  // them from scratch).
  if (
    Object.keys(definition.workflow_context ?? {}).length > 0 &&
    !persistsField(store, 'workflow_context_snapshots')
  ) {
    traceWarnings.push(
      "this run store does not persist 'workflow_context_snapshots' — snapshot history is " +
        'not durable on this store (re-snapshotting recovers current context each time, but ' +
        'prior snapshots are lost)',
    );
  }

  // Extension-code drift evidence (issue #119): lazy append-on-change, mirroring the
  // workflow-context lazy write above. When the caller's registry carries a CLI-computed
  // identity entry, append it when the run has no history or the last entry denotes
  // DIFFERENT code; on change also surface an advisory envelope warning. WARN-never-gate:
  // a CAS loser retries once then logs-and-drops (an evidence entry may be lost under
  // contention but never silently; step execution is never affected). No registry
  // identity (extension-free runs) → byte-identical behavior, field never written.
  const registryIdentity = options.registry?.identity;
  if (registryIdentity !== undefined) {
    // issue #188 field-fidelity gate: a SEPARATE, unconditional advisory (independent of
    // whether THIS call's append-on-change detects an actual diff below) — if the store can't
    // persist extension_identity at all, the baseline resets every execution, so drift can
    // NEVER accumulate or be detected on this store, not just "not detected this time". Preserves
    // the #119 WARN-never-gate flow exactly: this only ever pushes a warning, never blocks or
    // alters the append-on-change logic that follows.
    if (!persistsField(store, 'extension_identity')) {
      traceWarnings.push(
        "this run store does not persist 'extension_identity' — drift detection is unavailable " +
          '(the baseline resets every execution, so drift can never accumulate or be detected ' +
          'on this store)',
      );
    }
    const identityHistory = pendingRun.extension_identity ?? [];
    // #729 PR-3 correction 5 (J-5): drift is judged from execution entries; a start entry is the
    // record's manifest reference, never a baseline.
    const lastIdentity = lastExecutionIdentity(identityHistory);
    if (isIdentityToRecord(pendingRun, registryIdentity)) {
      // A differing RULES string means the entries are not comparable fingerprints (a
      // future sweep-rules change must never manufacture phantom drift): append the new
      // entry WITHOUT the advisory warn. Same-rules changes warn as genuine drift.
      // The code the run keeps is its own, wherever it was loaded from: nothing is said of it.
      if (
        lastIdentity !== undefined &&
        lastIdentity.tree.rules === registryIdentity.tree.rules &&
        !isRunsOwnCode(pendingRun, registryIdentity)
      ) {
        traceWarnings.push(
          "extension code identity changed since this run's last recorded identity",
        );
      }
      try {
        holdPending(
          await store.update({
            ...pendingRun,
            extension_identity: [...identityHistory, registryIdentity],
          }),
        );
      } catch {
        // CAS loser: another writer bumped the version between our read and update.
        // Retry ONCE on fresh state (re-checking append-on-change), then log-and-drop.
        try {
          const fresh = await store.get(options.runId);
          const freshRun = fresh.record;
          const freshHistory = freshRun.extension_identity ?? [];
          if (isIdentityToRecord(freshRun, registryIdentity)) {
            holdPending(
              await store.update({
                ...freshRun,
                extension_identity: [...freshHistory, registryIdentity],
              }),
            );
          } else {
            holdPending(fresh);
          }
        } catch (retryErr) {
          console.error(
            `extension identity append dropped for run '${options.runId}' after CAS retry: ${
              retryErr instanceof Error ? retryErr.message : String(retryErr)
            }`,
          );
        }
      }
    }
  }

  // Step 4: Dispatch with retry and timeout.
  const retryConfig = stepDef?.retry;
  const maxAttempts = retryConfig?.max_attempts ?? 1;
  // #828 unit 2c: whether this step runs code, read once; each attempt's entry then records the
  // code its lookup chose (the slot below), and a step that runs no code records none.
  const codeStep =
    stepDef !== undefined
      ? codeRequirementForStep(options.command, stepDef, definition)
      : undefined;
  // A3: every `execution: 'auto'` step is bounded — authored timeout_seconds if declared, else the
  // generous DEFAULT_EXECUTION_TIMEOUT_SECONDS default. Resolved ONCE here (before the retry loop
  // below), not per-attempt. Agent/guard steps (shouldEnforceTimeout false) are untouched: agent
  // dispatch stays the instant-return no-op it always was, never wrapped in withTimeout — this
  // A3 invariant is preserved verbatim by issue #140 below (the finalizer-drain withTimeout in
  // drainFinalizers is a separate, DRAIN_CEILING-bounded wrap, outside this cap's scope).
  // effectiveTimeoutSeconds is the single source of truth for the step's OWN declared/default
  // per-attempt bound; timeoutMs is derived from it so the two can never diverge.
  //
  // Issue #140 (retryable timeout + total-time cap): capMs/capExhausted resolve ONCE
  // here too (same as timeoutMs), gated on `enforceTimeout && retryConfig !== undefined` — every
  // retry-configured auto step now gets a default total-time cap (resolveCapMs), whether or not it
  // opts into `retry.on_timeout`. What is NOT resolved once anymore is the PER-ATTEMPT bound
  // actually passed to withTimeout: each attempt clips to whatever budget remains (see
  // `effectiveMs` inside the loop below) — a later attempt's evidence `effective_timeout_seconds`
  // can therefore be SMALLER than this outer `effectiveTimeoutSeconds` once the cap starts biting.
  //
  // Zombie-stacking split (A3 caveat, sharpened by #140's `on_timeout` in-place retry): a timeout
  // frees the RUNNER, not the work — `withTimeout` races the dispatch against a timer and moves on
  // the instant the timer wins, but does not stop a handler/adapter that ignores the abort signal
  // (or a remote server still processing an already-aborted request). Whether an abandoned call
  // can STACK behind a subsequent retry attempt splits on the handler's own shape: a SYNCHRONOUS
  // (blocking) handler can never stack one — it monopolizes the event loop, so nothing else
  // (including the next attempt's own dispatch) can even begin until it returns or the process is
  // killed. An ASYNCHRONOUS handler that ignores its abort signal CAN stack: each timed-out-and-
  // retried attempt leaves its own abandoned promise running, so up to `max_attempts − 1` zombies
  // can accumulate behind the one currently-live attempt (attempts 1..max_attempts−1 each
  // potentially zombie-and-retry; the final attempt is the "+1" that is never itself abandoned by
  // this loop). This was always true pre-#140 for a step whose retry consumed a NORMAL retryable
  // error mid-flight of a slow-but-not-yet-timed-out prior attempt; #140 sharpens it because
  // `on_timeout` now lets a STEP_TIMEOUT itself mint a retry, so a maximally adversarial handler
  // can produce the full max_attempts−1 zombie count from timeouts alone. The zombie count stays
  // cap-BOUNDED (the total-time cap bounds how many attempts the ENGINE'S retry loop can mint —
  // it does not, and cannot, reach into an already-abandoned zombie running on a remote server
  // outside realm's control).
  const enforceTimeout = stepDef !== undefined && shouldEnforceTimeout(stepDef);
  const effectiveTimeoutSeconds = enforceTimeout
    ? (stepDef!.timeout_seconds ?? DEFAULT_EXECUTION_TIMEOUT_SECONDS)
    : undefined;
  const timeoutMs =
    effectiveTimeoutSeconds !== undefined ? effectiveTimeoutSeconds * 1000 : undefined;
  const capMs =
    enforceTimeout && retryConfig !== undefined ? resolveCapMs(retryConfig, timeoutMs!) : undefined;
  let capExhausted = false;
  // issue #573 §C: elapsed budget is measured on the monotonic clock (`performance.now()`), not
  // the wall clock — durations, never persisted horizons (the claim horizon is anchored at claim
  // time, `json-file-store.ts:548`, and consumes only the cap's VALUE, never this clock). The
  // cap clock starts at attempt 1's dispatch (set below, right before the first `withTimeout`
  // call) — `capClockStart` stays `undefined` until then, so `elapsedCapMs()` is exactly `0` for
  // any read before that, which is what makes attempt 1's budget equal the full cap by
  // construction (§A/§B).
  let capClockStart: number | undefined;
  const elapsedCapMs = () => (capClockStart === undefined ? 0 : performance.now() - capClockStart);
  const remainingMs = () => capMs! - elapsedCapMs();

  // Programmatic-gate advisory (#119-preserving): the loader refuses `on_timeout: true` without
  // `idempotent: true` at load (E1) — but a hand-built WorkflowDefinition (a custom embedder, or a
  // test) can bypass the loader entirely. Surface the same rule here, at the engine surface, as a
  // pure advisory (never gates, never changes behavior — the willRetry conjunct below already
  // requires `idempotent === true` independently). Threaded through `traceWarnings` so it reaches
  // every settle path this function has, INCLUDING the handler-abort return path below (which
  // otherwise hardcodes `warnings: []`).
  if (stepDef !== undefined && retryConfig?.on_timeout === true && stepDef.idempotent !== true) {
    traceWarnings.push(
      `retry.on_timeout ignored: step '${options.command}' is not declared idempotent — declare ` +
        `both 'idempotent: true' and 'retry.on_timeout: true'; YAML workflows are refused at load.`,
    );
  }

  // Create a stable rate-limiter registry for all retry attempts of this step.
  // Shared state ensures that a pause() triggered on attempt N is still in effect
  // when the proactive acquire() runs on attempt N+1. When the caller provides an
  // explicit registry, it is used directly (also enables cross-step coordination);
  // otherwise a step-scoped fallback is created so rate limiting still works.
  const rateLimiterRegistry: ExtensionRegistry = options.registry ?? new ExtensionRegistry();

  let output: Record<string, unknown> = {};
  let dispatchError: WorkflowError | null = null;
  // Gap 2, unit (iv-b2a): the retry wrap core minted, when it wrapped (its details are core's own).
  let retryWrapError: WorkflowError | null = null;
  // issue #220 PR-2: true iff THIS invocation settles the step via its declared default_output
  // substitution (exhaustion armed above AND the step opted into mode: 'default') — computed once,
  // function-scoped (not inside the `if (bypassDispatch)` block below, which closes long before
  // D5's Step-6 envelope build reads this local) so it survives to every downstream read site.
  // Gap 2, unit (iii): or the step's model request failed and it declares `on_model_failure:
  // default` — keyed on the member itself, never on the bypass (an exhaustion under the key alone
  // still fails the step). The two never meet: Steps 2b and 2c run only without the member.
  const modelFailureDefault = modelFailureError !== null && stepDef?.on_model_failure === 'default';
  const exhaustionDefault =
    exhaustion !== null && stepDef?.validation_exhaustion?.mode === 'default';
  const settledByDefault = exhaustionDefault || modelFailureDefault;
  let attemptsUsed = 0;
  const allEvidence: EvidenceSnapshot[] = [];
  // A step that saves a memory this workflow reserves asks for its key again before each call.
  const checkBeforeSend = checkBeforeSendOf(
    definition,
    options.command,
    pendingRun,
    store.memory,
    () => store.clock.now(),
  );
  let currentWarn: string | undefined;

  // issue #220: once exhaustion is armed by an earlier Step 2b/2c/enforce-gate rejection, bypass
  // the ENTIRE dispatch loop below AND the retry-wrap block that follows it — claimStep's own
  // under-lock re-check (STATE_STEP_NOT_ELIGIBLE) is the safety net that cleanly aborts
  // terminalization if a concurrent valid submission or abandon beat this invocation to the claim
  // (see the claim's own catch above). Without this bypass, a hand-built max_attempts:0 definition
  // would wrap VALIDATION_EXHAUSTED into STEP_RETRY_EXHAUSTED, destroying the discriminator.
  // gap 2, unit (ii-a): `modelFailure` bypasses them too, for the same reason.
  const bypassDispatch = exhaustion !== null || modelFailureError !== null;

  if (!bypassDispatch) {
    for (let attemptNum = 1; attemptNum <= maxAttempts; attemptNum++) {
      // issue #573 §A/§B: the remaining budget is read ONCE per attempt, at the instant that
      // matters — attempt 1 gets the FULL cap by construction (the cap clock has not started
      // yet; `capClockStart` is set below, right before this attempt dispatches), so equality
      // (`total_timeout_seconds === timeout_seconds`) bounds the first attempt, never clips it.
      // Later attempts floor a fractional monotonic read to a whole millisecond BEFORE it bounds
      // anything — a fraction that is not there is never granted, and `clipped_to_ms` /
      // `effective_timeout_seconds` stay integer quantities exactly as they always were.
      const remainingAtDispatch =
        capMs === undefined
          ? undefined
          : attemptNum === 1
            ? capMs
            : Math.max(0, Math.floor(remainingMs()));

      // SITE (a) — issue #140, loop-top, BEFORE attemptsUsed is assigned: attempt 1 ALWAYS
      // proceeds regardless of capMs (the `attemptNum > 1` conjunct) — this guard exists solely for
      // the clock-anomaly window between the previous attempt's cap check and here (a suspend/
      // resume or NTP forward jump), never to gate the very first attempt. issue #573: consumes the
      // SAME `remainingAtDispatch` read above — no second clock read reopens the double-read class
      // one attempt later. The `Math.max(0, …)` floor above means a negative can never reach this
      // comparison, so the conjunct is now defensive, not load-bearing — the drift window its
      // predecessor comment described no longer exists (the budget is read once, not twice).
      if (capMs !== undefined && attemptNum > 1 && remainingAtDispatch! <= 0) {
        capExhausted = true;
        break;
      }
      attemptsUsed = attemptNum;
      // #715 (b) (A.9): an EVENT instant on the store's clock, read when the attempt starts.
      const startedAt = store.clock.now();
      let attemptOutput: Record<string, unknown> = {};
      let attemptError: WorkflowError | null = null;
      let resolvedParams: Record<string, unknown> | undefined;
      // #828 unit 2c: one slot per attempt, so a timed-out attempt's call still running in the
      // background can never change a later attempt's record.
      const chosen = chosenCodeSlot(codeStep);

      // issue #573: `effectiveMs` / `clippedToMs` / `boundWasCap` are all derived from the single
      // `remainingAtDispatch` read above — never a second call to `remainingMs()` (that reopened
      // the double-read class one line above the bound: at equality, a tick between the two reads
      // minted a phantom `clipped_to_ms: 999` on an attempt the cap never actually touched).
      // capMs undefined ⇒ effectiveMs === timeoutMs, byte-identical to pre-#140 behavior (every
      // non-retry-configured, or unopted-uncapped-by-total_timeout_seconds-being-absent, auto
      // step). `clippedToMs` records the per-attempt evidence value ONLY when the cap actually
      // reduced the bound below the step's own declared/default timeout — never on an uncapped or
      // not-yet-biting attempt.
      const effectiveMs =
        timeoutMs !== undefined
          ? remainingAtDispatch !== undefined
            ? Math.min(timeoutMs, remainingAtDispatch)
            : timeoutMs
          : undefined;
      const clippedToMs =
        remainingAtDispatch !== undefined && effectiveMs !== undefined && effectiveMs < timeoutMs!
          ? effectiveMs
          : undefined;
      // issue #573 §A: true when this attempt's bound WAS the remaining budget (not the step's own
      // declared/default timeout) — the fact SITE (b) needs to label a `STEP_TIMEOUT` as cap
      // exhaustion BY CONSTRUCTION, because Node/libuv timers can fire up to ~1ms EARLY against any
      // clock (loop time is floored to whole milliseconds), so comparing clocks again after the
      // fact can read "budget left" when the timer has already fired.
      const boundWasCap =
        remainingAtDispatch !== undefined &&
        effectiveMs !== undefined &&
        effectiveMs >= remainingAtDispatch;
      // issue #573 §C: the cap clock starts when attempt 1 is DISPATCHED (not when the loop is
      // entered) — set exactly once, after the bound above is computed (attempt 1 never reads it)
      // and immediately before the `try` that calls `withTimeout`.
      if (attemptNum === 1) capClockStart = performance.now();

      try {
        // issue #719: `async`, so a dispatcher that throws synchronously becomes a rejection like
        // any other failure, and a plain value is the step's output (`await` on a non-promise).
        const makeCall = async (
          signal?: AbortSignal,
        ): Promise<{
          output: Record<string, unknown>;
          resolvedParams: Record<string, unknown> | undefined;
          handlerAbort?: { message: string };
          handlerWarn?: string;
        }> => {
          if (stepDef?.execution === 'auto' && stepDef.uses_service !== undefined) {
            return callAdapter(
              stepDef,
              definition,
              effectiveOptions,
              pendingRun,
              rateLimiterRegistry,
              chosen,
              signal,
              checkBeforeSend,
            );
          } else if (stepDef?.execution === 'auto' && stepDef.handler !== undefined) {
            const result = await callHandler(
              stepDef,
              effectiveOptions,
              pendingRun,
              evidenceByStep,
              chosen,
              signal,
              checkBeforeSend,
            );
            if (result.kind === 'abort') {
              return {
                output: {},
                resolvedParams: undefined,
                handlerAbort: { message: result.message },
              };
            }
            if (result.kind === 'warn') {
              return {
                output: result.output,
                resolvedParams: result.resolvedParams,
                handlerWarn: result.message,
              };
            }
            return { output: result.output, resolvedParams: result.resolvedParams };
          } else if (isRecallStep(stepDef)) {
            // Gap 3, unit 3b: Realm's own lookup. The entry's input is the key looked up, or the
            // keys of a list; the attempt's start is its one clock reading.
            const { recall } = stepDef;
            const key = recallKeyOf(options.command, recall, pendingRun);
            effectiveInput = Array.isArray(key.shown) ? { keys: key.shown } : key.shown;
            inputTokenEstimate = Math.ceil(JSON.stringify(effectiveInput).length / 4);
            return {
              output: await recalledEntries(
                options.command,
                recall,
                key,
                pendingRun,
                definition,
                store.memory,
                startedAt,
              ),
              resolvedParams: undefined,
            };
          } else {
            // issue #719: this branch serves exactly the steps `callsHostDispatcher` is true for, and
            // admission's `required_parts` row guarantees the dispatcher for them.
            const output = await options.dispatcher!(
              options.command,
              effectiveInput,
              pendingRun,
              signal,
            );
            return { output, resolvedParams: undefined };
          }
        };
        const callResult =
          effectiveMs !== undefined
            ? await withTimeout((signal) => makeCall(signal), effectiveMs, options.command)
            : await makeCall();

        // Handle graceful abort from a handler returning { abort: { message } }.
        if (callResult.handlerAbort !== undefined) {
          const abortMessage = callResult.handlerAbort.message;
          const now = store.clock.now(); // #715 (b): an EVENT instant, read when the abort ends
          const abortEvidence: EvidenceSnapshot = {
            ...captureEvidence({
              definition,
              stepId: options.command,
              ...(options.driver !== undefined ? { drivenBy: options.driver } : {}),
              startedAt: now,
              completedAt: now,
              input: effectiveInput,
              output: { aborted: true, abort_message: abortMessage },
              error: abortMessage,
              ...(debugOutput !== undefined ? { debugOutput } : {}),
              ...(chosen.code !== undefined ? { codeSource: chosen.code } : {}),
            }),
            status: 'skipped',
          };

          // issue #279 (increment 1, PR-B): settles this abort atomically against FRESH state (not
          // `pendingRun`, which may be stale relative to a concurrent sibling settle) through the
          // store's own settleStep (#715 (b): the one path).
          const abortClaimToken = pendingRun.claims?.[options.command]?.token;
          const delta: SettleStepDelta = {
            kind: 'settle_step',
            step: options.command,
            outcome: 'abort',
            ...(abortClaimToken !== undefined ? { claimToken: abortClaimToken } : {}),
            evidence: [abortEvidence],
            abort: { stepId: options.command, abortMessage },
          };
          let result: StoreSettlement;
          try {
            result = await store.settleStep(options.runId, delta, definition);
          } catch (err) {
            // THROWN infra errors (lock exhaustion, run-not-found, I/O) — the complete-site's
            // existing catch shape, replicated at all three migrated sites.
            if (err instanceof WorkflowError) {
              return makeErrorEnvelope(
                store,
                options,
                pendingSnap,
                err,
                definition,
                traceWarnings.length > 0 ? traceWarnings : undefined,
                ways,
              );
            }
            const internal = new WorkflowError('Failed to persist run update', {
              code: 'ENGINE_STORE_FAILED',
              category: 'ENGINE',
              agentAction: 'stop',
              retryable: false,
            });
            return makeErrorEnvelope(
              store,
              options,
              pendingSnap,
              internal,
              definition,
              traceWarnings.length > 0 ? traceWarnings : undefined,
              ways,
            );
          }
          if (!result.applied) {
            if (result.reason === 'already_settled') {
              return buildAlreadySettledEnvelope(
                store,
                definition,
                options,
                { ...result, reason: 'already_settled' },
                traceWarnings,
                ways,
              );
            }
            return buildSettlementRefusalEnvelope(
              store,
              options,
              definition,
              result,
              [abortEvidence],
              traceWarnings,
              'settle_step',
              ways,
            );
          }
          // applied: true — abort is UNCONDITIONALLY terminal (transitioned is always true here;
          // isTerminal(fresh) was already refused above inside applySettlement).
          // #715 (b) (D6-17): the snapshot of the write the final run comes from — its own, or the
          // drain's (#729 CW-1b part 2: its lease facts included).
          let finalSnap = settledSnapshot(result);
          let drainWarnings: string[] = [];
          const reArmWarnings = computeReArmWarnings(
            pendingRun.finalizer_ledger,
            result.run.finalizer_ledger,
          );
          try {
            const drainOutcome = await drainFinalizers(
              store,
              definition,
              options.registry,
              options.runId,
              options.driver,
            );
            finalSnap = drainOutcome.snapshot;
            drainWarnings = drainOutcome.warnings;
          } catch (err) {
            // A drain failure is NEVER the step's own failure — the abort already committed.
            drainWarnings = [
              `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
            ];
          }
          const abortHint = handlerAbortHint(options.command, abortMessage);
          const abortReply: EngineReply = {
            command: options.command,
            run_id: options.runId,
            run_version: finalSnap.record.version,
            status: 'ok',
            data: {},
            evidence: [abortEvidence],
            warnings: mergeWarnings(traceWarnings, ...reArmWarnings, ...drainWarnings),
            errors: [],
            context_hint: abortHint,
            run_phase: finalSnap.record.run_phase,
            reply_kind: 'ok',
            ...ways(finalSnap),
          };
          // Gap 2, unit (iv-b2a): the abort's message is the handler's words; the mark, on the
          // reply's `basis` (it has no `error`), carries the span core wrote and its shaped twin.
          if (abortReply.basis !== undefined) {
            noteFailureText(abortReply.basis, {
              abort: {
                text: abortHint,
                shaped: handlerAbortHint(options.command, failureTextShape(abortMessage)),
              },
            });
          }
          return abortReply;
        }

        attemptOutput = callResult.output;
        resolvedParams = callResult.resolvedParams;
        currentWarn = callResult.handlerWarn;
        if (resolvedParams !== undefined) {
          inputTokenEstimate = Math.ceil(JSON.stringify(resolvedParams).length / 4);
        }
      } catch (err) {
        if (err instanceof StepOutcomeUnknown) {
          // Not failed and not done: nothing is recorded, and the claim stays.
          err.runId = options.runId;
          err.stepId = options.command;
          throw err;
        }
        if (err instanceof WorkflowError) {
          attemptError = err;
        } else {
          // issue #620 PR-C: a host's dispatcher (realm-testing's createAgentDispatcher among them)
          // can hand back a project's error from another realm copy — say which.
          const unrecognised = describeUnrecognised(err, WorkflowError);
          const message = `Dispatcher failed: ${describeThrown(err)}`;
          attemptError =
            unrecognised.kind !== 'not_realm'
              ? releaseLineError(unrecognised, {
                  role: `The dispatcher for step '${options.command}'`,
                  message,
                  thrown: describeThrown(err),
                  code: 'ENGINE_INTERNAL',
                  stepId: options.command,
                  foreignCode: readForeignCode(err),
                })
              : new WorkflowError(message, {
                  code: 'ENGINE_INTERNAL',
                  category: 'ENGINE',
                  agentAction: 'stop',
                  retryable: false,
                  stepId: options.command,
                });
        }
      }

      // #715 (b) (A.9): an EVENT instant on the store's clock, read when the attempt ends; the
      // settle folds it into its write's reading (`eventInstantsOf`).
      const completedAt = store.clock.now();
      const profile = stepDef?.agent_profile;
      const profileData =
        profile !== undefined ? definition.resolved_profiles?.[profile] : undefined;
      const capturedSnap = captureEvidence({
        definition,
        stepId: options.command,
        ...(options.driver !== undefined ? { drivenBy: options.driver } : {}),
        // issue #625 PR-2a (decision C3): a bare auto step's entry says where its output came from.
        ...(isBareAutoStep ? { outputSource: options.outputSource ?? 'driven_step' } : {}),
        // #828 unit 2c: the code this attempt chose, however it ended.
        ...(chosen.code !== undefined ? { codeSource: chosen.code } : {}),
        startedAt,
        completedAt,
        input: effectiveInput,
        output: attemptOutput,
        ...(attemptError !== null ? { error: attemptError.message } : {}),
        diagnostics: buildStepDiagnostics(
          {
            kind: 'attempt',
            attemptFailed: attemptError !== null,
            accruedRejections: run.validation_rejections?.[options.command],
          },
          {
            inputTokenEstimate,
            preconditionTrace,
            stepDef,
            structuredOutputMeta: options.stepMeta?.structuredOutput,
            usage: options.stepMeta?.usage,
          },
        ),
        ...(profileData !== undefined
          ? { agentProfile: profile!, agentProfileHash: profileData.content_hash }
          : {}),
        ...(resolvedParams !== undefined ? { resolvedParams } : {}),
        ...(currentWarn !== undefined ? { warn: currentWarn } : {}),
        ...(debugOutput !== undefined ? { debugOutput } : {}),
        ...(options.stepMeta?.toolCalls !== undefined
          ? { toolCalls: options.stepMeta.toolCalls }
          : {}),
        // Gap 1, unit A1: the attempt's model call texts, with its usage.
        ...(options.stepMeta?.modelText !== undefined
          ? { modelText: options.stepMeta.modelText }
          : {}),
        // Gap 2, unit (i-a): the attempt's failed model tries, closed by captureEvidence.
        ...(options.stepMeta?.modelAttempts !== undefined
          ? { modelAttempts: options.stepMeta.modelAttempts }
          : {}),
        modelChoice: options.stepMeta?.modelChoice,
        // issue #140: PER-ATTEMPT value (may be smaller than the outer effectiveTimeoutSeconds once
        // the cap starts clipping) — byte-identical to the pre-#140 outer value whenever capMs is
        // undefined or hasn't bitten yet.
        ...(effectiveMs !== undefined ? { effectiveTimeoutSeconds: effectiveMs / 1000 } : {}),
        ...(clippedToMs !== undefined ? { clippedToMs } : {}),
        // Gate trace to agent steps only — drop silently for auto/adapter/handler steps.
        // When pre-normalized (WAL merge + schema validation ran), pass the pre-normalized
        // result to avoid double normalization. Also handle WAL-only case (options.trace may
        // be undefined while walEntries contributed entries via preNormalizedTrace).
        ...(stepDef?.execution === 'agent' && (options.trace !== undefined || walEntries.length > 0)
          ? preNormalizedTrace !== undefined
            ? { normalizedTrace: preNormalizedTrace }
            : { trace: options.trace ?? [] }
          : {}),
      });
      // issue #729 PR-0 (T-17 (ii), §5 E1 (i)): an agent step's output is its caller's answer — the
      // entry records the supplier's role, the door's party, at its mint and nowhere else.
      const baseSnap: EvidenceSnapshot =
        stepDef?.execution === 'agent' ? { ...capturedSnap, supplied_by: 'agent' } : capturedSnap;
      // Q1 (#592) unit a: every attempt's entry says which attempt it is (`1` without a `retry`
      // block), and a failed one carries its error's words — whatever the error, as normalised above.
      const snap: EvidenceSnapshot = {
        ...baseSnap,
        attempt: attemptNum,
        ...(attemptError !== null ? failureWordsOf(attemptError) : {}),
      };
      allEvidence.push(snap);

      if (attemptError === null) {
        output = attemptOutput;
        dispatchError = null;
        break;
      }

      dispatchError = attemptError;
      // SITE (b) — issue #140, post-attempt, AFTER dispatchError is set, BEFORE willRetry: the
      // primary capExhausted setter (site (a) above only catches the loop-top clock-anomaly window;
      // site (c) below re-checks once more right before an actual sleep). Fires on ANY dispatch
      // error once the cap is spent, not just STEP_TIMEOUT — the cap bounds the step's total
      // budget, regardless of which error exhausted it.
      // issue #573 §A: an attempt bounded by the remaining budget (`boundWasCap`) that times out
      // HAS consumed the budget — no clock comparison after the fact may say otherwise (a timer
      // can fire up to ~1ms EARLY against any clock, so `remainingMs() <= 0` alone can read false
      // the instant the timer has already fired). A synthetic `STEP_TIMEOUT` thrown directly by a
      // hand-built dispatcher on a capped step whose bound equalled the budget is labelled cap
      // exhaustion too — the bound WAS the budget.
      if (
        capMs !== undefined &&
        (remainingMs() <= 0 || (attemptError.code === 'STEP_TIMEOUT' && boundWasCap))
      ) {
        capExhausted = true;
      }
      const willRetry =
        (retryConfig !== undefined && attemptError.retryable && attemptNum < maxAttempts) ||
        // issue #140 (AMENDED): a STEP_TIMEOUT may ALSO retry in place when the step opted in via
        // `retry.on_timeout: true` AND attested `idempotent: true` (the concurrency-safety gate).
        // ALL SIX conjuncts are required; `capMs !== undefined` enforces opted⇒capped
        // structurally — this disjunct is inert off the enforced auto class even for a hand-built
        // definition bypassing the loader's E1 gate on a non-auto step, since capMs is undefined
        // there (shouldEnforceTimeout false ⇒ enforceTimeout false ⇒ capMs undefined) — see R11 in
        // the design record.
        (attemptError.code === 'STEP_TIMEOUT' &&
          capMs !== undefined &&
          retryConfig?.on_timeout === true &&
          stepDef!.idempotent === true &&
          !capExhausted &&
          attemptNum < maxAttempts);
      if (willRetry) {
        const baseBackoff = computeBackoff(retryConfig!, attemptNum);
        const retryAfterMs =
          attemptError instanceof WorkflowError && attemptError.retry_after !== undefined
            ? attemptError.retry_after * 1000
            : 0;
        const waitMs = Math.max(baseBackoff, retryAfterMs);
        // SITE (c) — issue #140, sleep guard, BEFORE every backoff/retry_after sleep (`>=`: an
        // exact-fit sleep is doomed too — never sleep into a wall). dispatchError already holds the
        // ACTUAL last error (e.g. a 429 with retry_after in its details); the post-loop wrap gate
        // below decides whether/how to wrap it — this site only decides whether to sleep at all.
        // issue #573 §C: the same monotonic elapsed-budget read as everywhere else in this cap's
        // machinery — one clock for durations.
        if (capMs !== undefined && sleepWouldExceedCap(elapsedCapMs(), waitMs, capMs)) {
          capExhausted = true;
          break;
        }
        await delayMs(waitMs);
      } else {
        break;
      }
    }
  } // end issue #220 `if (!bypassDispatch)` — the dispatch loop

  if (exhaustionDefault) {
    // issue #220 PR-2 (D4): declared fail-open. The step opted into `validation_exhaustion.mode:
    // 'default'` and its schema-rejection budget is exhausted — SETTLE the step SUCCESSFULLY with
    // the declared `default_output` instead of terminalizing. `dispatchError` stays `null` here
    // (deliberately NOT set) so every existing downstream success path runs UNMODIFIED: Step 5
    // (dispatch-failure handling) is skipped, Step 5b's gate fires for `human_confirmed` steps on
    // the default_output preview (pin z falls out of this structurally — D7), and Step 6's
    // complete-settle records the step in `completed_steps`. Step 6 does NOT read the `output`
    // local at all — the step's durable output travels via the EVIDENCE SNAPSHOT's
    // `output_summary` (what `buildEvidenceByStep`/eligibility read for downstream steps) — so
    // this branch does exactly two things and no more: (1) set `output` for the envelope/gate
    // preview; (2) push ONE synthesized SUCCESS evidence snapshot mirroring the dispatch-loop's
    // own success `captureEvidence` call (the same one PR-1's FAILURE snapshot above was modeled
    // on, for the success shape instead).
    const defaultOutput = stepDef!.validation_exhaustion!.default_output as Record<string, unknown>;
    output = defaultOutput;
    // #715 (b) (A.9): an EVENT instant on the store's clock.
    const settledAt = store.clock.now();
    const defaultProfile = stepDef?.agent_profile;
    const defaultProfileData =
      defaultProfile !== undefined ? definition.resolved_profiles?.[defaultProfile] : undefined;
    const defaultSnap: EvidenceSnapshot = captureEvidence({
      definition,
      stepId: options.command,
      ...(options.driver !== undefined ? { drivenBy: options.driver } : {}),
      startedAt: settledAt,
      completedAt: settledAt,
      input: effectiveInput,
      output: defaultOutput,
      diagnostics: buildStepDiagnostics(
        { kind: 'default_settle', rejections: exhaustion!.details['rejections'] as number },
        {
          inputTokenEstimate,
          preconditionTrace,
          stepDef,
          structuredOutputMeta: options.stepMeta?.structuredOutput,
          usage: options.stepMeta?.usage,
        },
      ),
      ...(defaultProfileData !== undefined
        ? { agentProfile: defaultProfile!, agentProfileHash: defaultProfileData.content_hash }
        : {}),
      ...(options.stepMeta?.toolCalls !== undefined
        ? { toolCalls: options.stepMeta.toolCalls }
        : {}),
      ...(options.stepMeta?.modelText !== undefined
        ? { modelText: options.stepMeta.modelText }
        : {}),
      ...(options.stepMeta?.modelAttempts !== undefined
        ? { modelAttempts: options.stepMeta.modelAttempts }
        : {}),
      modelChoice: options.stepMeta?.modelChoice,
      ...(debugOutput !== undefined ? { debugOutput } : {}),
      // Gate trace to agent steps only — drop silently for auto/adapter/handler steps. Mirrors
      // the real dispatch-loop capture's own trace-spread conjunct exactly.
      ...(stepDef?.execution === 'agent' && (options.trace !== undefined || walEntries.length > 0)
        ? preNormalizedTrace !== undefined
          ? { normalizedTrace: preNormalizedTrace }
          : { trace: options.trace ?? [] }
        : {}),
    });
    allEvidence.push(defaultSnap);
    // Human-readable disclosure (record §4 — the fourth default-settle disclosure element the
    // record enumerates) + the store-honesty advisory (§5c nuance 1: `countWarnings` are normally
    // delivered ONLY on counted-rejection RETURN envelopes and DROPPED on the fall-through
    // terminalization path — deliberately re-threaded here, for the default-settle success
    // envelope only, so an undeclared-but-persisting store's advisory is not silently lost).
    traceWarnings.push(
      `Step '${options.command}' settled with its declared default_output after ` +
        `${exhaustion!.details['rejections'] as number} schema rejection(s) ` +
        `(validation_exhaustion.mode: 'default')`,
    );
    traceWarnings.push(...countWarnings);
  } else if (modelFailureError !== null) {
    // gap 2, unit (ii-a): the step's model request failed, and it takes its failure path.
    // `dispatchError` is set here, before the stop-reason block and the retry wrap below, whose
    // `!bypassDispatch` guards keep the caller's stop reason and core's code. ONE error entry, built
    // as #220's below is: every `stepMeta` member and the trace spread, so Step 5's buffer delete
    // never destroys adopted lines unrecorded. `input` is `{}` (admission), so no `_debug` rides it.
    // Gap 2, unit (iii): with `on_model_failure: default` the same entry, then the default answer;
    // `dispatchError` stays null, so the step settles complete through #220's Step 6.
    if (!modelFailureDefault) dispatchError = modelFailureError;
    const failure = modelFailure!;
    // #715 (b) (A.9): an EVENT instant on the store's clock.
    const failedAt = store.clock.now();
    const failedProfile = stepDef?.agent_profile;
    const failedProfileData =
      failedProfile !== undefined ? definition.resolved_profiles?.[failedProfile] : undefined;
    const failedSnap: EvidenceSnapshot = captureEvidence({
      definition,
      stepId: options.command,
      ...(options.driver !== undefined ? { drivenBy: options.driver } : {}),
      startedAt: failedAt,
      completedAt: failedAt,
      input: effectiveInput,
      output: {},
      error: modelFailureError.message,
      diagnostics: buildStepDiagnostics(
        { kind: 'model_failure', failureKind: failure.kind },
        {
          inputTokenEstimate,
          preconditionTrace,
          stepDef,
          structuredOutputMeta: options.stepMeta?.structuredOutput,
          usage: options.stepMeta?.usage,
        },
      ),
      ...(failedProfileData !== undefined
        ? { agentProfile: failedProfile!, agentProfileHash: failedProfileData.content_hash }
        : {}),
      ...(options.stepMeta?.toolCalls !== undefined
        ? { toolCalls: options.stepMeta.toolCalls }
        : {}),
      ...(options.stepMeta?.modelText !== undefined
        ? { modelText: options.stepMeta.modelText }
        : {}),
      ...(options.stepMeta?.modelAttempts !== undefined
        ? { modelAttempts: options.stepMeta.modelAttempts }
        : {}),
      modelChoice: options.stepMeta?.modelChoice,
      ...(options.trace !== undefined || walEntries.length > 0
        ? preNormalizedTrace !== undefined
          ? { normalizedTrace: preNormalizedTrace }
          : { trace: options.trace ?? [] }
        : {}),
    });
    // The failure words the member states: the caller's attempt and stop reason, core's code.
    allEvidence.push({
      ...failedSnap,
      attempt: failure.attempt,
      ...failureWordsOf(modelFailureError),
      stop_reason: failure.stop_reason,
      ...(failure.stop_reason === 'attempts' || failure.stop_reason === 'total_timeout'
        ? { exhausted_by: failure.stop_reason }
        : {}),
    });
    if (modelFailureDefault) {
      // The answer, not a second model call: the profile, input `{}` and the default; the failed
      // request's usage, texts, tries, tool calls and trace stay once, on the entry above.
      const defaultOutput = stepDef!.validation_exhaustion!.default_output as Record<
        string,
        unknown
      >;
      output = defaultOutput;
      allEvidence.push(
        captureEvidence({
          definition,
          stepId: options.command,
          ...(options.driver !== undefined ? { drivenBy: options.driver } : {}),
          startedAt: failedAt,
          completedAt: failedAt,
          input: effectiveInput,
          output: defaultOutput,
          diagnostics: buildStepDiagnostics(
            {
              kind: 'model_failure_default',
              failureKind: failure.kind,
              rejections: run.validation_rejections?.[options.command] ?? 0,
            },
            {
              inputTokenEstimate,
              preconditionTrace,
              stepDef,
              structuredOutputMeta: undefined,
              usage: undefined,
            },
          ),
          ...(failedProfileData !== undefined
            ? { agentProfile: failedProfile!, agentProfileHash: failedProfileData.content_hash }
            : {}),
        }),
      );
      traceWarnings.push(
        `Step '${options.command}' settled with its declared default_output after its model ` +
          `request failed (${modelFailureError.code}; on_model_failure: 'default')`,
      );
    }
  } else if (bypassDispatch) {
    // issue #220: terminalize. `dispatchError` is PRE-SET to the minted VALIDATION_EXHAUSTED error
    // HERE, BEFORE the retry-wrap block below — that block's own `!bypassDispatch` guard is what
    // then keeps it from being wrapped: without dispatchError being non-null at this exact point,
    // a hand-built `max_attempts: 0` definition's retry-wrap condition
    // (`attemptsUsed(0) === maxAttempts(0)`) would trivially hold and wrap the terminal code into
    // STEP_RETRY_EXHAUSTED, robbing Step 5 of the discriminator it needs. ONE synthesized evidence
    // snapshot mirrors the real dispatch-loop capture at its own `captureEvidence` call site
    // VERBATIM — including the normalizedTrace/trace spread — so the WAL delete at Step 5 never
    // destroys adopted post-claim lines unrecorded (issue #185 Finding 2 would otherwise be
    // reintroduced inside this feature).
    dispatchError = exhaustion;
    // #715 (b) (A.9): an EVENT instant on the store's clock.
    const exhaustedAt = store.clock.now();
    // issue #220 correction (deliverable 1 — snapshot completeness): these two derivation lines
    // replicate the dispatch-loop's own `profile`/`profileData` consts VERBATIM (that block's
    // own locals are out of scope here, but `stepDef`/`definition` — the two inputs they're
    // derived from — are both still in scope at this bypass block).
    const exhaustedProfile = stepDef?.agent_profile;
    const exhaustedProfileData =
      exhaustedProfile !== undefined ? definition.resolved_profiles?.[exhaustedProfile] : undefined;
    const exhaustedSnap: EvidenceSnapshot = captureEvidence({
      definition,
      stepId: options.command,
      ...(options.driver !== undefined ? { drivenBy: options.driver } : {}),
      startedAt: exhaustedAt,
      completedAt: exhaustedAt,
      input: effectiveInput,
      output: {},
      error: exhaustion!.message,
      diagnostics: buildStepDiagnostics(
        { kind: 'exhausted', rejections: exhaustion!.details['rejections'] as number },
        {
          inputTokenEstimate,
          preconditionTrace,
          stepDef,
          structuredOutputMeta: options.stepMeta?.structuredOutput,
          usage: options.stepMeta?.usage,
        },
      ),
      ...(exhaustedProfileData !== undefined
        ? { agentProfile: exhaustedProfile!, agentProfileHash: exhaustedProfileData.content_hash }
        : {}),
      ...(options.stepMeta?.toolCalls !== undefined
        ? { toolCalls: options.stepMeta.toolCalls }
        : {}),
      ...(options.stepMeta?.modelText !== undefined
        ? { modelText: options.stepMeta.modelText }
        : {}),
      ...(options.stepMeta?.modelAttempts !== undefined
        ? { modelAttempts: options.stepMeta.modelAttempts }
        : {}),
      modelChoice: options.stepMeta?.modelChoice,
      ...(debugOutput !== undefined ? { debugOutput } : {}),
      // Gate trace to agent steps only — drop silently for auto/adapter/handler steps. Mirrors
      // the real dispatch-loop capture's own trace-spread conjunct exactly (execution-loop.ts's
      // per-attempt captureEvidence call, further above).
      ...(stepDef?.execution === 'agent' && (options.trace !== undefined || walEntries.length > 0)
        ? preNormalizedTrace !== undefined
          ? { normalizedTrace: preNormalizedTrace }
          : { trace: options.trace ?? [] }
        : {}),
    });
    // Q1 (#592) unit a: the exhaustion's own words, written at this site only — the budget's
    // rejections were its attempts, the number its diagnostics record.
    allEvidence.push({
      ...exhaustedSnap,
      attempt: exhaustion!.details['rejections'] as number,
      ...failureWordsOf(exhaustion!),
      stop_reason: 'attempts',
    });
  }

  // Q1 (#592) unit a: why Realm stopped retrying, on the last entry of a step whose dispatch failed,
  // under its own gate, before the settle delta. It reads the facts the retry decision above read and
  // decides nothing: the decision is not repeated, and the wrap below keeps its own gate.
  if (!bypassDispatch && dispatchError !== null) {
    const lastEntry = allEvidence[allEvidence.length - 1];
    if (lastEntry !== undefined) {
      lastEntry.stop_reason = stopReasonOf({
        hasRetryBlock: retryConfig !== undefined,
        capExhausted,
        retryable: dispatchError.retryable,
        optedInTimeout:
          dispatchError.code === 'STEP_TIMEOUT' &&
          capMs !== undefined &&
          retryConfig?.on_timeout === true &&
          stepDef?.idempotent === true,
      });
    }
  }

  if (
    !bypassDispatch &&
    dispatchError !== null &&
    retryConfig !== undefined &&
    (attemptsUsed === maxAttempts || capExhausted)
  ) {
    const lastError = dispatchError;
    // issue #140: stamp the discriminator on the LAST evidence snapshot regardless of whether the
    // #134 carve-out below actually wraps dispatchError — the carve-out's recoverable settle path
    // (Step 5) never wraps, so this evidence stamp is the ONLY durable record of *why* the step
    // stopped retrying in that case. `exhausted_by: 'total_timeout'` wins the both-true tie (a
    // step whose LAST attempt both used its final slot and drained the cap is reported as
    // cap-caused — the more actionable of the two labels for an operator).
    const lastSnap = allEvidence[allEvidence.length - 1];
    if (lastSnap !== undefined) {
      lastSnap.exhausted_by = capExhausted ? 'total_timeout' : 'attempts';
    }
    // #134: do NOT wrap a recoverable-incapability error (a max_attempts:1 not-registered failure
    // hits attemptsUsed === maxAttempts). The STEP_RETRY_EXHAUSTED wrap discards the inner code, which
    // would rob Step 5 of the discriminator it needs to settle recoverably. Leave dispatchError as the
    // original not-registered error; all other codes wrap unchanged. This carve-out guards BOTH
    // disjuncts above (attempts-exhaustion and cap-exhaustion alike) — a capped-but-not-registered
    // step never wraps into STEP_RETRY_EXHAUSTED either.
    const isRecoverableIncapability =
      lastError instanceof WorkflowError &&
      (lastError.code === 'ENGINE_HANDLER_NOT_REGISTERED' ||
        lastError.code === 'ENGINE_ADAPTER_NOT_REGISTERED');
    if (!isRecoverableIncapability) {
      dispatchError = new WorkflowError(
        `Step '${options.command}' failed after ${attemptsUsed} attempts`,
        {
          code: 'STEP_RETRY_EXHAUSTED',
          category: 'ENGINE',
          agentAction: 'report_to_user',
          retryable: false,
          details: {
            stepName: options.command,
            attempts: attemptsUsed,
            lastError: lastError.message,
            exhausted_by: capExhausted ? 'total_timeout' : 'attempts',
            ...(lastError.retry_after !== undefined ? { retry_after: lastError.retry_after } : {}),
          },
        },
      );
      retryWrapError = dispatchError;
      if (lastSnap !== undefined) lastSnap.agent_action = dispatchError.agentAction;
    }
  }

  // Step 5: Handle dispatch failure — move step to failed_steps.
  if (dispatchError !== null) {
    // #134 recoverable-incapability settle: a NOT-REGISTERED handler/adapter means THIS runner cannot
    // execute the step, but a correctly-provisioned runner can. Terminal-burning it into failed_steps
    // would make it permanently un-reclaimable. Instead settle RECOVERABLY: drop it from in_progress and
    // omit its claim (same mutation), do NOT add it to failed_steps, do NOT seal the run, record a
    // capability_blocks marker for diagnostics, and let it fall back to eligible so a capable runner
    // reclaims it. Genuine ran-and-threw / service-not-found / adapter-runtime failures keep their
    // ENGINE_*_FAILED codes and fall through to the terminal path below unchanged.
    const recoverableCode =
      dispatchError instanceof WorkflowError &&
      (dispatchError.code === 'ENGINE_HANDLER_NOT_REGISTERED' ||
        dispatchError.code === 'ENGINE_ADAPTER_NOT_REGISTERED')
        ? dispatchError.code
        : undefined;
    if (recoverableCode !== undefined) {
      const requirement = requirementForStep(options.command, stepDef!, definition);
      const blockedDraft: RunRecord = {
        ...pendingRun,
        in_progress_steps: pendingRun.in_progress_steps.filter((s) => s !== options.command),
        // Delete the claim clock in the SAME mutation that removes the step (issue #101).
        claims: omitClaim(pendingRun.claims, options.command),
        evidence: [...pendingRun.evidence, ...allEvidence],
        capability_blocks: {
          ...pendingRun.capability_blocks,
          [options.command]: {
            requirement:
              requirement !== undefined
                ? { kind: requirement.kind, name: requirement.name }
                : {
                    kind:
                      recoverableCode === 'ENGINE_HANDLER_NOT_REGISTERED' ? 'handler' : 'adapter',
                    name: 'unknown',
                  },
            code: recoverableCode,
            // #715 (b): the reading this call judged the run at — no new clock read; this draft is
            // shown only when the release's write fails (the write mints its own `at`).
            at: gateExpiryCheckNow.toISOString(),
          },
        },
      };
      // Non-terminal: recompute the phase so the store-fail fallback below is correct too.
      const blockedRun: RunRecord = { ...blockedDraft, run_phase: deriveRunPhase(blockedDraft) };

      // issue #279 (increment 2, PR-D, Deliverable 1d): the migrated path — settles this release
      // atomically against FRESH state via the store's own settleStep. This site NEVER calls the
      // shared buildSettlementRefusalEnvelope: regardless of write outcome (applied / NOOP
      // already_released / any OTHER refusal / a thrown infra error), the RETURNED envelope is
      // ALWAYS this SAME capability-block report — only whether the internal capability_blocks
      // marker got durably persisted varies, disclosed via blockStoreWarning. #715 (b): the one path.
      // #715 (b) (D6-17): the release write's snapshot (#729 CW-1b part 2: its lease facts included).
      let persistedBlocked: Snapshot | undefined;
      let blockStoreWarning: string | undefined;
      const releaseClaimToken = pendingRun.claims?.[options.command]?.token;
      const delta: ReleaseStepDelta = {
        kind: 'release_step',
        step: options.command,
        ...(releaseClaimToken !== undefined ? { claimToken: releaseClaimToken } : {}),
        capabilityBlock: {
          requirement:
            requirement !== undefined
              ? { kind: requirement.kind, name: requirement.name }
              : {
                  kind: recoverableCode === 'ENGINE_HANDLER_NOT_REGISTERED' ? 'handler' : 'adapter',
                  name: 'unknown',
                },
          code: recoverableCode,
        },
        // The current :2490 append — legacy parity; the compensating un-claim's own :679
        // audit-line channel belongs to Deliverable 1e ONLY.
        evidence: allEvidence,
      };
      try {
        const releaseResult = await store.settleStep(options.runId, delta, definition);
        persistedBlocked = settledSnapshot(releaseResult);
        // applied / NOOP already_released ⇒ the block envelope exactly as today (NOOP merges
        // silently — no extra warning). ANY OTHER refusal ⇒ the same block envelope + a typed
        // warning (never STATE_CLAIM_LOST framing) — the claim survives for reclaim either way.
        if (!releaseResult.applied && releaseResult.reason !== 'already_released') {
          blockStoreWarning = `capability block not persisted: ${releaseResult.reason}`;
        }
      } catch (storeErr) {
        blockStoreWarning = `Failed to persist capability block: ${storeErr instanceof Error ? storeErr.message : String(storeErr)}`;
      }
      // issue #207 PR-2 (D3 §5): NO WAL delete belongs on this capability-block settle path — the
      // prior try/catch here was removed, not just gated. Contract-consistency hygiene, not a
      // functional fix: capability-block is reachable ONLY for `execution: 'auto'` steps
      // (ENGINE_HANDLER_NOT_REGISTERED/ENGINE_ADAPTER_NOT_REGISTERED mint only in the
      // auto-dispatch branches), and a WAL only ever exists for `execution: 'agent'` steps
      // (`append_trace` refuses non-agent steps) — DISJOINT populations; there is no in-repo
      // blocked-path WAL to clean up. A custom embedder whose dispatcher throws NOT_REGISTERED
      // for an agent step would leave WAL residue reaped at purge (an enumerated, accepted
      // residue class — D3 §8 residual 6), never silently destroyed here.

      // Non-terminal 'stop' → 'report_to_user' via the existing mapping: a human must provision the
      // runner (or re-run on a capable one); no further progress is possible on THIS runner.
      const blockedAction = resolvePostDispatchAgentAction(dispatchError, false);
      let blockedWays: Pick<EngineReply, 'ways' | 'unavailable' | 'basis'> = noWays();
      if (blockedAction !== 'stop' && blockStoreWarning === undefined) {
        try {
          blockedWays = ways(
            // the release write's snapshot; the unwritten draft at the reading it was built at, with
            // the facts of the claim's snapshot it was built from.
            persistedBlocked ??
              writtenSnapshot(blockedRun, gateExpiryCheckNow, pendingSnap.lease_facts),
          );
        } catch {
          // a step's prompt can throw for an unresolvable template reference; fall back to none.
        }
      }
      const reqLabel =
        requirement !== undefined
          ? `${requirement.kind} '${requirement.name}'`
          : recoverableCode === 'ENGINE_HANDLER_NOT_REGISTERED'
            ? 'handler'
            : 'adapter';
      return judgedOn(
        {
          command: options.command,
          run_id: options.runId,
          run_version: (persistedBlocked?.record ?? blockedRun).version,
          status: 'error',
          data: {},
          evidence: allEvidence,
          warnings: mergeWarnings(traceWarnings, blockStoreWarning),
          errors: [dispatchError.message],
          error: replyErrorOf(dispatchError),
          intrinsic_action: blockedAction,
          reply_kind: 'error',
          error_code: recoverableCode,
          context_hint: `Step '${options.command}' is blocked: its ${reqLabel} is not registered in this runner. The run is NOT terminated — the step remains eligible${keepsItsCode(blockedRun) ? '' : `, so a runner that provides this ${requirement?.kind ?? 'capability'} can execute it`}.`,
          run_phase: (persistedBlocked?.record ?? blockedRun).run_phase,
          ...blockedWays,
        },
        // the release write's record; its write failed ⇒ the record this call read.
        persistedBlocked ?? pendingSnap,
      );
    }

    // issue #279 (increment 1, PR-B): settles this failure atomically against FRESH state via the
    // store's own settleStep (#715 (b): the only path — the legacy fallback is deleted).
    const failClaimToken = pendingRun.claims?.[options.command]?.token;
    const delta: SettleStepDelta = {
      kind: 'settle_step',
      step: options.command,
      outcome: 'fail',
      ...(failClaimToken !== undefined ? { claimToken: failClaimToken } : {}),
      evidence: allEvidence,
      failureMessage: dispatchError.message,
    };
    let result: StoreSettlement;
    try {
      result = await store.settleStep(options.runId, delta, definition);
    } catch (err) {
      // THROWN infra errors — the same catch shape replicated at all three migrated sites.
      if (err instanceof WorkflowError) {
        return makeErrorEnvelope(
          store,
          options,
          pendingSnap,
          err,
          definition,
          traceWarnings.length > 0 ? traceWarnings : undefined,
          ways,
        );
      }
      const internal = new WorkflowError('Failed to persist run update', {
        code: 'ENGINE_STORE_FAILED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
      });
      return makeErrorEnvelope(
        store,
        options,
        pendingSnap,
        internal,
        definition,
        traceWarnings.length > 0 ? traceWarnings : undefined,
        ways,
      );
    }
    if (!result.applied) {
      if (result.reason === 'already_settled') {
        return buildAlreadySettledEnvelope(
          store,
          definition,
          options,
          { ...result, reason: 'already_settled' },
          traceWarnings,
          ways,
        );
      }
      // WAL/sealFenced gates become result.applied (BU-12): claim_lost ⇒ the WAL SURVIVES
      // (reclaim's drain owns it) — no WAL cleanup attempted on ANY refusal.
      return buildSettlementRefusalEnvelope(
        store,
        options,
        definition,
        result,
        allEvidence,
        traceWarnings,
        'settle_step',
        ways,
      );
    }

    // #715 (b) (D6-17): the snapshot of the write `finalRun` comes from — its own, or the drain's
    // (#729 CW-1b part 2: its lease facts included); `finalRun` is set only through `holdFinal`.
    let finalSnap = settledSnapshot(result);
    let finalRun = finalSnap.record;
    const holdFinal = (next: Snapshot): void => {
      finalSnap = next;
      finalRun = next.record;
    };
    let drainWarnings: string[] = [];
    const reArmWarnings = result.transitioned
      ? computeReArmWarnings(pendingRun.finalizer_ledger, result.run.finalizer_ledger)
      : [];
    if (result.transitioned) {
      try {
        const drainOutcome = await drainFinalizers(
          store,
          definition,
          options.registry,
          options.runId,
          options.driver,
        );
        holdFinal(drainOutcome.snapshot);
        drainWarnings = drainOutcome.warnings;
      } catch (err) {
        drainWarnings = [
          `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
        ];
      }
    }

    // WAL cleanup — placement stays post-commit (unchanged), now gated on result.applied
    // (BU-12) rather than a separate persistedRun-defined check (the settle already committed
    // by the time we reach here, so there is no "did the persist succeed" ambiguity to gate on).
    let migratedWalCleanupWarning: string | undefined;
    {
      let performPlainDelete = true;
      if (
        adoptionPartition !== undefined &&
        adoptionPartition.preserved_foreign > 0 &&
        options.traceBufferStore !== undefined &&
        storeDeclaresSeal(options.traceBufferStore)
      ) {
        try {
          const sealResult = await options.traceBufferStore.sealFenced!(
            options.runId,
            options.command,
            { kind: 'step_not_in_progress' },
          );
          if (sealResult.sealed) {
            performPlainDelete = false;
            migratedWalCleanupWarning =
              `${adoptionPartition.preserved_foreign} foreign line(s) preserved (sealed) — ` +
              'retrieve via `realm run export`';
          } else if (sealResult.reason === 'capped') {
            migratedWalCleanupWarning =
              'preservation cap reached — foreign lines destroyed, not preserved';
          } else {
            performPlainDelete = false;
          }
        } catch (err) {
          performPlainDelete = false;
          migratedWalCleanupWarning = `Failed to seal trace buffer after step failure: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      if (performPlainDelete) {
        try {
          await options.traceBufferStore?.delete(options.runId, options.command);
        } catch (walErr) {
          migratedWalCleanupWarning = `Failed to clean up trace buffer after step failure: ${walErr instanceof Error ? walErr.message : String(walErr)}`;
        }
      }
    }

    const migratedEffectiveAction = resolvePostDispatchAgentAction(
      dispatchError,
      finalRun.terminal_state,
    );
    let migratedWays: Pick<EngineReply, 'ways' | 'unavailable' | 'basis'> = noWays();
    if (migratedEffectiveAction !== 'stop') {
      try {
        migratedWays = ways(finalSnap);
      } catch {
        // a step's prompt can throw for an unresolvable template reference; fall back to none.
      }
    }
    const migratedContextHint =
      migratedEffectiveAction === 'stop'
        ? `Step '${options.command}' failed. Run is terminated.`
        : migratedEffectiveAction === 'wait_and_proceed'
          ? `Step '${options.command}' was rate-limited. Wait ${dispatchError.retry_after !== undefined ? `${dispatchError.retry_after} second(s)` : 'a moment'} then follow next_actions — no human intervention required.`
          : migratedEffectiveAction === 'wait_for_service'
            ? `Step '${options.command}' failed due to external service unavailability. Wait for service recovery, then proceed with the steps in next_actions.`
            : `Step '${options.command}' failed. ${result.transitioned ? 'Run is terminated.' : 'Recovery steps are available in next_actions.'}`;

    // issue #625: a failed step's own write settles the guards it leaves eligible. This reply is
    // not `ok`, so the rule adds `guards` / `ended_by` only — the step's failure stays the
    // reply's own status, errors, evidence and sentence.
    const failedReply = withCascadedGuards(
      {
        command: options.command,
        run_id: options.runId,
        run_version: finalRun.version,
        status: 'error',
        data: {},
        evidence: allEvidence,
        warnings: mergeWarnings(
          traceWarnings,
          migratedWalCleanupWarning,
          ...reArmWarnings,
          ...drainWarnings,
        ),
        errors: [dispatchError.message],
        error: replyErrorOf(dispatchError),
        intrinsic_action: migratedEffectiveAction,
        reply_kind: 'error',
        error_code: dispatchError.code,
        ...(Object.keys(dispatchError.details).length > 0
          ? { error_details: dispatchError.details }
          : {}),
        ...(dispatchError.retry_after !== undefined
          ? { retry_after: dispatchError.retry_after }
          : {}),
        context_hint: migratedContextHint,
        run_phase: finalRun.run_phase,
        ...migratedWays,
      },
      result,
    );
    // Gap 2, unit (iv-b2a): which of this reply's text is a failure's words, for the door. The
    // dispatch arm (the retry wrap included) and the model-failure arm are; #220's armed exhaustion
    // (VALIDATION_EXHAUSTED) is a refusal of the assistant's answer and is never marked.
    if (exhaustion === null && failedReply.error !== undefined) {
      noteFailureText(failedReply.error, {
        message: dispatchError.message,
        ...(failedReply.error_details !== undefined
          ? {
              details: {
                object: failedReply.error_details,
                words:
                  dispatchError === retryWrapError || dispatchError === modelFailureError
                    ? 'last_error'
                    : 'failing_code',
              },
            }
          : {}),
      });
    }
    judgedOn(failedReply, finalSnap);
    return failedReply;
  }

  // Step 5b: Gate check — if trust requires human confirmation, open a gate and halt.
  // issue #508: single-source membership via isGateTrust — was two hand-copied literals here,
  // which is exactly the drift the #508 vocabulary (TRUST_LEVELS/GATE_TRUST_LEVELS) closes.
  if (isGateTrust(stepDef!.trust)) {
    const gate_id = crypto.randomUUID();
    // #729 PR-0 (T-10): the engine's one default, read where every reader of a gate's choices reads it.
    const choices = gateChoicesOf(stepDef!);
    const step_name = options.command;

    // Resolve gate.message if configured — fail-fast on unresolvable references.
    const gateEvidenceCtxEarly = { ...evidenceByStep, [options.command]: output };
    const wfCtxSpreadEarly = templateTextsOf(pendingRun, definition);
    let resolvedGateMessage: string | undefined;
    // The filter-mask fix (B2): a question masks each value before its filters, at the declared tier
    // whatever door opened the gate — one question text per gate (the sink passes stay). Gap 2, unit
    // (iv-a1): a step's failure message in it at `all`, with the set the host passed, before filters.
    const questionDisclosure =
      options.disclosure !== undefined
        ? {
            disclosure: {
              set: options.disclosure,
              tier: 'declared' as const,
              failureMessagesAt: 'all' as const,
            },
          }
        : {};
    // #729 PR-4 (01 (b)): the message's first render strips and masks each resolved value with the
    // host's set and records its length (never cuts); an unresolved placeholder never passes the hook.
    const messageSubstitutions =
      stepDef!.gate?.message !== undefined
        ? mintSubstitutions(stepDef!.gate.message, options.disclosure)
        : undefined;
    if (stepDef!.gate?.message !== undefined) {
      let raw: string;
      const notFound: string[] = [];
      try {
        raw = renderTemplate(
          stepDef!.gate.message,
          {
            evidenceByStep: gateEvidenceCtxEarly,
            runParams: run.params,
            ...wfCtxSpreadEarly,
          },
          {
            strict: true,
            everyLoop: true,
            onUnresolved: (reference) => notFound.push(reference),
            // #715 (b) (02 §D.4): the message is stored on the record — time in it is absolute.
            time: 'stored',
            ...(messageSubstitutions?.onSubstitution !== undefined
              ? { onSubstitution: messageSubstitutions.onSubstitution }
              : {}),
            ...questionDisclosure,
          },
        );
      } catch (err) {
        if (err instanceof UnknownFilterError) {
          return makeErrorEnvelope(
            store,
            options,
            pendingSnap,
            new WorkflowError(`gate.message uses unknown filter '${err.filterName}'`, {
              code: 'FILTER_UNKNOWN',
              category: 'ENGINE',
              agentAction: 'stop',
              retryable: false,
            }),
            definition,
            traceWarnings.length > 0 ? traceWarnings : undefined,
            ways,
          );
        }
        throw err;
      }
      // issue #220 §4c (PR-3, D4): widened to admit a `$`-leading reference (e.g.
      // `{{ $settlement.step.field }}`) so a typo'd $settlement path in a gate message is
      // DETECTED as an unresolved placeholder here, not silently left unmatched by this regex
      // (renderTemplate itself already leaves an unresolved ref's placeholder text verbatim in
      // `raw` — this is purely a detection-side widening, no change to render behavior).
      // A question with a block: the renderer says what it did not find, filtered loops included, and a
      // finding's own `{{ … }}` is not searched.
      const unresolved =
        realmBlocks(stepDef!.gate.message, true).length > 0
          ? notFound
          : [...raw.matchAll(/\{\{\s*([\w.$-]+)\s*\}\}/g)].map((m) => m[1]);
      if (unresolved.length > 0) {
        return makeErrorEnvelope(
          store,
          options,
          pendingSnap,
          new WorkflowError(`gate.message has unresolvable references: ${unresolved.join(', ')}`, {
            code: 'GATE_MESSAGE_UNRESOLVABLE',
            category: 'ENGINE',
            agentAction: 'stop',
            retryable: false,
          }),
          definition,
          traceWarnings.length > 0 ? traceWarnings : undefined,
          ways,
        );
      }
      resolvedGateMessage = raw;
    }

    // #729 PR-4 (01): the question minted once — the masked message cut to the view budget when the
    // host's set is complete — and the frozen view beside it (V-1 stores it; PR-4 stores the text).
    const gateMessage = stepDef!.gate?.message;
    const minted = mintQuestionView({
      message: resolvedGateMessage,
      ...(messageSubstitutions !== undefined ? { substitutions: messageSubstitutions } : {}),
      // The second render, cutting each value to its cap (01 (b)) — the same template and context.
      ...(gateMessage !== undefined
        ? {
            rerender: (onSubstitution: (rendered: string, path: string) => string) =>
              renderTemplate(
                gateMessage,
                {
                  evidenceByStep: gateEvidenceCtxEarly,
                  runParams: run.params,
                  ...wfCtxSpreadEarly,
                },
                {
                  strict: true,
                  everyLoop: true,
                  onSubstitution,
                  time: 'stored',
                  ...questionDisclosure,
                },
              ),
          }
        : {}),
      preview: output,
      choices,
      ...(stepDef!.display !== undefined ? { display: stepDef!.display } : {}),
      set: options.disclosure,
      ids: { run_id: options.runId, gate_id, step: step_name },
    });
    // Gap 2, unit (iv-a2-ii): the question's twin, the same mint run again with every input the same
    // and each failure message the question read as its shape before any filter (unit (iv-a2-i)'s
    // render mode), whatever door opened the gate. It is stored only when a message was shaped, and a
    // question whose template reads no failure-message path is never rendered again. With no set it is
    // rendered with the set that holds nothing and, as the question then is, stored uncut.
    let twinShaped = false;
    const twinRender = (onSubstitution?: (rendered: string, path: string) => string): string =>
      renderTemplate(
        gateMessage!,
        { evidenceByStep: gateEvidenceCtxEarly, runParams: run.params, ...wfCtxSpreadEarly },
        {
          strict: true,
          everyLoop: true,
          time: 'stored',
          ...(onSubstitution !== undefined ? { onSubstitution } : {}),
          disclosure: {
            set: questionViewSet(options.disclosure),
            tier: 'declared',
            failureMessagesShaped: {
              onShaped: () => {
                twinShaped = true;
              },
            },
          },
        },
      );
    const twinSubstitutions =
      gateMessage !== undefined && templateReadsFailureMessages(gateMessage)
        ? mintSubstitutions(gateMessage, options.disclosure)
        : undefined;
    const twinMessage =
      twinSubstitutions !== undefined ? twinRender(twinSubstitutions.onSubstitution) : undefined;
    const twin =
      twinSubstitutions !== undefined && twinShaped
        ? mintQuestionView({
            message: twinMessage,
            substitutions: twinSubstitutions,
            rerender: twinRender,
            preview: output,
            choices,
            ...(stepDef!.display !== undefined ? { display: stepDef!.display } : {}),
            set: options.disclosure,
            ids: { run_id: options.runId, gate_id, step: step_name },
          })
        : undefined;
    // The question the opening reply shows: the minted text (under a door's `hidden`, its twin when
    // it has one); none for a gate with no message ((f)).
    const questionShaped = twin !== undefined && hidesFailureWords(options.disclosure);
    const shownView = questionShaped ? twin.view : minted.view;
    const gateDisplay = shownView.question_text !== '' ? shownView.question_text : undefined;

    const gateConfig = stepDef!.gate;

    // issue #291 (mint-time freeze, [F2]): the gate's OWN enforce/notify clock fields, frozen
    // into the record HERE — never re-read from the definition by any later enactment/
    // notification/read-side surface (the definition-drift-livelock cure). `reminder_max` defaults
    // to 3 at mint when `reminder_seconds` is declared and the author gave no explicit value — so
    // every later reader can treat the frozen field as authoritative without re-applying a
    // default itself. #715 (b) (D-20, D6-12): the gate carries no instant — the delta carries the
    // declared `timeout_seconds`, and the write mints `opened_at` and `expires_at` from its own
    // reading, so no gate is born expired.
    const pendingGate: OpeningGate = {
      gate_id,
      step_name,
      preview: output,
      choices,
      ...(gateConfig?.owner !== undefined ? { owner: gateConfig.owner } : {}),
      // #603 A3a: who else may answer in Slack, frozen as `owner` is.
      ...(gateConfig?.answerers !== undefined ? { answerers: gateConfig.answerers } : {}),
      ...(minted.resolved_message !== undefined
        ? { resolved_message: minted.resolved_message }
        : {}),
      ...(twin?.resolved_message !== undefined
        ? { resolved_message_shaped: twin.resolved_message }
        : {}),
      ...(gateConfig?.resolution_messages !== undefined
        ? { resolution_messages: gateConfig.resolution_messages }
        : {}),
      // issue #291: the mint-frozen enforce clock (its deadline is the write's, `timeoutSeconds`).
      ...(gateConfig?.on_expiry !== undefined ? { on_expiry: gateConfig.on_expiry } : {}),
      ...(gateConfig?.default_choice !== undefined
        ? { default_choice: gateConfig.default_choice }
        : {}),
      // issue #291: the mint-frozen notify clock (standalone-legal — independent of expiresAt).
      ...(gateConfig?.reminder_seconds !== undefined
        ? {
            reminder_seconds: gateConfig.reminder_seconds,
            reminder_max: gateConfig.reminder_max ?? 3,
          }
        : {}),
    };

    // #715 (b) (02 §D.4, D6-22): the instructions ride the opening reply (never stored) — rendered at
    // that reply's reading, the opening write's `at`. Gap 2, unit (iv-a2-i): a door's `hidden` set
    // shows each failure message they read as its shape (the question's mint above never does).
    let hintShaped = false;
    const gateInstructionsAt = (at: Date): string | undefined =>
      stepDef!.instructions !== undefined
        ? renderTemplate(
            stepDef!.instructions,
            {
              evidenceByStep: gateEvidenceCtxEarly,
              runParams: run.params,
              ...wfCtxSpreadEarly,
            },
            {
              time: { at },
              // The filter-mask fix (B2): each value masked before its filters, at the set's tier.
              ...(options.disclosure !== undefined
                ? {
                    disclosure: {
                      set: options.disclosure,
                      tier: tierFor(options.disclosure.audience),
                      ...(hidesFailureWords(options.disclosure)
                        ? {
                            failureMessagesShaped: {
                              onShaped: () => {
                                hintShaped = true;
                              },
                            },
                          }
                        : {}),
                    },
                  }
                : {}),
            },
          )
        : undefined;

    // issue #625 (the holder slice): the claim's own token, handed out on the two FRESH gate-opening
    // replies and nowhere else. #729 PR-0 (A-17): its ONE carrier is the opening reply's `respond`
    // way (`proof`) — `gate.claim_token` is gone. It shows that the caller of an answer was handed
    // the reply that opened the question; it never decides whether an answer is recorded. Absent
    // when the store minted none.
    const gateClaimToken = pendingRun.claims?.[options.command]?.token;

    // issue #279 (increment 2, PR-D, Deliverable 1a): opens this gate atomically against FRESH state
    // via the store's own settleStep (#715 (b): the one path).
    const openClaimToken = pendingRun.claims?.[options.command]?.token;
    const delta: OpenGateDelta = {
      kind: 'open_gate',
      step: options.command,
      ...(openClaimToken !== undefined ? { claimToken: openClaimToken } : {}),
      pendingGate,
      ...(gateConfig?.timeout_seconds !== undefined
        ? { timeoutSeconds: gateConfig.timeout_seconds }
        : {}),
      evidence: allEvidence,
    };
    let result: StoreSettlement;
    try {
      result = await store.settleStep(options.runId, delta, definition);
    } catch (err) {
      // THROWN infra errors — the same catch shape replicated at every migrated site.
      if (err instanceof WorkflowError) {
        return makeErrorEnvelope(
          store,
          options,
          pendingSnap,
          err,
          definition,
          traceWarnings.length > 0 ? traceWarnings : undefined,
          ways,
        );
      }
      const internal = new WorkflowError('Failed to open gate', {
        code: 'ENGINE_STORE_FAILED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
      });
      return makeErrorEnvelope(
        store,
        options,
        pendingSnap,
        internal,
        definition,
        traceWarnings.length > 0 ? traceWarnings : undefined,
        ways,
      );
    }

    if (!result.applied) {
      if (result.reason === 'already_settled') {
        // Ok-shaped NOOP — buildAlreadySettledEnvelope's SHAPE but WITHOUT its drain clause:
        // gate-open NEVER drains (design record §6 row 1 — the crashed-drain recovery paths are
        // the resolution site's own NOOP drain and the drain verb).
        const noopRun = result.run;
        return {
          command: options.command,
          run_id: options.runId,
          run_version: noopRun.version,
          status: 'ok',
          reply_kind: 'ok',
          data: {},
          evidence: [],
          warnings: [...traceWarnings],
          errors: [],
          context_hint: `Step '${options.command}' was already settled (a duplicate/retried attempt) — no action was taken.`,
          run_phase: noopRun.run_phase,
          ...ways(settledSnapshot(result)),
        };
      }
      if (result.reason === 'already_open') {
        // D-1: the LIVE gate wins — rendered VERBATIM (this delta's own rebuilt gate is
        // discarded). Calm, confirm_required (the gate genuinely IS still open) — never
        // report_to_user (no `agent_action` set, matching the fresh-open confirm_required shape).
        const liveGate = result.gate!;
        const liveGateDueState = computeGateDueState(liveGate, result.at);
        // Gap 2, unit (iv-a2-ii): under a door's `hidden`, the question its stored twin gives (or its
        // whole shape, when the store may have dropped the twin), core's rule.
        const liveQuestion = hidesFailureWords(options.disclosure)
          ? questionHidingFailureText(liveGate, result.run, store)
          : undefined;
        const liveShown =
          liveQuestion !== undefined ? { ...liveGate, resolved_message: liveQuestion } : liveGate;
        const liveGateInfo = {
          gate_id: liveGate.gate_id,
          step_name: liveGate.step_name,
          preview: liveGate.preview,
          choices: liveGate.choices,
          // #729 PR-4 (03 #2): the question through the ONE composer, on the live gate as the
          // host's set discloses it — the stored question; none for a gate with no message.
          ...((q) => (q !== '' ? { display: q } : {}))(
            composeQuestionView(
              discloseGate(
                stripSpanMarks(liveShown),
                questionViewSet(options.disclosure),
                'private',
              ),
              stepDef!.display,
            ).question_text,
          ),
          response_spec: { choices: liveGate.choices },
          ...(liveGate.expires_at !== undefined ? { expires_at: liveGate.expires_at } : {}),
          ...(liveGateDueState.next_reminder_due_at !== undefined
            ? { first_reminder_due_at: liveGateDueState.next_reminder_due_at }
            : {}),
        };
        return {
          command: options.command,
          run_id: options.runId,
          run_version: result.run.version,
          status: 'confirm_required',
          data: liveGate.preview,
          evidence: [],
          warnings: [...traceWarnings],
          errors: [],
          // #729 PR-0 (Part B): the choices are the respond way's data; no prose repeats them.
          context_hint: `Run is already paused at gate '${liveGate.gate_id}'.`,
          run_phase: result.run.run_phase,
          reply_kind: 'confirm_required',
          ...ways(settledSnapshot(result), {
            presented: 'with_gate',
          }),
          gate: liveQuestion !== undefined ? noteShapedQuestion(liveGateInfo) : liveGateInfo,
        };
      }
      return buildSettlementRefusalEnvelope(
        store,
        options,
        definition,
        result,
        allEvidence,
        traceWarnings,
        'open_gate',
        ways,
      );
    }

    // applied: true — never terminalizes (design record §4.1); build confirm_required off
    // result.run. #715 (b) (D-20): the opening reply is composed AFTER the write, from the written
    // snapshot — the gate's instants are the ones the write minted, judged at its `at`.
    const gateRun = result.run;
    const writtenGate = gateRun.pending_gate!;
    // issue #291 ([F-A2-6]): the absolute first-due notify-clock timestamp, when reminder_seconds
    // was declared.
    const gateOpenDueState = computeGateDueState(writtenGate, result.at);
    const agentHint = gateInstructionsAt(result.at);
    const openingGate = {
      gate_id,
      step_name,
      preview: output,
      choices,
      ...(gateDisplay !== undefined ? { display: gateDisplay } : {}),
      ...(agentHint !== undefined ? { agent_hint: agentHint } : {}),
      response_spec: { choices },
      ...(writtenGate.expires_at !== undefined ? { expires_at: writtenGate.expires_at } : {}),
      ...(gateOpenDueState.next_reminder_due_at !== undefined
        ? { first_reminder_due_at: gateOpenDueState.next_reminder_due_at }
        : {}),
    };
    const markedGate = questionShaped ? noteShapedQuestion(openingGate) : openingGate;
    return {
      command: options.command,
      run_id: options.runId,
      run_version: gateRun.version,
      status: 'confirm_required',
      data: output,
      evidence: allEvidence,
      warnings: [...traceWarnings],
      errors: [],
      context_hint: `Run is paused at gate '${gate_id}'.`,
      run_phase: gateRun.run_phase,
      reply_kind: 'confirm_required',
      ...ways(settledSnapshot(result), {
        presented: 'with_gate',
        ...(gateClaimToken !== undefined ? { opening_token: gateClaimToken } : {}),
      }),
      // Unit (iv-a2-i): marked when its hint holds a shaped failure message, for the receipt.
      gate: hintShaped ? noteShapedFailureMessage(markedGate) : markedGate,
    };
  }

  // Step 6: Move step from in_progress to completed, compute terminal state.
  // issue #279 (increment 1, PR-B): settles this completion atomically against FRESH state via
  // the store's own settleStep (#715 (b): the only path — the legacy fallback is deleted).
  const completeClaimToken = pendingRun.claims?.[options.command]?.token;
  // Gap 3, unit 1a: a step with `remember:` stamps its success entry before the write, so the stamp
  // rides the write and the reply; its warning goes only on the reply of the write that applied.
  const remembered = withRememberedStamp(definition, options.command, allEvidence, pendingRun);
  const delta: SettleStepDelta = {
    kind: 'settle_step',
    step: options.command,
    outcome: 'complete',
    ...(completeClaimToken !== undefined ? { claimToken: completeClaimToken } : {}),
    evidence: remembered.entries,
  };
  let result: StoreSettlement;
  try {
    result = await store.settleStep(options.runId, delta, definition);
  } catch (err) {
    // THROWN infra errors — the same catch shape replicated at all three migrated sites.
    if (err instanceof WorkflowError) {
      return makeErrorEnvelope(
        store,
        options,
        pendingSnap,
        err,
        definition,
        traceWarnings.length > 0 ? traceWarnings : undefined,
        ways,
      );
    }
    const internal = new WorkflowError('Failed to persist run update', {
      code: 'ENGINE_STORE_FAILED',
      category: 'ENGINE',
      agentAction: 'stop',
      retryable: false,
    });
    return makeErrorEnvelope(
      store,
      options,
      pendingSnap,
      internal,
      definition,
      traceWarnings.length > 0 ? traceWarnings : undefined,
      ways,
    );
  }
  if (!result.applied) {
    if (result.reason === 'already_settled') {
      return buildAlreadySettledEnvelope(
        store,
        definition,
        options,
        { ...result, reason: 'already_settled' },
        traceWarnings,
        ways,
      );
    }
    // WAL/sealFenced gates become result.applied (BU-12): claim_lost ⇒ the WAL SURVIVES.
    return buildSettlementRefusalEnvelope(
      store,
      options,
      definition,
      result,
      allEvidence,
      traceWarnings,
      'settle_step',
      ways,
    );
  }

  // #715 (b) (D6-17): the snapshot of the write `finalRun` comes from — its own, or the drain's
  // (#729 CW-1b part 2: its lease facts included); `finalRun` is set only through `holdFinal`.
  let finalSnap = settledSnapshot(result);
  let finalRun = finalSnap.record;
  const holdFinal = (next: Snapshot): void => {
    finalSnap = next;
    finalRun = next.record;
  };
  let drainWarnings: string[] = [];
  const reArmWarnings = result.transitioned
    ? computeReArmWarnings(pendingRun.finalizer_ledger, result.run.finalizer_ledger)
    : [];
  if (result.transitioned) {
    try {
      const drainOutcome = await drainFinalizers(
        store,
        definition,
        options.registry,
        options.runId,
        options.driver,
      );
      holdFinal(drainOutcome.snapshot);
      drainWarnings = drainOutcome.warnings;
    } catch (err) {
      drainWarnings = [
        `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
      ];
    }
  }

  // WAL cleanup — placement stays post-commit (unchanged), gated on result.applied (BU-12).
  let migratedSuccessWalCleanupWarning: string | undefined;
  {
    let performPlainDelete = true;
    if (
      adoptionPartition !== undefined &&
      adoptionPartition.preserved_foreign > 0 &&
      options.traceBufferStore !== undefined &&
      storeDeclaresSeal(options.traceBufferStore)
    ) {
      try {
        const sealResult = await options.traceBufferStore.sealFenced!(
          options.runId,
          options.command,
          { kind: 'step_not_in_progress' },
        );
        if (sealResult.sealed) {
          performPlainDelete = false;
          migratedSuccessWalCleanupWarning =
            `${adoptionPartition.preserved_foreign} foreign line(s) preserved (sealed) — ` +
            'retrieve via `realm run export`';
        } else if (sealResult.reason === 'capped') {
          migratedSuccessWalCleanupWarning =
            'preservation cap reached — foreign lines destroyed, not preserved';
        } else {
          performPlainDelete = false;
        }
      } catch (err) {
        performPlainDelete = false;
        migratedSuccessWalCleanupWarning = `Failed to seal trace buffer after step completion: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    if (performPlainDelete) {
      try {
        await options.traceBufferStore?.delete(options.runId, options.command);
      } catch (err) {
        migratedSuccessWalCleanupWarning = `Failed to clean up trace buffer after step completion: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }

  const migratedDefaultedStepsDurabilityWarning =
    finalRun.defaulted_steps !== undefined &&
    finalRun.defaulted_steps.length > 0 &&
    !persistsField(store, 'defaulted_steps')
      ? 'run-level defaultedness marker (defaulted_steps) not durable on this store'
      : undefined;

  // issue #625 PR-2a (decisions C33, C34): the reply's view is judged with the CALL's registry —
  // the same fact `get_run_state` reads on this server — and a step that cannot run is named, never
  // passed over as "waiting for other steps".
  const migratedWays = ways(finalSnap);
  const migratedPending = describePending(definition, finalSnap, options.registry);
  // #729 PR-0 (Table rows 20–26, 32): the hint says what happened; the way on — the `inspect` way
  // on an ended run, the run's next ways otherwise — is the door's sentence after it.
  // #922 P2-1 (walk WK-07): a run that still has a held step names it after the step's line — the
  // door's held words — never "Waiting for other steps to complete.".
  const migratedNamesNext =
    finalRun.terminal_state ||
    hasProgressWay(migratedWays) ||
    hasCannotRun(migratedPending) ||
    migratedWays.unavailable.some((u) => u.code === 'held_elsewhere' && u.verb === 'run_step');
  const migratedOrientation = finalRun.terminal_state
    ? `Run completed (phase: '${finalRun.run_phase}').`
    : migratedNamesNext
      ? `Step '${options.command}' completed.`
      : `Step '${options.command}' completed. Waiting for other steps to complete.`;

  // issue #625: this step's own write settled every guard it made eligible. When one of them
  // ended the run the reply says so as the chain always has (the guard's evidence entry,
  // `data: {}`, the guard's sentence) — never "Run completed (phase: 'aborted')" with no guard
  // named.
  return withCascadedGuards(
    {
      command: options.command,
      run_id: options.runId,
      run_version: finalRun.version,
      status: 'ok',
      data: output,
      evidence: remembered.entries,
      warnings: mergeWarnings(
        traceWarnings,
        currentWarn,
        remembered.warning,
        migratedSuccessWalCleanupWarning,
        migratedDefaultedStepsDurabilityWarning,
        ...reArmWarnings,
        ...drainWarnings,
      ),
      errors: [],
      context_hint: migratedOrientation,
      run_phase: finalRun.run_phase,
      reply_kind: 'ok',
      ...migratedWays,
      ...(migratedNamesNext ? { names_next: true as const } : {}),
      ...(carriageActive && adoptionPartition !== undefined
        ? {
            adopted_own: adoptionPartition.adopted_own,
            adopted_anonymous: adoptionPartition.adopted_anonymous,
            preserved_foreign: adoptionPartition.preserved_foreign,
          }
        : {}),
      ...(settledByDefault ? { settled_by_default: true } : {}),
      ...(finalRun.defaulted_steps?.length ? { defaulted_steps: finalRun.defaulted_steps } : {}),
    },
    result,
  );
}

// ---------------------------------------------------------------------------
// issue #625 — what the guards a write settled mean for the reply and for the screen.
//
// A store's own `settleStep` settles, in the same write as its delta, every guard that delta makes
// eligible, and returns them as `SettlementResult.guards`. Everything a caller or a surface says
// about those guards is minted HERE, once: the three ending sentences, the passed line, the
// `Reason:` line, the reply rule, and the lines a surface prints after an answer.
// ---------------------------------------------------------------------------

// #625 A1b-1: `GuardOutcome` and the one mint of the three ending sentences,
// `guardEndingSentence`, live in pending.ts (the ending composer calls them; words unchanged).

/** The line for a settled guard that passed and did NOT end the run — the same voice as the three
 *  ending sentences. */
export function guardPassedLine(step: string): string {
  return `Guard step '${step}' passed.`;
}

/** The guard arms of `sealed_by`, and the outcome each one records. */
const GUARD_ARM_OUTCOME: Partial<Record<SealArm, GuardOutcome>> = {
  guard_abort: 'abort',
  guard_resolution_error: 'resolution_error',
  guard_pass_complete: 'pass',
};

/** The cascaded guard that ended a run in one settlement write — see {@link guardEndingOf}. */
export interface GuardEnding {
  step: string;
  outcome: GuardOutcome;
  /** The seal arm the guard's settlement stamped (`guard_abort`, `guard_resolution_error` or
   *  `guard_pass_complete`). */
  arm: SealArm;
  /** One of the three ending sentences. */
  sentence: string;
  /** The guard's authored `abort_message` on an abort (absent when the author wrote none); the
   *  guard's own recorded evidence `error` on a resolution error; absent on a completing pass. */
  reason?: string;
}

/**
 * issue #625: the cascaded guard that ENDED the run in this settlement write, or `undefined` when
 * none did (the delta was refused, it settled no guard, or every guard it settled passed and the
 * run goes on).
 *
 * The ONE reader: the reply rule below, `realm run drain --expired` (its `--force` line and its
 * dry-run prediction) and the attending-process gate-expiry timer all take the ending — step,
 * arm, sentence and reason — from here.
 */
export function guardEndingOf(result: SettlementResult): GuardEnding | undefined {
  if (!result.applied || result.guards === undefined || result.guards.length === 0) {
    return undefined;
  }
  const last = result.guards[result.guards.length - 1]!;
  const seal = result.run.sealed_by;
  // A guard ended the run iff the record this write produced is terminal AND sealed by that guard.
  // (A write whose own delta ended the run settles no guard at all — none is eligible on a
  // terminal run — so `guards` is absent there.)
  if (result.run.terminal_state !== true || seal === undefined || seal.step !== last.step) {
    return undefined;
  }
  const reason = guardEndingReason(result.run, last.step, last.outcome);
  return {
    step: last.step,
    outcome: last.outcome,
    arm: seal.arm,
    sentence: guardEndingSentence(last.step, last.outcome),
    ...(reason !== undefined ? { reason } : {}),
  };
}

/** A guard ending's reason, read off the record: the authored `abort_message` on an abort, the
 *  guard's own recorded evidence `error` on a resolution error, nothing on a completing pass. */
function guardEndingReason(
  run: RunRecord,
  step: string,
  outcome: GuardOutcome,
): string | undefined {
  return outcome === 'abort'
    ? run.aborted_at?.abort_message
    : outcome === 'resolution_error'
      ? evidenceToday(run)
          .filter((e) => e.step_id === step)
          .slice(-1)[0]?.error
      : undefined;
}

/**
 * issue #625 PR-2a (decision C28): the guard that ended a run, read off the RECORD alone — for a
 * surface that holds neither a settlement result nor a reply carrying `ended_by` (`realm run
 * advance` reads the record the advance call left). `undefined` unless the run is terminal and
 * sealed by a guard arm.
 */
export function guardEndingOfRun(run: RunRecord): GuardEnding | undefined {
  const seal = run.sealed_by;
  if (run.terminal_state !== true || seal === undefined || seal.step === undefined)
    return undefined;
  const outcome = GUARD_ARM_OUTCOME[seal.arm];
  if (outcome === undefined) return undefined;
  const reason = guardEndingReason(run, seal.step, outcome);
  return {
    step: seal.step,
    outcome,
    arm: seal.arm,
    sentence: guardEndingSentence(seal.step, outcome),
    ...(reason !== undefined ? { reason } : {}),
  };
}

/** The ending sentence, then `Reason: <reason>` when there is one (never truncated). Empty when no
 *  cascaded guard ended the run. */
export function describeGuardEndingLines(result: SettlementResult): string[] {
  const ending = guardEndingOf(result);
  if (ending === undefined) return [];
  return [ending.sentence, ...(ending.reason !== undefined ? [`Reason: ${ending.reason}`] : [])];
}

/**
 * Every line a surface holding a settlement RESULT prints about the guards that write settled:
 * the ending sentence and its `Reason:` line when one of them ended the run, otherwise one passed
 * line per guard. Empty when the write settled no guard.
 */
export function describeGuardLines(result: SettlementResult): string[] {
  if (!result.applied || result.guards === undefined || result.guards.length === 0) return [];
  const endingLines = describeGuardEndingLines(result);
  if (endingLines.length > 0) return endingLines;
  return result.guards.map((g) => guardPassedLine(g.step));
}

/**
 * The same two lines as {@link describeGuardEndingLines}, read off a REPLY that carries
 * `ended_by` — for a surface that holds only the reply. Empty when the reply carries none.
 */
export function describeEndedBy(reply: EngineReply): string[] {
  const endedBy = reply.ended_by;
  if (endedBy === undefined) return [];
  const outcome =
    GUARD_ARM_OUTCOME[endedBy.arm] ?? reply.guards?.find((g) => g.step === endedBy.step)?.outcome;
  if (outcome === undefined) return [];
  return [
    guardEndingSentence(endedBy.step, outcome),
    ...(endedBy.reason !== undefined ? [`Reason: ${endedBy.reason}`] : []),
  ];
}

/**
 * issue #625 (the one reply rule): what a reply gains when the write behind it settled guards.
 *
 *  - always: `guards`, in the order they were settled;
 *  - when the last of them ENDED the run: `ended_by` — the sealing GUARD's arm and step, never
 *    the gate's or the named step's — plus, on an `ok` reply, what the chain has always answered
 *    for a guard that ended a run: the guard's own evidence entry, `data: {}`, the guard's
 *    sentence, and no next actions.
 *
 * A reply that is NOT `ok` (a failed step; a late answer refused after its gate's expiry was
 * enacted) keeps its own status, errors, evidence and sentence, and gains the two fields only.
 * `status` is never changed here: an answer that was recorded stays `ok` even when the guard it
 * unlocked aborted the run.
 */
function withCascadedGuards(envelope: EngineReply, result: SettlementResult): EngineReply {
  if (!result.applied || result.guards === undefined || result.guards.length === 0) return envelope;
  const guards = result.guards.map((g) => ({ step: g.step, outcome: g.outcome }));
  const ending = guardEndingOf(result);
  if (ending === undefined) return { ...envelope, guards };
  const endedBy = {
    arm: ending.arm,
    step: ending.step,
    ...(ending.reason !== undefined ? { reason: ending.reason } : {}),
  };
  if (envelope.status !== 'ok') return { ...envelope, guards, ended_by: endedBy };
  // #729 PR-0: the guard's sentence is the whole hint — the door adds no way sentence after it; the
  // ways stay as data (the run has ended: reading it is the one way on).
  const { names_next: _sentence, ...ended } = envelope;
  return {
    ...ended,
    guards,
    ended_by: endedBy,
    data: {},
    // The guard's own evidence entry, read off the record the write produced (before any
    // finalizer drain appended to it).
    evidence: evidenceToday(result.run)
      .filter((e) => e.step_id === ending.step)
      .slice(-1),
    context_hint: ending.sentence,
  };
}

/** What an answer's settlement reported about the question's claim (issue #625). */
type AnswerClaim = NonNullable<SettlementResult['gateClaim']>;

/**
 * Issue #625 (the holder slice): the one place an `ok` answer reply gains `gate_claim` and its one
 * sentence. `proof` and `cause` are the verdict; `opened_by` names the program through which the
 * question was opened — the claim's holder for a verdict judged against a live claim, and the gate
 * step's last execution entry's `driven_by` for `spent` (the claim is gone by then). A refused
 * reply (anything not `ok`) carries none, and neither does a reply whose store reported no verdict.
 * The sentence — at most one — joins `warnings`; no carrier composes one from `gate_claim`.
 */
function withGateClaim(
  envelope: EngineReply,
  gateClaim: AnswerClaim | undefined,
  run: RunRecord,
  storeKeepsClaims: boolean,
  answerRecorded: boolean,
  tokenPresented: boolean,
  // #627 W (correction 1, B1): the answer's route. Correction 2 (3.3): REQUIRED (an absent route is
  // `undefined`, passed), so the compiler finds every branch. #625 PR-2b A2b: a form's answer carries
  // the question's token only when the call that opened the question sent the form (from that
  // request's state, never from the person); every other form carries none — so on `mcp_form` a
  // sentence about the token, which the agent never held, would be false: one is composed only for a
  // `matched` proof, and it is then the carry-on's own (the budget's), never a token sentence.
  route: string | undefined,
  // #625 PR-2b A2a: D-8's decision for this call, and — carried on — who continued the run.
  carry: GateClaimCarry,
): EngineReply {
  if (gateClaim === undefined || envelope.status !== 'ok') return envelope;
  let openedBy: Attributed | ActorAbsent;
  if (gateClaim.proof === 'spent') {
    const driverEntry = [...evidenceToday(run)]
      .reverse()
      .find((e) => e.step_id === envelope.command && e.kind !== 'gate_response');
    openedBy = readDrivenBy(driverEntry);
  } else {
    // #729 CW-1b part 2: the gate claim's `{ holder, since }` copy is no run's claim: it names no
    // lease (an opened gate's claim is written without one).
    const described = describeClaimHolder(gateClaim.claim, storeKeepsClaims, {
      absent: 'unleased',
    });
    openedBy =
      'holder' in described ? described.holder : { by: null, absent_cause: described.absent_cause };
  }
  const sentence =
    route === 'mcp_form' && gateClaim.proof !== 'matched'
      ? undefined
      : composeGateClaimSentence(gateClaim, answerRecorded, tokenPresented, carry);
  // #625 PR-2b A2a: who answered, read off the gate step's last answer on this reply's record — the
  // answer this call recorded, the earlier one a replay met, or the expiry's (no one answered).
  const answerEntry = [...evidenceToday(run)]
    .reverse()
    .find((e) => e.step_id === envelope.command && e.kind === 'gate_response');
  return {
    ...envelope,
    gate_claim: {
      proof: gateClaim.proof,
      ...('cause' in gateClaim ? { cause: gateClaim.cause } : {}),
      opened_by: openedBy,
      carried_on: carry.carried_on,
      ...(carry.carried_on
        ? {
            continued_by: carry.continued_by,
            ...(carry.ranOutAfter !== undefined ? { chain_stopped: 'budget' as const } : {}),
          }
        : { not_carried_on_because: carry.because }),
      answered_by: answererOf((answerEntry ?? {}) as Record<string, unknown>),
    },
    ...(sentence !== undefined ? { warnings: [...envelope.warnings, sentence] } : {}),
  };
}

/**
 * #625 PR-2b A2a: D-8's decision for an `ok` answer's call, as `withGateClaim` writes it: not carried
 * on, and why; or carried on, by whom (this call's driver), and — when the call's time ran out before
 * the next step — after which step.
 */
type GateClaimCarry =
  | { carried_on: false; because: NotCarriedOnReason }
  | { carried_on: true; continued_by: Attributed | ActorAbsent; ranOutAfter?: string };

/** The reply's spelling of D-8's reasons is the holder's, both ways. */
type ReplyReason = NonNullable<NonNullable<EngineReply['gate_claim']>['not_carried_on_because']>;
const _sameReasons: [
  Exclude<NotCarriedOnReason, ReplyReason>,
  Exclude<ReplyReason, NotCarriedOnReason>,
] extends [never, never]
  ? true
  : false = true;
void _sameReasons;

/**
 * #625 PR-2b A2a (D-8): the reply of an answer whose reply is `ok`, after D-8's decision. Its facts are
 * read on `answered`, the snapshot the answer's reply was judged on (after the answer's write and any
 * cleanup drain). Not carried on: the answer's reply gains `gate_claim` with the reason. Carried on:
 * the call then runs what the engine owes exactly as an `advanceRun` call on the same server would —
 * the same registry, trace buffer store, disclosure set and driver, its `command` the gate step, its
 * caller the answer's own word where `advanceRun` takes it (else `submitHumanResponse`) — bounded by
 * `options.budget`, and the two replies are merged ({@link mergeCarriedOn}). A reply that is not `ok`,
 * or whose store reported no verdict, is returned as it is: it never carries on.
 */
async function withCarryOn(
  store: RunStore,
  definition: WorkflowDefinition,
  options: SubmitGateOptions,
  via: AnswerCaller,
  answer: EngineReply,
  verdict: AnswerClaim | undefined,
  answered: Snapshot,
  answerRecorded: boolean,
): Promise<EngineReply> {
  if (verdict === undefined || answer.status !== 'ok') return answer;
  const claim = (carry: GateClaimCarry): EngineReply =>
    withGateClaim(
      answer,
      verdict,
      answered.record,
      store.persistsClaims === true,
      answerRecorded,
      options.claimToken !== undefined,
      options.route,
      carry,
    );
  const registry = options.registry;
  const decision = judgeCarryOn({
    owed: describePending(definition, answered, registry).owed.length > 0,
    proof: verdict.proof,
    registry: registry !== undefined,
    fit: registry !== undefined ? judgeProgramFit(answered.record, registry.identity) : undefined,
  });
  if (!decision.carried_on) return claim(decision);
  const budget = options.budget;
  const bound: CallBound | undefined =
    budget !== undefined ? { remainingMs: () => budget.remainingMs() } : undefined;
  const caller: AdvanceCaller = (ENTRY_CALLERS.advanceRun as readonly string[]).includes(via)
    ? (via as AdvanceCaller)
    : 'submitHumanResponse';
  const chain = await advanceRunBody(
    store,
    definition,
    {
      runId: options.runId,
      ...(registry !== undefined ? { registry } : {}),
      ...(options.traceBufferStore !== undefined
        ? { traceBufferStore: options.traceBufferStore }
        : {}),
      ...(options.driver !== undefined ? { driver: options.driver } : {}),
      ...(options.disclosure !== undefined ? { disclosure: options.disclosure } : {}),
      caller,
      // A chained step that stops the call is named by `stopped_step`; `command` stays the gate step.
      command: answer.command,
    },
    bound,
  );
  const ranOut = bound?.ranOut;
  return mergeCarriedOn(
    claim({
      carried_on: true,
      continued_by: options.driver ?? { by: null, absent_cause: 'driver_not_recorded' },
      ...(ranOut !== undefined ? { ranOutAfter: ranOut.after ?? answer.command } : {}),
    }),
    chain,
  );
}

/**
 * #625 PR-2b A2a (D-8): the ONE reply of an answer whose call carried the run on, from the answer's
 * reply (its `gate_claim` composed) and the continuation's. Pure. From the answer: `command` (the gate
 * step), `gate_claim`, the guards its write settled (before the chain's, in `guards`),
 * `answer_recorded`, `outcome` and `expiry` where it has them, the hint it opens with (once), its
 * warnings (first), and — on the late, same-choice arm — its `refusal`, whose `remedy` is then this
 * reply's own `advance` ways (none: `no_remedy`, `already_settled`). Every other member is the
 * continuation's — `status`, `basis` (so the reply is judged on the chain's last write), the ways,
 * `stopped_step`, `chained_auto_steps`, `ended_by`, `races` and the rest. A1's `own_act` is not used:
 * the answer may not have been recorded (the late arm).
 */
function mergeCarriedOn(answer: EngineReply, chain: EngineReply): EngineReply {
  const { refusal: chainRefusal, guards: chainGuards, ...fromChain } = chain;
  const guards = [...(answer.guards ?? []), ...(chainGuards ?? [])];
  let refusal = chainRefusal;
  if (answer.refusal !== undefined) {
    const advance = chain.ways.filter((w) => w.verb === 'advance');
    const { no_remedy: _stale, ...own } = answer.refusal;
    refusal = {
      ...own,
      remedy: advance,
      ...(advance.length === 0 ? { no_remedy: { cause: 'already_settled' as const } } : {}),
    };
  }
  return {
    ...fromChain,
    command: answer.command,
    context_hint: openWithOwnAct(chain.context_hint, answer.context_hint),
    warnings: [...answer.warnings, ...chain.warnings],
    ...(guards.length > 0 ? { guards } : {}),
    ...(answer.gate_claim !== undefined ? { gate_claim: answer.gate_claim } : {}),
    ...(answer.answer_recorded !== undefined ? { answer_recorded: answer.answer_recorded } : {}),
    ...(answer.outcome !== undefined ? { outcome: answer.outcome } : {}),
    ...(answer.expiry !== undefined ? { expiry: answer.expiry } : {}),
    ...(refusal !== undefined ? { refusal } : {}),
  };
}

/** The sentence an expiry reply carries when the late answer's choice matched the default the
 *  expiry enacted (issue #291 [F12]'s pinned string). */
const LATE_SAME_CHOICE_SENTENCE =
  'the outcome matches your choice, but it was settled by timeout; your response was not recorded.';

/**
 * Each cleanup step's outcome, read off the run's record — one line per finalizer in the ledger's
 * rank order: `finalizer '<name>': <status>`. The one composer for the surfaces that end a run and
 * then say what its cleanup steps did (decision C208): `realm run respond` (through
 * {@link describeAnswerEnding}), the Slack gate notifier, the terminal run prompt and `realm run
 * advance`. Empty for a run with no cleanup step in its ledger.
 *
 * Decision C210, F9: `before` is the record the call read before its writes — every caller passes
 * it (one rule): only the cleanup steps whose status changed since get a line — the ones the ending in
 * this call ran or left pending. A cleanup step that completed or failed at an earlier ending (before
 * a resume) is never run again (`mintFresh`'s never-downgrade), and one this ending did not select
 * keeps its `voided`: neither gets a line.
 */
export function finalizerOutcomeLines(
  run: Pick<RunRecord, 'finalizer_ledger'>,
  before: Pick<RunRecord, 'finalizer_ledger'>,
): string[] {
  return Object.entries(run.finalizer_ledger ?? {})
    .filter(([name, entry]) => before.finalizer_ledger?.[name]?.status !== entry.status)
    .sort(([, a], [, b]) => a.rank - b.rank)
    .map(([name, entry]) => `finalizer '${name}': ${entry.status}`);
}

/**
 * issue #625: what a surface that speaks after an ANSWER prints about what the answer's write
 * settled — the ONE composer for `realm run respond`, the Slack gate notifier and the terminal run
 * prompt. `run` is the record the surface reads after the call (finalizers already drained);
 * `answer` is the gate answered, the surface's own `caller` word (`respond`, `agent`, `run`), and
 * (F9) `before`, the record the surface read before the answer — the finalizer lines name only the
 * cleanup steps this answer's ending ran or left pending (decision C210's rule, for every caller).
 *
 *  - a LATE answer (`answer_recorded: false` — the gate's expiry beat it): first the line that says
 *    which call carried the expiry out (decision C146: `⚠ … this <via> call first carried out …`,
 *    or another call), when the reply carries it; then the expiry sentence, on its own line,
 *    whether or not a guard ended the run; then the guard lines (the ending sentence and its
 *    `Reason:`, or one passed line per guard); then, when a guard ended the run, each finalizer's
 *    outcome;
 *  - a recorded answer that ENDED the run (`ended_by`): the reply's own sentence first, then
 *    `Reason: <reason>` when there is one, then each finalizer's outcome;
 *  - a recorded answer whose guards passed and the run goes on: one passed line per guard;
 *  - no guards: nothing.
 *
 * Each finalizer line reads `finalizer '<name>': <status>`, in the ledger's rank order
 * ({@link finalizerOutcomeLines}).
 */
export function describeAnswerEnding(
  reply: EngineReply,
  run: RunRecord,
  answer: {
    gateId: string;
    via: AnswerCaller;
    // decision C211: the run's workflow — the way back in after a late answer whose expiry ended
    // the run reads resume's rule over it.
    workflow?: Parameters<typeof resumeWay>[1];
    // F9: the record the caller read before the answer (decision C210's `before`).
    before: Pick<RunRecord, 'finalizer_ledger'>;
    // F12: the surface's clock — a cleanup step under another drainer's lease is judged at it.
    now: Date;
  },
): string[] {
  // decision C211 (walk c14 W3-4's class): after each cleanup step's outcome, the command that runs
  // the ones the ending left pending.
  const finalizerLines = (): string[] => [
    ...finalizerOutcomeLines(run, answer.before),
    ...[pendingCleanupLine(run, answer.now)].filter((line): line is string => line !== undefined),
  ];
  const passedLines = (): string[] => (reply.guards ?? []).map((g) => guardPassedLine(g.step));
  if (reply.answer_recorded === false) {
    const expirySentence =
      reply.status === 'ok' ? LATE_SAME_CHOICE_SENTENCE : (reply.errors[0] ?? reply.context_hint);
    // decision C211 (the architect's addendum, round 28 note 7): the guard's ending sentence ends
    // with the way back in, as the on-time answer's does (its reply's sentence carries it).
    // F2: a run an operator ended says that ending, never the undo.
    const offer =
      answer.workflow === undefined ? undefined : endedRunOfferSentence(run, answer.workflow);
    const [ending, ...reason] = describeEndedBy(reply);
    const endingLines =
      ending === undefined ? [] : [offer === undefined ? ending : `${ending} ${offer}`, ...reason];
    return [
      // #729 PR-0 (T-2): the expiry line, rendered from the reply's receipt — never matched in prose.
      ...(reply.expiry !== undefined ? [`⚠ ${expiryReceiptLine(reply.expiry)}`] : []),
      ...(reply.ended_by !== undefined
        ? [expirySentence, ...endingLines, ...finalizerLines()]
        : [expirySentence, ...passedLines()]),
    ];
  }
  if (reply.ended_by === undefined) return passedLines();
  return [
    reply.context_hint,
    ...(reply.ended_by.reason !== undefined ? [`Reason: ${reply.ended_by.reason}`] : []),
    ...finalizerLines(),
  ];
}

/**
 * issue #625: for a late answer on a gate whose expiry SETTLED A CHOICE (`on_expiry:
 * settle_default`), the choice the expiry enacted and the run's derived phase — read off the run
 * record, never off the reply's text. `undefined` for every other reply: an answer that was
 * recorded, and a late answer on a gate whose expiry aborted the run (it settled no choice).
 */
export function lateAnswerOutcome(
  reply: EngineReply,
  run: RunRecord,
): { choice: string; phase: RunPhase } | undefined {
  if (reply.answer_recorded !== false) return undefined;
  const entry = run.settled?.[reply.command];
  if (
    entry === undefined ||
    entry.outcome !== 'gate' ||
    entry.resolved_by !== 'timeout' ||
    entry.choice === undefined
  ) {
    return undefined;
  }
  return { choice: entry.choice, phase: deriveRunPhase(run) };
}

/** Whether the gate on `step` was settled by its expiry (`resolved_by: 'timeout'`) rather than by
 *  a person's answer (issue #625). */
function gateSettledByTimeout(run: RunRecord, step: string | undefined): boolean {
  if (step === undefined) return false;
  const entry = run.settled?.[step];
  return entry !== undefined && entry.outcome === 'gate' && entry.resolved_by === 'timeout';
}

/**
 * Submits a human response for a gate-waiting run.
 * Validates the gate_id and choice, then moves the step to completed_steps.
 */
/** Finds the settled step name for a resolved gate matching `gateId` (issue #279, increment 2,
 *  PR-D) — a LOCAL mirror of settlement.ts's own `findSettledGateEntry` (not imported: this file
 *  touches settlement.ts ONLY for Deliverable 3's cancel-trail `gate_id` addition). Used to recover
 *  a reliable step name off `result.run.settled` for the `already_settled`/`gate_choice_conflict`
 *  envelopes, since the caller's own pre-read may already be stale by the time either of those
 *  fires (the gate could have resolved before this call's own Step-1 read). */
function findGateStepName(run: RunRecord, gateId: string): string | undefined {
  for (const [step, entry] of Object.entries(run.settled ?? {})) {
    if (entry.outcome === 'gate' && entry.token === gateId) return step;
  }
  return undefined;
}

/** Builds the gate_response evidence snapshot (issue #279, increment 2, PR-D, Deliverable 1b) —
 *  the shape submitHumanResponse's legacy path built (mirrors execution-loop.ts's own pre-PR-D
 *  Step 5); #715 (b) deleted that path, and the settle path is its one caller.
 *  `respondedBy`, when supplied, populates the snapshot's own `responded_by` field (design record
 *  D-5) in addition to the delta's own field. */
function buildGateResponseSnapshot(
  definition: WorkflowDefinition,
  gate: PendingGate,
  choice: string,
  respondedAt: Date,
  respondedBy: string | undefined,
  answerFacts: AnswerEntryFacts,
): EvidenceSnapshot {
  const gateEvidence = captureEvidence({
    definition,
    stepId: gate.step_name,
    startedAt: new Date(gate.opened_at),
    completedAt: respondedAt,
    input: { choice },
    output: { ...gate.preview, choice },
  });
  return {
    ...gateEvidence,
    kind: 'gate_response' as const,
    ...(gate.resolved_message !== undefined ? { gate_message: gate.resolved_message } : {}),
    ...(respondedBy !== undefined ? { responded_by: respondedBy } : {}),
    ...answerFacts,
  };
}

/** #627 W (§5.8): what an answer's own entry records about how it arrived (never in `evidence_hash`). */
type AnswerEntryFacts = Pick<
  EvidenceSnapshot,
  'answer' | 'driven_by' | 'client_prompt_requested' | 'principal'
>;

/**
 * #627 W (§5.8): the answer's facts on its entry, from the door's options — the route the door
 * declared (`route_not_declared` when a library caller declared none), the program that recorded it
 * (`driven_by`, as on every entry a program's call wrote), whether the client was asked to have its
 * user approve the call, and what the door's transport authenticated (`principal_not_passed` when it
 * passed none). The answer build writes these (#715 (b) deleted its legacy twin).
 */
function answerEntryFactsOf(options: SubmitGateOptions): AnswerEntryFacts {
  // Correction 1 (C1): written through the total reader — only `{ kind, id? }` or a typed absence
  // reaches the record, never a caller's object as given (admission refused one that reads as none).
  const principal: Principal = (options.principal !== undefined
    ? principalOf({ principal: options.principal })
    : undefined) ?? { absent: 'principal_not_passed' };
  const evidence = options.channelEvidence;
  return {
    answer:
      options.route !== undefined
        ? {
            route: options.route,
            ...(options.shown !== undefined ? { shown: { renderer: options.shown.renderer } } : {}),
            // #603 A3a: the channel's statement of who sent it, as the door passed it (no `forms`).
            ...(evidence !== undefined
              ? {
                  channel_evidence: {
                    ...(evidence.team !== undefined ? { team: evidence.team } : {}),
                    user: evidence.user,
                    ...(evidence.ts !== undefined ? { ts: evidence.ts } : {}),
                    ...(evidence.thread_ts !== undefined ? { thread_ts: evidence.thread_ts } : {}),
                  },
                }
              : {}),
          }
        : { absent: 'route_not_declared' },
    ...(options.driver !== undefined ? { driven_by: options.driver } : {}),
    ...(options.clientPromptRequested === true ? { client_prompt_requested: true as const } : {}),
    principal,
  };
}

/**
 * issue #291 ([F3] shape c / [F8] / [F12]): composes the honest envelope for a late gate response
 * that lost the race to the enforce clock. #715 (b) (D6-61): the answer's own `settle_gate` write
 * enacted the gate's frozen expiry (`lateAnswer` on its applied result) — one write, one `at` — so
 * `expireResult` is always that APPLIED enactment, and `now` is its `at`. Drains post-commit
 * finalizers when the enactment itself transitioned the run (F7); `drainFinalizers` works off any
 * `RunStore`.
 */
async function composeExpiredGateEnvelope(
  store: RunStore,
  definition: WorkflowDefinition,
  registry: ExtensionRegistry | undefined,
  driver: Attributed | undefined,
  originalGateId: string,
  originalChoice: string,
  // decision C117: the reading the reply's next_actions are judged at — the write's own `at`.
  now: Date,
  expireResult: Extract<StoreSettlement, { applied: true }>,
  // issue #625: the verdict the late answer already earned (judged when its gate id matched,
  // before the expiry was found). #625 PR-2b A2a: the inputs its sentence needs ride `carryOn`.
  answerClaim: { verdict: AnswerClaim | undefined },
  // decision C151: the call this late answer is — named on the expiry line when it carried it out.
  via: AnswerCaller,
  // F1: the question's `expires_at` as read BEFORE the expiry's write (the settled record no longer
  // holds it) — the line's lag and the reply's `expired_at`/`overdue_ms`.
  expiresAt: string | undefined,
  // The filter-mask fix (Amendment 1): the door's set, for the reply's ways only.
  disclosure: DisclosureSet | undefined,
  // #625 PR-2b A2a: D-8's decision and, carried on, the continuation — on the same-choice (`ok`) reply.
  carryOn: CarryOn,
): Promise<EngineReply> {
  const expiryReply = await composeExpiryReply(
    store,
    definition,
    registry,
    driver,
    originalGateId,
    originalChoice,
    now,
    expireResult,
    via,
    expiresAt,
    disclosure,
  );
  // issue #625 — two facts, both kept, on every form of this reply:
  //  1. this answer was NOT recorded — the gate's expiry beat it. `answer_recorded: false` is the
  //     typed fact every surface reads (never the prose), on the same-choice (`ok`) reply, the
  //     different-choice (refused) reply, the abort disposition's reply and the race fallback.
  //  2. what the expiry's write then settled. The one reply rule adds `guards` (so a guard that
  //     passed is on the refused reply too) and, when a guard ended the run, `ended_by`.
  // When a guard ended the run the sentence is the expiry sentence FOLLOWED BY the guard's — never
  // one replacing the other: the reply rule would put the guard's sentence alone on an `ok` reply
  // and leave it off a refused one.
  const reply = withCascadedGuards(expiryReply, expireResult);
  const ending = guardEndingOf(expireResult);
  // decision C211 (the architect's addendum, round 28 note 7): a late answer whose expiry ended the
  // run with a failed step `realm run resume` takes says the way back in, as an on-time answer's
  // reply does — read off the record the expiry's write and its drain left.
  // #715 (b) (D6-17, B.1): that record is the one the expiry reply was judged on (the write's, or
  // its drain's) — never a second load.
  const ended = expireResult.run.terminal_state
    ? (snapshotOfBasis(expiryReply)?.record ?? expireResult.run)
    : expireResult.run;
  // #729 PR-0 (Amendment 13 Q6): the answer's own verdict — the question was past its deadline when
  // the answer reached it (`question_past_deadline`, write-tagged: found by the settle — #715 (b):
  // in the answer's own write); its way on is `advance` when the engine owes something, else none —
  // the expiry settled the question (`already_settled`; `outcome` says how). Amendment 15.
  const pastStep = reply.expiry?.step ?? expireResult.run.pending_gate?.step_name ?? '';
  const advance = reply.ways.filter((w) => w.verb === 'advance');
  const pastDeadline: Unavailable = {
    verb: 'respond',
    step: pastStep,
    code: 'question_past_deadline',
    facts: { gate_id: originalGateId, step: pastStep, expires_at: expiresAt ?? '' },
    remedy: advance,
    ...(advance.length === 0 ? { no_remedy: { cause: 'already_settled' as const } } : {}),
  };
  // The verdict that stands: the one earned when the gate id matched. Same-choice (`ok`) replies
  // only; a refused late answer carries none and never carries the run on (D-8).
  return carryOn(
    withResumeOffer(
      {
        ...reply,
        answer_recorded: false,
        refusal: pastDeadline,
        ...(ending !== undefined
          ? { context_hint: `${expiryReply.context_hint} ${ending.sentence}` }
          : {}),
      },
      ended,
      definition,
    ),
    answerClaim.verdict,
    snapshotOfBasis(expiryReply) ?? settledSnapshot(expireResult),
    false,
  );
}

/** #625 PR-2b A2a: {@link withCarryOn} bound to one answer's call. */
type CarryOn = (
  answer: EngineReply,
  verdict: AnswerClaim | undefined,
  answered: Snapshot,
  answerRecorded: boolean,
) => Promise<EngineReply>;

/** The expiry reply before the guard rule — see {@link composeExpiredGateEnvelope}. */
async function composeExpiryReply(
  store: RunStore,
  definition: WorkflowDefinition,
  registry: ExtensionRegistry | undefined,
  driver: Attributed | undefined,
  originalGateId: string,
  originalChoice: string,
  now: Date,
  expireResult: Extract<StoreSettlement, { applied: true }>,
  via: AnswerCaller,
  // F1: the question's pre-settle `expires_at` (see composeExpiredGateEnvelope).
  expiresAt: string | undefined,
  // The filter-mask fix (Amendment 1): the door's set, for the reply's ways only.
  disclosure: DisclosureSet | undefined,
): Promise<EngineReply> {
  // #715 (b) (D6-17): the snapshot of the write `finalRun` comes from — its own, or the drain's
  // (#729 CW-1b part 2: its lease facts included); `finalRun` is set only through `holdFinal`.
  let finalSnap = settledSnapshot(expireResult);
  let finalRun = finalSnap.record;
  const holdFinal = (next: Snapshot): void => {
    finalSnap = next;
    finalRun = next.record;
  };
  let drainWarnings: string[] = [];
  if (expireResult.transitioned) {
    try {
      const drainOutcome = await drainFinalizers(store, definition, registry, finalRun.id, driver);
      holdFinal(drainOutcome.snapshot);
      drainWarnings = drainOutcome.warnings;
    } catch (err) {
      drainWarnings = [
        `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
      ];
    }
  }
  // decisions C122, C151: the line is C105's — this call carried the expiry out (`enacted_via` its
  // caller: `submitHumanResponse`, or the name its host passed); #715 (b): always this call, in the
  // answer's own write. #729 PR-0 (T-2, Amendment 11): the receipt carries when the question's time
  // was up and how long before this call (`expiry`), the not-recorded answer's outcome (`outcome`) —
  // neither in `error_details` any more; the line is rendered from the receipt.
  const lateReply = (
    reply: EngineReply,
    stepName: string,
    receipt: ExpiryReceipt | undefined,
  ): EngineReply => {
    const outcome = outcomeOf(finalRun, stepName, expiresAt, true, originalChoice);
    return {
      ...reply,
      ...(outcome !== undefined ? { outcome } : {}),
      ...(receipt !== undefined ? { expiry: receipt } : {}),
    };
  };
  const lineOf = (
    stepName: string,
    carried: { on_expiry: 'settle_default'; choice: string } | { on_expiry: 'abort' },
  ): { line: string; receipt?: ExpiryReceipt } => {
    const receipt = expiryReceiptOf(
      { gate_id: originalGateId, step: stepName, expires_at: expiresAt },
      carried,
      via,
      now,
    );
    return receipt !== undefined
      ? { line: expiryReceiptLine(receipt), receipt }
      : { line: expiryCarriedOutLine(originalGateId, stepName, carried, via, undefined) };
  };

  // settle_default disposition: a 'gate' settled entry bearing this gateId, resolved_by:'timeout'.
  const settledEntry = Object.entries(finalRun.settled ?? {}).find(
    ([, e]) => e.outcome === 'gate' && e.token === originalGateId && e.resolved_by === 'timeout',
  );
  if (settledEntry !== undefined) {
    const [stepName, entry] = settledEntry;
    const enacted = lineOf(stepName, { on_expiry: 'settle_default', choice: entry.choice ?? '' });
    if (entry.choice === originalChoice) {
      // [F12]'s own pinned string — same choice, still honestly not "your" recorded response.
      // Decision C185: while the run goes on, the door says what it owes after it (`names_next`).
      return lateReply(
        {
          command: stepName,
          run_id: finalRun.id,
          run_version: finalRun.version,
          status: 'ok',
          reply_kind: 'ok',
          data: {},
          evidence: [],
          warnings: mergeWarnings([], enacted.line, ...drainWarnings),
          errors: [],
          context_hint: LATE_SAME_CHOICE_SENTENCE,
          run_phase: finalRun.run_phase,
          ...waysOf(store, definition, finalSnap, registry, disclosure),
          ...(finalRun.terminal_state ? {} : { names_next: true as const }),
        },
        stepName,
        enacted.receipt,
      );
    }
    const err = new WorkflowError(
      `Gate '${originalGateId}' was settled by timeout with choice '${entry.choice}' — your choice '${originalChoice}' was not recorded.`,
      {
        code: 'STATE_BLOCKED',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { runId: finalRun.id, gateId: originalGateId },
      },
    );
    // issue #625 PR-2a (decision C9): another default settled the question and the run moved on —
    // a refused reply still names what the run owes now. Decision C135: the person's answer was not
    // recorded, so `report_to_user` stays; the door's sentence after the hint says what the run owes
    // (the on-time answer's says it too). A run that has ended owes nothing: no sentence.
    const envelope = errorEnvelope(
      stepName,
      finalRun.id,
      finalRun.version,
      err,
      err.message,
      finalRun.run_phase,
    );
    return lateReply(
      {
        ...envelope,
        warnings: mergeWarnings([], enacted.line, ...drainWarnings),
        ...waysOf(store, definition, finalSnap, registry, disclosure),
        ...(finalRun.terminal_state ? {} : { names_next: true as const }),
      },
      stepName,
      enacted.receipt,
    );
  }

  // abort disposition: a skip_details entry kind 'gate_expired' bearing this gateId.
  const abortEntry = Object.entries(finalRun.skip_details ?? {}).find(
    ([, d]) => d.kind === 'gate_expired' && d.gate_id === originalGateId,
  );
  if (abortEntry !== undefined) {
    const [stepName] = abortEntry;
    const enacted = lineOf(stepName, { on_expiry: 'abort' });
    const err = new WorkflowError(
      `Gate '${originalGateId}' on '${stepName}' expired and the run aborted per the ` +
        `workflow's declared on_expiry — your choice was NOT recorded.`,
      {
        code: 'STATE_RUN_TERMINAL',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { runId: finalRun.id, gateId: originalGateId, step_name: stepName },
      },
    );
    const envelope = errorEnvelope(
      stepName,
      finalRun.id,
      finalRun.version,
      err,
      err.message,
      finalRun.run_phase,
    );
    return lateReply(
      judgedOn(
        { ...envelope, warnings: mergeWarnings([], enacted.line, ...drainWarnings) },
        finalSnap,
      ),
      stepName,
      enacted.receipt,
    );
  }

  // #715 (b): unreachable — an applied `expire_gate` enactment records either a timeout-settled
  // `gate` entry (settle_default) or a `gate_expired` skip (abort) for this gate, and the late answer
  // is that enactment, in one write (the #319 race between two writes no longer exists).
  throw new Error(
    `composeExpiryReply: the applied expiry of gate '${originalGateId}' recorded no disposition`,
  );
}

/**
 * Records a person's choice for a run's open question (`options.gateId`, `options.choice`) and
 * returns the engine's reply. The reply carries, privately, the snapshot it was judged on
 * (`judgedSnapshotOf`).
 * Its contract is the body's, documented below.
 * @public
 */
export async function submitHumanResponse(
  store: RunStore,
  definition: WorkflowDefinition,
  options: SubmitGateOptions,
): Promise<EngineReply> {
  admitEntry('submitHumanResponse', {
    store,
    storeKind: 'run store',
    registry: options?.registry,
    driver: options?.driver,
    caller: options?.caller,
    parts: { definition, options },
  });
  const window: CallWindow = {};
  const reply = await submitHumanResponseBody(store, definition, options, window);
  return attachJudged(withReplacedBuiltIns(reply, window));
}

async function submitHumanResponseBody(
  store: RunStore,
  definition: WorkflowDefinition,
  options: SubmitGateOptions,
  // #828 unit 3b: `submitHumanResponse`'s window, opened by this body's first read.
  window?: CallWindow,
): Promise<EngineReply> {
  // decision C151: the call a late answer that carries out the question's expiry is named by.
  const via: AnswerCaller = options.caller ?? 'submitHumanResponse';
  // #625 PR-2b A2a: every `ok` answer reply goes through D-8's decision, and — carried on — the
  // continuation and the one merge.
  const carryOn: CarryOn = (answer, verdict, answered, answerRecorded) =>
    withCarryOn(store, definition, options, via, answer, verdict, answered, answerRecorded);

  // 1. Load run — #729 PR-0 (A-9): through the one snapshot constructor; its reading — the store's,
  // taken before the load (#715 (b)) — is the instant this call judges the question at. #729 CW-1b
  // part 2: `loaded` is the store's snapshot, its lease facts included.
  let loaded: Snapshot;
  try {
    // With the files read that a newer version lists: the reply shows the next step's prompt.
    loaded = await keepNewTexts(
      store,
      definition,
      await loadSnapshot(store, options.runId),
      options.registry,
      undefined,
      false,
    );
  } catch (err) {
    // decision C168: a run this answer cannot read gets the reply its siblings give it.
    return errorEnvelope('submit_gate', options.runId, 0, runReadError(err));
  }
  openWindow(window, loaded);
  const { record: run, at: now } = loaded;
  // #729 PR-0 (P-3): the question as this call read it, before any wait — its deadline is the
  // `expiry` a not-recorded answer's outcome names.
  const readExpiresAt =
    run.pending_gate?.gate_id === options.gateId ? run.pending_gate.expires_at : undefined;
  // #729 PR-0 (D3 A-6): an answer's refusal, judged on the record a settle returned — #715 (b)
  // (D6-17): at that settle's own reading.
  // #729 CW-1b part 2: judged on the store's snapshot, its lease facts included.
  const answerRefusal = (on: Snapshot): Unavailable | undefined => {
    const admission = admitWay('respond', on, waysContext(store, definition, options.registry), {
      run_id: options.runId,
      gate_id: options.gateId,
      choice: options.choice,
    });
    return 'ok' in admission ? undefined : admission;
  };

  // issue #279 (increment 2, PR-D, Deliverable 1b): the answer settles atomically against FRESH
  // state via the store's own settleStep — settle_gate's own predicate arms decide it. #715 (b): the
  // one path (the legacy dormancy fallback is gone with `settleStep` required).
  {
    const respondedAt = now;
    // Evidence rule (design record §6 lens-3 S2): built from the PRE-READ `pending_gate` IFF it
    // matches options.gateId — else `[]` (the arm can never APPLY against a non-matching fresh
    // read either, so an empty evidence array is inert there; a matching pre-read is guaranteed
    // fresh enough to be correct on `applied: true`, since gate_id is a per-attempt-minted UUID
    // that can never "come back" once resolved/absent).
    const gateResponseEvidence: EvidenceSnapshot[] =
      run.pending_gate !== undefined && run.pending_gate.gate_id === options.gateId
        ? [
            buildGateResponseSnapshot(
              definition,
              run.pending_gate,
              options.choice,
              respondedAt,
              options.respondedBy,
              answerEntryFactsOf(options),
            ),
          ]
        : [];
    // Gap 3, unit 1a: a gated step with `remember:` stamps its answer's entry, with the choice; the
    // entry written when its gate opened is never stamped. Its warning goes only on the applied reply.
    const remembered = withRememberedStamp(
      definition,
      run.pending_gate?.step_name,
      gateResponseEvidence,
      run,
    );
    const delta: SettleGateDelta = {
      kind: 'settle_gate',
      gateId: options.gateId,
      choice: options.choice,
      ...(options.respondedBy !== undefined ? { respondedBy: options.respondedBy } : {}),
      ...(options.claimToken !== undefined ? { claimToken: options.claimToken } : {}),
      // #603 A3a: the sender the channel evidence names, judged inside the write.
      ...(options.channelEvidence !== undefined
        ? {
            sender: {
              user: options.channelEvidence.user,
              forms: options.channelEvidence.forms ?? [options.channelEvidence.user],
            },
          }
        : {}),
      ...(options.projectAnswerers !== undefined
        ? { projectAnswerers: options.projectAnswerers }
        : {}),
      evidence: remembered.entries,
    };

    let result: StoreSettlement;
    try {
      result = await store.settleStep(options.runId, delta, definition);
    } catch (err) {
      // Thrown infra errors (design record §6: "thrown infra errors ALSO keep the :3563-3581
      // shape").
      const e =
        err instanceof WorkflowError
          ? err
          : new WorkflowError('Failed to persist gate response', {
              code: 'ENGINE_STORE_FAILED',
              category: 'ENGINE',
              agentAction: 'stop',
              retryable: false,
            });
      return judgedOn(
        errorEnvelope(
          run.pending_gate?.step_name ?? 'submit_gate',
          options.runId,
          run.version,
          e,
          `Failed to persist gate response.`,
          run.run_phase,
        ),
        loaded,
      );
    }

    if (!result.applied) {
      switch (result.reason) {
        case 'already_settled': {
          // Calm ok envelope stating the resolution already committed (same choice) — never
          // report_to_user. Drain: on already_settled ∧ pending ledger entries non-empty — hand-
          // rolled here (buildAlreadySettledEnvelope is ExecuteStepOptions-shaped, not reusable at
          // this call site) — recovers a crashed-drain RESOLVE on a duplicate submit (design record
          // §6 row 2, the buildAlreadySettledEnvelope drain-on-NOOP pattern reused verbatim).
          const stepName = findGateStepName(result.run, options.gateId) ?? 'submit_gate';
          // #715 (b) (D6-17): the snapshot of the write `noopRun` comes from — the settle's, or the
          // drain's (#729 CW-1b part 2: its lease facts included); `noopRun` is set only through
          // `holdNoop`.
          let noopSnap = settledSnapshot(result);
          let noopRun = noopSnap.record;
          const holdNoop = (next: Snapshot): void => {
            noopSnap = next;
            noopRun = next.record;
          };
          let noopDrainWarnings: string[] = [];
          const hasPending = Object.values(noopRun.finalizer_ledger ?? {}).some(
            (e) => e.status === 'pending',
          );
          if (hasPending) {
            try {
              const drainOutcome = await drainFinalizers(
                store,
                definition,
                options.registry,
                options.runId,
                options.driver,
              );
              holdNoop(drainOutcome.snapshot);
              noopDrainWarnings = drainOutcome.warnings;
            } catch (err) {
              noopDrainWarnings = [
                `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
              ];
            }
          }
          return carryOn(
            {
              command: stepName,
              run_id: options.runId,
              run_version: noopRun.version,
              status: 'ok',
              data: {},
              evidence: [],
              warnings: mergeWarnings([], ...noopDrainWarnings),
              errors: [],
              // issue #625: when it was the gate's EXPIRY that settled it (the attending-process
              // timer, `realm run drain --expired --force` or the listen sweeper enacted it before
              // this answer arrived), this answer was not recorded either — the same typed fact the
              // expiry reply carries. A person's replayed answer never carries it. No `guards`
              // here: the write that enacted the expiry reported its own.
              ...(gateSettledByTimeout(noopRun, stepName)
                ? { answer_recorded: false as const }
                : {}),
              // #729 PR-0 (A-16, T-19): this answer was not recorded — a repeat of the recorded
              // choice, or the choice the question's expiry recorded; `outcome` says which.
              ...(() => {
                const outcome = outcomeOf(noopRun, stepName, readExpiresAt, true, options.choice);
                return outcome !== undefined ? { outcome } : {};
              })(),
              // decision C171: when the question's expiry recorded that choice, the hint says so — the
              // sentence a late answer of that choice gets (and `realm run respond` prints); decision
              // C185: while the run goes on, the door's sentence says what it owes (`names_next`).
              context_hint: gateSettledByTimeout(noopRun, stepName)
                ? LATE_SAME_CHOICE_SENTENCE
                : `Gate '${options.gateId}' was already resolved with choice '${options.choice}' — no action was taken.`,
              run_phase: noopRun.run_phase,
              reply_kind: 'ok',
              ...waysOf(store, definition, noopSnap, options.registry, options.disclosure),
              ...(gateSettledByTimeout(noopRun, stepName) && !noopRun.terminal_state
                ? { names_next: true as const }
                : {}),
            },
            result.gateClaim,
            noopSnap,
            !gateSettledByTimeout(noopRun, stepName),
          );
        }
        case 'gate_choice_conflict': {
          const stepName = findGateStepName(result.run, options.gateId);
          // decision C178: when the question's expiry recorded the winning choice, the refusal says
          // so — the words and `resolved_by` the call that carried the expiry out gives — whichever
          // call carried it out.
          const byTimeout = gateSettledByTimeout(result.run, stepName);
          const err = new WorkflowError(
            `Gate '${options.gateId}' was ${byTimeout ? 'settled by timeout' : 'already resolved'} with choice '${result.winningChoice}' ` +
              `— your choice '${options.choice}' was not recorded.`,
            {
              code: 'STATE_BLOCKED',
              category: 'STATE',
              agentAction: 'report_to_user',
              retryable: false,
              // #729 PR-0 (Amendment 11): the winning choice and who settled it are `outcome`'s.
              details: { runId: options.runId, gateId: options.gateId },
            },
          );
          // issue #625 PR-2a (decision C9): someone else settled the question and the run moved on —
          // the refusal names what the run owes now. Decision C135: the person's answer was not
          // recorded, so `report_to_user` stays, and the door's sentence after the hint says what the
          // run owes, as the on-time answer's does (`names_next`); the ways are the run's.
          const conflictReply = errorEnvelope(
            stepName ?? 'submit_gate',
            options.runId,
            result.run.version,
            err,
            err.message,
            result.run.run_phase,
          );
          const conflictOutcome =
            stepName !== undefined
              ? outcomeOf(result.run, stepName, readExpiresAt, true, options.choice)
              : undefined;
          // #729 PR-6a (B2; #729 comment 6237959686 item 15): the refusal is the one admission's
          // verdict on the record the settle returned — `question_settled` while the run goes on,
          // `run_ended` once it has ended; `outcome` names the winner either way.
          const conflictRefusal = answerRefusal(settledSnapshot(result));
          const conflictWithNext: EngineReply = {
            ...conflictReply,
            ...waysOf(
              store,
              definition,
              settledSnapshot(result),
              options.registry,
              options.disclosure,
            ),
            ...(result.run.terminal_state ? {} : { names_next: true as const }),
            ...(conflictOutcome !== undefined ? { outcome: conflictOutcome } : {}),
            ...(conflictRefusal !== undefined ? { refusal: conflictRefusal } : {}),
          };
          // issue #625: see `already_settled` above — a gate its expiry settled.
          return byTimeout ? { ...conflictWithNext, answer_recorded: false } : conflictWithNext;
        }
        case 'choice_not_eligible': {
          // VALIDATION_INPUT_SCHEMA envelope — the shape the deleted legacy path's step 4 built.
          const stepName = result.run.pending_gate!.step_name; // the arm only reaches this check
          // when fresh.pending_gate.gate_id === gateId, so this is reliably the live gate's step.
          const expected = (result.choices ?? []).join(', ');
          const err = new WorkflowError(
            `Choice '${options.choice}' is not valid. Expected one of: ${expected}`,
            {
              code: 'VALIDATION_INPUT_SCHEMA',
              category: 'VALIDATION',
              agentAction: 'report_to_user',
              retryable: false,
            },
          );
          return judgedOn(
            errorEnvelope(
              stepName,
              options.runId,
              result.run.version,
              err,
              `Invalid choice '${options.choice}' for gate '${stepName}'.`,
              result.run.run_phase,
            ),
            settledSnapshot(result),
          );
        }
        case 'answerer_mismatch': {
          // #603 A3a: the sender is not one the question lets answer — nothing was written and the
          // question is still open. The facts: the names that may answer, as written, and the sender.
          const allowed = result.allowed ?? [];
          const sender = result.sender ?? '';
          const err = new WorkflowError(
            `The answer was not recorded: '${sender}' is not one of the names that may answer gate ` +
              `'${options.gateId}' (${allowed.join(', ')}). The question is still open.`,
            {
              code: 'STATE_ANSWERER_MISMATCH',
              category: 'STATE',
              agentAction: 'report_to_user',
              retryable: false,
              facts: { allowed, sender },
            },
          );
          return judgedOn(
            errorEnvelope(
              result.run.pending_gate!.step_name, // the arm only refuses on the open gate
              options.runId,
              result.run.version,
              err,
              err.message,
              result.run.run_phase,
            ),
            settledSnapshot(result),
          );
        }
        case 'gate_mismatch': {
          // issue #625 PR-2a (decisions C103, C117, C118): the question that IS open is named — by
          // its answer in `next_actions` and in the hint — read at this call's clock, so a question
          // whose time is up offers `advance_run`, never an answer that could not be recorded; the
          // routing is C94's rule.
          // #729 PR-0 (D-8 row 6): its own action word is fixed (`report_to_user`); the refusal
          // (`gate_not_open`, the open gate) and its remedy — the open question's answer, what
          // carries out its expiry, or reading the run — ride the reply.
          const err = new WorkflowError(
            `Gate '${options.gateId}' is not the open gate and matches no committed resolution.`,
            {
              code: 'STATE_BLOCKED',
              category: 'STATE',
              agentAction: 'report_to_user',
              retryable: false,
              details: { runId: options.runId, gateId: options.gateId },
            },
          );
          return gateMismatchReply(
            errorEnvelope(
              'submit_gate',
              options.runId,
              result.run.version,
              err,
              err.message,
              result.run.run_phase,
            ),
            waysOf(
              store,
              definition,
              settledSnapshot(result),
              options.registry,
              options.disclosure,
            ),
            answerRefusal(settledSnapshot(result)),
          );
        }
        case 'run_terminal': {
          // Composed cancelled-predicate (design record §5 D-4/§11 N10): any gate_cancelled_by_abort
          // skip detail ⇒ the cancelled variant ("your choice was NOT recorded" + cause) — bound by
          // gate_id equality once that field is populated (PR-D+), else by presence alone (pre-PR-D
          // records, N10). No match ⇒ the zombie/grandfathered variant + the resume-clears/purge
          // pointer.
          const cancelEntry = Object.entries(result.run.skip_details ?? {}).find(
            ([, d]) => d.kind === 'gate_cancelled_by_abort',
          );
          const cancelDetail = cancelEntry?.[1] as
            { kind: 'gate_cancelled_by_abort'; gate_id?: string } | undefined;
          const isCancelledMatch =
            cancelEntry !== undefined &&
            (cancelDetail!.gate_id === undefined || cancelDetail!.gate_id === options.gateId);
          if (isCancelledMatch) {
            const [cancelledStep] = cancelEntry!;
            const abortedBy = result.run.aborted_at?.step_id;
            const err = new WorkflowError(
              `Gate '${options.gateId}' on '${cancelledStep}' was cancelled when ` +
                `'${abortedBy ?? 'another step'}' aborted the run — your choice was NOT recorded.`,
              {
                code: 'STATE_RUN_TERMINAL',
                category: 'STATE',
                agentAction: 'report_to_user',
                retryable: false,
                details: {
                  runId: options.runId,
                  run_phase: result.run.run_phase,
                  gate_id: options.gateId,
                  step_name: cancelledStep,
                  ...(abortedBy !== undefined ? { aborted_by: abortedBy } : {}),
                },
              },
            );
            // #729 PR-0 (Amendment 6): the gate cancelled by the abort is the answer's outcome.
            const cancelOutcome = outcomeOf(
              result.run,
              cancelledStep,
              readExpiresAt,
              true,
              options.choice,
            );
            return judgedOn(
              {
                ...errorEnvelope(
                  cancelledStep,
                  options.runId,
                  result.run.version,
                  err,
                  err.message,
                  result.run.run_phase,
                ),
                ...(cancelOutcome !== undefined ? { outcome: cancelOutcome } : {}),
              },
              settledSnapshot(result),
            );
          }
          // #729 PR-6a (B2 (3); PR6-R-20): an answer after an `on_expiry: abort` that another call
          // carried out — the question's step is the one whose `gate_expired` skip bears this gate.
          // The reply says what the question met (`outcome`: its expiry, no choice; `expiry` only
          // when this call's read still held the open question) and that the answer was not
          // recorded, as the reply of the call that carried the abort out says.
          const expiredStep = Object.entries(result.run.skip_details ?? {}).find(
            ([, d]) => d.kind === 'gate_expired' && d.gate_id === options.gateId,
          )?.[0];
          const expiredOutcome =
            expiredStep !== undefined
              ? outcomeOf(result.run, expiredStep, readExpiresAt, true, options.choice)
              : undefined;
          // Zombie/grandfathered variant — the #282 class: a terminal record may still carry a
          // stale pending_gate (never cleared), which is the best-effort step label here.
          const zombieStep = result.run.pending_gate?.step_name ?? 'submit_gate';
          // decision C170: the way out the refusal names is true for the run's kind of ending.
          // #625 A1b-1: the sentence of how it ended, except where the time limit's own words say it.
          const err = new WorkflowError(
            answerRefusalOnEndedRun(
              result.run,
              definition,
              result.at,
              expiredOutcome === undefined,
            ),
            {
              code: 'STATE_RUN_TERMINAL',
              category: 'STATE',
              agentAction: 'report_to_user',
              retryable: false,
              details: { runId: options.runId, run_phase: result.run.run_phase },
            },
          );
          const zombieReply = errorEnvelope(
            zombieStep,
            options.runId,
            result.run.version,
            err,
            err.message,
            result.run.run_phase,
          );
          return judgedOn(
            expiredOutcome !== undefined
              ? { ...zombieReply, outcome: expiredOutcome, answer_recorded: false }
              : zombieReply,
            settledSnapshot(result),
          );
        }
        default:
          // gate_open_wait/already_open/already_released/choice_not_eligible's siblings and every
          // other kind's own reason are unreachable here — settle_gate never returns them (design
          // record §7).
          throw new Error(
            `submitHumanResponse: unreachable settle_gate refusal reason '${result.reason}'`,
          );
      }
    }

    // #715 (b) (D6-9, D6-30, D6-61): a late answer — the question was due at the write's reading and
    // its frozen expiry was enacted IN THIS WRITE (one write, one `at`). The answer was not recorded;
    // the reply is the expiry's, composed from the enactment this write returned.
    if (result.lateAnswer !== undefined) {
      return composeExpiredGateEnvelope(
        store,
        definition,
        options.registry,
        options.driver,
        result.lateAnswer.gateId,
        result.lateAnswer.choice,
        result.at,
        result,
        { verdict: result.lateAnswer.gateClaim },
        via,
        result.lateAnswer.expiresAt,
        options.disclosure,
        carryOn,
      );
    }

    // applied: true. Reliable step name: the pre-read's pending_gate.step_name (guaranteed
    // correct whenever `applied` is true — see the evidence-rule comment above).
    const resolvedGateStepName = run.pending_gate!.step_name;

    // Drain: on transitioned OR (already_settled ∧ pending ledger entries non-empty) — hand-rolled
    // (buildAlreadySettledEnvelope is ExecuteStepOptions-shaped, not reusable here). `applied:
    // true` never reaches the already_settled leg, so only the `transitioned` disjunct applies at
    // THIS call site (design record §6 row 2).
    // #715 (b) (D6-17): the snapshot of the write `finalRun` comes from — its own, or the drain's
    // (#729 CW-1b part 2: its lease facts included); `finalRun` is set only through `holdFinal`.
    let finalSnap = settledSnapshot(result);
    let finalRun = finalSnap.record;
    const holdFinal = (next: Snapshot): void => {
      finalSnap = next;
      finalRun = next.record;
    };
    let drainWarnings: string[] = [];
    if (result.transitioned) {
      try {
        const drainOutcome = await drainFinalizers(
          store,
          definition,
          options.registry,
          options.runId,
          options.driver,
        );
        holdFinal(drainOutcome.snapshot);
        drainWarnings = drainOutcome.warnings;
      } catch (err) {
        drainWarnings = [
          `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
        ];
      }
    }

    const defaultedStepsDurabilityWarning =
      finalRun.defaulted_steps !== undefined &&
      finalRun.defaulted_steps.length > 0 &&
      !persistsField(store, 'defaulted_steps')
        ? 'run-level defaultedness marker (defaulted_steps) not durable on this store'
        : undefined;

    // #729 PR-0 (Table rows 20–26, 32): what happened; the way on is the door's sentence after it.
    const migratedOrientation = finalRun.terminal_state
      ? `Run completed (phase: '${finalRun.run_phase}').`
      : `Gate '${resolvedGateStepName}' resolved with choice '${options.choice}'.`;

    // issue #625: the answer's own write settled every guard the answer made eligible, so no guard
    // is left "eligible, to be decided by some later call" — the reply lists them in `guards`, and
    // when one ended the run it names that guard (`ended_by`) and says the guard's sentence.
    // (#279's "guard now eligible — converges at the next drive" advisory is removed with the
    // state it described.)
    // decision C205: an answer whose guards ended the run with a failed step `realm run resume`
    // takes says the way back in.
    return carryOn(
      withResumeOffer(
        withCascadedGuards(
          {
            command: resolvedGateStepName,
            run_id: options.runId,
            run_version: finalRun.version,
            status: 'ok',
            data: { ...run.pending_gate!.preview, choice: options.choice },
            evidence: [],
            warnings: mergeWarnings(
              [],
              ...drainWarnings,
              defaultedStepsDurabilityWarning,
              remembered.warning,
            ),
            errors: [],
            context_hint: migratedOrientation,
            run_phase: finalRun.run_phase,
            reply_kind: 'ok',
            ...waysOf(store, definition, finalSnap, options.registry, options.disclosure),
            names_next: true,
            ...(finalRun.defaulted_steps?.length
              ? { defaulted_steps: finalRun.defaulted_steps }
              : {}),
          },
          result,
        ),
        finalRun,
        definition,
      ),
      result.gateClaim,
      finalSnap,
      true,
    );
  }
}

/**
 * Evaluates a guard step for `advanceRun`'s guard loop.
 *
 * Guard steps are never claimed via claimStep and never called by an agent. Since issue #625 a
 * guard is normally settled by the store write that makes it eligible (the settlement cascade,
 * `applySettlement` with `cascadeGuards`), so `advanceRun` reaches this function only for a guard
 * that is still eligible on the record it reads: a guard that was already eligible when the run
 * was created or resumed (#715 (b): every store declares `settleStep`). This function evaluates all
 * abort_unless conditions and returns an updated RunRecord:
 *
 * - PASS: guard in completed_steps, run continues.
 * - ABORT: guard in skipped_steps, terminal_state=true, aborted_at set.
 * - RESOLUTION_ERROR: guard in failed_steps, terminal_state=true, evidence with error.
 *
 * The caller is responsible for persisting the returned RunRecord via store.update.
 */
async function executeGuardStep(
  stepName: string,
  stepDef: StepDefinition,
  definition: WorkflowDefinition,
  run: RunRecord,
  // #715 (b) (A.9): the guard's evidence instant — an EVENT on the store's clock, read by the caller
  // (this function stays pure); the `settle_guard` write folds it into its reading.
  evaluatedAt: Date,
): Promise<RunRecord> {
  // issue #625: ONE evaluation. The conditions, their outcome and the guard's evidence entry come
  // from `buildGuardDelta` (settlement.ts) — the same pure function the settlement cascade calls
  // when a store's own `settleStep` settles a guard — so the chain and the cascade cannot decide
  // one guard two ways. What stays here is the seal built from that evaluation, which the caller
  // reads the outcome and the evidence from (#715 (b): the store's `settleStep` writes it).
  const evaluated = buildGuardDelta(stepName, definition, run, evaluatedAt, run.version);
  const evidenceEntry = evaluated.evidence;

  if (evaluated.outcome === 'resolution_error') {
    // Authoring error — a path in abort_unless could not be resolved.
    // The guard goes in failed_steps; its evidence entry carries the error.
    const unresolvablePath = evaluated.resolutionError!.unresolvable_path;

    const withFailed: RunRecord = {
      ...run,
      evidence: [...run.evidence, evidenceEntry],
      failed_steps: [...run.failed_steps, stepName],
    };
    const resolutionErrorPropagated = propagateSkips(withFailed, definition);
    const withSkipped: RunRecord = {
      ...withFailed,
      skipped_steps: resolutionErrorPropagated.skipped,
      skip_details: resolutionErrorPropagated.details,
    };
    // issue #373 — twin of settlement.ts's guard seal. The overlay is DEFENSIVE once evidence
    // carries the path (issue #373 correction, the `error` above); kept against caller-shaped
    // evidence that arrives without it.
    const guardPath = `unresolvable path '${unresolvablePath}'`;
    return {
      ...withSkipped,
      terminal_state: true,
      // issue #367: the arm sits BESIDE #373's rendered sentence, never inside it.
      sealed_by: { arm: 'guard_resolution_error', step: stepName },
      terminal_reason:
        new Set(withSkipped.failed_steps).size > 1
          ? renderFailCause(
              withSkipped.failed_steps,
              failureMessagesWithOverlay(evidenceToday(withSkipped), stepName, guardPath),
            )
          : `Guard step '${stepName}' failed: ${guardPath}`,
    };
  }

  if (evaluated.outcome === 'pass') {
    // All conditions true — guard passed, run continues.
    const withCompleted: RunRecord = {
      ...run,
      evidence: [...run.evidence, evidenceEntry],
      completed_steps: [...run.completed_steps, stepName],
    };
    const guardPassPropagated = propagateSkips(withCompleted, definition);
    const withSkipped: RunRecord = {
      ...withCompleted,
      skipped_steps: guardPassPropagated.skipped,
      skip_details: guardPassPropagated.details,
    };
    const isComplete =
      isWorkflowComplete(withSkipped, definition) ||
      (withSkipped.in_progress_steps.length === 0 &&
        findEligibleSteps(definition, withSkipped).length === 0 &&
        findEligibleGuardSteps(definition, withSkipped).length === 0);
    // issue #367: the stamp lives INSIDE the isComplete arm ONLY — a non-terminal guard pass must
    // never carry a seal.
    return isComplete
      ? {
          ...withSkipped,
          terminal_state: true,
          sealed_by: { arm: 'guard_pass_complete', step: stepName },
          terminal_reason: 'Workflow completed.',
        }
      : { ...withSkipped, terminal_state: false };
  }

  // Guard fired — one or more conditions false; abort the run.
  const withGuardSkipped: RunRecord = {
    ...run,
    evidence: [...run.evidence, evidenceEntry],
    // Guard that aborted goes into skipped_steps (not completed or failed).
    skipped_steps: [...run.skipped_steps, stepName],
  };
  // Propagate skips for any downstream steps that can no longer fire. The merge below is
  // load-bearing (issue #111) — it preserves any cascade details for OTHER now-unreachable
  // steps alongside this guard's own guard_abort tag.
  const guardAbortPropagated = propagateSkips(withGuardSkipped, definition);
  const withAllSkipped: RunRecord = {
    ...withGuardSkipped,
    skipped_steps: guardAbortPropagated.skipped,
    skip_details: { ...guardAbortPropagated.details, [stepName]: { kind: 'guard_abort' } },
  };
  return {
    ...withAllSkipped,
    terminal_state: true,
    // issue #367: same object literal as the terminal flip. terminal_reason stays ABSENT here (a
    // guard abort is the one reason-less seal) — the phase now derives from the arm, and
    // `aborted_at` is asserted congruent rather than consulted.
    sealed_by: { arm: 'guard_abort', step: stepName },
    aborted_at: {
      step_id: stepName,
      conditions: evaluated.abort!.conditions,
      ...(stepDef.abort_message !== undefined ? { abort_message: stepDef.abort_message } : {}),
    },
  };
}

/** Every currently-`'pending'` finalizer in `run`'s ledger, ascending by rank — the order the
 *  drain loop below consumes (design record §6). */
function pendingByRank(run: RunRecord): string[] {
  return Object.entries(run.finalizer_ledger ?? {})
    .filter(([, e]) => e.status === 'pending')
    .sort(([, a], [, b]) => a.rank - b.rank)
    .map(([name]) => name);
}

/** Bounded retry count for `mark_finalizer` on a thrown `STATE_RUN_BUSY` (design record §6: "bounded
 *  retry on thrown STATE_RUN_BUSY"). Small and fixed — lock contention self-heals quickly; this is
 *  not a backoff schedule, just enough attempts to ride out a transient contender. */
const DRAIN_MARK_BUSY_RETRIES = 3;

/**
 * Drains a run's pending finalizers, the lowest-ranked first, re-reading the record after every
 * settle, lease or mark.
 * Drains the
 * LOWEST-ranked pending finalizer, re-reading the record returned by the LAST settle/lease/mark at
 * every step — NEVER a pass-start snapshot (the DRAIN_REREADS_LEDGER pin: a snapshot taken once at
 * the top of this function would go stale the instant the first lease/mark commits, silently
 * reintroducing exactly the kind of pre-commit assumption #279 exists to eliminate).
 *
 * Lives here (not in settlement.ts) so the module-private `withTimeout`/`callHandler` — shared
 * with the step dispatch above — are reused without exporting them; `settlement.ts` stays
 * pure/no-I/O (design record §7 CS-purity).
 *
 * Registry pre-check: an absent handler leaves the entry pending and discloses why, rather than
 * burning it (leasing it, failing the call, and marking it 'failed' would destroy the "recoverable
 * on a capable runner" property a still-pending entry carries). Rank-monotonic: a pass HALTS at the
 * first entry it cannot lease/execute, so a lower-ranked absent-handler or held-lease entry
 * withholds every higher-ranked (later) finalizer behind it (R11) — this is deliberate: rank order
 * is a DELIVERY order guarantee, not just a preference.
 *
 * `not_eligible` at lease OR mark time is a contract violation (an unknown finalizer id — mintFresh
 * only ever mints real workflow finalizer names) and aborts the pass LOUD (throws), distinct from
 * `ledger_not_pending` at lease time, which ADVANCES (someone else already resolved it). A
 * non-BUSY infra throw from `mark_finalizer` also aborts loud, with the remaining-pending list in
 * the message. The executed-but-not-recorded warning (three reasons: `lease_lost`,
 * `ledger_not_pending`-AFTER-execution, `run_not_terminal`) halts the pass rather than continuing —
 * each of those three reasons refuses the mark WITHOUT mutating the ledger entry's `'pending'`
 * status, so continuing would re-select the SAME entry next iteration (an infinite loop); halting
 * is the only forward-progress-safe response until an operator or a later terminal edge resolves it.
 * @public
 */
export async function drainFinalizers(
  store: RunStore,
  definition: WorkflowDefinition,
  registry: ExtensionRegistry | undefined,
  runId: string,
  // issue #625 (holder slice): the program whose code and credentials run the cleanup steps this
  // pass leases — stamped as `driven_by` on their entries. With a malformed value the call
  // REJECTS, before the store is read (the admission step's host tier).
  driver?: Attributed,
): Promise<{
  run: RunRecord;
  /** #715 (b): the reading of the write (or load) `run` comes from — the instant to judge it at. */
  at: Date;
  /** #729 CW-1b part 2: `run` at `at`, as the store returned it, with its lease facts. */
  snapshot: Snapshot;
  warnings: string[];
  leftPending: string[];
  attempted: string[];
  /**
   * The same, for the finalizers this drain ran.
   * @beta
   */
  replaced_built_ins?: Array<{ step: string; kind: 'handler' | 'adapter'; name: string }>;
}> {
  admitEntry('drainFinalizers', {
    store,
    storeKind: 'run store',
    registry,
    driver,
    parts: { definition, registry, runId },
  });
  // .bind(store): a bare `store.settleStep` reference loses its `this` binding — the store's own
  // method body (e.g. JsonFileStore's `this.ensureDir()`/`this.filePath()`) would throw on
  // `this === undefined` once called through the detached reference below.
  const warnings: string[] = [];
  // issue #558 PR-C: the NAMES behind the "left pending — handler not available" warning, so a
  // surface can name the per-finalizer escape (`--void <name>`) instead of re-offering itself.
  // ONE source — the warning text below is derived from the same push.
  const leftPending: string[] = [];
  // issue #558 PR-C: every finalizer this pass LEASED (whatever its outcome). A pass with an empty
  // `attempted` AND an empty `leftPending` ran nothing and had nothing to run — the abandoned-run
  // case, where a surface must not claim a drain happened.
  const attempted: string[] = [];
  // #729 CW-1b part 2: the run as the store last returned it (its lease facts included); `run` and
  // `at` are set only through `hold`, from it.
  let snap = await store.get(runId);
  let { record: run, at } = snap;
  const hold = (next: Snapshot): void => {
    snap = next;
    ({ record: run, at } = next);
  };
  // #828 unit 3b: the entries this drain's marks append start here — the record as its first read
  // found it (evidence is only appended, R8).
  const evidenceBefore = run.evidence.length;

  for (;;) {
    const pending = pendingByRank(run);
    if (pending.length === 0) break;
    const finalizerName = pending[0]!;
    const stepDef = definition.steps[finalizerName];
    const handlerName = stepDef?.handler;
    const handler = handlerName !== undefined ? registry?.getHandler(handlerName) : undefined;

    // Registry pre-check — never burn an absent handler; rank-monotonic HALT (R11).
    if (stepDef === undefined || handlerName === undefined || handler === undefined) {
      // issue #558 PR-C: the pass HALTS here (rank-monotonic, R11) — so the finalizers behind this
      // one are ALSO left pending, and a surface that named only `pending[0]` would send the
      // operator round the loop once per finalizer. Carry the WHOLE remaining set.
      leftPending.push(...pending);
      warnings.push(
        stepDef === undefined
          ? `finalizer '${finalizerName}' left pending — not declared by the workflow definition (nothing can run it; void it)`
          : `finalizer '${finalizerName}' left pending — handler not available on this surface`,
      );
      // walk 2: ONE warning for the halted-on finalizer read as "the others were handled" — every
      // finalizer behind it gets its own line, with the reason it was never reached.
      for (const behind of pending.slice(1)) {
        warnings.push(
          definition.steps[behind] === undefined
            ? // walk 3: "behind in rank order" understated a finalizer that can never run anyway.
              `finalizer '${behind}' left pending — not declared by the workflow definition (nothing can run it; void it); it also sits behind '${finalizerName}' in rank order`
            : `finalizer '${behind}' left pending — behind '${finalizerName}' in rank order (the pass halts there)`,
        );
      }
      break;
    }

    const leaseToken = crypto.randomUUID();
    const leaseSeconds = stepDef.timeout_seconds ?? DRAIN_CEILING_SECONDS;
    const leaseResult: StoreSettlement = await store.settleStep(
      runId,
      { kind: 'lease_finalizer', finalizer: finalizerName, leaseToken, leaseSeconds },
      definition,
    );
    if (!leaseResult.applied) {
      if (leaseResult.reason === 'lease_held' || leaseResult.reason === 'rank_blocked') {
        hold(settledSnapshot(leaseResult));
        // F12 (review G7-13): the pass halts at another drainer's lease — said, with what the record
        // shows (the lease's deadline), never that the drainer is alive or dead. Not in `leftPending`:
        // its escape is to wait, never to void a step another drainer may be running.
        const deadline = run.finalizer_ledger?.[finalizerName]?.lease_deadline;
        if (leaseResult.reason === 'lease_held' && deadline !== undefined) {
          warnings.push(`finalizer '${finalizerName}' left pending — ${heldLeaseWords(deadline)}`);
        }
        break; // HALT the pass — a peer holds this lease, or a lower rank is still pending.
      }
      if (leaseResult.reason === 'ledger_not_pending') {
        hold(settledSnapshot(leaseResult));
        continue; // ADVANCE — a peer already resolved this entry.
      }
      // not_eligible — unknown finalizer id; a contract violation (mintFresh never mints one).
      throw new Error(
        `drainFinalizers: lease refused '${leaseResult.reason}' for finalizer '${finalizerName}' ` +
          `on run '${runId}' — remaining pending: ${pendingByRank(leaseResult.run).join(', ')}`,
      );
    }
    hold(settledSnapshot(leaseResult));
    // (#715 (b): `at` is set at the lease, just above, and again at the mark below — every path from
    // here assigns it at the mark or throws.)
    // issue #558 PR-C: the lease APPLIED — this finalizer is attempted from here on, whatever the
    // handler returns (completed / failed / executed-but-unrecorded).
    attempted.push(finalizerName);

    // callHandler under withTimeout, OUTSIDE any critical section (the store's CS ends the
    // instant the lease-apply write above returned).
    // #715 (b) (A.9): the handler's start and end are EVENT instants on the store's clock, read when
    // the work starts and ends (folded into the mark's write, never after it).
    const startedAt = store.clock.now();
    const evidenceByStep = buildEvidenceByStep(run);
    const callOptions: ExecuteStepOptions = {
      runId,
      command: finalizerName,
      input: {},
      dispatcher: async () => ({}),
      ...(registry !== undefined ? { registry } : {}),
    };
    let markResult: MarkFinalizerResult;
    let evidenceSnapshot: EvidenceSnapshot;
    // #828 unit 2c: the code this finalizer's attempt chooses, set by callHandler's own lookup.
    const chosen = chosenCodeSlot(codeRequirementForStep(finalizerName, stepDef, definition));
    try {
      const callResult = await withTimeout(
        (signal) => callHandler(stepDef, callOptions, run, evidenceByStep, chosen, signal),
        leaseSeconds * 1000,
        finalizerName,
      );
      if (callResult.kind === 'abort') {
        markResult = 'failed';
        evidenceSnapshot = {
          ...captureEvidence({
            definition,
            stepId: finalizerName,
            ...(driver !== undefined ? { drivenBy: driver } : {}),
            startedAt,
            completedAt: store.clock.now(),
            input: {},
            output: { aborted: true, abort_message: callResult.message },
            error: `Finalizer '${finalizerName}' returned abort: ${callResult.message}`,
            ...(chosen.code !== undefined ? { codeSource: chosen.code } : {}),
          }),
          // Q1 (#592) unit a: the handler declared the cleanup cannot be done — a person must act.
          // A cleanup step is never retried.
          error_code: 'ENGINE_HANDLER_FAILED',
          error_category: 'ENGINE',
          agent_action: 'report_to_user',
          stop_reason: 'no_retry_policy',
        };
      } else {
        markResult = 'completed';
        evidenceSnapshot = captureEvidence({
          definition,
          stepId: finalizerName,
          ...(driver !== undefined ? { drivenBy: driver } : {}),
          startedAt,
          completedAt: store.clock.now(),
          input: {},
          output: callResult.output,
          ...(callResult.kind === 'warn' ? { warn: callResult.message } : {}),
          ...(chosen.code !== undefined ? { codeSource: chosen.code } : {}),
        });
      }
    } catch (err) {
      if (err instanceof StepOutcomeUnknown) {
        // Nothing is recorded, as when this program itself is killed here: the step stays pending
        // under its lease, and the pass halts there.
        const deadline = run.finalizer_ledger?.[finalizerName]?.lease_deadline;
        warnings.push(
          `finalizer '${finalizerName}' left pending — its code stopped ` +
            `(${err.signal ?? `exit ${err.exitCode}`}) before it answered, so realm cannot tell ` +
            `whether it did its work. Check that first. After ${deadline}, to run it again: realm ` +
            `run drain ${runId} --force; if it did its work: realm run drain ${runId} --void ` +
            `${shellWord(finalizerName)}`,
        );
        break;
      }
      markResult = 'failed';
      const message = err instanceof Error ? err.message : String(err);
      evidenceSnapshot = {
        ...captureEvidence({
          definition,
          stepId: finalizerName,
          ...(driver !== undefined ? { drivenBy: driver } : {}),
          startedAt,
          completedAt: store.clock.now(),
          input: {},
          output: {},
          error: `Finalizer '${finalizerName}' failed: ${message}`,
          ...(chosen.code !== undefined ? { codeSource: chosen.code } : {}),
        }),
        // Q1 (#592) unit a: the thrown error's words (`callHandler` wraps an ordinary throw,
        // `withTimeout` throws `STEP_TIMEOUT`); anything else is the engine's own fault. A cleanup
        // step is never retried.
        ...(err instanceof WorkflowError
          ? failureWordsOf(err)
          : ({
              error_code: 'ENGINE_INTERNAL',
              error_category: 'ENGINE',
              agent_action: 'stop',
            } as const)),
        stop_reason: 'no_retry_policy',
      };
    }

    // mark_finalizer — same lease token; bounded retry on a THROWN STATE_RUN_BUSY only.
    let markOutcome: StoreSettlement | undefined;
    for (let attempt = 1; attempt <= DRAIN_MARK_BUSY_RETRIES; attempt++) {
      try {
        markOutcome = await store.settleStep(
          runId,
          {
            kind: 'mark_finalizer',
            finalizer: finalizerName,
            leaseToken,
            result: markResult,
            evidence: evidenceSnapshot,
          },
          definition,
        );
        break;
      } catch (err) {
        const isBusy = err instanceof WorkflowError && err.code === 'STATE_RUN_BUSY';
        if (isBusy && attempt < DRAIN_MARK_BUSY_RETRIES) continue;
        // Non-BUSY infra throw (or BUSY exhausted) ⇒ abort the pass loud, remaining-pending named.
        throw new Error(
          `drainFinalizers: mark_finalizer failed for '${finalizerName}' on run '${runId}' — ` +
            `remaining pending: ${pendingByRank(run).join(', ')}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
    }
    /* istanbul ignore next -- the for-loop above always either assigns markOutcome or throws */
    if (markOutcome === undefined) {
      throw new Error(
        `drainFinalizers: mark_finalizer produced no outcome for '${finalizerName}' on run '${runId}'`,
      );
    }
    if (!markOutcome.applied) {
      if (markOutcome.reason === 'not_eligible') {
        throw new Error(
          `drainFinalizers: mark refused 'not_eligible' for finalizer '${finalizerName}' on run ` +
            `'${runId}' — contract violation (mintFresh never mints an unknown id)`,
        );
      }
      // lease_lost / ledger_not_pending(-after-execution) / run_not_terminal: the handler DID
      // execute, but the outcome could not be durably recorded — the three-reason
      // executed-but-not-recorded warning (design record §6). Halt: none of these three mutate
      // the entry's 'pending' status, so continuing would re-select the SAME entry forever.
      hold(settledSnapshot(markOutcome));
      warnings.push(
        `finalizer '${finalizerName}' executed but its outcome may not have been recorded ` +
          `(${markOutcome.reason}) — it may re-execute at the next terminal edge`,
      );
      break;
    }
    hold(settledSnapshot(markOutcome));
    // result:'failed' is settled too (a recorded terminal outcome for this finalizer) — the loop
    // continues to the next rank regardless of markResult.
  }

  // #828 unit 3b: the finalizers this drain ran whose code replaced a built-in, from the record its
  // last applied mark returned.
  const replaced = replacedBuiltInsOf(evidenceToday(run), evidenceBefore);
  return {
    run,
    at,
    snapshot: snap,
    warnings,
    leftPending,
    attempted,
    ...(replaced.length > 0 ? { replaced_built_ins: replaced } : {}),
  };
}

/** One entry of the chain's `chained_auto_steps` accumulator. */
type ChainedStepEntry = {
  step: string;
  run_phase: string;
  branched_via?: string;
  warnings?: string[];
};

/** How a bare `auto` step got the output it recorded (issue #625 PR-2a, decision C3; F4: the one
 *  vocabulary is `OUTPUT_SOURCES`, in the run record's types). */
export type { OutputSource };

/**
 * The output of a bare `auto` step the ENGINE runs (decision C3): its single `depends_on` step's
 * recorded output (`dependency`); no `depends_on` ⇒ the run's params (`run_params`); else `{}`
 * (`none`). A single dependency with no successful entry (a trigger rule let the step run after
 * its dependency failed or was skipped) also records `none` — there is no output to copy.
 */
export function bareStepOutput(
  definition: WorkflowDefinition,
  run: RunRecord,
  step: string,
): { source: Exclude<OutputSource, 'driven_step'>; output: Record<string, unknown> } {
  const deps = definition.steps[step]?.depends_on ?? [];
  if (deps.length === 0) return { source: 'run_params', output: { ...run.params } };
  if (deps.length === 1) {
    const dep = deps[0]!;
    const evidence = evidenceToday(run);
    for (let i = evidence.length - 1; i >= 0; i--) {
      const entry = evidence[i]!;
      if (entry.step_id === dep && entry.kind !== 'gate_response' && entry.status === 'success') {
        return { source: 'dependency', output: entry.output_summary };
      }
    }
  }
  return { source: 'none', output: {} };
}

/**
 * The options of `executeEngineStep`.
 * @public
 */
export interface ExecuteEngineStepOptions {
  runId: string;
  /** The `auto` step the engine runs. */
  step: string;
  /** The record the step's input is read from (decisions C2, C3). */
  run: RunRecord;
  registry?: ExtensionRegistry;
  traceBufferStore?: TraceBufferStore;
  driver?: Attributed;
  /**
   * The caller, naming itself (decision C151): the call the expiry line names when this call
   * carries out an expired question first. Default `'executeEngineStep'`; `realm agent` passes
   * `'agent'`. With any other value the call REJECTS `VALIDATION_CALLER_INVALID`, naming
   * `executeEngineStep` (decision C155), before anything is read or written (the admission step).
   */
  caller?: EngineStepCaller;
  /** @see ExecuteStepOptions.disclosure */
  disclosure?: DisclosureSet;
}

/**
 * The one way the engine runs an `auto` step it owns: `executeStep` with the engine's own input.
 * For a bare step it applies the core bare-step rule.
 * The advance loop runs every step it picks through this; `realm agent`'s exit for
 * an engine step that cannot run here (decision C23) makes its one attempt through it too, so no
 * host composes an engine step's input itself.
 *
 * It runs ONLY steps whose `execution` is `'auto'` (decision C83). A step of any other kind — an
 * agent step (a driver answers it), a guard (settled by the advance loop and the settlement
 * cascade), a finalizer (run by the drain) — is refused before anything is read or written: the
 * function throws a `WorkflowError` (`ENGINE_INTERNAL`, `agentAction: 'stop'`) whose message names
 * the step and its kind, and the run record is unchanged. A host that names such a step has a
 * wiring defect, the same on every call, so it throws like the admission rule's host tier. A step
 * the definition does not have is left to `executeStep`'s own refusal.
 * @public
 */
export async function executeEngineStep(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteEngineStepOptions,
): Promise<EngineReply> {
  admitEntry('executeEngineStep', {
    store,
    storeKind: 'run store',
    registry: options?.registry,
    driver: options?.driver,
    caller: options?.caller,
    parts: { definition, options },
  });
  // #715 (b) (Amendment 4): the reply carries, privately, the snapshot it was judged on.
  const window: CallWindow = {};
  const reply = await engineStepAs(
    store,
    definition,
    options,
    options.caller ?? 'executeEngineStep',
    window,
  );
  return attachJudged(withReplacedBuiltIns(reply, window));
}

/**
 * {@link executeEngineStep}'s body, after an admission step: `executeEngineStep`'s own (its call
 * names itself, or its caller's word — decisions C151, C155), or that of the `advanceRun` or
 * `executeChain` call whose advance loop runs the step — the step then runs naming that call. The
 * step runs through `executeStep`'s body, which admits nothing again.
 */
async function engineStepAs(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteEngineStepOptions,
  via: EnactedVia,
  // #828 unit 3b: `executeEngineStep`'s window; the advance loop passes none.
  window?: CallWindow,
): Promise<EngineReply> {
  const { step, run } = options;
  // decision C83: the engine runs only its own `auto` steps here — before any read or write.
  const stepDef = definition.steps[step];
  if (stepDef !== undefined && stepDef.execution !== 'auto') {
    const kind =
      stepDef.execution === undefined ? 'no execution' : `execution '${stepDef.execution}'`;
    throw new WorkflowError(
      `executeEngineStep runs only 'auto' steps: step '${step}' has ${kind}, and the engine does not run it this way. Nothing was read or written.`,
      {
        code: 'ENGINE_INTERNAL',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
        stepId: step,
        details: { step, execution: stepDef.execution ?? null },
      },
    );
  }
  const stepOptions: ExecuteStepOptions = {
    runId: options.runId,
    command: step,
    input: engineStepInput(definition, run, step),
    // decision C3: a bare step the engine runs records its dependency's output (or the run's
    // params, or nothing) — never a copy of what some caller's dispatcher returned.
    dispatcher: async (_step, _input, current) => bareStepOutput(definition, current, step).output,
    outputSource: bareStepOutput(definition, run, step).source,
    registry: options.registry ?? createDefaultRegistry(),
    ...(options.traceBufferStore !== undefined
      ? { traceBufferStore: options.traceBufferStore }
      : {}),
    ...(options.driver !== undefined ? { driver: options.driver } : {}),
    ...(options.disclosure !== undefined ? { disclosure: options.disclosure } : {}),
  };
  // #729 PR-0 (D3 A-2's G5-7; T-13): the engine supplies this step's input, so an input-schema
  // refusal of it is minted `report_to_user` (`checkPreClaim`'s `inputBy`), never `provide_input`;
  // Step 2b carries the step's refusal and its remedies as data.
  return executeStepAs(store, definition, stepOptions, via, 'engine', undefined, undefined, window);
}

/**
 * An engine step's input-schema refusal carries the step's own refusal (`refused_before_claim
 * { input_schema }`, from the reply's ways) and its remedies as the error's remedy — the data a door
 * words the person's way out from (decisions C66, #688: the check reads what the engine builds, never
 * the caller's input). The reply is returned as it is when its ways list no such entry.
 */
function withOwnInputRefusal(reply: EngineReply, step: string): EngineReply {
  const refusal = reply.unavailable.find(
    (u) =>
      u.verb === 'run_step' &&
      u.step === step &&
      u.code === 'refused_before_claim' &&
      u.facts.check === 'input_schema',
  );
  return refusal === undefined
    ? reply
    : {
        ...reply,
        refusal,
        error: { ...(reply.error ?? { remedy: [] }), remedy: [...refusal.remedy] },
      };
}

/**
 * The ONE pick of the next step the engine runs (issue #625 PR-2a, law L8; decision C13): the first
 * entry of the run's view (`describePending(definition, snapshot, registry).engine_runnable`, definition
 * order) that the view does not refuse — so the act and the pick agree by construction and a refused
 * step is never re-attempted in a loop. One exception: a step refused for `capability` that carries
 * no `capability_blocks` marker yet is picked ONCE, so its post-claim dispatch failure writes the
 * marker `blocked_on_capability` and the finding read (decision C4). A step refused for any other
 * reason is never picked.
 */
function pickNextEngineStep(
  definition: WorkflowDefinition,
  snapshot: Snapshot,
  registry: ExtensionRegistry | undefined,
): string | undefined {
  const run = snapshot.record;
  const pending = describePending(definition, snapshot, registry);
  // Every step the view lets run comes first, so a call that names the owed steps runs all of them
  // before it makes the one capability attempt that stops it (decision C23: a capability block is a
  // step that cannot run here, like a refusal — it must not leave the act's own steps unrun).
  const runnable = pending.engine_runnable.find((e) => e.runnable_here !== false);
  if (runnable !== undefined) return runnable.step;
  const marked = new Set(findCapabilityBlockedSteps(run).map((b) => b.step));
  return pending.engine_runnable.find((e) => e.refused_by === 'capability' && !marked.has(e.step))
    ?.step;
}

/**
 * Issue #676 (review; decisions C73/C74 in #625's record): a step's own non-`ok` reply names that
 * step in `stopped_step`; an `ok` reply never carries the field. Applied exactly where a step's call
 * returns — the step `executeChain` names, and each step the advance loop runs — so the loop's own
 * errors (a guard's settlement that could not be written, or was already settled by a different
 * attempt) carry none. Consumers compare it with `command`; a value that differs means the engine
 * ran that step after the one the caller named (or, for `advance_run`, whose `command` is no step,
 * the step it ran).
 */
function stampStoppedStep(reply: EngineReply, step: string): EngineReply {
  return reply.status === 'ok' ? reply : { ...reply, stopped_step: step };
}

/** What the advance loop is given (issue #625 PR-2a). */
interface AdvanceLoopContext {
  runId: string;
  /** Labels the replies the loop composes itself. */
  command: string;
  registry: ExtensionRegistry;
  traceBufferStore?: TraceBufferStore;
  driver?: Attributed;
  onStep?: (step: string) => void;
  onTaken?: (step: string, run: RunRecord, snapshot?: Snapshot) => void;
  /** F7: a step this loop ran whose outcome another program's act kept from being recorded. */
  onNotRecorded?: (
    step: string,
    kind: NotRecordedKind,
    run: RunRecord,
    snapshot?: Snapshot,
  ) => void;
  onGuard?: (guard: string) => void;
  /** The step `executeChain` ran before the loop (its warnings are rescued); absent for advanceRun. */
  namedStep?: string;
  /**
   * The call the loop runs for (decision C151): the caller of the `advanceRun` or `executeChain`
   * call that admitted it — the call a step's Step 1.5 names when it carries out an expired question.
   */
  via: EnactedVia;
  /** @see ExecuteStepOptions.disclosure — every step the loop runs. */
  disclosure?: DisclosureSet;
  /** #625 PR-2b A2a: the answering call's time — read before each next step is claimed. */
  bound?: CallBound;
}

/**
 * #625 PR-2b A2a: an answering call's time, as the carry-on is given it (`SubmitGateOptions.budget`).
 * The advance loop reads `remainingMs` before it claims each next step; at zero or below it claims
 * none, sets `ranOut` with the last step it ran (none: `undefined`), and returns the reply composed
 * from the record — whose `advance` way lists what is still owed. A step that has started runs to its
 * end. Core reads no clock: the caller measures.
 */
interface CallBound {
  remainingMs: () => number;
  ranOut?: { after: string | undefined };
}

/**
 * The loop both `advanceRun` and `executeChain` use (issue #625 PR-2a). Iterative: settle every
 * eligible guard, then run the step {@link pickNextEngineStep} picks — through `executeStep`, with
 * the engine's own input and the bare-step dispatcher — until a question opens, only agent steps
 * remain, the run ends, a step's reply is not `ok` (returned as is), or nothing is left to pick. A
 * step another program got to first is not a stop (F7): the record is re-read, core's classifier
 * ({@link classifyStop}) names the race, and the loop goes on with what is left — and the reply it
 * returns after any race is composed from the re-read record (its version, phase, next actions and
 * hint), never from the record the call first read.
 *
 * Defensive bound: at most one execution per step of the definition per call. Nothing reaches it —
 * every step the loop runs (or finds taken) leaves eligibility, so each pick is a different step —
 * except a step a race left owed again (`claim_removed`: another process removed its claim;
 * `not_eligible`: its claim's re-check refused it, and the record shows why no more): it may be
 * picked once more, so the first such race on each step adds one to the bound. A second one on the
 * same step does not, so a store that refuses every claim, or every settle, cannot loop the call.
 */
async function advanceLoop(
  store: RunStore,
  definition: WorkflowDefinition,
  options: AdvanceLoopContext,
  state: {
    /**
     * #715 (b) (01 §C.4): the run at the reading it was read or written at — the instant the loop
     * judges at; #729 CW-1b part 2: with the lease facts of the store call that returned it.
     */
    snapshot: Snapshot;
    result: EngineReply;
    chainedSteps: ChainedStepEntry[];
    depth0Warnings: string[];
    /**
     * F7: the races this call met, in order — a step another process held when this call tried to
     * claim it (decision C25), and every other race kind core's classifier names.
     */
    races: LoopRace[];
    /**
     * #625 A1a: set when the reply stops being the named step's own — the loop attempted a step
     * after it, or returned a reply it composed itself (a guard's). The rebuilds that only judge the
     * named reply's ways again leave it as it is. `executeChain` reads it for `own_act`.
     */
    shaped: boolean;
  },
): Promise<EngineReply> {
  const { chainedSteps, depth0Warnings, races } = state;
  let { result } = state;
  // #715 (b) (02 §A.2, D6-17): the reading `run` was read or written at — the loop holds the record
  // and its reading as ONE snapshot, and replaces both together whenever it reads or writes the run,
  // so a record is never judged at another load's reading. #729 CW-1b part 2: `snap` is that
  // snapshot, as the store returned it (its lease facts included); `run` is set only through `hold`,
  // from it.
  let snap = state.snapshot;
  let run = snap.record;
  const hold = (next: Snapshot): void => {
    snap = next;
    run = next.record;
  };
  // F7: the step whose own `ok` reply `result` is — the named step for `executeChain`, none for
  // `advanceRun` until a step runs.
  let lastRan = options.namedStep;
  // F7 (b), (d): after any race, the reply the loop returns is composed from the record it re-read.
  const afterRaces = (reply: EngineReply): EngineReply =>
    races.length === 0
      ? reply
      : composeAfterRaces(
          store,
          definition,
          snap,
          options.registry,
          reply,
          { lastRan, races },
          options.disclosure,
        );
  // decision C187: a guard the loop records is told to the host as it is recorded, so a host that
  // prints as the steps run prints it in its place.
  const pushGuard = (entry: ChainedStepEntry): void => {
    chainedSteps.push(entry);
    options.onGuard?.(entry.step);
  };
  let budget = Object.keys(definition.steps).length;
  let executions = 0;
  // F7: the steps a race left owed again, each of which added one execution to the bound.
  const owedAgain = new Set<string>();
  let resultIsNamedStep = options.namedStep !== undefined;

  for (;;) {
    if (run.terminal_state || run.pending_gate !== undefined) {
      return afterRaces(result);
    }

    // Execute any eligible guard steps inline before looking for the next auto step.
    // Guard steps are synchronous engine decisions — not returned to the agent.
    // Loop to handle cascading guards (guard A passes → guard B becomes eligible).
    // issue #279 (increment 2, PR-D, Deliverable 1c): non-abort settled_outcome_divergence warnings
    // ADVANCE the chain but must still surface somewhere — carried here and merged into whichever
    // envelope eventually returns (the guardsRan rebuild below, or a migrated terminal return).
    const guardWarnings: string[] = [];
    let guardEligible = findEligibleGuardSteps(definition, run);
    while (guardEligible.length > 0) {
      const guardName = guardEligible[0]!;
      const guardStepDef = definition.steps[guardName]!;

      // Execute inline (pure in-memory; returns updated RunRecord). executeGuardStep stays PURE
      // (design record §1); #715 (b): its evidence instant is read here, on the store's clock.
      const guardResult = await executeGuardStep(
        guardName,
        guardStepDef,
        definition,
        run,
        store.clock.now(),
      );

      // Capture the guard's OWN evidence (its last entry) BEFORE the finalizer drain appends
      // finalizer evidence — the terminal return below surfaces only the guard's evidence.
      const guardOwnEvidence = guardResult.evidence.slice(-1);

      // issue #279 (increment 2, PR-D, Deliverable 1c): settles this guard's evaluated outcome
      // atomically against FRESH state via the store's own settleStep (#715 (b): the only path —
      // the no-`settleStep` legacy path is deleted).
      // Extraction rule (design record §2, normative): reverse-classify guardResult's SEALED
      // output by MEMBERSHIP — NEVER the terminal_state ternary below (wrong for a non-terminal
      // pass, which never sets terminal_state at all).
      const guardSettleOutcome: 'pass' | 'resolution_error' | 'abort' =
        guardResult.aborted_at !== undefined
          ? 'abort'
          : guardResult.failed_steps.includes(guardName)
            ? 'resolution_error'
            : 'pass'; // the only remaining membership — completed_steps.includes(guardName)

      let resolutionError: { condition: string; unresolvable_path: string } | undefined;
      if (guardSettleOutcome === 'resolution_error') {
        // Rails-compliant re-derivation (normative): normalize abort_unless to string[] (the
        // executeGuardStep :3632-3635 shape) and re-run evaluateGuardConditions against the SAME
        // pre-seal `run` passed to executeGuardStep — pure + deterministic, so this reproduces the
        // discarded internal result byte-for-byte.
        const conditions = Array.isArray(guardStepDef.abort_unless)
          ? guardStepDef.abort_unless
          : [guardStepDef.abort_unless!];
        const reEvaluated = evaluateGuardConditions(conditions, buildEvidenceByStep(run));
        if (reEvaluated.kind === 'resolution_error') {
          resolutionError = {
            condition: reEvaluated.condition,
            unresolvable_path: reEvaluated.unresolvable_path,
          };
        }
      }

      const delta: SettleGuardDelta = {
        kind: 'settle_guard',
        step: guardName,
        outcome: guardSettleOutcome,
        evidence: guardOwnEvidence[0]!,
        ...(resolutionError !== undefined ? { resolutionError } : {}),
        ...(guardSettleOutcome === 'abort'
          ? {
              abort: {
                conditions: guardResult.aborted_at!.conditions ?? [],
                ...(guardResult.aborted_at!.abort_message !== undefined
                  ? { abort_message: guardResult.aborted_at!.abort_message }
                  : {}),
              },
            }
          : {}),
        // evaluatedAtVersion (design record §2, lane-B steal 2): the chain's OWN evaluation
        // snapshot — this iteration's pre-settle `run.version`.
        evaluatedAtVersion: run.version,
      };

      let guardSettleResult: StoreSettlement;
      try {
        guardSettleResult = await store.settleStep(options.runId, delta, definition);
      } catch (storeErr) {
        // Thrown infra errors — the persist-failure envelope (the shape the deleted legacy path's
        // store.update catch returned).
        const msg = storeErr instanceof Error ? storeErr.message : String(storeErr);
        state.shaped = true;
        // #715 (b) (D6-17): the record this loop holds, at its reading — the write did not land.
        return judgedOn(
          {
            command: options.command,
            run_id: options.runId,
            run_version: run.version,
            status: 'error',
            data: {},
            evidence: [],
            warnings: [],
            errors: [`Failed to persist guard step '${guardName}': ${msg}`],
            error: { remedy: [] },
            intrinsic_action: 'stop' as const,
            reply_kind: 'error',
            context_hint: `Guard step '${guardName}' could not be persisted. Run state may be inconsistent.`,
            run_phase: run.run_phase,
            ...noWays(),
          },
          snap,
        );
      }

      if (!guardSettleResult.applied) {
        // Chain-consumption table (design record §6, adjudicated):
        if (
          guardSettleResult.reason === 'already_settled' ||
          guardSettleResult.reason === 'gate_open_wait' ||
          (guardSettleResult.reason === 'settled_outcome_divergence' &&
            guardSettleOutcome !== 'abort')
        ) {
          // already_settled / gate_open_wait ⇒ ADVANCE, threading result.run (findEligibleGuardSteps
          // self-filters both a now-settled guard and an open gate, so the loop naturally converges).
          // settled_outcome_divergence on a NON-abort attempt ⇒ ADVANCE + a warning line.
          if (guardSettleResult.reason === 'settled_outcome_divergence') {
            guardWarnings.push(
              `guard '${guardName}' outcome diverged from a concurrent settle` +
                (guardSettleResult.persisted !== undefined
                  ? ` (persisted: '${guardSettleResult.persisted}')`
                  : '') +
                ' — chain advanced on the persisted outcome.',
            );
          }
          if (guardSettleResult.reason !== 'gate_open_wait') {
            // "quiet" end-of-pass for gate_open_wait only — nothing was decided, so nothing is
            // recorded; already_settled/divergence DID decide something (elsewhere), so it is.
            pushGuard({ step: guardName, run_phase: guardSettleResult.run.run_phase });
          }
          hold(settledSnapshot(guardSettleResult));
          // Drain: on already_settled ∧ pending ledger entries non-empty (design record §6, "same
          // clause" as the transitioned leg below) — recovers a crashed-drain RESOLVE that a
          // sibling's own settle committed but never drained.
          if (guardSettleResult.reason === 'already_settled') {
            const hasPending = Object.values(run.finalizer_ledger ?? {}).some(
              (e) => e.status === 'pending',
            );
            if (hasPending) {
              try {
                const drainOutcome = await drainFinalizers(
                  store,
                  definition,
                  options.registry,
                  options.runId,
                  options.driver,
                );
                hold(drainOutcome.snapshot);
                if (drainOutcome.warnings.length > 0) guardWarnings.push(...drainOutcome.warnings);
              } catch (err) {
                guardWarnings.push(
                  `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          }
          guardEligible = findEligibleGuardSteps(definition, run);
          continue;
        }
        if (guardSettleResult.reason === 'settled_outcome_divergence') {
          // ABORT leg only ⇒ report_to_user + chain-RETURN (design record §6/§7) — this attempt's
          // abort was never recorded.
          const err = new WorkflowError(
            `Guard step '${guardName}' was already settled` +
              (guardSettleResult.persisted !== undefined
                ? ` (persisted: '${guardSettleResult.persisted}')`
                : '') +
              ` by a different attempt — your abort was NOT recorded.`,
            {
              code: 'STATE_STEP_ALREADY_SETTLED',
              category: 'STATE',
              agentAction: 'report_to_user',
              retryable: false,
              // #729 PR-0 (T-1, Amendment 11): the guard this stop is about is `about` — the
              // step left `details` for it.
              about: guardName,
              details: {
                runId: options.runId,
                reason: guardSettleResult.reason,
                ...(guardSettleResult.persisted !== undefined
                  ? { persisted: guardSettleResult.persisted }
                  : {}),
              },
            },
          );
          state.shaped = true;
          return judgedOn(
            {
              command: options.command,
              run_id: options.runId,
              run_version: guardSettleResult.run.version,
              status: 'error',
              data: {},
              evidence: [],
              warnings: [],
              errors: [err.message],
              error_code: err.code,
              ...(Object.keys(err.details).length > 0 ? { error_details: err.details } : {}),
              error: replyErrorOf(err),
              intrinsic_action: err.agentAction,
              reply_kind: 'error',
              context_hint: err.message,
              run_phase: guardSettleResult.run.run_phase,
              ...noWays(),
            },
            settledSnapshot(guardSettleResult),
          );
        }
        if (guardSettleResult.reason === 'run_terminal') {
          // Terminal by OTHER (a sibling settle raced this guard's own evaluation) — INLINE
          // construction, parity with the entry-terminal envelope (executeChain's own early
          // return).
          state.shaped = true;
          return {
            command: options.command,
            run_id: options.runId,
            run_version: guardSettleResult.run.version,
            status: 'ok',
            data: {},
            evidence: [],
            warnings: [],
            errors: [],
            // #729 PR-0 (D-8 row 2, Amendment 12): one of the three ended-run anchors — `stop`.
            intrinsic_action: 'stop' as const,
            reply_kind: 'ok',
            context_hint: `Run '${options.runId}' is already terminal (${guardSettleResult.run.run_phase}); guard '${guardName}' was not evaluated.`,
            run_phase: guardSettleResult.run.run_phase,
            ...waysOf(
              store,
              definition,
              settledSnapshot(guardSettleResult),
              options.registry,
              options.disclosure,
            ),
          };
        }
        // gate_mismatch/choice_not_eligible/already_open/already_released and every other kind's
        // own reason are unreachable here — settle_guard never returns them (design record §7).
        throw new Error(
          `advanceLoop: unreachable settle_guard refusal reason '${guardSettleResult.reason}'`,
        );
      }

      // applied: true.
      pushGuard({ step: guardName, run_phase: guardSettleResult.run.run_phase });

      if (guardSettleResult.transitioned) {
        // Drain IMMEDIATELY after a transitioned settle result, BEFORE building the in-loop
        // terminal envelope (design record §6/R5 — a post-loop drain would be dead code on this
        // leg: this function RETURNS before ever reaching a post-loop point).
        // #729 CW-1b part 2: the snapshot of the write the final run comes from (lease facts included).
        let finalGuard = settledSnapshot(guardSettleResult);
        let guardDrainWarnings: string[];
        try {
          const drainOutcome = await drainFinalizers(
            store,
            definition,
            options.registry,
            options.runId,
            options.driver,
          );
          finalGuard = drainOutcome.snapshot;
          guardDrainWarnings = drainOutcome.warnings;
        } catch (err) {
          guardDrainWarnings = [
            `post-commit finalizer drain failed: ${err instanceof Error ? err.message : String(err)}`,
          ];
        }
        // #625 A1b-1: the one mint, never a copy of its words.
        const migratedContextHint = guardEndingSentence(guardName, guardSettleOutcome);
        // F13 (review F-R4): the guard this loop decided ended the run — the reply says so as a
        // step's write that ends the run says it (the one reply rule): `guards`, the guard this
        // write settled, and `ended_by`, its seal arm, step and reason, read off the record.
        const loopEnding = guardEndingOfRun(finalGuard.record);
        state.shaped = true;
        return {
          command: options.command,
          run_id: options.runId,
          run_version: finalGuard.record.version,
          status: 'ok',
          data: {},
          evidence: guardOwnEvidence,
          warnings: mergeWarnings(guardWarnings, ...guardDrainWarnings),
          errors: [],
          context_hint: migratedContextHint,
          run_phase: finalGuard.record.run_phase,
          reply_kind: 'ok',
          ...waysOf(store, definition, finalGuard, options.registry, options.disclosure),
          guards: [{ step: guardName, outcome: guardSettleOutcome }],
          ...(loopEnding !== undefined
            ? {
                ended_by: {
                  arm: loopEnding.arm,
                  step: loopEnding.step,
                  ...(loopEnding.reason !== undefined ? { reason: loopEnding.reason } : {}),
                },
              }
            : {}),
          ...(finalGuard.record.defaulted_steps?.length
            ? { defaulted_steps: finalGuard.record.defaulted_steps }
            : {}),
        };
      }

      // Non-terminal pass — continue the chain.
      hold(settledSnapshot(guardSettleResult));
      guardEligible = findEligibleGuardSteps(definition, run);
      continue;
    }

    // If any guards ran and passed, rebuild result with fresh ways and run_version.
    // The original `result` was built before guard execution, so its ways and version are stale.
    const guardsRan = chainedSteps.some((s) => definition.steps[s.step]?.execution === 'guard');
    if (guardsRan) {
      result = {
        ...result,
        run_version: run.version,
        ...waysOf(store, definition, snap, options.registry, options.disclosure),
        // issue #279 (increment 2, PR-D): non-abort settled_outcome_divergence warnings accumulated
        // during the guard loop above (the ADVANCE leg) must reach whichever envelope returns —
        // this rebuild is the first point after the loop `result` is touched again.
        ...(guardWarnings.length > 0
          ? { warnings: mergeWarnings(result.warnings, ...guardWarnings) }
          : {}),
      };
    }

    if (run.terminal_state || run.pending_gate !== undefined) {
      return afterRaces(result);
    }

    const nextAutoStep = pickNextEngineStep(definition, snap, options.registry);
    // #625 PR-2b A2a: the answering call's time is spent — no next step is claimed.
    const outOfTime =
      nextAutoStep !== undefined &&
      executions < budget &&
      options.bound !== undefined &&
      options.bound.remainingMs() <= 0;
    if (outOfTime) options.bound!.ranOut = { after: lastRan };
    if (nextAutoStep === undefined || executions >= budget || outOfTime) {
      // Only agent steps, a refused step, or nothing — or the call's time is spent: the reply is
      // composed from this record, and its `advance` way names what is still owed.
      return afterRaces({
        ...result,
        run_version: run.version,
        run_phase: deriveRunPhase(run),
        ...waysOf(store, definition, snap, options.registry, options.disclosure),
      });
    }

    // issue #197 PR-2 (chain-replacement disposition): the named step's own reply is about to be
    // replaced by a later step's — rescue its warnings now. An `auto` named step's warnings are
    // already on `chainedSteps`, so only a non-auto named step's are rescued here.
    if (
      resultIsNamedStep &&
      definition.steps[options.namedStep!]?.execution !== 'auto' &&
      result.warnings.length > 0
    ) {
      depth0Warnings.push(...result.warnings);
    }
    resultIsNamedStep = false;

    options.onStep?.(nextAutoStep);
    state.shaped = true;
    executions += 1;
    const stepResult = stampStoppedStep(
      await engineStepAs(
        store,
        definition,
        {
          runId: options.runId,
          step: nextAutoStep,
          run,
          registry: options.registry,
          ...(options.traceBufferStore !== undefined
            ? { traceBufferStore: options.traceBufferStore }
            : {}),
          ...(options.driver !== undefined ? { driver: options.driver } : {}),
          ...(options.disclosure !== undefined ? { disclosure: options.disclosure } : {}),
        },
        options.via,
      ),
      nextAutoStep,
    );
    if (stepResult.status === 'confirm_required') {
      // A question opened: the gate reply's own next actions (the answer instruction and its
      // claim token, the holder slice's one door) are returned as they are.
      return stepResult;
    }
    if (stepResult.status !== 'ok') {
      // F7: every reply that is not `ok` is read against the record as it is now — core's one rule
      // for "another program got there first" ({@link classifyStop}), which the hosts read too.
      // #729 CW-1b part 2: the re-read snapshot, its lease facts included.
      let afterSnap: Snapshot;
      try {
        afterSnap = await store.get(options.runId);
      } catch {
        return stepResult;
      }
      const after = afterSnap.record;
      const stop = classifyStop(stepResult, nextAutoStep, after);
      if (isRaceStop(stop)) {
        // A race: not a stop. The record is the re-read one, and the loop goes on with what is
        // left. A step another process held when this call tried to claim it (decisions C14, C25)
        // is told to the host as taken; a step this call ran whose outcome was not recorded
        // (decisions C194, C199: the step's own settle was refused) as not recorded; a claim
        // refused because the run ended or a question opened ran nothing here and needs no line of
        // its own — the reply says what the record shows. A refused settle's own warnings are said
        // with the reply the call ends on.
        hold(afterSnap);
        races.push({ step: nextAutoStep, stop });
        if (stepResult.status === 'error') depth0Warnings.push(...stepResult.warnings);
        if (stop.kind === 'held_elsewhere' && !stop.ran_here) {
          options.onTaken?.(nextAutoStep, run, snap);
        } else if (stop.ran_here) {
          options.onNotRecorded?.(nextAutoStep, stop.kind as NotRecordedKind, run, snap);
        }
        // A step a race left owed again may run once more in this call (the bound above).
        if (
          (stop.kind === 'claim_removed' || stop.kind === 'not_eligible') &&
          !owedAgain.has(nextAutoStep)
        ) {
          owedAgain.add(nextAutoStep);
          budget += 1;
        }
        continue;
      }
      // decision C24: the step's own reply judged its ways with no registry (the capability check
      // reports 'unknown', so the act stayed offered for the step that just failed to dispatch).
      // Judge them again on the record as it is now, with this call's registry.
      return {
        ...stepResult,
        ...waysOf(store, definition, afterSnap, options.registry, options.disclosure),
      };
    }
    try {
      hold(await store.get(options.runId));
    } catch {
      return stepResult;
    }
    // issue #625: the step's own write settled every guard it made eligible (`stepResult.guards`).
    const cascadedGuards = stepResult.guards ?? [];
    chainedSteps.push({
      step: nextAutoStep,
      run_phase: cascadedGuards.length > 0 ? 'running' : run.run_phase,
      ...(stepResult.warnings.length > 0 ? { warnings: stepResult.warnings } : {}),
    });
    cascadedGuards.forEach((guard, index) => {
      const endedTheRun = index === cascadedGuards.length - 1 && stepResult.ended_by !== undefined;
      pushGuard({
        step: guard.step,
        run_phase: endedTheRun ? (stepResult.run_phase ?? run.run_phase) : 'running',
      });
    });
    result = stepResult;
    lastRan = nextAutoStep;
  }
}

/** F7: a race the advance loop met — the step, and what core's classifier named it. */
interface LoopRace {
  step: string;
  stop: RaceStop;
}

/**
 * issue #625 PR-2a (decision C25): a reply from the advance loop ends with one clause per step
 * another process held when this call tried to claim it — whatever else ran — so a caller that
 * reads only the reply (an MCP client) learns why a step it was told was owed did not run here.
 * F7: and one per step this call ran whose outcome another program's act kept from being recorded,
 * so the reply never says nothing ran when a step's work did. A claim refused because the run ended
 * or a question opened ran nothing here: the reply's own words say what the record shows.
 */
function withRaceClauses(hint: string, races: readonly LoopRace[]): string {
  return hint + raceClausesOf(races.map(raceEntryOf));
}

/** One race as the reply carries it (T-3): the step, the T-1 kind, whether this call's code ran. */
function raceEntryOf(race: LoopRace): RaceEntry {
  return { step: race.step, kind: race.stop.kind, ran_here: race.stop.ran_here };
}

/** The reply's `races` (T-3), when the loop met any. */
function racesOf(races: readonly LoopRace[]): Pick<EngineReply, 'races'> {
  return races.length > 0 ? { races: races.map(raceEntryOf) } : {};
}

/**
 * The clauses a reply's hint ends with for its races (decision C25, F7), one per race, in order —
 * exported so a door that adds its own next sentence keeps it before them, as the reply said it
 * before #729 PR-0.
 */
export function raceClausesOf(races: readonly RaceEntry[]): string {
  return races.map((race) => raceClause(race.step, race)).join('');
}

/** The clause {@link withRaceClauses} gives one race (empty for a claim that ran nothing here). */
function raceClause(step: string, stop: Pick<RaceEntry, 'kind' | 'ran_here'>): string {
  if (!stop.ran_here) {
    return stop.kind === 'held_elsewhere'
      ? ` '${step}' was claimed by another process, so it did not run here.`
      : '';
  }
  switch (stop.kind) {
    case 'held_elsewhere':
      return ` '${step}' ran here, but another process took it over, so its outcome was not recorded.`;
    case 'step_settled':
      return ` '${step}' ran here, but another process settled it first, so its outcome was not recorded.`;
    case 'run_ended':
      return ` '${step}' ran here, but the run ended before its outcome was recorded.`;
    default:
      return ` '${step}' ran here, but another process removed its claim, so its outcome was not recorded.`;
  }
}

/**
 * F7 (b), (d): the reply the advance loop returns after any race, composed from the record it
 * re-read — its version, phase, ways and hint — never the record the call first read. The hint is
 * the words a step's own `ok` reply uses for that record (`Step '<s>' completed.`, then the door's
 * sentence of what comes next — `names_next` — or ` The run ended (<phase>).`); with no step run,
 * `Run '<id>':` (` nothing ran.` when no step's work ran here either). #729 PR-0 (T-3): the races
 * themselves ride the reply as data (`races`). A race in which the run ended carries the action word
 * `stop` (D-8 row 2's anchor), as a guard that finds the run ended by another process does.
 */
function composeAfterRaces(
  store: Pick<RunStore, 'persistsClaims'>,
  definition: WorkflowDefinition,
  // #729 CW-1b part 2: the re-read snapshot, its lease facts included.
  snap: Snapshot,
  registry: ExtensionRegistry,
  reply: EngineReply,
  context: { lastRan: string | undefined; races: readonly LoopRace[] },
  // The filter-mask fix (B2): the host's set, for the reply's ways.
  disclosure: DisclosureSet | undefined,
): EngineReply {
  const run = snap.record;
  const ranHere = context.races.some((r) => r.stop.ran_here);
  const head =
    context.lastRan !== undefined
      ? `Step '${context.lastRan}' completed.`
      : `Run '${run.id}':${ranHere ? '' : ' nothing ran.'}`;
  const tail = run.terminal_state ? ` The run ended (${deriveRunPhase(run)}).` : '';
  const ended = run.terminal_state && context.races.some((r) => r.stop.kind === 'run_ended');
  const { names_next: _previous, intrinsic_action: _action, ...rest } = reply;
  return {
    ...rest,
    run_version: run.version,
    run_phase: deriveRunPhase(run),
    ...waysOf(store, definition, snap, registry, disclosure),
    ...(run.terminal_state ? {} : { names_next: true as const }),
    context_hint: head + tail,
    races: context.races.map(raceEntryOf),
    // #729 PR-0 (D-8 row 2, Amendment 12): one of the three ended-run anchors — `stop`.
    ...(ended
      ? { intrinsic_action: 'stop' as const }
      : _action !== undefined && reply.status !== 'ok'
        ? { intrinsic_action: _action }
        : {}),
  };
}

/** Whether the view names a step that cannot run, agent or engine (decisions C34, C82). */
function hasCannotRun(pending: PendingView): boolean {
  return stepsThatCannotRun(pending).length > 0;
}

/**
 * The reply text of an `advanceRun` call that ran no step, from the record it ends on (M10). When
 * the call carried out an expired question's declared `on_expiry` (decision C95), it says so — the
 * run did not end, or stop, by itself — and the disclosure line in `warnings` gives the details.
 * #715 (b) (02 §A.1, D6-17): judges ONE snapshot — the one the reply's ways were judged on.
 */
function nothingRanHint(
  snapshot: Snapshot,
  expiryCarriedOut: boolean,
  // decision C186: the guards the expiry's write decided — they ran.
  expiryGuards: readonly string[] = [],
): Pick<EngineReply, 'context_hint' | 'names_next'> {
  const { record: run } = snapshot;
  // #729 PR-0 (Table rows 20–26): what happened; on an open run the door's sentence of what comes
  // next follows (decisions C51, C57: with the way out when the run cannot go on until its workflow
  // is corrected — the same condition `realm run advance` prints its own form under).
  const next = run.terminal_state ? {} : { names_next: true as const };
  if (expiryCarriedOut) {
    const outcome = run.terminal_state ? ` The run ended (${deriveRunPhase(run)}).` : '';
    if (expiryGuards.length === 0) {
      return {
        context_hint: `Run '${run.id}': its expired question was carried out as declared (see warnings); no step ran.${outcome}`,
        ...next,
      };
    }
    const guards = `${expiryGuards.length === 1 ? 'guard' : 'guards'} ${expiryGuards.map((g) => `'${g}'`).join(', ')}`;
    return {
      context_hint: `Run '${run.id}': its expired question was carried out as declared, and that decided ${guards} (see warnings); no other step ran.${outcome}`,
      ...next,
    };
  }
  if (run.terminal_state) {
    return {
      context_hint: `Run '${run.id}' is already terminal (${deriveRunPhase(run)}); nothing ran.`,
    };
  }
  return { context_hint: `Run '${run.id}': nothing ran.`, ...next };
}

/**
 * The options of `advanceRun`.
 * No dispatcher: the engine runs only its own steps.
 * @public
 */
export interface AdvanceRunOptions {
  runId: string;
  /** Extension registry for adapters, handlers and cleanup steps; default: the built-in one. */
  registry?: ExtensionRegistry;
  traceBufferStore?: TraceBufferStore;
  /** The host program running the steps (holder slice) — `holder` / `driven_by`. */
  driver?: Attributed;
  /** Called with each `auto` step's name just before it runs. */
  onStep?: (step: string) => void;
  /**
   * Called with the name of a step another process held when this call tried to claim it
   * (`STATE_STEP_ALREADY_CLAIMED`), with the record re-read after the refusal; the loop then
   * continues, and the step is not in `chained_auto_steps`. A driver prints its past-tense line
   * from the re-read record's claim. #729 CW-1b part 2: `snapshot`, an optional last argument, is the
   * run's re-read snapshot, with its lease facts (read a claim's with `leaseFactOf`).
   */
  onTaken?: (step: string, run: RunRecord, snapshot?: Snapshot) => void;
  /**
   * F7: called with the name of a step this call ran whose own settle was refused because another
   * program acted after this call's claim — the kind core's classifier names (`held_elsewhere`:
   * another program holds it now; `step_settled`: another program settled it; `run_ended`;
   * `claim_removed`: its claim was removed, and the step is owed again) — with the record re-read
   * after the refusal.
   * The step's outcome was not recorded; the loop then goes on with what is left. #729 CW-1b part 2:
   * `snapshot`, an optional last argument, is the run's re-read snapshot, with its lease facts.
   */
  onNotRecorded?: (
    step: string,
    kind: NotRecordedKind,
    run: RunRecord,
    snapshot?: Snapshot,
  ) => void;
  /**
   * Called with the name of each guard the reply lists in `chained_auto_steps`, in that order, as
   * the call reaches it and before the next step's `onStep` (decision C187): a guard decided by the
   * write of a step the call ran, one the call decides itself, and one another call decided first,
   * which this call finds already settled (decision C193). A guard the expiry this call carried out
   * decided is not among them: its sentence is on the expiry's line (`onExpiry`).
   */
  onGuard?: (guard: string) => void;
  /**
   * The caller, naming itself (decision C124): the `enacted_via` of the line that says this call
   * carried out an expired question (`this <caller> call …`), and the reply's `command` unless
   * `command` is given. Default `'advanceRun'` (a program's own call); the MCP tool passes
   * `'advance_run'`, `realm run advance` `'advance'`. With any other value the call REJECTS before
   * anything is read or written (decision C133, the admission step).
   */
  caller?: AdvanceCaller;
  /** Labels the reply only. Default: the caller. */
  command?: string;
  /**
   * Called once, before any step runs, with the line that says this call carried out an expired
   * question's declared `on_expiry` (or could not) — so a host that prints as the steps run prints
   * it first (decision C123). The line is in the reply's `warnings` too.
   */
  onExpiry?: (line: string) => void;
  /** @see ExecuteStepOptions.disclosure — every step the call runs. */
  disclosure?: DisclosureSet;
}

/**
 * Runs what the engine owes on a run, its eligible guards and then its eligible `auto` steps, from
 * the stored record. The reply carries, privately, the snapshot it was judged on
 * (`judgedSnapshotOf`).
 * Its contract is the body's, documented below.
 * @public
 */
export async function advanceRun(
  store: RunStore,
  definition: WorkflowDefinition,
  options: AdvanceRunOptions,
): Promise<EngineReply> {
  admitEntry('advanceRun', {
    store,
    storeKind: 'run store',
    registry: options?.registry,
    driver: options?.driver,
    caller: options?.caller,
    parts: { definition, options },
  });
  const window: CallWindow = {};
  const reply = await advanceRunBody(store, definition, options, undefined, window);
  return attachJudged(withReplacedBuiltIns(reply, window));
}

/**
 * issue #625 PR-2a: run what the engine owes on a run — its eligible guards, then its eligible
 * `auto` steps — from the stored record. The same loop `executeChain` runs after its named step;
 * `start_run`, the `realm agent` loop, MCP `advance_run` and `realm run advance` call it. A repeat
 * with nothing owed runs nothing and returns the run's view.
 */
async function advanceRunBody(
  store: RunStore,
  definition: WorkflowDefinition,
  options: AdvanceRunOptions,
  // #625 PR-2b A2a: an answering call's carry-on passes its time (never a public option).
  bound?: CallBound,
  // #828 unit 3b: `advanceRun`'s window; an answer's carry-on passes none.
  window?: CallWindow,
): Promise<EngineReply> {
  const caller: AdvanceCaller = options.caller ?? 'advanceRun';
  const command = options.command ?? caller;
  const registry = options.registry ?? createDefaultRegistry();
  // #729 PR-0 (A-9): the load through the one snapshot constructor; its reading is `snap.at`. #729
  // CW-1b part 2: `snap` is the store's snapshot, its lease facts included; `stored` is set only
  // through `hold`, from it.
  let snap!: Snapshot;
  let stored!: RunRecord;
  const hold = (next: Snapshot): void => {
    snap = next;
    stored = next.record;
  };
  try {
    hold(
      await keepNewTexts(
        store,
        definition,
        await loadSnapshot(store, options.runId),
        options.registry,
      ),
    );
  } catch (err) {
    // decision C156: a run this call cannot read is answered as its siblings answer it — the same
    // error reply, labelled with this call's `command` — never a throw.
    return firstReadRefusal({ command, runId: options.runId }, err);
  }
  openWindow(window, snap);
  // #625 A1b-1 (D5): the run had already ended at this call's first read — before any expiry this
  // call carries out — so the call runs nothing and says `stop`, as the other ended-run replies do.
  const endedBefore = stored.terminal_state === true;
  // decision C95: an open question whose time is up and that declares `on_expiry` is carried out
  // first — the same function `executeStep`'s Step 1.5 calls, with its race behaviour (a refusal is
  // absorbed; the fresh record is what the loop then reads) — and then what it made owed runs.
  // A question with no `on_expiry`, or not yet expired, is never touched.
  let expiryDisclosure: string | undefined;
  let expiryCarriedOut = false;
  let expiryGuards: string[] = [];
  let expiryReceipt: ExpiryReceipt | undefined;
  if (stored.pending_gate !== undefined) {
    const enacted = await enactExpiredGateIfDue(
      store,
      definition,
      snap,
      registry,
      options.driver,
      caller,
    );
    hold(enacted.snapshot);
    expiryDisclosure = enacted.disclosure;
    if (expiryDisclosure !== undefined) options.onExpiry?.(expiryDisclosure);
    // decision C109: a line can say the expiry could NOT be carried out — the hint then never says
    // it was.
    expiryCarriedOut = enacted.enacted;
    expiryGuards = enacted.guards ?? [];
    expiryReceipt = enacted.receipt;
  }
  const chained: ChainedStepEntry[] = [];
  const depth0Warnings: string[] = [];
  const races: LoopRace[] = [];
  const advanced = await advanceLoop(
    store,
    definition,
    {
      runId: options.runId,
      command,
      registry,
      ...(options.traceBufferStore !== undefined
        ? { traceBufferStore: options.traceBufferStore }
        : {}),
      ...(options.driver !== undefined ? { driver: options.driver } : {}),
      ...(options.onStep !== undefined ? { onStep: options.onStep } : {}),
      ...(options.onTaken !== undefined ? { onTaken: options.onTaken } : {}),
      ...(options.onNotRecorded !== undefined ? { onNotRecorded: options.onNotRecorded } : {}),
      ...(options.onGuard !== undefined ? { onGuard: options.onGuard } : {}),
      ...(options.disclosure !== undefined ? { disclosure: options.disclosure } : {}),
      ...(bound !== undefined ? { bound } : {}),
      via: caller,
    },
    {
      snapshot: snap,
      result: {
        command,
        run_id: options.runId,
        run_version: stored.version,
        status: 'ok',
        data: {},
        evidence: [],
        warnings: [],
        errors: [],
        ...nothingRanHint(snap, expiryCarriedOut, expiryGuards),
        run_phase: deriveRunPhase(stored),
        reply_kind: 'ok',
        ...waysOf(store, definition, snap, registry, options.disclosure),
      },
      chainedSteps: chained,
      depth0Warnings,
      races,
      shaped: false,
    },
  );
  // When nothing ran (no step, no guard), the hint is composed from the record the loop ends on:
  // a step another process took in the meantime (D3.2) is no longer owed here, and the reply's
  // `next_actions` already say so — the hint must not still name it. F7: never when a step's work
  // ran here and its outcome was not recorded — the loop's own words say that. #715 (b) (D6-17):
  // the record the loop ends on is the snapshot its reply's ways were judged on (the loop re-reads
  // the run after every race) — never a second load, so the hint and the reply's `as_of` agree.
  let endHint: Pick<EngineReply, 'context_hint' | 'names_next'> | undefined;
  if (chained.length === 0 && advanced.status === 'ok' && !races.some((r) => r.stop.ran_here)) {
    const end = snapshotOfBasis(advanced) ?? snap;
    endHint = nothingRanHint(end, expiryCarriedOut, expiryGuards);
  }
  // decision C110: each line once — a chained step's warnings are not listed again when the final
  // reply is that step's own.
  const chainWarnings = foldChainWarnings(
    advanced.warnings ?? [],
    [...(expiryDisclosure !== undefined ? [expiryDisclosure] : []), ...depth0Warnings],
    chained,
  );
  const { names_next: _advancedNext, ...advancedRest } = advanced;
  const hint = endHint ?? {
    context_hint: advanced.context_hint,
    ...(advanced.names_next !== undefined ? { names_next: advanced.names_next } : {}),
  };
  const envelope: EngineReply = {
    ...advancedRest,
    ...hint,
    context_hint: withRaceClauses(hint.context_hint, races),
    ...racesOf(races),
    ...(endedBefore ? { intrinsic_action: 'stop' as const } : {}),
    ...(expiryReceipt !== undefined && advanced.expiry === undefined
      ? { expiry: expiryReceipt }
      : {}),
    command,
    ...(chainWarnings.length > 0
      ? { warnings: [...(advanced.warnings ?? []), ...chainWarnings] }
      : {}),
  };
  return chained.length > 0 ? { ...envelope, chained_auto_steps: chained } : envelope;
}

/**
 * #625 A1a: the words a step's own `ok` reply opens with, and that a reply which is another's opens
 * with for the step the caller named (`own_act`).
 */
export function stepCompletedWords(step: string): string {
  return `Step '${step}' completed.`;
}

/**
 * #625 A1a: the one composer of `own_act`'s opening: `hint` opens with `opening` exactly once — a hint
 * that already opens with it (a reply composed after a race on the named step) is left as it is.
 */
export function openWithOwnAct(hint: string, opening: string): string {
  return hint.startsWith(opening) ? hint : `${opening} ${hint}`;
}

/**
 * #625 A1a: `own_act` for the named step's `ok` reply. Its evidence is the step's own recorded entry,
 * read from the snapshot that reply was built from — never the reply's `evidence` (a write that ended
 * the run through a guard returns the guard's) — and is left out when the reply carries no snapshot.
 */
function ownActOf(named: EngineReply, command: string): NonNullable<EngineReply['own_act']> {
  const read = snapshotOfBasis(named)?.record;
  const entry =
    read &&
    evidenceToday(read)
      .filter((e) => e.step_id === command && e.kind !== 'gate_response')
      .at(-1);
  return { command, recorded: true, ...(entry !== undefined ? { evidence: entry } : {}) };
}

/**
 * Runs the step `options.command` names, then the `auto` steps after it, stopping at an agent step,
 * a gate, an error or the run's end. The reply carries, privately, the snapshot it was judged on
 * (`judgedSnapshotOf`).
 * Its contract is the body's, documented below.
 * @public
 */
export async function executeChain(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteChainOptions,
): Promise<EngineReply> {
  admitEntry('executeChain', {
    store,
    storeKind: 'run store',
    registry: options?.registry,
    driver: options?.driver,
    caller: options?.caller,
    parts: { definition, options },
  });
  const window: CallWindow = {};
  const reply = await executeChainBody(store, definition, options, window);
  return attachJudged(withReplacedBuiltIns(reply, window));
}

/**
 * Executes a step and automatically chains into subsequent `execution: auto` steps.
 * Stops at agent steps, gate steps (returning confirm_required), errors, or terminal state.
 * Returns next_actions containing the agent steps the run's view offers when the auto chain
 * exhausts (an agent step refused before its claim is not offered, decision C82).
 */
async function executeChainBody(
  store: RunStore,
  definition: WorkflowDefinition,
  options: ExecuteChainOptions,
  // #828 unit 3b: `executeChain`'s window, opened by this body's entry read.
  window?: CallWindow,
): Promise<EngineReply> {
  // decision C151: the call an expiry this call carries out is named by — before its named step or
  // a step it chains into.
  const via: ChainCaller = options.caller ?? 'executeChain';

  // Defense-in-depth: never drive a run that is already terminal. The eligibility guard
  // (findEligibleSteps) makes this unreachable in normal operation, but guarding the chain
  // boundary protects every executeChain caller regardless of how it reached here. Placed in the
  // public wrapper so it fires exactly once at entry; recursive depth>0 calls and runs that become
  // terminal mid-chain are covered by the loop's own check in advanceLoop.
  // #715 (b) (01 §C.4): the entry's read — its reading is the instant its reply is judged at (#729
  // CW-1b part 2: its lease facts included).
  let entry: Snapshot | undefined;
  try {
    entry = await store.get(options.runId);
  } catch (err) {
    // issue #183: the store layer no longer conflates absence with unreachability — store.get()
    // now throws a typed I/O error (rather than mapping it to STATE_RUN_NOT_FOUND) when the run
    // record exists but can't actually be read. Swallow ONLY the expected "doesn't exist" case
    // and fall through to the normal path (which re-attempts the read and surfaces its own
    // not-found reply). Anything else is answered at once — never read as "the run doesn't
    // exist" — with the error reply `executeStep` and `advanceRun` give a run they cannot read
    // (the follow-up to round 20's finding 3): the store's own `WorkflowError`, or
    // `ENGINE_STORE_FAILED` naming the cause; the step named in `stopped_step`.
    if (err instanceof WorkflowError && err.code === 'STATE_RUN_NOT_FOUND') {
      entry = undefined;
    } else {
      return stampStoppedStep(firstReadRefusal(options, err), options.command);
    }
  }
  openWindow(window, entry);
  // issue #279 (increment 2, PR-C — D-3 leg v): keyed on terminal_state, never the persisted
  // run_phase — a grandfathered terminal-with-stale-gate record (the #282 class) must still be
  // recognized as terminal here.
  const entryRun = entry?.record;
  if (entry !== undefined && entryRun !== undefined && entryRun.terminal_state === true) {
    // Derive-for-message (D-3 leg v): render the TRUE (derived) phase, never the possibly-stale
    // persisted one.
    const derivedPhase = deriveRunPhase(entryRun);
    return {
      command: options.command,
      run_id: options.runId,
      run_version: entryRun.version,
      status: 'ok',
      data: {},
      evidence: [],
      warnings: [],
      errors: [],
      // #729 PR-0 (D-8 row 2, Amendment 12): one of the three ended-run anchors — `stop` (C154).
      intrinsic_action: 'stop' as const,
      reply_kind: 'ok',
      context_hint: `Run '${options.runId}' is already terminal (${derivedPhase}); no steps executed.`,
      run_phase: derivedPhase,
      ...waysOf(store, definition, entry, options.registry, options.disclosure),
    };
  }

  // #729 CW-2b: `heldClaim` reaches the named step only, as the step body's own parameter — never as
  // an option the step takes, and never the steps the chain runs after it.
  // #625 A1a: the loop's callbacks are the chain's, never options of the named step's own call.
  const {
    caller: _caller,
    heldClaim,
    modelFailure,
    onStep,
    onTaken,
    onNotRecorded,
    onGuard,
    ...stepOptions
  } = options;
  const effectiveOptions: ExecuteStepOptions = {
    ...stepOptions,
    registry: options.registry ?? createDefaultRegistry(),
  };
  const chained: ChainedStepEntry[] = [];
  // issue #197 PR-2 (chain-replacement disposition): a settled named (depth-0) step — typically an
  // agent step, never itself recorded in `chained` (auto-steps-only, the VISIBLE
  // `chained_auto_steps` list) — whose own reply is replaced by a later step's would otherwise
  // silently lose its OWN warnings; this accumulator carries them forward.
  const depth0Warnings: string[] = [];
  const races: LoopRace[] = [];

  // The named step, through the caller's dispatcher (a bare named step records `driven_step`).
  const named = stampStoppedStep(
    await executeStepAs(
      store,
      definition,
      effectiveOptions,
      via,
      'caller',
      heldClaim,
      modelFailure,
    ),
    options.command,
  );
  let result: EngineReply = named;
  let shaped = false;
  if (named.status === 'ok') {
    // #729 CW-1b part 2: the run re-read after the named step, its lease facts included.
    let snap: Snapshot | undefined;
    try {
      snap = await store.get(options.runId);
    } catch {
      snap = undefined;
    }
    const run = snap?.record;
    if (snap !== undefined && run !== undefined) {
      // issue #625: on a store that declares `settleStep`, the named step's own write settled
      // every guard it made eligible (`named.guards`).
      const cascadedGuards = named.guards ?? [];
      if (definition.steps[options.command]?.execution === 'auto') {
        chained.push({
          step: options.command,
          run_phase: cascadedGuards.length > 0 ? 'running' : run.run_phase,
          ...(named.warnings.length > 0 ? { warnings: named.warnings } : {}),
        });
      }
      cascadedGuards.forEach((guard, index) => {
        const endedTheRun = index === cascadedGuards.length - 1 && named.ended_by !== undefined;
        chained.push({
          step: guard.step,
          run_phase: endedTheRun ? (named.run_phase ?? run!.run_phase) : 'running',
        });
        // #625 A1a: told as `advanceRun` tells a guard a step's own write decided.
        onGuard?.(guard.step);
      });
      // #600: the named step's `stepMeta` (its model usage, tool calls, structured-output mode)
      // belongs to it alone — the loop never passes it on.
      const loopState = {
        snapshot: snap,
        result: named,
        chainedSteps: chained,
        depth0Warnings,
        races,
        shaped: false,
      };
      result = await advanceLoop(
        store,
        definition,
        {
          runId: options.runId,
          command: options.command,
          registry: effectiveOptions.registry!,
          ...(options.traceBufferStore !== undefined
            ? { traceBufferStore: options.traceBufferStore }
            : {}),
          ...(options.driver !== undefined ? { driver: options.driver } : {}),
          ...(options.disclosure !== undefined ? { disclosure: options.disclosure } : {}),
          ...(onStep !== undefined ? { onStep } : {}),
          ...(onTaken !== undefined ? { onTaken } : {}),
          ...(onNotRecorded !== undefined ? { onNotRecorded } : {}),
          ...(onGuard !== undefined ? { onGuard } : {}),
          namedStep: options.command,
          via,
        },
        loopState,
      );
      shaped = loopState.shaped;
    }
  }
  // #625 A1a: the reply is another's — the named step's own act was recorded, and says so.
  const ownAct =
    named.status === 'ok' && (shaped || races.length > 0 || named.ended_by !== undefined)
      ? ownActOf(named, options.command)
      : undefined;
  // decision C110: each line once — the named step's warnings (and a chained step's) are not listed
  // again when the final reply is that step's own.
  const chainWarnings = foldChainWarnings(result.warnings ?? [], depth0Warnings, chained);
  const envelope = {
    ...result,
    context_hint: withRaceClauses(
      ownAct !== undefined
        ? openWithOwnAct(result.context_hint, stepCompletedWords(options.command))
        : result.context_hint,
      races,
    ),
    ...racesOf(races),
    ...(ownAct !== undefined ? { own_act: ownAct } : {}),
    // #729 PR-0 (T-2): the receipt of an expiry the named step's call carried out rides the final
    // reply with its line — a later step's reply replacing the named one keeps it (as advanceRun's).
    ...(named.expiry !== undefined && result.expiry === undefined ? { expiry: named.expiry } : {}),
    command: options.command,
    ...(chainWarnings.length > 0
      ? { warnings: [...(result.warnings ?? []), ...chainWarnings] }
      : {}),
  };
  return chained.length > 0 ? { ...envelope, chained_auto_steps: chained } : envelope;
}

// Re-export TERMINAL_PHASES so existing importers via execution-loop.js still resolve.
export { TERMINAL_PHASES as TERMINAL_STATES };
