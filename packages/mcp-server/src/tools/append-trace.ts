// append-trace.ts — append_trace MCP tool for incremental mid-step trace ingestion.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  BUFFER_LIMIT_COUNT,
  WorkflowError,
  buildPreExecutionErrorEnvelope,
  deriveRunPhase,
  storeDeclaresNonceCarriage,
  getWorkflowForRun,
  stepStateOf,
  stepNotEligibleError,
  type FencePredicate,
  type AppendResult,
  type TraceBufferStore,
  type AgentTraceEntry,
  type RunStore,
  type DisclosureClass,
  type WorkflowRegistrar,
  stepMeantBy,
} from '@sensigo/realm';
import {
  traceEntrySchema,
  validateWriterNonceShape,
  isWriterNonceRequired,
  writerNonceRequiredError,
} from './execute-step.js';
import {
  disclosureOfTool,
  mcpReplyOf,
  renderReply,
  toolContentOf,
  MCP_ENVELOPE_TABLE,
  type OperatorRoute,
  type WithDoorDisclosure,
  replySubject,
  setForSubject,
} from '../render-reply.js';
import { limitedTool } from './caller-limits.js';
import type { McpDoor } from '../door.js';
import { mcpHostOf } from './start-run.js';
import { toolMeta } from '../tool-annotations.js';
import { ArgsNumbersRefusal, argsNumbersEnvelope, checkArgsNumbersJoined } from './args-numbers.js';
import { assertToolStores } from './assert-tool-stores.js';
import { boundedRefusal } from './refusal-format.js';
import { withoutRunVersion } from './no-run-state.js';

export interface HandleAppendTraceStores {
  /** Any `RunStore` implementation (issue #188, PR-1 — was `JsonFileStore`-only). #616 PR-2a (ii-b):
   *  required, with the registry — the handler builds no store. */
  runStore: RunStore;
  workflowStore: WorkflowRegistrar;
  /** The trace buffer the entries land in. Its run reader must read the same runs as `runStore`:
   *  the write-time fence reads the trace buffer's own reader (issue #616), never `runStore`. */
  traceBufferStore?: TraceBufferStore;
  /** #627 W (correction 1, A2): the server's door, so an error reply's `respond` remedy is worded by
   *  the door's one predicate (`doorWithholdsAnswers`) — never as the answer call where the session
   *  has no answer tool. */
  door?: McpDoor;
  /** The operator's route, as every other tool's host carries it. */
  operatorRoute?: OperatorRoute;
}

/** #729 PR-3 (M-1): the append result's class table — counts and limits, and the advisories. */
export const APPEND_TRACE_TABLE = {
  status: 'fact',
  buffer_count: 'fact',
  buffer_bytes: 'fact',
  limit_count: 'fact',
  limit_bytes: 'fact',
  final_limit_entries: 'fact',
  final_limit_bytes: 'fact',
  file_count: 'fact',
  file_limit_count: 'fact',
  file_bytes: 'fact',
  file_limit_bytes: 'fact',
  warnings: 'bounded',
  writer_nonce_applied: 'fact',
} as const satisfies Record<keyof AppendTraceOkResult, DisclosureClass>;

export type AppendTraceOkResult = { status: 'ok' } & AppendResult & {
    /**
     * Advisory only, never a gate (#119). May carry the unfenced-store caveat (issue #207 PR-2,
     * present only when the configured `traceBufferStore` does NOT declare the fenced trio),
     * the not-persisted caveat (issue #197 PR-2, present only when a `writer_nonce` was supplied
     * but the store doesn't declare `writer_nonce_carriage`), and/or the capacity early-warning
     * (issue #208, present once the post-append fill ratio crosses `CAPACITY_WARNING_THRESHOLD`
     * — see `capacityWarning`, below). Absent entirely (`undefined`, never `[]`) when none apply.
     */
    warnings?: string[];
    /**
     * Downgrade detector (issue #197 PR-2, design §6, RFC 7507-shaped): `true` iff a
     * `writer_nonce` was BOTH supplied on this call AND actually carried by the configured store.
     * Absent (never `false`) when no nonce was supplied, OR when one was supplied but the store
     * silently cannot carry it (see the not-persisted warning above instead) — an old client that
     * never looks at this field is unaffected either way; a minting client can detect the silent
     * demotion by its absence.
     */
    writer_nonce_applied?: true;
  };

