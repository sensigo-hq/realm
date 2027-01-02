// execute-step tool — executes a named step in a workflow run.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  executeChain,
  WorkflowError,
  buildFailedAttemptRecord,
  validationListOf,
  serializeFailedAttemptLine,
  getWorkflowForRun,
  endedRunWaysSentence,
  saysHowItEnded,
  judgedSnapshotOf,
  TERMINAL_PHASES,
  type StepDispatcher,
  type EngineReply,
  type AgentTraceEntry,
  markersIn,
  inboundMarkerWarning,
  type DisclosureSet,
  stepMeantBy,
} from '@sensigo/realm';
import {
  formCallOf,
  formDepsOf,
  mcpHostOf,
  noticesOf,
  type HandleRunStores,
  type FailedAttemptStoreLike,
} from './start-run.js';
import { withQuestionForm, type FormCall } from '../form-path.js';
import { toolMeta } from '../tool-annotations.js';
import { ArgsNumbersRefusal, argsNumbersEnvelope, checkArgsNumbersJoined } from './args-numbers.js';
import {
  disclosureOfTool,
  mcpReplyOf,
  oldCodeTail,
  withHintTail,
  renderReply,
  safeTool,
  toolContentOf,
  MCP_ENVELOPE_TABLE,
  type McpEnvelope,
  type WithDoorDisclosure,
  type WithPersonBlock,
  replySubject,
  setForSubject,
} from '../render-reply.js';
import { withinLimits } from './caller-limits.js';
import { assertToolStores, markServedByTool, registryRole } from './assert-tool-stores.js';
import {
  assertRegistryLine,
  BUFFER_LIMIT_COUNT,
  ExtensionRegistry as RealmExtensionRegistry,
  runReadError,
} from '@sensigo/realm';
import { boundedRefusal } from './refusal-format.js';
import { withoutRunVersion } from './no-run-state.js';
import { failedReply, failedTable, workflowErrorOfThrown } from './thrown-error.js';

/** Maximum `writer_nonce` length (issue #197 PR-2, design §6). */
const WRITER_NONCE_MAX_LENGTH = 128;

/** Actionable guidance appended to every writer_nonce-related refusal (issue #197 PR-2). */
export const WRITER_NONCE_GUIDANCE =
  'writer_nonce must be a non-empty string, ≤128 chars, no leading/trailing whitespace; ' +
  'recommended: a fresh UUIDv4 per step-attempt.';

/**
 * Validates a caller-submitted `writer_nonce`'s SHAPE (issue #197 PR-2, design §6) — throws a
 * typed `WorkflowError` on any violation, never a bare zod/SDK error (the zod schema itself
 * accepts any string, deliberately UNBOUNDED, so every shape violation routes through this ONE
 * check). Shared by `append_trace` and `execute_step` — the shape rule lives in exactly one
 * place; each tool's OWN refusal taxonomy is otherwise free to differ.
 */
export function validateWriterNonceShape(nonce: string): void {
  let reason: string | undefined;
  if (nonce.length === 0) {
    reason = 'must not be empty';
  } else if (nonce !== nonce.trim()) {
    reason = 'must not have leading or trailing whitespace';
  } else if (nonce.length > WRITER_NONCE_MAX_LENGTH) {
    reason = `must be ≤${WRITER_NONCE_MAX_LENGTH} characters`;
  }
  if (reason === undefined) return;
  throw new WorkflowError(`Invalid writer_nonce: ${reason}. ${WRITER_NONCE_GUIDANCE}`, {
    code: 'VALIDATION_EMPTY_VALUE',
    category: 'VALIDATION',
    agentAction: 'provide_input',
    retryable: false,
  });
}

/**
 * Dormant strict posture (issue #197 PR-2, design §6 — the #169→#170 template): read PER CALL,
 * NEVER cached at module load (a test flips the env var mid-process). "on" = set to any
 * non-empty value other than `'0'`/`'false'`. Default (unset) ⇒ zero behavior change anywhere.
 */
