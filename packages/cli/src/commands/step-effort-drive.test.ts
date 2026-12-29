// step-effort-drive.test.ts — how hard the model of each step is asked to think, as the vendor gets it.
// Sorting Maria's e-mail needs no long thinking, deciding on her money does. The BUILT `realm agent` on a
// real home, a real MCP server for the shop's one tool, and a stand-in for both vendors.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  BOTH_KEYS,
  errors,
  makeModelShop,
  step,
  type ModelShop,
} from '../test-support/model-shop.js';
import { runIds } from '../test-support/temp-home.js';

const [HAIKU, SONNET, SONNET_4_6] = ['claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-sonnet-4-6'];
const LOW = ', effort: low';
const sdk = (path: string): string =>
  JSON.stringify(import.meta.resolve(`@modelcontextprotocol/sdk/${path}.js`));
/** The shop's one tool. */
const ORDERS = `import { Server } from ${sdk('server/index')};
import { StdioServerTransport } from ${sdk('server/stdio')};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${sdk('types')};
const server = new Server({ name: 'shop', version: '1.0.0' }, { capabilities: { tools: {} } });
const inputSchema = { type: 'object', properties: { order: { type: 'string' } }, required: ['order'] };
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'get_order', description: 'Returns one order.', inputSchema }] }));
server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'a lamp, 84.60 EUR' }] }));
await server.connect(new StdioServerTransport());
`;
const ANSWER =
  ', input_schema: { type: object, required: [done], properties: { done: { type: boolean } } }';
const STRICT = `${ANSWER.replace(', properties', ', additionalProperties: false, properties')}, structured_output: strict`;
const TOOL = `${ANSWER}, tools: ['shop:get_order'], structured_output: strict`;

let shop: ModelShop;
beforeEach(async () => {
  shop = await makeModelShop();
});
afterEach(() => shop.close());

/** What each step's requests asked for, the questions about models left out. */
const sent = (): string[] =>
  shop.got.splice(0).flatMap(([what]) => (what.endsWith('?') ? [] : [what]));
const runner = (...lines: string[]): void =>
  writeFileSync(join(shop.h.root, 'realm.yaml'), `version: 1\nrunner:\n${lines.join('\n')}\n`);
/** The lines of what was said that start with one of these words. */
const starting = (said: string, ...words: string[]): string[] =>
  said.split('\n').filter((line) => words.some((word) => line.trim().startsWith(word)));
/** What `realm run inspect` says of each try's model. */
const models = async (): Promise<string[]> => {
  const [run] = await runIds(shop.h.home.runStore);
  const { said } = await shop.realm({}, ['run', 'inspect', run!]);
  return said.split('\n').flatMap((line) => /Model: .*/.exec(line)?.[0] ?? []);
};

it.each([
  ['Anthropic, with a tool', TOOL, ['--provider', 'anthropic', '--model', SONNET]],
  ['OpenAI, with a tool', TOOL, ['--provider', 'openai', '--model', 'gpt-6.2-sol']],
  ['OpenAI, without one', ANSWER, ['--provider', 'openai', '--model', 'gpt-6.2-sol']],
  ['OpenAI, held to the schema', STRICT, ['--provider', 'openai', '--model', 'gpt-6.2-sol']],
  ['OpenAI, an o1 model', ANSWER, ['--provider', 'openai', '--model', 'o1']],
  ['another address, with a tool', TOOL, ['--provider', 'openai', '--model', 'qwen3:8b']],
])(
  'check 1: %s: every request of the step that asks for `low` carries it, and the other step is asked as before, byte for byte',
  async (name, more, args) => {
    writeFileSync(join(shop.h.root, 'orders.mjs'), ORDERS);
    const servers = `mcp_servers: [{ id: shop, transport: stdio, command: '${process.execPath}', args: ['${join(shop.h.root, 'orders.mjs')}'] }]\n`;
    const top = more === TOOL ? servers : '';
    shop.write(
      top,
      step('sort', '', undefined, more + LOW),
      step('answer', 'sort', undefined, more),
    );
    // The first request, one after a tool, and a correction.
    const its = (): (typeof shop.answers)[string] => [
      ...(more === TOOL ? [{ tool: 'get_order', args: { order: 'A-1041' } }] : []),
      '{"done":"yes"}',
    ];
    Object.assign(shop.answers, { sort: its(), answer: its() });
    const there = name.startsWith('another') ? ['--base-url', `${shop.address}/shop/v1`] : [];
    const { code, said } = await shop.agent(BOTH_KEYS, '--register', ...args, ...there);
    const wire = shop.bodies.map(({ step: of, raw }) => [of, raw] as const);
    const before = new URL('./step-effort.before.json', import.meta.url);
    const wasSent = JSON.parse(readFileSync(before, 'utf8')) as Record<string, string[]>;
    const model = args.at(-1);
    const who = there.length > 0 ? 'shop' : args[1];
    // (1) red when a request leaves it out: the correction, the one after the tool; or when the other
    // step's change by a byte; (2) prints each request's effort, and the other step's requests. The file
    // was written by this test on the commit before `effort` came.
    expect({ code, sent: sent().filter((what) => what.includes('sort')) }, said).toEqual({
      code: 0,
      sent: Array(more === TOOL ? 3 : 2).fill(`${who} <- sort ${model}, low`),
    });
    expect(wire.flatMap(([of, raw]) => (of === 'answer' ? [raw] : []))).toEqual(wasSent[name]);
  },
  60_000,
);