/**
 * Fill-ratio threshold (issue #208) at which `append_trace` starts advising the calling agent
 * that this step's trace buffer is approaching `BUFFER_FULL` — a concrete instantiation of the
 * issue's own "e.g. 80%" motivation. Advisory only (#119): never gates, never changes `status`.
 * Chosen at 0.8 as the balance point: early enough that an agent can still act (trim tracing
 * verbosity, or call `execute_step` to finalize the step) before the ceiling is hit, but late
 * enough that it doesn't nag on every ordinary append.
 */
const CAPACITY_WARNING_THRESHOLD = 0.8;

/**
 * Pure, store-agnostic capacity-warning helper (issue #208, AC 1/3/4; re-homed on both bounds by
 * issue #197 PR-2) — every `AppendResult` already carries `buffer_count`/`limit_count`/
 * `buffer_bytes`/`limit_bytes` (WRITER scope) regardless of which `TraceBufferStore`
 * implementation produced it, so this needs no store-specific knowledge at all. When a carriage
 * store ALSO returns the additive `file_*` fields (whole-FILE scope, all writers combined —
 * `BUFFER_BACKSTOP_*`, 2× the per-writer ceiling), this checks that bound too — naive porting
 * would arithmetically lose a tier (0.8×400 > 200, so a single writer could never trip the file
 * bound before its own writer bound already fired, silently making the file check dead code for
 * exactly the common case it must still cover for multi-writer traffic).
 *
 * Returns `undefined` strictly below `CAPACITY_WARNING_THRESHOLD` on EITHER bound; AT OR ABOVE it
 * on the MORE PRESSING one (`>=`, deliberately not `>` — hitting the threshold exactly still
 * warns) returns ONE deterministic message naming that scope, whichever dimension (entries or
 * bytes) within it is closer to its own ceiling, the actual numbers and percentage, and the
 * issue's own actionable guidance.
 *
 * Byte-identity note (issue #197 PR-2): for a SINGLE writer (all-bare traffic, or any carriage
 * store with only one active writer on this key), the file-scope ratio is ALWAYS EXACTLY HALF the
 * writer-scope ratio (file limit = 2× writer limit, same numerator) — so the writer-scope branch
 * below is provably always the one that fires, reproducing the EXACT pre-#197 message text. The
 * shipped #208 tests (which drive `InMemoryTraceBufferStore` — ALWAYS `file_*`-present since
 * PR-1) exercise precisely this provably-writer-scope-wins path; this claim is verified by running
 * those tests, not merely by this proof (see the PR-2 report's mutation-probe (f) transcript).
 */
function capacityWarning(result: AppendResult): string | undefined {
  const writerCountRatio = result.buffer_count / result.limit_count;
  const writerBytesRatio = result.buffer_bytes / result.limit_bytes;
  const writerRatio = Math.max(writerCountRatio, writerBytesRatio);

  const hasFileScope =
    result.file_count !== undefined &&
    result.file_limit_count !== undefined &&
    result.file_bytes !== undefined &&
    result.file_limit_bytes !== undefined;
  const fileCountRatio = hasFileScope ? result.file_count! / result.file_limit_count! : 0;
  const fileBytesRatio = hasFileScope ? result.file_bytes! / result.file_limit_bytes! : 0;
  const fileRatio = hasFileScope ? Math.max(fileCountRatio, fileBytesRatio) : 0;

  const ratio = Math.max(writerRatio, fileRatio);
  if (ratio < CAPACITY_WARNING_THRESHOLD) return undefined;

  if (hasFileScope && fileRatio >= writerRatio) {
    const binding = fileCountRatio >= fileBytesRatio ? 'entries' : 'bytes';
    const detail =
      binding === 'entries'
        ? `${result.file_count}/${result.file_limit_count} entries (${Math.round(fileCountRatio * 100)}%)`
        : `${result.file_bytes}/${result.file_limit_bytes} bytes (${Math.round(fileBytesRatio * 100)}%)`;
    return (
      `trace buffer for this step (whole-file, all writers combined) is at ${detail} of ` +
      'capacity, approaching the limit — reduce tracing verbosity or call execute_step to ' +
      'finalize the step before further appends are refused with BUFFER_FULL'
    );
  }

  const binding = writerCountRatio >= writerBytesRatio ? 'entries' : 'bytes';
  const detail =
    binding === 'entries'
      ? `${result.buffer_count}/${result.limit_count} entries (${Math.round(writerCountRatio * 100)}%)`
      : `${result.buffer_bytes}/${result.limit_bytes} bytes (${Math.round(writerBytesRatio * 100)}%)`;

  return (
    `trace buffer for this step is at ${detail} of capacity, approaching the limit — reduce ` +
    'tracing verbosity or call execute_step to finalize the step before further appends are ' +
    'refused with BUFFER_FULL'
  );
}

