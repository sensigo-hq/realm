// answers-in-parts.test.ts — the hardest step of a refund: does Maria get 400 EUR back? It is asked to
// think as long as it can (`effort: max`), and such an answer comes in parts. The BUILT `realm agent` on
// a real home, a real MCP server for the shop's one tool, and a stand-in that sends Anthropic's events.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BOTH_KEYS, makeModelShop, step, type ModelShop } from '../test-support/model-shop.js';
import { runIds } from '../test-support/temp-home.js';

const SONNET = 'claude-sonnet-5-5';
const sdk = (path: string): string =>
  JSON.stringify(import.meta.resolve(`@modelcontextprotocol/sdk/${path}.js`));
/** The shop's one tool, which notes what it was called with. */
const TILL = `import { appendFileSync } from 'node:fs';
import { Server } from ${sdk('server/index')};
import { StdioServerTransport } from ${sdk('server/stdio')};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk('types')};
const server = new Server({ name: 'shop', version: '1.0.0' }, { capabilities: { tools: {} } });
const inputSchema = { type: 'object', properties: { order: { type: 'string' }, eur: { type: 'number' } }, required: ['order', 'eur'] };
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'refund', description: 'Pays money back.', inputSchema }] }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  appendFileSync(process.argv[2], JSON.stringify(params.arguments) + '\\n');
  return { content: [{ type: 'text', text: 'paid' }] };
});
await server.connect(new StdioServerTransport());
`;
/** Node's five minutes of silence, made 0.9 s; every other limit is as Realm gives it. */
const SHORT_SILENCE = `const place = Symbol.for('undici.globalDispatcher.1');
void Request;
const inForce = globalThis[place];
const short = (ms) => (ms === 300_000 ? 900 : ms);
globalThis[place] = { dispatch: (options, handler) => inForce.dispatch({ ...options, headersTimeout: short(options.headersTimeout), bodyTimeout: short(options.bodyTimeout) }, handler) };
`;
const REFUND = { tool: 'refund', args: { order: 'A-1041', eur: 400 } };
const DONE = `{ type: object, required: [done], properties: { done: { type: boolean } } }`;

let shop: ModelShop;
/** A new shop, whose steps have no earlier runs. */
async function open(): Promise<void> {
  shop = await makeModelShop();
  const { root } = shop.h;
  writeFileSync(join(root, 'till.mjs'), TILL);
  writeFileSync(join(root, 'silence.mjs'), SHORT_SILENCE);
  shop.claude.room = 128_000;
  shop.claude.thinking = { type: 'thinking', thinking: 'The lamp is broken.', signature: 'SIG' };
  shop.claude.usage = {
    input_tokens: 100,
    cache_read_input_tokens: 40,
    cache_creation_input_tokens: 7,
    output_tokens: 77,
  };
}
beforeEach(open);
afterEach(() => shop.close());

/** The deciding step at `effort`, then one that asks for none. */
function write(effort: string, more = ''): void {
  const [till, paid] = ['till.mjs', 'paid.log'].map((file) => join(shop.h.root, file));
  shop.write(
    `mcp_servers: [{ id: shop, transport: stdio, command: '${process.execPath}', args: ['${till}', '${paid}'] }]\n`,
    step(
      'decide',
      '',
      undefined,
      `, input_schema: ${DONE}, tools: ['shop:refund'], effort: ${effort}${more}`,
    ),
    step('answer', 'decide', undefined, `, input_schema: ${DONE}`),
  );
}
const drive = (...args: string[]) =>
  shop.agent(BOTH_KEYS, '--register', '--provider', 'anthropic', '--model', SONNET, ...args);
/** What the tool was called with, each time. */
const paid = (): string[] => {
  const file = join(shop.h.root, 'paid.log');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};
/** The requests of a step, taken off the list of those that came. */
const took = (name: string): string[] =>
  shop.bodies.flatMap(({ step: of, raw }) => (of === name ? [raw] : []));