export function isWriterNonceRequired(): boolean {
  const v = process.env['REALM_REQUIRE_WRITER_NONCE'];
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
}

/** Refusal for `isWriterNonceRequired()` ⇒ true and a bare (agent-step) call (issue #197 PR-2). */
export function writerNonceRequiredError(stepId: string, runVersion: number): WorkflowError {
  return new WorkflowError(
    'This deployment requires writer_nonce for agent steps (REALM_REQUIRE_WRITER_NONCE is set) ' +
      `— step '${stepId}' was called without one. ${WRITER_NONCE_GUIDANCE}`,
    {
      code: 'VALIDATION_EMPTY_VALUE',
      category: 'VALIDATION',
      agentAction: 'provide_input',
      retryable: false,
      details: { step_id: stepId, run_version: runVersion },
    },
  );
}

/**
 * Pre-claim validation rejections carry one of these error codes. Historical framing (pre-#220):
 * claimStep runs strictly after all three schema gates, so a rejection never reached
 * failed_steps[] / never bumped the run version — a write-free path. **Issue #220 changes this
 * for the two COUNTED codes**: `VALIDATION_INPUT_SCHEMA`/`VALIDATION_OUTPUT_SCHEMA` on an agent
 * step now persist a bounded rejection counter via a real CAS write (`countRejection` in
 * execution-loop.ts) — the rejection's own ENVELOPE still reports the PRE-write version
 * (bump-and-report), so callers observing only the envelope see no behavior change, but the run
 * record itself is no longer untouched. `VALIDATION_TRACE_SCHEMA` remains genuinely write-free (an
 * uncounted v1 residual — see execution-loop.ts's countRejection doc). `VALIDATION_EXHAUSTED`
 * (issue #220) is the terminal rejection itself — a real step failure that claims, fails, and
 * bumps the version exactly like any other dispatch failure; it is included here because it is
 * the single most diagnostic sidecar record a persistently-invalid agent step can produce.
 * Failed agent attempts on these codes are surfaced as stderr telemetry below.
 */
const VALIDATION_TELEMETRY_CODES = new Set([
  'VALIDATION_INPUT_SCHEMA',
  'VALIDATION_OUTPUT_SCHEMA',
  'VALIDATION_TRACE_SCHEMA',
  'VALIDATION_EXHAUSTED',
]);

/**
 * Best-effort, metadata-only telemetry for a failed agent-step validation attempt. On a (pre-strip)
 * validation rejection it fans the same record out to two INDEPENDENT sinks: an ephemeral stderr line
 * (P2) and a durable per-run sidecar (P3, when a store is wired). Each sink is separately guarded so a
 * throw in one cannot suppress the other; the whole thing never throws and never alters the
 * execute_step response.
 *
 * #729 Q3 correction 1 (C2): written only when the named step is an AGENT step — its record is that
 * step's refused answer. An engine step's input is the engine's (T-13): a by-name call on it is
 * refused on the engine's input, so the caller's `params` are no answer of that step's.
 */
