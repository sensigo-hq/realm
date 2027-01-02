// advance-run tool — runs the guards and automatic steps a run owes (issue #625 PR-2a).
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  capText,
  advanceRun,
  getWorkflowForRun,
  endedRunWaysSentence,
  saysHowItEnded,
  judgedSnapshotOf,
  TERMINAL_PHASES,
  type Attributed,
  type ActorAbsent,
  type DisclosureSet,
} from '@sensigo/realm';
import { formCallOf, formDepsOf, mcpHostOf, noticesOf, type HandleRunStores } from './start-run.js';
import { withQuestionForm, type FormCall } from '../form-path.js';
import { toolMeta } from '../tool-annotations.js';
import {
  disclosureOfTool,
  mcpReplyOf,
  oldCodeTail,
  withHintTail,
  renderReply,
  toolContentOf,
  MCP_ENVELOPE_TABLE,
  type McpEnvelope,
  type WithDoorDisclosure,
  type WithPersonBlock,
  replySubject,
  setForSubject,
} from '../render-reply.js';
import { limitedTool } from './caller-limits.js';
import { assertToolStores, markServedByTool, registryRole } from './assert-tool-stores.js';
import {
  assertRegistryLine,
  ExtensionRegistry as RealmExtensionRegistry,
  runReadError,
} from '@sensigo/realm';
import { boundedLines, boundedRefusal, moreUnknownKeys } from './refusal-format.js';
import { withoutRunVersion } from './no-run-state.js';
import { failedReply, failedTable, workflowErrorOfThrown } from './thrown-error.js';

/** The arguments this tool takes. Anything else is named in the reply's `warnings`, not dropped. */
const KNOWN_ARGS = ['run_id'] as const;

/**
 * One warning per argument this tool does not take (the house unknown-key warning) — the first ten,
 * then the count (the zod 4 unit's reply bounds, M2).
 */
export function advanceRunUnknownKeyWarnings(args: Record<string, unknown>): string[] {
  return boundedLines(
    Object.keys(args).filter((key) => !(KNOWN_ARGS as readonly string[]).includes(key)),
    // #872 (b1): a key over 500 characters is named by its length (I4).
    (key) => `advance_run: unknown argument '${capText(key)}' was ignored.`,
    moreUnknownKeys,
  );
}

/** The tool's input schema. Pass-through, so an unknown key reaches the handler and is named. */
export const advanceRunArgsSchema = z.object({ run_id: z.string() }).loose();

/** `advanceRun`'s reply as the MCP door renders it, plus who ran the steps: this server's driver. */
export type AdvanceRunReply = WithPersonBlock<McpEnvelope> & {
  continued_by: Attributed | ActorAbsent;
};

/**
 * Business logic for the advance_run tool: run what the engine owes on the run — its pending
 * guards, then its runnable `auto` steps — in this server's environment. A repeat with nothing
 * owed runs nothing and returns the run's view, never an error.
 */