/** The newest run's record of a step: its answer, and what each of its requests cost. */
async function record(name = 'decide') {
  const ids = await runIds(shop.h.home.runStore);
  const runs = await Promise.all(
    ids.map(async (id) => (await shop.h.home.runStore.get(id)).record),
  );
  const run = runs.sort((a, b) => b.created_at.localeCompare(a.created_at))[0]!;
  const its = run.evidence.filter((entry) => entry.step_id === name);
  const costs = its.flatMap(({ diagnostics }) => diagnostics?.cache?.requests ?? []);
  return { run, its, costs };
}
/** What was read, written to the cache, read from it, and the output, for each request. */
const figures = (costs: Awaited<ReturnType<typeof record>>['costs']) =>
  costs.map((of) => [
    of.prompt_tokens,
    of.cache_creation_input_tokens,
    of.cache_read_input_tokens,
    of.output_tokens ?? 'not known',
  ]);

it('check 1: `max` with a tool: every request of the step asks for an answer in parts, and the record is the one a whole answer gives', async () => {
  const its = () => [REFUND, '{"done":"yes"}', '{"done":true}'];
  const seen = [];
  for (const effort of ['high', 'max']) {
    if (seen.length > 0) {
      await shop.close();
      await open();
    }
    write(effort);
    shop.answers['decide'] = its();
    const { code, said } = await drive();
    expect(code, said).toBe(0);
    const { its: entries, costs } = await record();
    const asked = took('decide').map((raw) => {
      const { stream, max_tokens, output_config, ...rest } = JSON.parse(raw) as Record<
        string,
        unknown
      >;
      return { asked: [stream, max_tokens, output_config], rest };
    });
    seen.push({
      asked: asked.map((of) => of.asked),
      // The history that a later request sends back holds the kept thinking and the whole tool call.
      rest: asked.map((of) => of.rest),
      other: took('answer'),
      output: entries.at(-1)?.output_summary,
      texts: entries.map(({ model_text: text }) =>
        text?.recorded === true ? [text.messages, text.requests.map(({ reply }) => reply)] : text,
      ),
      paid: paid(),
      costs: costs.map(({ request_id: _, request_start: __, effort: ___, ...cost }) => cost),
    });
  }
  const [high, max] = seen as [(typeof seen)[0], (typeof seen)[0]];
  // (1) red when one request is left whole, or has the room of a whole answer; (2) prints `stream`, the
  // room and the effort of each.
  expect(max!.asked).toEqual(Array(3).fill([true, 128_000, { effort: 'max' }]));
  // (1) red when a part is lost on the way: the tokens, the cache, the model, the thinking, half of the
  // tool's arguments; or when the other step's request changes by a byte; (2) prints the two records.
  expect({ ...max, asked: [] }).toEqual({ ...high, asked: [] });
  expect(max!.paid).toEqual([JSON.stringify(REFUND.args)]);
  expect(max!.costs).toHaveLength(3);
}, 90_000);

