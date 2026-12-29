// openai-tools.test.ts — a step with tools on OpenAI's current models, which take tools only on
// `/v1/responses`. Maria wants to return her lamp: the step looks up the order with one tool and pays
// the money back with another. The BUILT `realm agent` on a real home, a real MCP server for the shop's
// two tools, and a stand-in for OpenAI and for the shop's own machine. Its answers copy the shape of
// answers that OpenAI gave on 2026-12-29; `phase: commentary` and `failed` are from its documents only.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RunRecord } from '@sensigo/realm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const sdk = (path: string): string =>
  import.meta.resolve(`@modelcontextprotocol/sdk/server/${path}.js`);
const MODEL = 'gpt-6.2-sol';

/** Loaded before `realm`: every https host is the stand-in's, and nothing leaves the computer. */
const PRELOAD = `const ask = globalThis.fetch;
globalThis.fetch = (url, init) => ask(String(url).replace('https://', process.env.STAND_IN + '/'), init);
`;
/** The shop's tools. \`note\` of a refund is optional. Each call is a line of the ledger. */
const SHOP = `import { Server } from ${JSON.stringify(sdk('index'))};
import { StdioServerTransport } from ${JSON.stringify(sdk('stdio'))};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/types.js'))};
import { appendFileSync } from 'node:fs';
const text = { type: 'string' };
const tools = [
  { name: 'get_order', description: 'Returns one order.', inputSchema: { type: 'object', properties: { order: text }, required: ['order'], additionalProperties: false } },
  { name: 'refund', description: 'Pays money back.', inputSchema: { type: 'object', properties: { order: text, eur: { type: 'number' }, note: text }, required: ['order', 'eur'] } },
];
const server = new Server({ name: 'shop', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  appendFileSync(process.argv[2], params.name + ' ' + JSON.stringify(params.arguments) + '\\n');
  return { content: [{ type: 'text', text: params.name === 'refund' ? 'paid back' : 'a lamp, 84.60 EUR' }] };
});
await server.connect(new StdioServerTransport());
`;

type Json = Record<string, unknown>;
/** The model's thinking as OpenAI gives it back: nobody but OpenAI can read it. */
const SECRET = 'gAAAA-encrypted-thinking';
const thinking = {
  type: 'reasoning',
  id: 'rs_1',
  summary: [],
  content: [],
  encrypted_content: SECRET,
};
const calls = (name: string, args: string, more = {}): Json => ({
  type: 'function_call',
  id: `fc_${name}`,
  call_id: `call_${name}`,
  name,
  arguments: args,
  status: 'completed',
  ...more,
});
const says = (text: string, phase = 'final_answer'): Json => ({
  type: 'message',
  id: `msg_${phase}`,
  role: 'assistant',
  phase,
  status: 'completed',
  content: [{ type: 'output_text', text, annotations: [], logprobs: [] }],
});
const LOOK = calls('get_order', '{"order":"A-1041"}');
const PAY = calls('refund', '{"order":"A-1041","eur":78.68}');
const DONE = says('{"refunded":78.68}');

/** One answer: the items of its \`output\`, or a whole body that says how it ended. */
type Answer = Json[] | { status: string; error?: object; output: Json[] };
let answers: Answer[];
let requests: { to: string; raw: string; body: Json }[];
const usage = { input_tokens: 310, output_tokens: 56 };
const cached = { cached_tokens: 200, cache_write_tokens: 100 };

/** The same answer in the shape of the interface that was asked. */
function inShapeOf(path: string, answer: Answer): Json {
  const { output, ...how } = Array.isArray(answer)
    ? { output: answer, status: 'completed' }
    : answer;
  if (path.endsWith('/responses')) {
    const spent = { ...usage, input_tokens_details: cached };
    return {
      id: 'resp_1',
      object: 'response',
      model: MODEL,
      store: false,
      error: null,
      ...how,
      output,
      usage: spent,
    };
  }
  const text = output.flatMap((item) => (item['content'] as Json[] | undefined) ?? []);
  const called = output.filter((item) => item['type'] === 'function_call');
  const tool_calls = called.map((c) => ({
    id: c['call_id'],
    type: 'function',
    function: { name: c['name'], arguments: c['arguments'] },
  }));
  const message = {
    role: 'assistant',
    content: text.length > 0 ? text[0]!['text'] : null,
    ...(called.length > 0 ? { tool_calls } : {}),
  };
  const spent = { prompt_tokens: 310, completion_tokens: 56, prompt_tokens_details: cached };
  return { model: MODEL, choices: [{ message, finish_reason: 'stop' }], usage: spent };
}

