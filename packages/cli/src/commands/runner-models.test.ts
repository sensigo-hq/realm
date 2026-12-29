// runner-models.test.ts — a shop changes which model a step uses in `realm.yaml`, without a word changed
// in the workflow: the Sonnet 4.6 step to OpenAI, the sorting step to a machine of its own. What matters
// is where the customers' text goes and which key goes with it. The BUILT `realm` on a real home, with
// stand-ins for both vendors and for the shop's machine, which keep every request. All keys are made up.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { makeTempHome, runIds, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
/** Loaded before `realm`: the vendors' hosts are the stand-in's, and nothing else leaves the computer. */
const PRELOAD = `const ask = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const to = String(url).replace(/^https:\\/\\/api\\.(anthropic|openai)\\.com/, process.env.STAND_IN + '/$1');
  return to.startsWith('http://127.0.0.1:') ? ask(to, init) : Promise.reject(new Error('not sent'));
};
`;
const BOTH_KEYS = { ANTHROPIC_API_KEY: 'anthropic-key', OPENAI_API_KEY: 'openai-key' };
/** What any request says that is nobody's in particular; every other header is shown. */
const PLAIN =
  /^(accept|accept-.*|anthropic-version|connection|content-length|content-type|host|sec-fetch-mode|user-agent|x-stainless-.*)$/;