it('check 2: the model is another one: the effort written for the first is not sent, and is said; a name in its place can have its own', async () => {
  shop.takeNoEffort.add(HAIKU!);
  shop.write(
    `defaults: { model: ${HAIKU} }\n`,
    step('sort', '', undefined, LOW),
    step('answer', 'sort', SONNET, LOW),
    step('log', 'answer', SONNET_4_6, LOW),
  );
  runner(
    `  models: { ${SONNET}: ${HAIKU}, ${SONNET_4_6}: quick, quick: { provider: openai, model: gpt-6.2-sol, effort: medium } }`,
  );
  const { said } = await shop.agent(BOTH_KEYS, '--register', '--provider', 'anthropic');
  // (1) red when a step's effort goes to another model, or one is left out in silence; (2) prints what
  // was sent, what the start said, and `inspect`'s three lines.
  expect(
    { sent: sent(), said: starting(said, 'Models', 'Effort'), models: await models() },
    said,
  ).toEqual({
    sent: [
      `anthropic <- sort ${HAIKU}`,
      `anthropic <- answer ${HAIKU}`,
      'openai <- log gpt-6.2-sol, medium',
    ],
    said: [
      `Models: ${HAIKU} at Anthropic (sort, answer), gpt-6.2-sol at OpenAI, effort medium (log)`,
      `Effort low is not sent for sort: ${HAIKU} takes none.`,
      `Effort low is not sent for answer: realm.yaml sends it to ${HAIKU}, and an effort belongs to the model it was written with. To send one, give a name in realm.yaml an effort.`,
      'Effort low is not sent for log: realm.yaml sends it to gpt-6.2-sol with effort medium.',
    ],
    models: [
      `Model: ${HAIKU} (the workflow's default); asked for effort low, sent none: ${HAIKU} takes none`,
      `Model: ${HAIKU} (realm.yaml replaces the step's own ${SONNET}); asked for effort low, sent none: another model is in the place of the one it was written for`,
      `Model: gpt-6.2-sol (realm.yaml replaces the step's own ${SONNET_4_6}); asked for effort low, sent medium: another model is in the place of the one it was written for`,
    ],
  });
}, 60_000);

it('check 3: one place names the effort and a model that takes none: refused before the first request, by Anthropic’s answer and by OpenAI’s names', async () => {
  shop.takeNoEffort.add(HAIKU!);
  shop.write('', step('sort', '', SONNET), step('answer', 'sort', HAIKU, LOW));
  const anthropic = await shop.agent(BOTH_KEYS, '--register', '--provider', 'anthropic');
  shop.write('defaults: { model: gpt-4.1, effort: high }\n', step('sort', ''));
  const openai = await shop.agent(BOTH_KEYS, '--register', '--provider', 'openai');
  // (1) red when it is found only at the step, or never; (2) prints both refusals and what was sent.
  expect({
    anthropic: errors(anthropic.said),
    openai: errors(openai.said),
    sent: sent(),
  }).toEqual({
    anthropic: [
      `Error: Step 'answer' asks for effort 'low', and its model ${HAIKU} takes none. Remove the effort, or name another model. Nothing was started.`,
    ],
    openai: [
      "Error: 'defaults' asks for effort 'high', and its model gpt-4.1 takes none. Remove the effort, or name another model. Nothing was started.",
    ],
    sent: [],
  });
}, 60_000);

it('check 5: Sonnet 4.6 thinks only when it is asked to, so `adaptive` goes with the effort; Sonnet 5.5 thinks by itself', async () => {
  shop.write('', step('sort', '', SONNET_4_6, LOW), step('answer', 'sort', SONNET, LOW));
  const { said } = await shop.agent(BOTH_KEYS, '--register', '--provider', 'anthropic');
  const asked = shop.bodies.map(({ step: of, raw }) => {
    const { thinking, output_config } = JSON.parse(raw) as Record<string, unknown>;
    return [of, thinking, output_config];
  });
  // (1) red when the list of such models is empty, or holds every model; (2) prints both settings of each.
  expect(asked, said).toEqual([
    ['sort', { type: 'adaptive' }, { effort: 'low' }],
    ['answer', undefined, { effort: 'low' }],
  ]);
}, 60_000);