// `stepStateOf`, `StepEligibilityState` and `stepNotEligibleError` (issue #207 PR-2) moved into
// core with the `step_open_for_trace` fence predicate (issue #616 PR-0): the refusal is minted by
// `evaluateFence` inside the trace buffer's critical section, and this tool's pre-lock check below
// uses the same classifier and the same builder, so both paths agree on one taxonomy.

/** Store-constructor names already warned about lacking the fenced trio (issue #207 PR-2) —
 *  module-level so a long-lived process warns once per store type, not once per call. Exported
 *  ONLY for test isolation (`resetUnfencedTraceStoreWarnings`) — production code never calls it. */
const warnedUnfencedStoreNames = new Set<string>();

/** Test-only reset hook (issue #207 PR-2): clears the dedup set so a test can assert the
 *  console.warn fires fresh, independent of any earlier test's use of a same-named store class. */
export function resetUnfencedTraceStoreWarnings(): void {
  warnedUnfencedStoreNames.clear();
}

/**
 * Builds the ok envelope's warnings + `writer_nonce_applied` marker (issue #197 PR-2) — shared by
 * all three append call sites (empty-probe, fenced, unfenced) so this logic lives in exactly one
 * place. `extraWarnings` carries whatever warnings that SPECIFIC call site already has (e.g. the
 * unfenced-store caveat) — capacity and not-persisted are always appended AFTER, matching each
 * call site's own pre-existing ordering convention.
 */
function buildAppendOkResult(
  result: AppendResult,
  writerNonce: string | undefined,
  carriageActive: boolean,
  extraWarnings: string[],
): AppendTraceOkResult {
  const warnings = [...extraWarnings];
  const capacity = capacityWarning(result);
  if (capacity !== undefined) warnings.push(capacity);
  if (writerNonce !== undefined && !carriageActive) {
    warnings.push('writer_nonce not persisted: attribution unavailable on this store');
  }
  return {
    status: 'ok',
    ...result,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(writerNonce !== undefined && carriageActive ? { writer_nonce_applied: true as const } : {}),
  };
}

/**
 * Business logic for the append_trace tool.
 * Buffers trace entries to the WAL for (runId, stepId). Entries are merged with
 * any entries submitted at execute_step finalization.
 *
 * Throws WorkflowError for all error conditions. Callers (typically
 * registerAppendTrace) catch and convert to the tool's error reply.
 */