async function emitFailedAttemptTelemetry(
  args: {
    run_id: string;
    command: string;
    params?: Record<string, unknown>;
    trace?: AgentTraceEntry[] | undefined;
  },
  workflowId: string,
  stepExecution: string | undefined,
  result: EngineReply,
  failedAttemptStore?: FailedAttemptStoreLike,
): Promise<void> {
  // Build the shared metadata-only record once (bail both sinks if it can't be built).
  let record: ReturnType<typeof buildFailedAttemptRecord>;
  try {
    if (stepExecution !== 'agent') return;
    if (result.status !== 'error') return;
    // issue #676 (review): a rejection from a step the engine ran AFTER this one is not a failed
    // attempt of this step — its submission was accepted and it settled (`stopped_step` names
    // another step).
    if (result.stopped_step !== undefined && result.stopped_step !== args.command) return;
    const code = result.error_code;
    if (code === undefined || !VALIDATION_TELEMETRY_CODES.has(code)) return;
    // issue #759 (Part D.2): the refusal's list and its total, read from the CORE reply through
    // core's one reader — the two validation codes carry them as typed `error.facts`;
    // VALIDATION_EXHAUSTED under `last_ajv_errors` / `last_error_count` (#220: the last counted
    // rejection's own errors); VALIDATION_TRACE_SCHEMA under `errors` / `error_count`.
    const list = validationListOf(result);
    record = buildFailedAttemptRecord({
      run_id: args.run_id,
      workflow_id: workflowId,
      step_id: args.command,
      ts: new Date().toISOString(),
      error_code: code,
      ajv_errors: list !== undefined ? [...list.errors] : [],
      ...(list?.error_count !== undefined ? { error_count: list.error_count } : {}),
      params: args.params ?? {},
      trace_entry_count: args.trace?.length ?? 0,
    });
  } catch {
    return;
  }

  // Sink 1 (P2): ephemeral stderr line — keeps the `event` tag. Independent best-effort.
  try {
    console.error(
      serializeFailedAttemptLine({ event: 'agent_step_attempt_failed', ...record }).line,
    );
  } catch {
    // never let a stderr failure suppress the sidecar append
  }

  // Sink 2 (P3): durable sidecar — the file IS the event stream, so the line OMITS the `event` tag.
  // Independent best-effort; the store's append already swallows its own I/O errors.
  if (failedAttemptStore !== undefined) {
    try {
      const serialized = serializeFailedAttemptLine({ ...record });
      // Fold the truncation flag into the persisted record when the serializer had to reduce.
      const line = serialized.truncated
        ? serializeFailedAttemptLine({ ...record, truncated: true }).line
        : serialized.line;
      await failedAttemptStore.append(args.run_id, line);
    } catch {
      // never let a sidecar failure suppress the stderr emit (already done) or the response
    }
  }
}

/** Zod schema for a single agent trace entry submitted to execute_step or append_trace. */
export const traceEntrySchema = z.object({
  event: z.string(),
  timestamp: z.string().optional(),
  // The zod 4 unit, R1 (O3): the union's own words (a union raises `invalid_union` only, whose
  // default words name no type).
  data: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.null()], {
        error: 'expected a string, a number, a boolean or null',
      }),
    )
    .optional(),
});

// For agent steps, the agent's params represent their work output. The dispatcher returns the
// input the ENGINE passes it — the params with `_debug` stripped (it is recorded apart, as
// `debug_output`) — never the call's own params, so `output_summary` holds only the answer's keys
// (#729 PR-3, M-4; RECORD 01 #15).
const paramsDispatcher: StepDispatcher = async (_command, input) => input;

/**
 * Business logic for the execute_step tool.
 * Validates eligibility, claims the step, and records the agent's params as step output.
 */
