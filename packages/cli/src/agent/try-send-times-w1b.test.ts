// try-send-times-w1b.test.ts — watcher W1b at the drive: each failed try of a model request records
// when it was sent (`sent_at`), and `get_run_state`'s step view starts a retried attempt at its
// earliest timed send. Realm's real Anthropic provider and SDK drive each step over a scripted
// `fetch` that notes when each send reaches it and holds each 529 for 50 ms before answering, so a
// time read after the send is at least 50 ms late; a provider module double covers the module's
// whole-call retry. Fake keys only.
//
// Every cell carries (a) the break that turns it red and (b) what it prints.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStore, createLeaseDouble } from '@sensigo/realm-testing';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  createDefaultRegistry,
  declareReleaseLine,
  type EvidenceSnapshot,
  type RunRecord,
  type UsageRecord,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { runAgent, type AgentDeps } from './run-agent.js';
import { AnthropicProvider } from './providers/anthropic-provider.js';
import {
  LlmProvider,
  type CallStepWithMetaResult,
  type ProviderCapabilities,
} from './providers/llm-provider.js';
import { handleGetRunState } from '@sensigo/realm-mcp/dist/tools/get-run-state.js';

type Wire = (init: RequestInit | undefined) => Response | Promise<Response>;
let script: Wire[] = [];
/** When each send reached the double (`Date.now()`), in send order. */
let arrivals: number[] = [];

