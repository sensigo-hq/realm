// answer-ended-early.test.ts — a model's answer that stopped too early is never used, and none of the
// tools it asks for is called.
//
// The model is writing "refund Maria 40 EUR, order 1187" and hits its length limit after "refund
// Maria": a refund without an amount. The cells drive `runAgent` with Realm's own providers over a
// scripted `fetch` (fake keys only) and read which tools were called, with what, the screen, the
// record and what `realm run inspect` shows. Every cell carries (a) the break that turns it red and
// (b) what it prints.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStore, createLeaseDouble } from '@sensigo/realm-testing';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  createDefaultRegistry,
  declareReleaseLine,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { inspectRun } from '../commands/inspect.js';
import type { McpClient } from './mcp/mcp-extensions.js';
import { AnthropicProvider } from './providers/anthropic-provider.js';
import { OpenAIProvider } from './providers/openai-provider.js';
import { OpenAIReasoningProvider } from './providers/openai-reasoning-provider.js';
import { runAgent, type AgentDeps } from './run-agent.js';

/** One answer of the model: a text, calls (`args` as far as they came), and the vendor's end word. */
interface Answer {
  text?: string;
  calls?: Array<[name: string, args: string]>;
  end?: string;
  refusal?: string;
}
type Vendor = 'anthropic' | 'openai' | 'o1';

