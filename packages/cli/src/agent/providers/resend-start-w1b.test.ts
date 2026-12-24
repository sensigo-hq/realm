// resend-start-w1b.test.ts — watcher W1b, Behaviour 3: a request re-sent after a refusal keeps its
// first send's time in `request_start`, at each of the three sites that used to stamp the re-send
// again (Anthropic's tool loop, OpenAI's strict call, OpenAI's tool loop). The SDKs are mocked as in
// gateway-rule-3b.test.ts: each refusal is a constructed error in the shape the SDK throws, held
// 50 ms before it is thrown, and each send notes when it reached the double, so a start taken at the
// re-send is at least 50 ms after the first send arrived.
//
// Every cell carries (a) the break that turns it red and (b) what it prints.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from './anthropic-provider.js';
import { OpenAIProvider } from './openai-provider.js';

const anthropicCreate = vi.fn();
const openaiCreate = vi.fn();
vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(function () {
    return { messages: { create: anthropicCreate } };
  }),
}));
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(function () {
    return { chat: { completions: { create: openaiCreate } } };
  }),
}));

const HOLD_MS = 50;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Body = Record<string, unknown>;
/** One scripted answer: a value to return, or an error to throw after {@link HOLD_MS}. */
let script: unknown[] = [];
let sent: Body[] = [];
/** When each send reached the double (`Date.now()`), in send order. */
let arrivals: number[] = [];

beforeEach(() => {
  for (const create of [anthropicCreate, openaiCreate]) {
    create.mockReset();
    create.mockImplementation(async (body: Body) => {
      arrivals.push(Date.now());
      sent.push(structuredClone(body));
      const next = script.shift();
      if (next === undefined) throw new Error('the test scripted no further answer');
      if (next instanceof Error) {
        await sleep(HOLD_MS);
        throw next;
      }
      return next;
    });
  }
  script = [];
  sent = [];
  arrivals = [];
});

const err400 = (message: string, extra: Record<string, unknown> = {}): Error =>
  Object.assign(new Error(message), { status: 400, ...extra });
const anthropicAnswer = (text: string) => ({
  model: 'claude-test-1',
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 10, output_tokens: 1 },
});
const openaiAnswer = (content: string) => ({
  model: 'gpt-test-1',
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 1 },
});
const HEAD = 'You classify support tickets.\nTicket: ';
const PROMPT = `${HEAD}FAKE-TICKET-W1B`;
const SCHEMA = { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] };
const TOOL = {
  id: 'srv:t',
  serverId: 'srv',
  name: 't',
  description: 'A tool',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
};
const callTool = (async () => ({ content: [{ type: 'text', text: 'ok' }] })) as never;
const PROMPT_CACHE = { value: 'short', source: 'stated', by: 'realm agent' } as const;

/** What a cell prints and checks: the sends, and whether the answered record starts at or before
 *  the first send's arrival. */
function startOf(usage: Array<{ request_start: string }> | undefined) {
  const start = usage?.[0]?.request_start;
  return {
    sends: sent.length,
    records: usage?.length,
    atFirstSend: start !== undefined && Date.parse(start) <= arrivals[0]!,
  };
}

describe('watcher W1b — Behaviour 3: a re-send after a refusal keeps the first send as its start', () => {
  it("Anthropic's tool loop: a main turn refused by a gateway for its markers, re-sent without them", async () => {
    script = [
      err400('messages.0.content.0.cache_control: Extra inputs are not permitted'),
      anthropicAnswer('{"x":"a"}'),
    ];
    const r = await new AnthropicProvider('claude-x', {
      promptCache: PROMPT_CACHE,
      endpoint: 'custom',
    }).callStepWithTools(PROMPT, [TOOL], callTool, {});
    // (a) red when the tool loop's `bounded` stamps the re-send again (its start then 50 ms after
    //     the first send arrived); (b) prints the sends, the records, the arrivals and the start.
    expect(startOf(r.usage), JSON.stringify({ arrivals, usage: r.usage })).toStrictEqual({
      sends: 2,
      records: 1,
      atFirstSend: true,
    });
  });

  it("OpenAI's strict call: a 400 to the strict body, re-sent by the strict ladder without strict", async () => {
    script = [err400('Invalid schema for response_format (fake)'), openaiAnswer('{"x":"a"}')];
    const r = await new OpenAIProvider('gpt-x').callStepWithMeta(PROMPT, SCHEMA, undefined, {
      structuredOutputStrict: true,
    });
    // (a) red when `strictCall`'s `timedCreate` stamps the re-send again; (b) prints the sends, the
    //     records, the meta, the arrivals and the start.
    expect(
      { ...startOf(r.usage), ladder: r.meta?.sent },
      JSON.stringify({ arrivals, usage: r.usage, meta: r.meta }),
    ).toStrictEqual({ sends: 2, records: 1, atFirstSend: true, ladder: false });
  });

  it("OpenAI's tool loop: a main turn refused by a gateway for prompt_cache_key, re-sent without it", async () => {
    script = [
      err400('Extra inputs are not permitted', { param: 'body.prompt_cache_key' }),
      openaiAnswer('{"x":"a"}'),
    ];
    const r = await new OpenAIProvider('gpt-x', 'https://gateway.example.test/v1', false, {
      endpoint: 'custom',
      promptCache: PROMPT_CACHE,
    }).callStepWithTools(PROMPT, [TOOL], callTool, { cachePrefixChars: HEAD.length });
    // (a) red when the tool loop's `bounded` stamps the re-send again; (b) prints the sends, which
    //     carried the key, the records, the arrivals and the start.
    expect(
      { ...startOf(r.usage), keys: sent.map((b) => typeof b['prompt_cache_key']) },
      JSON.stringify({ arrivals, usage: r.usage }),
    ).toStrictEqual({ sends: 2, records: 1, atFirstSend: true, keys: ['string', 'undefined'] });
  });
});