export async function handleExecuteStep(
  args: {
    run_id: string;
    command: string;
    params?: Record<string, unknown>;
    trace?: AgentTraceEntry[] | undefined;
    writer_nonce?: string | undefined;
  },
  stores: HandleRunStores,
  call?: FormCall,
  /** #729 PR-4: told the set this call built before its engine call (the door's reply reuses it). */
  onDisclosureSet?: (set: DisclosureSet) => void,
): Promise<WithPersonBlock<McpEnvelope>> {
  assertToolStores(stores, 'handleExecuteStep', ['runStore', 'workflowStore']);
  const workflowStore = stores.workflowStore;
  const runStore = stores.runStore;
  // decision C172: a run that cannot be read is answered as the library answers it — the store's own
  // WorkflowError (issue #719: a damaged JSON-store run file is RESOURCE_FORMAT_INVALID,
  // STATE_LEGACY_FORMAT or ENGINE_STORE_FAILED, naming the file and its way out), or, for an
  // untyped throw, ENGINE_STORE_FAILED naming its cause — never ENGINE_INTERNAL.
  const { record: run } = await runStore.get(args.run_id).catch((err: unknown) => {
    throw runReadError(err);
  });
  // issue #456: code-keyed one-time-register remedy. Verb "retry" — deliberately neutral: the
  // register command in the sentence is for the human this agent's report_to_user relays to.
  const definition = await getWorkflowForRun(workflowStore, run, {
    retryVerb: 'retry',
    verb: 'retry',
  });
  // An app that took the step before it was renamed answers under the name it was given.
  args = { ...args, command: stepMeantBy(run, definition, args.command) };
  const params = args.params ?? {};
  const stepDef = definition.steps[args.command];

  // issue #197 PR-2 (design §6): shape-validate BEFORE anything else — routes every violation
  // through ONE typed refusal, never a bare zod/SDK error.
  if (args.writer_nonce !== undefined) {
    validateWriterNonceShape(args.writer_nonce);
  }

  // A writer_nonce PRESENT on a non-agent step is refused (design §6) — mirrors append_trace's
  // own non-agent taxonomy (STATE_STEP_NOT_ELIGIBLE + step_type detail). This check fires first, and
  // only when a nonce was actually supplied. A BARE execute_step call on an engine step is refused
  // by core's one admission (issue #729, the Q3 unit: the agent party rides the call below) and told
  // to call advance_run; a guard or cleanup step was already refused there (A-7).
  if (args.writer_nonce !== undefined && stepDef !== undefined && stepDef.execution !== 'agent') {
    throw new WorkflowError(
      `Step '${args.command}' is not an agent step (execution: '${stepDef.execution}') — ` +
        'writer_nonce is only meaningful on agent steps.',
      {
        code: 'STATE_STEP_NOT_ELIGIBLE',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { step_id: args.command, step_type: stepDef.execution, run_version: run.version },
      },
    );
  }

  // issue #197 PR-2 (design §6, dormant strict posture — default off, zero behavior change):
  // agent steps only — an auto/handler step's execute_step call never carries a caller-chosen
  // writer_nonce in the first place.
  if (
    isWriterNonceRequired() &&
    stepDef?.execution === 'agent' &&
    args.writer_nonce === undefined
  ) {
    throw writerNonceRequiredError(args.command, run.version);
  }

  // Per-definition registry (project extensions) — awaited before execution; a throwing
  // provider fails the tool call before any step is claimed. Provider wins over `registry`.
  const registry =
    stores?.registryProvider !== undefined
      ? await stores.registryProvider(definition, { run })
      : stores?.registry;
  // issue #620 PR-C: the registry rule — refused only on proof (another realm version), before any
  // write. Covers the provider's result and the construction-time registry alike.
  assertRegistryLine(
    registry,
    registryRole(stores, 'execute_step', 'handleExecuteStep'),
    RealmExtensionRegistry,
  );

  // #729 PR-4 (01): the door's set, built BEFORE the engine call — a gate the call opens mints its
  // question with it — and handed back, so the reply is disclosed with the same set.
  const disclosure = await disclosureOfTool(stores).setFor(definition, run);
  onDisclosureSet?.(disclosure);

  const result = await executeChain(runStore, definition, {
    runId: args.run_id,
    command: args.command,
    // decision C151: an expiry this call carries out names the tool.
    caller: 'execute_step',
    input: params,
    dispatcher: paramsDispatcher,
    ...(registry !== undefined ? { registry } : {}),
    // trace is a top-level execute_step field — never embedded in params.
    ...(args.trace !== undefined ? { trace: args.trace } : {}),
    // Pass WAL buffer store so execution loop can merge and clean up the WAL.
    ...(stores?.traceBufferStore !== undefined
      ? { traceBufferStore: stores.traceBufferStore }
      : {}),
    ...(args.writer_nonce !== undefined ? { writerNonce: args.writer_nonce } : {}),
    // issue #625: the program this server runs as — the claim's `holder`, the evidence's `driven_by`.
    ...(stores?.driver !== undefined ? { driver: stores.driver } : {}),
    // issue #729 (the Q3 unit): the MCP `execute_step` door is the agent's (an operator uses the CLI;
    // the asked person answers through submit_human_response); the party rides the call so core's
    // one judge refuses what this door never offers (Q4) — R26 holds on both sides at this door.
    party: 'agent',
    disclosure,
  });
  result.warnings.push(...(await noticesOf(stores, definition)));

  // P2/P3 observability: on a pre-claim validation rejection, fan a metadata-only record out to the
  // ephemeral stderr line (P2) and the durable per-run sidecar (P3, when wired). Reads the pre-strip
  // envelope; awaited but best-effort — it never throws and never alters the response.
  await emitFailedAttemptTelemetry(
    args,
    run.workflow_id,
    stepDef?.execution,
    result,
    stores?.failedAttemptStore,
  );

  // #627 W (§5.2b): a reply that reached a question this process never sent sends its form here.
  const reply = await withQuestionForm(
    result,
    formDepsOf(stores, runStore, definition, registry, disclosure),
    call,
  );

  // decisions C205, C211 (the architect's addendum): a reply on a run that has ended — this call's
  // own step or a step it chained failed, or the run had ended before it — ends with the ways back
  // in: the failed step `realm run resume` takes, the cleanup steps left pending (PR-1's words).
  // #729 PR-0 (Part B): a by-name refusal's way out is the renderer's (`withWayOutOnOwnRefusal`
  // is gone): the reply carries the refusal and the ways, and `renderReply` words them.
  // The ended run's ways back in follow the door's next sentence, as before.
  // #715 (b) (D6-17, Amendment 4): the snapshot the engine judged its reply on — no second load;
  // after a form's wait (a new reply) the wait's own read, as a deliberate wait prints from its own.
  const ended =
    reply === result
      ? judgedSnapshotOf(result)
      : await runStore.get(args.run_id).catch(() => undefined);
  let tail = await oldCodeTail(registry, definition, run, ended?.record);
  if (reply.run_phase !== undefined && TERMINAL_PHASES.has(reply.run_phase)) {
    // #625 A1b-1: how the run ended comes first when someone other than this call ended it (the
    // one "said once" rule, on the engine's own reply; a form's reply decides for itself).
    if (ended !== undefined) {
      // #625 PR-2b A2b: or a form's answer that carried the run on, whose continuation met another
      // program ending the run (A2a's answer tool's rule).
      const saysEnding =
        (reply === result && saysHowItEnded(result, ended.record)) ||
        (reply.gate_claim?.carried_on === true && saysHowItEnded(reply, ended.record));
      tail += endedRunWaysSentence(ended.record, definition, ended.at, saysEnding);
    }
  }
  return mcpReplyOf(withHintTail(renderReply(reply, mcpHostOf(stores)), tail));
}