export async function handleAdvanceRun(
  args: { run_id: string },
  stores: HandleRunStores,
  call?: FormCall,
  /** #729 PR-4: told the set this call built before its engine call (the door's reply reuses it). */
  onDisclosureSet?: (set: DisclosureSet) => void,
): Promise<AdvanceRunReply> {
  assertToolStores(stores, 'handleAdvanceRun', ['runStore', 'workflowStore']);
  const workflowStore = stores.workflowStore;
  const runStore = stores.runStore;
  // decision C172: a run that cannot be read is answered as the library answers it — the store's own
  // WorkflowError (issue #719: a damaged JSON-store run file is RESOURCE_FORMAT_INVALID,
  // STATE_LEGACY_FORMAT or ENGINE_STORE_FAILED, naming the file and its way out), or, for an
  // untyped throw, ENGINE_STORE_FAILED naming its cause — never ENGINE_INTERNAL.
  const { record: run } = await runStore.get(args.run_id).catch((err: unknown) => {
    throw runReadError(err);
  });
  const definition = await getWorkflowForRun(workflowStore, run, {
    retryVerb: 'retry',
    verb: 'retry',
  });
  const registry =
    stores?.registryProvider !== undefined
      ? await stores.registryProvider(definition, { run })
      : stores?.registry;
  assertRegistryLine(
    registry,
    registryRole(stores, 'advance_run', 'handleAdvanceRun'),
    RealmExtensionRegistry,
  );
  // #729 PR-4 (01): the door's set, built BEFORE the engine call — a gate the call opens mints its
  // question with it — and handed back, so the reply is disclosed with the same set.
  const disclosure = await disclosureOfTool(stores).setFor(definition, run);
  onDisclosureSet?.(disclosure);
  const result = await advanceRun(runStore, definition, {
    runId: args.run_id,
    caller: 'advance_run',
    ...(registry !== undefined ? { registry } : {}),
    ...(stores?.traceBufferStore !== undefined
      ? { traceBufferStore: stores.traceBufferStore }
      : {}),
    ...(stores?.driver !== undefined ? { driver: stores.driver } : {}),
    disclosure,
  });
  result.warnings.push(...(await noticesOf(stores, definition)));
  // #627 W (§5.2b): a reply that reached a question this process never sent sends its form here.
  const reply = await withQuestionForm(
    result,
    formDepsOf(stores, runStore, definition, registry, disclosure),
    call,
  );
  // decision C205: a reply on a run that ended with a failed step `realm run resume` takes — this
  // call's own step failed, or the run had ended before it — ends with the way back in.
  // decision C211: a run that ended with cleanup steps left pending says the command that runs
  // them too — any ending.
  // #715 (b) (D6-17, Amendment 4): the snapshot the engine judged its reply on — no second load;
  // after a form's wait (a new reply) the wait's own read, as a deliberate wait prints from its own.
  const left =
    reply === result
      ? judgedSnapshotOf(result)
      : await runStore.get(args.run_id).catch(() => undefined);
  const ended =
    reply.run_phase !== undefined && TERMINAL_PHASES.has(reply.run_phase) ? left : undefined;
  const oldCode = await oldCodeTail(registry, definition, run, left?.record);
  // #729 PR-0: the MCP door's one renderer (next_actions, agent_action, the way sentence); the ended
  // run's ways back in follow the door's next sentence, as before — judged at the snapshot's reading
  // (#715 (b)).
  // #625 A1b-1: how the run ended comes first when someone other than this call ended it (the
  // one "said once" rule, on the engine's own reply; a form's reply decides for itself).
  const tail =
    ended === undefined
      ? ''
      : endedRunWaysSentence(
          ended.record,
          definition,
          ended.at,
          // #625 PR-2b A2b: or a form's answer that carried the run on, whose continuation met
          // another program ending the run (A2a's answer tool's rule).
          (reply === result && saysHowItEnded(result, ended.record)) ||
            (reply.gate_claim?.carried_on === true && saysHowItEnded(reply, ended.record)),
        );
  return {
    ...mcpReplyOf(withHintTail(renderReply(reply, mcpHostOf(stores)), oldCode + tail)),
    continued_by:
      stores?.driver !== undefined
        ? stores.driver
        : { by: null, absent_cause: 'driver_not_recorded' },
  };
}

/** Registers the advance_run MCP tool on the server. */
export function registerAdvanceRun(
  server: McpServer,
  opts: HandleRunStores & WithDoorDisclosure,
): void {
  markServedByTool(opts);
  const door = disclosureOfTool(opts);
  server.registerTool(
    'advance_run',
    {
      ...toolMeta('advance_run'),
      description:
        "Run what a run owes the engine — an expired question's declared on_expiry, then its guards and automatic steps — in this server's environment. Call it when next_actions names it.",
      inputSchema: boundedRefusal(advanceRunArgsSchema),
    },
    limitedTool(
      'advance_run',
      opts,
      async (rawArgs, extra) => {
        const args = rawArgs as z.infer<typeof advanceRunArgsSchema>;
        let disclosure: DisclosureSet | undefined;
        const result = await handleAdvanceRun(args, opts, formCallOf(opts, extra), (set) => {
          disclosure = set;
        });
        const unknown = advanceRunUnknownKeyWarnings(args as Record<string, unknown>);
        // decision C119: `data` and `evidence` are empty in MCP replies, as `execute_step`'s — the
        // run's evidence is read with get_run_state.
        return toolContentOf(
          {
            ...result,
            data: {},
            evidence: [],
            ...(unknown.length > 0 ? { warnings: [...unknown, ...result.warnings] } : {}),
          },
          {
            // #729 PR-4: the set the handler built before its engine call.
            set:
              disclosure ??
              (await setForSubject(door, await replySubject(opts, { runId: args.run_id }))),
            audience: 'agent',
            table: MCP_ENVELOPE_TABLE,
          },
        );
      },
      async (err, rawArgs) => {
        const args = rawArgs as z.infer<typeof advanceRunArgsSchema>;
        const workflowErr = workflowErrorOfThrown(err);
        const contextHint =
          workflowErr.code === 'STATE_WORKFLOW_NOT_FOUND'
            ? `Workflow definition for run '${args.run_id}' not found.`
            : workflowErr.code === 'STATE_RUN_NOT_FOUND'
              ? `Run '${args.run_id}' not found.`
              : `An error occurred before the run could be advanced.`;
        const envelope = renderReply(
          failedReply('advance_run', args.run_id, 0, workflowErr, contextHint),
          mcpHostOf(opts),
        );
        return toolContentOf(withoutRunVersion(mcpReplyOf(envelope)), {
          set: await setForSubject(door, await replySubject(opts, { runId: args.run_id })),
          audience: 'agent',
          table: failedTable(workflowErr),
        });
      },
    ),
  );
}