let h: TempHome & { readonly root: string };
let service: Server;
let address: string;
beforeEach(async () => {
  h = await makeTempHome();
  writeFileSync(join(h.root, 'preload.mjs'), PRELOAD);
  writeFileSync(join(h.root, 'shop.mjs'), SHOP);
  [answers, requests] = [[], []];
  service = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += String(chunk)));
    req.on('end', () => {
      const reply = (body: Json): void => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET') return reply({ id: MODEL });
      requests.push({ to: req.url!, raw, body: JSON.parse(raw) as Json });
      reply(inShapeOf(req.url!, answers.shift() ?? [DONE]));
    });
  });
  await new Promise<void>((ready) => service.listen(0, '127.0.0.1', ready));
  address = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
});
afterEach(async () => {
  service.closeAllConnections();
  await new Promise((closed) => service.close(closed));
  await h.cleanup();
});

/** Runs the built `realm` to its end. */
async function realm(...args: string[]): Promise<{ code: number | null; said: string }> {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: h.root,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'dana',
      OPENAI_API_KEY: 'fake-openai-0000',
      STAND_IN: address,
      NODE_OPTIONS: `--import ${pathToFileURL(join(h.root, 'preload.mjs')).href}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => void (said += String(chunk)));
  const code = await new Promise<number | null>((done) => child.on('close', done));
  return { code, said };
}

/** Maria's refund, with `more` of the step's keys, asked as `asked` says. */
async function refund(more = '', asked = ['--provider', 'openai', '--model', MODEL]) {
  writeFileSync(
    join(h.root, 'refund.yaml'),
    `id: refund\nname: Refund\nversion: 1\nmcp_servers:\n  - id: shop\n    transport: stdio\n` +
      `    command: '${process.execPath}'\n    args: ['${join(h.root, 'shop.mjs')}', '${join(h.root, 'ledger')}']\n` +
      `steps:\n  pay_back:\n    description: Pay Maria back.\n    execution: agent\n` +
      `    prompt: Maria returns her lamp, order A-1041.\n    tools: ['shop:get_order', 'shop:refund']\n` +
      `    structured_output: strict\n    input_schema:\n      type: object\n      required: [refunded]\n` +
      `      properties: { refunded: { type: number } }\n${more}`,
  );
  const { code, said } = await realm('agent', '--workflow', 'refund.yaml', '--register', ...asked);
  const id = /^Run ID: (.+)$/m.exec(said)![1]!;
  const { record } = await h.home.runStore.get(id);
  return { code, said, id, record, answer: record.evidence.at(-1)?.output_summary };
}
const ledger = (): string[] =>
  existsSync(join(h.root, 'ledger'))
    ? readFileSync(join(h.root, 'ledger'), 'utf8').trim().split('\n')
    : [];
const PAID_ONCE = ['get_order {"order":"A-1041"}', 'refund {"order":"A-1041","eur":78.68}'];
/** Everything Realm wrote in its home. */
const written = (folder = join(h.root, '.realm')): string =>
  readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'))
    .join('\n');

const NEWER = '/api.openai.com/v1/responses';
const asks = (): string[] => requests.map((request) => request.to);

it("check 1: Maria's order is looked up and paid back once, on OpenAI's newer interface", async () => {
  const [first, second] = [[LOOK], [thinking, says('Paying it.', 'commentary'), PAY]];
  answers = [first, second, [DONE]];
  const { code, answer } = await refund();
  // (1) red on the base, which asks `/v1/chat/completions`, where these models refuse tools; red also
  // when a tool runs twice; (2) prints the exit code, the answer, the shop's ledger and the addresses.
  expect([code, answer, ledger(), asks()]).toEqual([
    0,
    { refunded: 78.68 },
    PAID_ONCE,
    [NEWER, NEWER, NEWER],
  ]);
  // (1) red when a request leaves `store` out: OpenAI then keeps the conversation; (2) prints them.
  expect(requests.map(({ body }) => body['store'])).toEqual([false, false, false]);
  const result = (call: Json, text: string): Json => ({
    type: 'function_call_output',
    call_id: call['call_id'],
    output: JSON.stringify({ content: [{ type: 'text', text }] }),
  });
  // (1) red when an item of an answer is dropped, changed or moved: the model's thinking goes back
  // whole, where it stood; (2) prints the conversation as the last request sent it.
  expect((requests[2]!.body['input'] as Json[]).slice(2)).toEqual([
    ...first,
    result(LOOK, 'a lamp, 84.60 EUR'),
    ...second,
    result(PAY, 'paid back'),
  ]);
}, 60_000);

it("check 2: another address than OpenAI's own is asked as before, byte for byte", async () => {
  // Every kind of request: the first, after a tool, a correction, and the last one with no tool left.
  answers = [[LOOK], [says('{"refunded":"yes"}')], [PAY], [DONE]];
  const there = ['--base-url', `${address}/shop/v1`, '--strict-base-url'];
  await refund('    max_tool_calls: 3\n', ['--provider', 'openai', '--model', MODEL, ...there]);
  const before = new URL('./openai-tools.other-address.json', import.meta.url);
  // (1) red when a byte of them changes, or the way follows the model's name; (2) prints the requests.
  // The file was written by this test on the commit before the newer interface came.
  expect(requests.map(({ to, raw }) => [to, raw])).toEqual(
    JSON.parse(readFileSync(before, 'utf8')),
  );
}, 60_000);

it.each([
  ['its host for Europe', 'eu.api.openai.com', '', ['--base-url', 'https://eu.api.openai.com/v1']],
  ['a name in realm.yaml with its address', 'api.openai.com', '    model: desk\n', []],
])(
  'check 2: %s is asked on the newer one',
  async (_, host, more, asked) => {
    writeFileSync(
      join(h.root, 'realm.yaml'),
      `version: 1\nrunner:\n  models:\n    desk: { provider: openai, model: ${MODEL}, address: 'https://api.openai.com/v1' }\n`,
    );
    const { answer } = await refund(more, ['--provider', 'openai', '--model', MODEL, ...asked]);
    const [first] = requests;
    // (1) red when the way is read from `endpoint`, which calls both another address; (2) prints the
    // answer, and where the first request went for which model.
    expect([answer, first!.to, first!.body['model']]).toEqual([
      { refunded: 78.68 },
      `/${host}/v1/responses`,
      MODEL,
    ]);
  },
  60_000,
);

it('check 3: OpenAI fails after the refund: the request is made again, the refund is not', async () => {
  const error = { code: 'server_error', message: 'The server had an error.' };
  const failed = { status: 'failed', error, output: [] };
  answers = [[LOOK], [PAY], failed, [DONE]];
  const paid = await refund(
    '    retry: { max_attempts: 2, backoff: exponential, base_delay_ms: 1 }\n',
  );
  const tries = (record: RunRecord) => record.evidence.at(-1)?.model_attempts;
  // (1) red when the failure is thrown after the send, where `retry` does not see it, or is read as an
  // answer; (2) prints the ledger, the requests and the tries.
  expect([paid.answer, ledger(), asks().length, tries(paid.record)]).toEqual([
    { refunded: 78.68 },
    PAID_ONCE,
    4,
    [expect.objectContaining({ status: 500, kind: 'transient' })],
  ]);
}, 60_000);

it('check 3: with no try left, the record says 500, not the 200 it came with', async () => {
  const error = { code: 'server_error', message: 'The server had an error.' };
  answers = [{ status: 'failed', error, output: [PAY] }];
  const { code, record } = await refund();
  const { message, error_class, last_observed_status } = record.drive_failures!.entries[0]!;
  // (1) red when the status is the one of the HTTP answer; (2) prints the exit code, the ledger and the
  // record's entry.
  expect([code, ledger(), message, error_class, last_observed_status]).toEqual([
    1,
    [],
    '500 The server had an error.',
    'api_status',
    500,
  ]);
}, 60_000);

it('check 4: what the model says along the way is not its answer', async () => {
  const along = (text: string): Json => says(text, 'commentary');
  answers = [[along('{"refunded":0} so far.'), DONE, along('Not {"refunded":84.60}.')]];
  // (1) red when the texts are joined, or the first or the last is taken; (2) prints the answer and how
  // often the model was asked for it.
  expect([(await refund()).answer, asks().length]).toEqual([{ refunded: 78.68 }, 1]);
}, 60_000);

it('check 5: a tool with an optional field keeps it optional', async () => {
  await refund();
  const tools = requests[0]!.body['tools'] as Json[];
  // (1) red when `strict` is left out: OpenAI then makes the refund's `note` required; (2) prints each
  // tool's `strict` and the refund's required fields.
  expect([
    tools.map((tool) => [tool['name'], tool['strict']]),
    (tools[1]!['parameters'] as Json)['required'],
  ]).toEqual([
    [
      ['get_order', true],
      ['refund', false],
    ],
    ['order', 'eur'],
  ]);
}, 60_000);

it("check 6: inspect shows the step as on the older way, and the model's thinking is kept nowhere", async () => {
  const script = [[LOOK], [thinking, PAY], [DONE]];
  answers = [...script];
  const newer = await refund();
  const shown = (await realm('run', 'inspect', newer.id, '--verbose')).said;
  // (1) red when the items are recorded, printed or logged as they came; (2) prints which text has it.
  expect([written(), newer.said, shown].map((text) => text.includes(SECRET))).toEqual([
    false,
    false,
    false,
  ]);
  answers = [...script];
  const there = ['--base-url', `${address}/shop/v1`, '--strict-base-url'];
  const older = await refund('', ['--provider', 'openai', '--model', MODEL, ...there]);
  /** The tokens of the step, and the texts between it and its model. */
  const kept = (said: string): string[] => [
    /930 prompt tokens.* model gpt|$/.exec(said)![0],
    /cache: read \d+, wrote \d+|$/.exec(said)![0],
    /Message 1 [^]*(?=Tool list)|$/.exec(said)![0],
  ];
  // (1) red when a number is read under its older name, or an item can't be read as a message; (2)
  // prints the tokens and the texts of the two.
  expect(kept(shown)).toEqual(kept((await realm('run', 'inspect', older.id, '--verbose')).said));
  expect(kept(shown)).not.toContain('');
}, 60_000);