/**
 * MCP-layer wrapper around handleExecuteStep.
 * Returns the tool content format used by the MCP server (content array with text JSON).
 * Exported for direct testing of the MCP response shape.
 */
export async function handleExecuteStepTool(
  args: {
    run_id: string;
    command: string;
    params?: Record<string, unknown>;
    trace?: AgentTraceEntry[] | undefined;
    writer_nonce?: string | undefined;
  },
  stores: HandleRunStores & WithDoorDisclosure,
  call?: FormCall,
): Promise<ReturnType<typeof toolContentOf>> {
  const door = disclosureOfTool(stores);
  return safeTool(
    async () => {
      // F34: inside safeTool, so a store misconfiguration is a reply, never a raw throw to the SDK.
      assertToolStores(stores, 'handleExecuteStepTool', ['runStore', 'workflowStore']);
      // The zod 4 unit, R2 (O2): before the claim — a non-finite number in params is refused
      // (ArgsNumbersRefusal, the door's own refusal shape); an integer beyond 2^53−1 in params or
      // in a trace entry's data draws a warning.
      const numberWarnings = checkArgsNumbersJoined([
        ['params', args.params ?? {}],
        ...(args.trace ?? []).map((entry, i) => [`trace[${i}].data`, entry.data] as const),
      ]);
      let disclosure: DisclosureSet | undefined;
      const result = await handleExecuteStep(args, stores, call, (set) => {
        disclosure = set;
      });
      // #729 PR-3 (D1 D5): an answer that sends a marker back is recorded as sent — and said so.
      const markers = markersIn(args.params ?? {});
      return toolContentOf(
        {
          ...result,
          data: {},
          evidence: [],
          ...(markers.length > 0 || numberWarnings.length > 0
            ? {
                warnings: [
                  ...result.warnings,
                  ...numberWarnings,
                  ...(markers.length > 0 ? [inboundMarkerWarning(markers)] : []),
                ],
              }
            : {}),
        },
        {
          // #729 PR-4: the set the handler built before its engine call.
          set:
            disclosure ??
            (await setForSubject(door, await replySubject(stores, { runId: args.run_id }))),
          audience: 'agent',
          table: MCP_ENVELOPE_TABLE,
        },
      );
    },
    async (err) => {
      // The zod 4 unit, R2 (O2): a non-finite number in params, in the door's own refusal shape.
      if (err instanceof ArgsNumbersRefusal)
        return toolContentOf(argsNumbersEnvelope(args.command, err, args.run_id), {
          set: await setForSubject(door, await replySubject(stores, { runId: args.run_id })),
          audience: 'agent',
          table: MCP_ENVELOPE_TABLE,
        });
      const workflowErr = workflowErrorOfThrown(err);
      const contextHint =
        workflowErr.code === 'STATE_WORKFLOW_NOT_FOUND'
          ? `Workflow definition for run '${args.run_id}' not found.`
          : workflowErr.code === 'STATE_RUN_NOT_FOUND'
            ? `Run '${args.run_id}' not found.`
            : `An error occurred before step '${args.command}' could begin.`;
      const rendered = renderReply(
        failedReply(args.command, args.run_id, 0, workflowErr, contextHint),
        mcpHostOf(stores),
      );
      return toolContentOf(withoutRunVersion(mcpReplyOf(rendered)), {
        set: await setForSubject(door, await replySubject(stores, { runId: args.run_id })),
        audience: 'agent',
        table: failedTable(workflowErr),
      });
    },
  )();
}