export async function handleAppendTrace(
  args: {
    run_id: string;
    step_id: string;
    entries: AgentTraceEntry[];
    writer_nonce?: string | undefined;
  },
  stores: HandleAppendTraceStores,
): Promise<AppendTraceOkResult> {
  assertToolStores(stores, 'handleAppendTrace', ['runStore', 'workflowStore']);
  const workflowStore = stores.workflowStore;
  const runStore = stores.runStore;
  const traceBufferStore = stores?.traceBufferStore;

  // 1. Load the run. Throws STATE_RUN_NOT_FOUND if missing.
  const { record: run } = await runStore.get(args.run_id);

  // 1b. issue #187: reject a terminal run BEFORE the fence or any WAL write. A WAL appended to
  // a completed/failed/abandoned/aborted run is always unreadable residue — the step it names
  // will never finalize again, so nothing will ever adopt or delete it. This is the one orphan
  // source correct purge ordering structurally can't reach (a WAL born after purge's snapshot
  // but before the run-file unlink) — refusing it here means it is never created in the first
  // place. A terminal run is permanent, so this is agentAction: 'report_to_user' (NOT
  // provide_input/retryable — retrying can't un-terminate a run).
  // issue #279 (increment 2, PR-C — D-3 leg v): keyed on terminal_state, never the persisted
  // run_phase — a grandfathered terminal-with-stale-gate record (the #282 class) must still be
  // refused here.
  if (run.terminal_state === true) {
    // Derive-for-message: render the TRUE (derived) phase, never the possibly-stale persisted one.
    const derivedPhase = deriveRunPhase(run);
    throw new WorkflowError(
      `Run '${args.run_id}' is terminal (phase: '${derivedPhase}') — trace entries can no longer be adopted by any step.`,
      {
        code: 'STATE_STEP_NOT_ELIGIBLE',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: {
          step_id: args.step_id,
          step_state: 'run_terminal',
          run_phase: derivedPhase,
          persisted_run_phase: run.run_phase,
          run_version: run.version,
        },
      },
    );
  }

  // 2. Load the workflow definition.
  // issue #456: code-keyed one-time-register remedy. Verb "retry" — deliberately neutral: the
  // register command in the sentence is for the human this agent's report_to_user relays to.
  const definition = await getWorkflowForRun(workflowStore, run, {
    retryVerb: 'retry',
    verb: 'retry',
  });

  // 3. Find the step in the definition: also under the name it had before a move renamed it.
  args = { ...args, step_id: stepMeantBy(run, definition, args.step_id) };
  const stepDef = definition.steps[args.step_id];
  if (stepDef === undefined) {
    throw new WorkflowError(`Step '${args.step_id}' not found in workflow '${run.workflow_id}'.`, {
      code: 'STEP_NOT_FOUND',
      category: 'STATE',
      agentAction: 'report_to_user',
      retryable: false,
      details: { step_id: args.step_id, workflow_id: run.workflow_id, run_version: run.version },
    });
  }

  // 4. Check step type — only agent steps support append_trace.
  if (stepDef.execution !== 'agent') {
    throw new WorkflowError(
      `Step '${args.step_id}' is not an agent step (execution: '${stepDef.execution}').`,
      {
        code: 'STATE_STEP_NOT_ELIGIBLE',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
        details: { step_id: args.step_id, step_type: stepDef.execution, run_version: run.version },
      },
    );
  }

  // 5. Pre-CS fast-fail eligibility check (issue #207 PR-2): granular step_state values aligned
  // to the fence's taxonomy (core's stepStateOf/stepNotEligibleError) — 'skipped' is a NEW check
  // (the latent omission D3 identified: a skipped step could previously still accept a trace
  // append). Race-invariant: step existence and execution === 'agent' were already closed over
  // above: this check only reads the four step-membership arrays off the SAME pre-CS `run` load.
  const preCsState = stepStateOf(run, args.step_id);
  if (preCsState !== undefined) {
    throw stepNotEligibleError(
      args.step_id,
      run.version,
      preCsState,
      undefined,
      run.claims?.[args.step_id]?.deadline ?? undefined,
      // #627 W correction 2 (8.1): the live run's open gate (an ended run was refused above).
      run.pending_gate !== undefined ? { runId: run.id, gate: run.pending_gate } : undefined,
    );
  }

  // Steps 6 + 7: Require buffer store for any append_trace operation.
  if (traceBufferStore === undefined) {
    throw new WorkflowError('No trace buffer store configured', {
      code: 'ENGINE_INTERNAL',
      category: 'ENGINE',
      agentAction: 'stop',
      retryable: false,
    });
  }

  // issue #197 PR-2 (design §6): shape-validate BEFORE anything else touches the store — routes
  // every violation through ONE typed refusal, never a bare zod/SDK error.
  if (args.writer_nonce !== undefined) {
    validateWriterNonceShape(args.writer_nonce);
  }

  // issue #197 PR-2 (design §6, dormant strict posture — default off, zero behavior change):
  // non-agent steps already refused above (step 4), before this check ever runs.
  if (isWriterNonceRequired() && args.writer_nonce === undefined) {
    throw writerNonceRequiredError(args.step_id, run.version);
  }

  // issue #197 PR-2 (FLAG_GATING, design §3 activation gate): a nonce is carried ONLY when this
  // store genuinely declares writer_nonce_carriage — a non-declaring store must NEVER receive the
  // nonce argument at all (never merely ignore it silently inside the store call).
  const carriageActive = storeDeclaresNonceCarriage(traceBufferStore);
  const nonceOptions =
    args.writer_nonce !== undefined && carriageActive
      ? { writerNonce: args.writer_nonce }
      : undefined;

  // 6. Empty entries — return current buffer state without writing. Stays on the raw unlocked
  // path UNCONDITIONALLY (issue #207 PR-2, D3 §2) — writes nothing, so there is no settlement
  // race to fence against and no unfenced-store advisory to add here, regardless of what the
  // store declares. The CAPACITY warning (issue #208) still applies: this is the natural
  // read-your-capacity call — an agent probing at 85% full should see it just as a real append
  // would show it. issue #197 PR-2: the probe passes the nonce too (writer-scope numbers for the
  // probing writer specifically, not the whole file).
  if (args.entries.length === 0) {
    const result = await traceBufferStore.append(args.run_id, args.step_id, [], nonceOptions);
    return buildAppendOkResult(result, args.writer_nonce, carriageActive, []);
  }

  // 7. Append entries to the buffer.
  if (typeof traceBufferStore.appendFenced === 'function') {
    // Capability present (issue #207 PR-2; data since #616 PR-0): the `step_open_for_trace` fence
    // re-verifies, at write time and inside the store's own critical section (one fresh read of
    // the run), the exact premise the pre-lock check above established — this is what closes
    // append-trace.ts's Window A (D3 problem statement): a concurrent execute_step claiming or
    // settling the step between the pre-lock load and the physical write. `run_version` is the
    // version THIS call observed: the `run_not_found` refusal reports it (the run is gone, so
    // there is no fresher version to report).
    const appendFenced = traceBufferStore.appendFenced.bind(traceBufferStore);
    const fence: FencePredicate = { kind: 'step_open_for_trace', run_version: run.version };
    const result = await appendFenced(args.run_id, args.step_id, args.entries, fence, nonceOptions);
    return buildAppendOkResult(result, args.writer_nonce, carriageActive, []);
  }

  // Capability absent (issue #207 PR-2): legacy unfenced append() — Window A stays open for this
  // store. Deduped console.warn (once per store constructor name, not once per call) plus an
  // envelope advisory on every success response — advisory only, never gates (#119); this branch
  // is unreachable once the store declares the trio.
  const storeName = traceBufferStore.constructor.name;
  if (!warnedUnfencedStoreNames.has(storeName)) {
    warnedUnfencedStoreNames.add(storeName);
    console.warn(
      `[append_trace] trace buffer store '${storeName}' does not declare the fenced trio (issue ` +
        '#207) — appended entries are not fenced against a concurrent settlement and may end up ' +
        'neither adopted nor refused. See the response envelope\'s "warnings" field for the ' +
        'same caveat on every affected call.',
    );
  }
  // issue #197 PR-2: an unfenced store can never satisfy the ladder (carriage requires seal
  // requires the fenced trio) — carriageActive is always false on this branch, so nonceOptions is
  // always undefined here and the not-persisted warning fires whenever a nonce was supplied.
  const result = await traceBufferStore.append(
    args.run_id,
    args.step_id,
    args.entries,
    nonceOptions,
  );
  // issue #208: capacity SECOND, after the pre-existing unfenced-store advisory — both (and the
  // #197 not-persisted caveat) may be present at once; each is an independent fact.
  return buildAppendOkResult(result, args.writer_nonce, carriageActive, [
    'this store does not fence trace appends against concurrent settlement; entries ' +
      'acknowledged here may not be adopted',
  ]);
}