let h: TempHome & { readonly root: string };
let service: Server;
let address: string;
/** Every request: `<who> <- <step or question> <model>`, and what it says of the sender. */
let got: [string, Record<string, unknown>][];
beforeEach(async () => {
  h = await makeTempHome();
  // The project is this folder: `realm.yaml` is looked for up to the repository's root.
  mkdirSync(join(h.root, '.git'));
  writeFileSync(join(h.root, 'preload.mjs'), PRELOAD);
  got = [];
  service = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += String(chunk)));
    req.on('end', () => {
      const who = req.url!.split('/')[1]!;
      const said = Object.fromEntries(
        Object.entries(req.headers).filter(([header]) => !PLAIN.test(header)),
      );
      const reply = (body: object, status = 200, more = {}): void => {
        res.writeHead(status, { 'content-type': 'application/json', ...more });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET') {
        const id = decodeURIComponent(req.url!.split('/').at(-1)!);
        got.push([`${who} <- is there ${id}?`, said]);
        return reply({ id, type: 'model', lifecycle: 'active' });
      }
      const { model } = JSON.parse(raw) as { model: string };
      got.push([`${who} <- ${/STEP (\w+)/.exec(raw)![1]} ${model}`, said]);
      if (who === 'moved') return reply({}, 307, { location: `${address}/second/v1` });
      const [text, usage] = ['{"done":true}', { input_tokens: 1, output_tokens: 1 }];
      const anthropics = { id: 'm', type: 'message', role: 'assistant', model, usage };
      return reply(
        req.url!.includes('chat/completions')
          ? { model, choices: [{ message: { content: text }, finish_reason: 'stop' }] }
          : { ...anthropics, content: [{ type: 'text', text }], stop_reason: 'end_turn' },
      );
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

/** Runs the built `realm` to its end; `stopAt` ends it when it says that. */
async function realm(env: Record<string, string>, args: string[], stopAt?: string) {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: h.root,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'dana',
      STAND_IN: address,
      NODE_OPTIONS: `--import ${pathToFileURL(join(h.root, 'preload.mjs')).href}`,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => {
      said += String(chunk);
      if (stopAt !== undefined && said.includes(stopAt)) child.kill();
    });
  const code = await new Promise((done) => child.on('close', done));
  return { code, said };
}
const agent = (env: Record<string, string>, ...args: string[]) =>
  realm(env, ['agent', '--workflow', 'refund.yaml', '--llm-timeout', '20', ...args]);

const step = (name: string, after: string, model?: string): string =>
  `  ${name}: { description: ${name}., execution: agent, prompt: STEP ${name}` +
  `${after === '' ? '' : `, depends_on: [${after}]`}${model === undefined ? '' : `, model: '${model}'`} }\n`;
const write = (top: string, ...steps: string[]): void =>
  writeFileSync(
    join(h.root, 'refund.yaml'),
    `id: refund\nname: Refund\nversion: 1\n${top}steps:\n${steps.join('')}`,
  );
/** Writes `realm.yaml` with these lines under `runner.models`. */
const swap = (...lines: string[]): void =>
  writeFileSync(
    join(h.root, 'realm.yaml'),
    `version: 1\nrunner:\n  models:\n${lines.map((line) => `    ${line}\n`).join('')}`,
  );
/** The block of a name for the shop's machine. */
const machine = (more = '', at = 'shop/v1', provider = 'openai'): string =>
  `{ provider: ${provider}, model: 'qwen3:8b', address: '${address}/${at}'${more} }`;
const errors = (said: string): string[] =>
  said.split('\n').filter((line) => /^Error|^Nothing/.test(line));

it('check 1: one line sends the Sonnet 4.6 step to OpenAI, one the sorting step to the shop’s machine, each with its own key', async () => {
  const top = 'defaults: { model: claude-sonnet-4-6 }\n';
  write(
    top,
    step('sort', '', 'claude-haiku-5-5'),
    step('answer', 'sort'),
    step('close', 'answer', 'claude-opus-5-5'),
  );
  writeFileSync(join(h.root, '.env'), 'SHOP_LLM_KEY=shop-key\n');
  swap(
    'claude-sonnet-4-6: openai:gpt-6.1',
    'claude-haiku-5-5: local_small',
    `local_small: ${machine(", key: '${secret:SHOP_LLM_KEY}'")}`,
  );
  const { code, said } = await agent(BOTH_KEYS, '--provider', 'anthropic');
  const [run] = await runIds(h.home.runStore);
  const inspected = (await realm({}, ['run', 'inspect', run!])).said;
  const openais = { authorization: 'Bearer openai-key' };
  const anthropics = { 'x-api-key': 'anthropic-key' };

  // Red if: a line isn't applied; a step goes to another place than its line says; a place gets
  // another's key; `run inspect` leaves out what was replaced, or where the step went.
  // On failure prints: the code, who got which step with which key, and the models `inspect` shows.
  expect(
    {
      code,
      got,
      models: inspected
        .split('\n')
        .filter((line) => line.includes('Model:'))
        .map((line) => line.trim()),
    },
    said,
  ).toEqual({
    code: 0,
    got: expect.arrayContaining([
      ['shop <- sort qwen3:8b', { authorization: 'Bearer shop-key' }],
      ['openai <- answer gpt-6.1', openais],
      ['anthropic <- close claude-opus-5-5', anthropics],
    ]),
    models: [
      "Model: qwen3:8b at local_small (realm.yaml replaces the step's own claude-haiku-5-5)",
      "Model: gpt-6.1 (realm.yaml replaces the workflow's default claude-sonnet-4-6)",
      "Model: claude-opus-5-5 (the step's own)",
    ],
  });
  // Red if: a place is sent anything besides its own step and the question whether its model is there.
  // On failure prints: everything that was sent.
  expect(got.map(([what]) => what).sort()).toEqual([
    'anthropic <- close claude-opus-5-5',
    'anthropic <- is there claude-opus-5-5?',
    'openai <- answer gpt-6.1',
    'openai <- is there gpt-6.1?',
    'shop <- sort qwen3:8b',
  ]);
}, 60_000);

it('check 2: the shop’s own machine, spoken to as OpenAI is, doesn’t let OpenAI in', async () => {
  write(
    '',
    step('sort', '', 'local_small'),
    step('answer', 'sort', 'openai:gpt-6.2'),
    step('close', 'answer', 'claude-opus-5-5'),
  );
  swap(`local_small: ${machine()}`);
  const { code, said } = await agent(BOTH_KEYS, '--provider', 'anthropic');
  // Red if: the kind of a name with its own address counts as a vendor that may receive data; anybody
  // is asked, or a run is written, before that is settled.
  // On failure prints: the code, the refusal, the requests and the runs.
  expect({ code, errors: errors(said), got, runs: await runIds(h.home.runStore) }).toEqual({
    code: 1,
    errors: [
      "Error: Step 'answer' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends data only to Anthropic. " +
        "To allow both, write 'vendors: [anthropic, openai]' under 'runner' in realm.yaml. " +
        'Or start the run with --provider openai, or give the step a model of Anthropic. Nothing was started.',
    ],
    got: [],
    runs: [],
  });
}, 60_000);

it('check 3: the shop’s machine gets no key, organisation, header or login of ours, and can’t pass the text on', async () => {
  const login = (folder: string, content: object): void => {
    mkdirSync(join(h.root, '.config/anthropic', folder), { recursive: true });
    const file = join(h.root, '.config/anthropic', folder, 'default.json');
    writeFileSync(file, JSON.stringify(content), { mode: 0o600 });
  };
  login('configs', { organization_id: 'login-org', authentication: { type: 'user_oauth' } });
  const expires_at = Math.floor(Date.now() / 1000) + 9999;
  login('credentials', {
    version: '1.0',
    type: 'oauth_token',
    access_token: 'login-token',
    expires_at,
  });
  const everything = {
    ...BOTH_KEYS,
    ANTHROPIC_AUTH_TOKEN: 'env-token',
    ANTHROPIC_CUSTOM_HEADERS: 'x-ours: env-header',
    ANTHROPIC_WORKSPACE_ID: 'env-workspace',
    OPENAI_ADMIN_KEY: 'env-admin',
    OPENAI_ORG_ID: 'env-org',
    OPENAI_PROJECT_ID: 'env-project',
    OPENAI_CUSTOM_HEADERS: 'x-ours: env-header',
  };
  write(
    '',
    step('sort', '', 'as_openai'),
    step('answer', 'sort', 'as_anthropic'),
    step('close', 'answer', 'gone_away'),
  );
  swap(
    `as_openai: ${machine()}`,
    `as_anthropic: ${machine('', 'shop', 'anthropic')}`,
    `gone_away: ${machine('', 'moved/v1')}`,
  );
  const { code, said } = await agent(everything);
  // Red if: the drive makes a step's client without the name's own place (own-place.test.ts has a break
  // for each setting, for the login and for the redirect).
  // On failure prints: the code, who got what with which headers, and what the last step says.
  expect({ code, got, moved: said.includes("Step 'close' LLM call failed: 307") }, said).toEqual({
    code: 1,
    got: [
      ['shop <- sort qwen3:8b', {}],
      ['shop <- answer qwen3:8b', {}],
      ['moved <- close qwen3:8b', {}],
    ],
    moved: true,
  });
  // The same with only the login, which Anthropic's SDK looks for when it has no key.
  got = [];
  write('', step('answer', '', 'as_anthropic'));
  await agent({});
  // Red if: the login goes along. On failure prints: who got what with which headers.
  expect(got).toEqual([['shop <- answer qwen3:8b', {}]]);
}, 60_000);

it('check 4: with both keys set and a line to OpenAI, a bare id could be either’s', async () => {
  write('', step('answer', '', 'claude-sonnet-4-6'), step('close', 'answer', 'claude-opus-5-5'));
  swap('claude-sonnet-4-6: openai:gpt-6.1');
  const { code, said } = await agent(BOTH_KEYS);
  // Red if: a vendor is taken for it, OpenAI as before; anybody is asked before it is settled.
  // On failure prints: the code, the refusal, the requests and the runs.
  expect({ code, errors: errors(said), got, runs: await runIds(h.home.runStore) }).toEqual({
    code: 1,
    errors: [
      'Error: Both ANTHROPIC_API_KEY and OPENAI_API_KEY are set, and realm.yaml sends models to more than ' +
        "one place, so Realm can't tell whose model 'claude-opus-5-5' is. Start with --provider, or write it " +
        "as 'anthropic:claude-opus-5-5' or 'openai:claude-opus-5-5'. Nothing was started.",
    ],
    got: [],
    runs: [],
  });
}, 60_000);

it('check 5: the key of a name is gone: a person can still answer the run’s question, and no step is sent', async () => {
  const question =
    '  manager_ok: { description: Asks., execution: auto, depends_on: [sort], trust: human_confirmed, ' +
    "gate: { choices: [approve, refuse], message: 'Refund?' } }\n";
  write('', step('sort', '', 'local_small'), question, step('answer', 'manager_ok', 'local_small'));
  writeFileSync(join(h.root, '.env'), 'SHOP_LLM_KEY=shop-key\n');
  swap(`local_small: ${machine(", key: '${secret:SHOP_LLM_KEY}'")}`);
  const drive = ['agent', '--workflow', 'refund.yaml', '--register'];
  const { said: started } = await realm(BOTH_KEYS, drive, 'Waiting for approval');
  const [run] = await runIds(h.home.runStore);
  const { record } = await h.home.runStore.get(run!);
  rmSync(join(h.root, '.env'));
  got = [];

  const gate = record.pending_gate?.gate_id ?? started;
  const answered = await realm({}, ['run', 'respond', run!, '--gate', gate, '--choice', 'approve']);
  const { code, said } = await realm(BOTH_KEYS, ['agent', '--run-id', run!]);
  // Red if: the answer needs the key too; the drive goes on without it, or doesn't say which is missing.
  // On failure prints: both codes, the refusal, the requests, and what the answer said.
  expect({ answered: answered.code, code, errors: errors(said), got }, answered.said).toEqual({
    answered: 0,
    code: 1,
    errors: [
      expect.stringContaining(
        "Error: Step 'answer' uses 'local_small' of realm.yaml, and its key ${secret:SHOP_LLM_KEY} is not set. " +
          'Searched sources (in precedence order): dotenv',
      ),
    ],
    got: [],
  });
}, 60_000);