/** Registers the execute_step MCP tool on the server. */
export function registerExecuteStep(
  server: McpServer,
  opts: HandleRunStores & WithDoorDisclosure,
): void {
  markServedByTool(opts);
  server.registerTool(
    'execute_step',
    {
      ...toolMeta('execute_step'),
      description: [
        'Execute a workflow step. For agent steps, pass your output in params.',
        'Optional: writer_nonce — mint a fresh UUIDv4 per step-attempt (same value on every',
        "append_trace call for this attempt, a NEW one next attempt) to get this step's own",
        'buffered trace lines faithfully attributed instead of the honest-but-unattributed floor.',
        'Mint on BOTH append_trace and execute_step for this attempt, or neither — a guessable or',
        'reused nonce is worse than omitting one (it lets residue be adopted with no caveat, or',
        'silently folds a crashed attempt into this one).',
      ].join(' '),
      inputSchema: boundedRefusal(
        z.object({
          run_id: z.string(),
          command: z.string(),
          params: z.record(z.string(), z.unknown()).optional().default({}),
          // Z3 (the zod 4 unit): at most the trace buffer's own `limit_count` entries in one call, the
          // size check FIRST (zod 4.6.6+ then refuses before parsing an entry)
          trace: z.array(traceEntrySchema).max(BUFFER_LIMIT_COUNT).optional(),
          // issue #197 PR-2 (design §6): UNBOUNDED at the zod layer — every shape violation
          // (empty/whitespace/too-long) routes through validateWriterNonceShape to ONE typed realm
          // envelope refusal, never a bare zod/SDK error.
          writer_nonce: z.string().optional(),
        }),
      ),
    },
    withinLimits('execute_step', opts, async (args, extra) => {
      return handleExecuteStepTool(args, opts, formCallOf(opts, extra));
    }),
  );
}