/** Registers the append_trace MCP tool on the server. */
export function registerAppendTrace(
  server: McpServer,
  opts: HandleAppendTraceStores & WithDoorDisclosure,
): void {
  const door = disclosureOfTool(opts);
  server.registerTool(
    'append_trace',
    {
      ...toolMeta('append_trace'),
      description: [
        'Submit trace entries incrementally during an agent step, before calling execute_step.',
        'Entries are buffered and merged with any entries submitted at execute_step finalization.',
        'Delivery is best-effort: entries are durable after this call returns but are not canonical until execute_step completes.',
        'Only valid for agent steps that have not yet been claimed (before execute_step is called).',
        'Optional: writer_nonce — mint a fresh UUIDv4 per step-attempt (the SAME value on every',
        "append_trace call for this attempt, a NEW one next attempt) to get this attempt's own",
        'lines faithfully attributed instead of the honest-but-unattributed floor. Mint on BOTH',
        'append_trace and execute_step for this attempt, or neither — a guessable or reused nonce',
        'is worse than omitting one (it lets residue be adopted with no caveat, or silently folds a',
        'crashed attempt into this one).',
      ].join(' '),
      inputSchema: boundedRefusal(
        z.object({
          run_id: z.string(),
          step_id: z.string(),
          // Z3 (the zod 4 unit): at most the trace buffer's own `limit_count` entries in one call, the
          // size check FIRST (zod 4.6.6+ then refuses before parsing an entry)
          entries: z.array(traceEntrySchema).max(BUFFER_LIMIT_COUNT),
          // issue #197 PR-2 (design §6): UNBOUNDED at the zod layer — every shape violation
          // (empty/whitespace/too-long) routes through validateWriterNonceShape to ONE typed realm
          // envelope refusal, never a bare zod/SDK error.
          writer_nonce: z.string().optional(),
        }),
      ),
    },
    limitedTool(
      'append_trace',
      opts,
      async (args) => {
        // The zod 4 unit, R2 (O2): before the append — an integer beyond 2^53−1 in an entry's data
        // draws a warning (a non-finite value never gets here: the data union refuses it).
        const numberWarnings = checkArgsNumbersJoined(
          args.entries.map((entry, i) => [`entries[${i}].data`, entry.data] as const),
        );
        const result = await handleAppendTrace(args, opts);
        return toolContentOf(
          numberWarnings.length > 0
            ? { ...result, warnings: [...(result.warnings ?? []), ...numberWarnings] }
            : { ...result },
          {
            set: await setForSubject(door, await replySubject(opts, { runId: args.run_id })),
            audience: 'agent',
            table: APPEND_TRACE_TABLE,
          },
        );
      },
      async (err, args) => {
        if (err instanceof ArgsNumbersRefusal)
          return toolContentOf(argsNumbersEnvelope('append_trace', err, args.run_id), {
            set: await setForSubject(door, await replySubject(opts, { runId: args.run_id })),
            audience: 'agent',
            table: MCP_ENVELOPE_TABLE,
          });
        const workflowErr =
          err instanceof WorkflowError
            ? err
            : new WorkflowError(err instanceof Error ? err.message : String(err), {
                code: 'ENGINE_INTERNAL',
                category: 'ENGINE',
                agentAction: 'stop',
                retryable: false,
              });
        // Q1 (#592) unit e2: an error that carries no version names no run's state, and its refusal has
        // no `run_version`. A run the engine read can really be at 0: key on the branch, never on the 0.
        const versionRead = workflowErr.details['run_version'];
        const readRun = typeof versionRead === 'number';
        const contextHint =
          workflowErr.code === 'STATE_RUN_NOT_FOUND'
            ? `Run '${args.run_id}' not found.`
            : workflowErr.code === 'STEP_NOT_FOUND'
              ? `Step '${args.step_id}' not found in the workflow.`
              : workflowErr.code === 'STATE_STEP_NOT_ELIGIBLE'
                ? `Step '${args.step_id}' is not eligible for trace buffering.`
                : workflowErr.code === 'BUFFER_FULL'
                  ? `Trace buffer is full for step '${args.step_id}'.`
                  : `An error occurred during append_trace for run '${args.run_id}'.`;
        const rendered = renderReply(
          buildPreExecutionErrorEnvelope(
            'append_trace',
            args.run_id,
            readRun ? versionRead : 0,
            workflowErr,
            contextHint,
          ),
          mcpHostOf(opts),
        );
        const reply = mcpReplyOf(rendered);
        return toolContentOf(readRun ? reply : withoutRunVersion(reply), {
          set: await setForSubject(door, await replySubject(opts, { runId: args.run_id })),
          audience: 'agent',
          table: MCP_ENVELOPE_TABLE,
        });
      },
    ),
  );
}