beforeEach(() => {
  script = [];
  arrivals = [];
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-fake-w1b-0000');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      arrivals.push(Date.now());
      const next = script.shift();
      if (next === undefined) throw new Error('the test scripted no further answer');
      return next(init);
    }),
  );
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const HOLD_MS = 50;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const JSONH = { 'content-type': 'application/json' };
const answer: Wire = () =>
  new Response(
    JSON.stringify({
      id: 'msg_fake_w1b',
      type: 'message',
      role: 'assistant',
      model: 'claude-test-1',
      content: [{ type: 'text', text: '{"answer":"ok"}' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
    { status: 200, headers: JSONH },
  );
/** A 529, answered only after {@link HOLD_MS}. */
const held529: Wire = async () => {
  await sleep(HOLD_MS);
  return new Response(
    JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
    { status: 529, headers: JSONH },
  );
};

const workflow = (id: string, step: Record<string, unknown>) =>
  ({
    id,
    name: id,
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    steps: { s: { description: 'Answer with JSON.', execution: 'agent', ...step } },
  }) as unknown as WorkflowDefinition;
const workflowStoreOf = (def: WorkflowDefinition) => {
  const workflowStore = { get: async () => def, register: async () => {}, list: async () => [def] };
  declareReleaseLine(workflowStore);
  return workflowStore;
};

async function drive(
  def: WorkflowDefinition,
  provider: LlmProvider,
  extra: Partial<AgentDeps> = {},
): Promise<{ run: RunRecord; startedAt: unknown; store: InMemoryStore }> {
  const store = new InMemoryStore({ leases: createLeaseDouble() });
  const { record } = await store.create({ workflowId: def.id, workflowVersion: 1, params: {} });
  await runAgent(
    {
      store,
      workflowStore: workflowStoreOf(def),
      provider,
      registry: createDefaultRegistry(),
      ...extra,
    } as unknown as AgentDeps,
    { existingRunId: record.id, definition: def, params: {} },
  ).catch((err: unknown) => err);
  const run = (await store.get(record.id)).record;
  const state = await handleGetRunState(
    { run_id: run.id, include_steps: true },
    { runStore: store, workflowStore: workflowStoreOf(def) as never },
  );
  const attempts = state.steps?.['s']?.attempts;
  const last = attempts?.[attempts.length - 1];
  return { run, startedAt: last?.started_at ?? last?.started_at_absent, store };
}
const entryOf = (run: RunRecord): EvidenceSnapshot | undefined =>
  [...run.evidence].reverse().find((e) => e.step_id === 's' && e.kind !== 'gate_response');
const msOf = (stamp: unknown): number =>
  typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN;
const requestsOf = (entry: EvidenceSnapshot | undefined): UsageRecord[] =>
  (entry?.diagnostics?.cache as { requests?: UsageRecord[] } | undefined)?.requests ?? [];

describe('watcher W1b — Behaviour 1: a retried request 0, each try timed before its send', () => {
  it('two held 529s, then an answer: each try was sent before it reached the double, and the record starts at the first send', async () => {
    const def = workflow('w1b-b1', {
      retry: { max_attempts: 3, backoff: 'fixed', base_delay_ms: 1 },
    });
    script = [held529, held529, answer];
    const { run, startedAt } = await drive(def, new AnthropicProvider('claude-test-1'));
    const entry = entryOf(run);
    const tries = entry?.model_attempts ?? [];
    const record = requestsOf(entry).find((r) => r.request_index === 0);
    // (a) red when a try's send time is read after its send (then at least 50 ms after it reached
    //     the double), or a try carries none; red when the record's start is taken after the first
    //     send; (b) prints the arrivals, the tries' times and the record's start.
    expect(
      {
        phase: run.run_phase,
        tries: tries.length,
        eachSentBeforeArrival: tries.map((t, i) => msOf(t.sent_at) <= arrivals[i]!),
        inSendOrder: msOf(tries[0]?.sent_at) <= msOf(tries[1]?.sent_at),
        recordAtFirstSend: msOf(record?.request_start) <= arrivals[0]!,
        viewStartsAtFirstSend: startedAt === record?.request_start,
      },
      JSON.stringify({ arrivals, tries, start: record?.request_start, startedAt }),
    ).toStrictEqual({
      phase: 'completed',
      tries: 2,
      eachSentBeforeArrival: [true, true],
      inSendOrder: true,
      recordAtFirstSend: true,
      viewStartsAtFirstSend: true,
    });
  });
});

describe('watcher W1b — Behaviour 2: request 0 never answered, on a step with on_model_failure: fail', () => {
  it("every send a held 529: the attempt has no record, and the view starts it at the first try's sent_at", async () => {
    const def = workflow('w1b-b2', {
      retry: { max_attempts: 2, backoff: 'fixed', base_delay_ms: 1 },
      on_model_failure: 'fail',
    });
    script = [held529, held529];
    const { run, startedAt } = await drive(def, new AnthropicProvider('claude-test-1'));
    const entry = entryOf(run);
    const tries = entry?.model_attempts ?? [];
    // (a) red when the view reads only request 0's record (then `start_not_recorded`), or the first
    //     try carries no `sent_at`; (b) prints the entry's status, its tries and the view's start.
    expect(
      {
        status: entry?.status,
        records: requestsOf(entry).length,
        tries: tries.length,
        startedAt,
      },
      JSON.stringify({ arrivals, tries }),
    ).toStrictEqual({
      status: 'error',
      records: 0,
      tries: 2,
      startedAt: tries[0]?.sent_at,
    });
    expect(msOf(tries[0]?.sent_at) <= arrivals[0]!, JSON.stringify({ arrivals, tries })).toBe(true);
  });
});

/** A provider module that is silent about retries: Realm tries its whole call again. Its first
 *  call is held {@link HOLD_MS} and fails with a 529; the next returns a record stamped at its own
 *  call, as a module stamps it. */
class Module extends LlmProvider {
  calls = 0;
  override capabilities(): ProviderCapabilities {
    return { jsonMode: false };
  }
  async callStep(): Promise<Record<string, unknown>> {
    throw new Error('not used');
  }
  override async callStepWithMeta(): Promise<CallStepWithMetaResult> {
    this.calls += 1;
    if (this.calls === 1) {
      await sleep(HOLD_MS);
      throw Object.assign(new Error('overloaded (fake module)'), { status: 529 });
    }
    const usage: UsageRecord[] = [
      {
        request_index: 0,
        request_start: new Date().toISOString(),
        prompt_tokens: 10,
        output_tokens: 5,
      },
    ];
    return { output: { answer: 'ok' }, usage };
  }
}

describe("watcher W1b — Behaviour 4: a provider module's whole-call retry, through the real drive", () => {
  it("the failed call is a try with sent_at, and the attempt starts there, before the answering call's record", async () => {
    const mod = new Module();
    const { run, startedAt } = await drive(
      workflow('w1b-b4', { retry: { max_attempts: 2, backoff: 'fixed', base_delay_ms: 1 } }),
      mod,
      { providerId: 'module:my-provider.mjs' } as Partial<AgentDeps>,
    );
    const entry = entryOf(run);
    const tries = entry?.model_attempts ?? [];
    const record = requestsOf(entry).find((r) => r.request_index === 0);
    // (a) red when request 0's record is taken before its tries (the view then shows the answering
    //     call's later start), or the module path writes no `sent_at`; (b) prints the calls, the
    //     tries, the record's start and the view's start.
    expect(
      {
        calls: mod.calls,
        phase: run.run_phase,
        tries: tries.map((t) => ({
          request: t.request,
          status: t.status,
          timed: t.sent_at !== undefined,
        })),
        startedAt,
        triedBeforeRecord: msOf(tries[0]?.sent_at) < msOf(record?.request_start),
      },
      JSON.stringify({ tries, start: record?.request_start, startedAt }),
    ).toStrictEqual({
      calls: 2,
      phase: 'completed',
      tries: [{ request: 0, status: 529, timed: true }],
      startedAt: tries[0]?.sent_at,
      triedBeforeRecord: true,
    });
  });
});