it('check 2: it breaks in the middle of the refund: the tool isn’t called with a part, and the answer is asked for again', async () => {
  write('max');
  shop.answers['decide'] = [REFUND, '{"done":true}'];
  shop.breaks['decide'] = ['drop', 'overload', undefined, 'end'];
  const { code, said } = await drive();
  const { run, costs } = await record();
  // (1) red when an answer counts as whole without its last part, or when a break isn't tried again;
  // (2) prints the exit code, what the tool was called with, and what each request cost: a broken one
  // what it read, and that its output isn't known.
  expect({ code, paid: paid(), costs: figures(costs) }, said).toEqual({
    code: 0,
    paid: [JSON.stringify(REFUND.args)],
    costs: [
      [147, 7, 40, 'not known'],
      [147, 7, 40, 'not known'],
      [147, 7, 40, 77],
      [147, 7, 40, 'not known'],
      [147, 7, 40, 77],
    ],
  });
  const { said: shown } = await shop.realm({}, ['run', 'inspect', run.id, '--verbose']);
  const [decide] = shown.split(/^ {2}2\. /m);
  // (1) red when a broken answer reads as an empty one, or its output as nothing; (2) prints how
  // `inspect` names each request, and the step's sum.
  expect([
    decide!.match(/Request \d \((got no answer)?/g),
    /at least \d+ output tokens \(.*?\)/.exec(decide!)?.[0],
  ]).toEqual([
    [1, 2, 3, 4, 5].map((n) => `Request ${n} (${[3, 5].includes(n) ? '' : 'got no answer'}`),
    'at least 154 output tokens (2 of 5 requests reported output)',
  ]);
}, 60_000);

it('check 2: an answer that always breaks is asked for as often as the client would, and then the step says so', async () => {
  write('max');
  shop.breaks['decide'] = ['drop', 'overload', 'overload', undefined];
  const { code, said } = await drive();
  const line = said.split('\n').find((one) => one.startsWith('✗'));
  // (1) red when it is asked for a fourth time, or told as a refusal of the request; (2) prints the exit
  // code, the number of requests and the line of the step.
  expect([code, took('decide').length, line], said).toEqual([
    1,
    3,
    "✗ Step 'decide' (tools) failed: Anthropic reported an overload in the middle of its answer (overloaded_error), so Realm did not use it.",
  ]);
  const { run } = await record();
  // (1) red when what was read before the breaks is not kept; (2) prints the figures of the failure.
  expect(figures(run.drive_failures?.entries.at(-1)?.usage ?? [])).toEqual(
    Array(3).fill([147, 7, 40, 'not known']),
  );
}, 60_000);

it('check 3: silence is a break, and Anthropic’s keep-alives are not silence', async () => {
  write('max');
  shop.answers['decide'] = [REFUND, '{"done":true}'];
  shop.breaks['decide'] = ['silence', undefined, 'keep-alives'];
  const files = ['preload.mjs', 'silence.mjs'].map((file) => join(shop.h.root, file));
  const NODE_OPTIONS = files.map((file) => `--import ${pathToFileURL(file).href}`).join(' ');
  const args = ['--register', '--provider', 'anthropic', '--model', SONNET];
  const { code, said } = await shop.agent({ ...BOTH_KEYS, NODE_OPTIONS }, ...args);
  const { costs } = await record();
  // (1) red when Node's limit is set aside for these requests too (the step then ends at its own limit),
  // or when silence is counted on what the client's reader gives, which leaves the keep-alives out (the
  // third answer is then asked for again); (2) prints the exit code and what each request cost.
  expect([code, paid(), figures(costs).map((of) => of.at(-1))], said).toEqual([
    0,
    [JSON.stringify(REFUND.args)],
    ['not known', 77, 77],
  ]);
}, 60_000);

it('check 4: the step’s limit passes while the answer still comes: it is asked for once, and the step takes its default answer', async () => {
  const settle = `validation_exhaustion: { mode: fail, default_output: { done: false } }`;
  write(
    'max',
    `, llm_timeout_seconds: 1, on_model_failure: default, output_schema: ${DONE}, ${settle}`,
  );
  shop.breaks['decide'] = ['for ever', undefined];
  const { code, said } = await drive();
  const { its, costs } = await record();
  // (1) red when it is asked for again: it would cost the same and end the same; or when the limit counts
  // the wait for the first part only (the answer never ends); (2) prints the exit code, the number of
  // requests, what was said of the step, its recorded answers and what the request cost.
  expect(
    {
      code,
      sent: took('decide').length,
      said: said.split('\n').filter((line) => /decide.*(default|LLM|failed)/.test(line)),
      answers: its.map(({ status, output_summary }) => [status, output_summary]),
      costs: figures(costs),
    },
    said,
  ).toEqual({
    code: 0,
    sent: 1,
    said: [
      "✗ Step 'decide' (tools) failed: Anthropic had not finished its answer after 1 s, so Realm did not use it; raise llm_timeout_seconds on the step",
      "• Step 'decide' took its default answer (MODEL_REQUEST_FAILED): its model request failed, and the step has on_model_failure: default.",
    ],
    answers: [
      ['error', {}],
      ['success', { done: false }],
    ],
    costs: [[147, 7, 40, 'not known']],
  });
}, 60_000);