const anthropicBody = ({ text, calls = [], end }: Answer): unknown => ({
  type: 'message',
  role: 'assistant',
  model: 'claude-test-1',
  content: [
    ...(text !== undefined ? [{ type: 'text', text }] : []),
    // Anthropic gives a call's input as an object: of a cut one, the members that had arrived.
    ...calls.map(([name, args], i) => ({
      type: 'tool_use',
      id: `toolu_${i}`,
      name,
      input: JSON.parse(args.endsWith('}') ? args : `${args.slice(0, args.lastIndexOf(','))}}`),
    })),
  ],
  stop_reason: end,
  usage: { input_tokens: 10, output_tokens: 5 },
});
const openAiBody = ({ text, calls, end, refusal }: Answer): unknown => ({
  model: 'gpt-test',
  choices: [
    {
      index: 0,
      finish_reason: end,
      message: {
        role: 'assistant',
        content: text ?? null,
        refusal: refusal ?? null,
        ...(calls !== undefined
          ? {
              tool_calls: calls.map(([name, args], i) => ({
                id: `call_${i}`,
                type: 'function',
                function: { name, arguments: args },
              })),
            }
          : {}),
      },
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
});

let answers: Answer[] = [];
let sent = 0;
let screen: string[] = [];
let called: string[] = [];

beforeEach(() => {
  [answers, sent, screen, called] = [[], 0, [], []];
  vi.stubEnv('ANTHROPIC_API_KEY', 'fake-key-0000');
  vi.stubEnv('OPENAI_API_KEY', 'fake-key-0000');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) => {
      sent += 1;
      const next = answers.shift();
      if (next === undefined) throw new Error('the test scripted no further answer');
      const body = String(url).includes('/messages') ? anthropicBody(next) : openAiBody(next);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  for (const say of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, say).mockImplementation((...a: unknown[]) => screen.push(a.join(' ')));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const shop: McpClient = {
  async connect() {},
  async getTools(_server: string, names: string[]) {
    return names.map((name) => ({ name, description: name, inputSchema: { type: 'object' } }));
  },
  async call(_server: string, tool: string, args: unknown) {
    called.push(`${tool} ${JSON.stringify(args)}`);
    return { result: 'ok' };
  },
  async disconnect() {},
} as unknown as McpClient;

const TOOLS = { tools: ['shop:lookup_order', 'shop:refund'] };
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['done'],
  properties: { done: { type: 'string' } },
};

/** One drive of the step `refund_maria`; what was called, sent, kept and shown. */
async function drive(vendor: Vendor, step: Record<string, unknown>, script: Answer[]) {
  answers = [...script];
  const definition = {
    id: 'desk',
    name: 'Desk',
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    ...('tools' in step
      ? { mcp_servers: [{ id: 'shop', transport: 'stdio', command: 'npx' }] }
      : {}),
    steps: {
      refund_maria: {
        description: 'Refund Maria.',
        execution: 'agent',
        input_schema: SCHEMA,
        ...step,
      },
    },
  } as unknown as WorkflowDefinition;
  const store = new InMemoryStore({ leases: createLeaseDouble() });
  const { id } = (await store.create({ workflowId: 'desk', workflowVersion: 1, params: {} }))
    .record;
  const workflowStore = {
    register: async () => {},
    get: async () => definition,
    list: async () => [definition],
  };
  declareReleaseLine(workflowStore);
  const provider = {
    anthropic: () => new AnthropicProvider('claude-test-1'),
    openai: () => new OpenAIProvider('gpt-4o'),
    o1: () => new OpenAIReasoningProvider('o1'),
  }[vendor]();
  await runAgent(
    {
      store,
      workflowStore,
      provider,
      registry: createDefaultRegistry(),
      mcpClientFactory: () => shop,
    } as unknown as AgentDeps,
    { existingRunId: id, definition, params: {} },
  ).catch(() => undefined);
  const { record } = await store.get(id);
  const failed = record.drive_failures?.entries.at(-1);
  return {
    called,
    sent,
    completed: record.completed_steps,
    answer: record.evidence.at(-1)?.output_summary,
    reason: failed?.message,
    billed: failed?.usage?.length,
    screen: screen.join('\n'),
    inspect: await inspectRun(id, store, workflowStore as never),
  };
}

const WHOLE: [string, string] = ['refund', '{"customer":"Ion","amount":15,"order":"1186"}'];
const CUT: [string, string] = ['refund', '{"customer":"Maria","amou'];
const DONE = '{"done":"yes"}';
const NAME = { anthropic: 'Anthropic', openai: 'OpenAI', o1: 'OpenAI' };
const LENGTH = { anthropic: 'max_tokens', openai: 'length', o1: 'length' };
const cutOff = (vendor: Vendor, tools = ''): string =>
  `${NAME[vendor]}'s answer was cut off at its length limit (${LENGTH[vendor]}), so Realm did not use it${tools}. ` +
  'Ask the step for a shorter answer, or split the step in two.';

describe('check 1: a cut-off answer in a step with tools', () => {
  it.each(['anthropic', 'openai'] as const)(
    '%s: neither the whole refund nor the cut one is made, and the step says why',
    async (vendor) => {
      const got = await drive(vendor, TOOLS, [
        { calls: [['lookup_order', '{"order":"1187"}']], end: 'tool_use' },
        { calls: [WHOLE, CUT], end: LENGTH[vendor] },
        { text: DONE, end: 'stop' },
      ]);
      const why = cutOff(vendor, ' and called none of the tools it asked for: refund');
      // (a) red when a tool of the cut answer is called, or another request follows; (b) prints the
      //     calls with what they were given, the requests, and the reason where a person reads it.
      expect({
        called: got.called,
        sent: got.sent,
        billed: got.billed,
        reason: got.reason,
        screen: got.screen.includes(why),
        inspect: got.inspect.includes(why),
      }).toEqual({
        called: ['lookup_order {"order":"1187"}'],
        sent: 2,
        billed: 2,
        reason: why,
        screen: true,
        inspect: true,
      });
    },
  );

  it.each(['anthropic', 'openai'] as const)(
    '%s: the last answer, asked for without tools, is not used either when it was cut',
    async (vendor) => {
      const got = await drive(vendor, { ...TOOLS, max_tool_calls: 1 }, [
        { calls: [WHOLE], end: 'tool_use' },
        { text: DONE, end: LENGTH[vendor] },
      ]);
      // (a) red when the final request's answer is read without its end word; (b) prints the reason.
      expect([got.completed, got.reason]).toEqual([[], cutOff(vendor)]);
    },
  );
});

describe('check 2: a cut-off answer that happens to parse, in a step without tools', () => {
  const NO = '{"done":"no"} and then';

  it.each([
    ['anthropic', 'max_tokens'],
    ['anthropic', 'model_context_window_exceeded'],
    ['openai', 'length'],
    ['o1', 'length'],
  ] as const)(
    '%s, %s: the answer to the one re-ask is used, not the cut one',
    async (vendor, end) => {
      const got = await drive(vendor, {}, [
        { text: NO, end },
        { text: DONE, end: 'stop' },
      ]);
      // (a) red when the first answer is taken because it parses; (b) prints the step's answer.
      expect([got.sent, got.answer]).toEqual([2, { done: 'yes' }]);
    },
  );

  it.each([
    ['anthropic', 'max_tokens', cutOff('anthropic')],
    [
      'anthropic',
      'model_context_window_exceeded',
      'The conversation of this step no longer fits the model (model_context_window_exceeded), so Realm did not use the answer. Give the step less text or fewer tool calls.',
    ],
    ['openai', 'length', cutOff('openai')],
    ['o1', 'length', cutOff('o1')],
  ] as const)(
    '%s, %s: a re-ask that is cut too fails with the reason',
    async (vendor, end, why) => {
      const got = await drive(vendor, {}, [
        { text: NO, end },
        { text: NO, end },
      ]);
      // (a) red when the second answer is taken because it parses; (b) prints the reason.
      expect([got.sent, got.completed, got.reason]).toEqual([2, [], why]);
    },
  );

  it("OpenAI's strict path, which has no re-ask, fails with the reason", async () => {
    const strict = { structured_output: 'strict' };
    const got = await drive('openai', strict, [{ text: DONE, end: 'length' }]);
    // (a) red when the strict path reads the answer without its end word; (b) prints the reason.
    expect([got.sent, got.completed, got.reason]).toEqual([1, [], cutOff('openai')]);
  });
});

describe('check 3: a refusal', () => {
  const SAID = 'I can not help with that.';
  const REFUSALS = [
    [
      'anthropic',
      { text: SAID, end: 'refusal' },
      "Anthropic's model refused the request (refusal).",
    ],
    [
      'openai',
      { refusal: SAID, end: 'stop' },
      `OpenAI's model refused the request (refusal): ${SAID}`,
    ],
    [
      'openai',
      { text: '', end: 'content_filter' },
      "OpenAI's model refused the request (content_filter).",
    ],
  ] as const;

  it.each(REFUSALS)('%s, %o: a step with tools asks once and says why', async (vendor, no, why) => {
    const got = await drive(vendor, TOOLS, [no, no, no]);
    // (a) red when Realm asks again; (b) prints the requests and the reason.
    expect([got.sent, got.completed, got.reason]).toEqual([1, [], why]);
  });

  it.each([...REFUSALS, ['o1', { refusal: SAID }, REFUSALS[1][2]] as const])(
    '%s, %o: a step without tools asks once and says why',
    async (vendor, no, why) => {
      const got = await drive(vendor, {}, [no, no]);
      // (a) red when the refused request is asked again; (b) prints the requests and the reason.
      expect([got.sent, got.completed, got.reason]).toEqual([1, [], why]);
    },
  );

  it.each(REFUSALS)(
    '%s, %o: with on_model_failure: default the step takes its default answer',
    async (vendor, no, why) => {
      const step = {
        ...TOOLS,
        input_schema: undefined,
        output_schema: SCHEMA,
        on_model_failure: 'default',
        validation_exhaustion: { default_output: { done: 'by hand' } },
      };
      const got = await drive(vendor, step, [no, no]);
      // (a) red when Realm asks again, or the refusal is not a failed model request; (b) prints the
      //     requests, the step's answer and whether inspect gives the reason.
      expect([got.sent, got.answer, got.inspect.includes(why)]).toEqual([
        1,
        { done: 'by hand' },
        true,
      ]);
    },
  );
});
