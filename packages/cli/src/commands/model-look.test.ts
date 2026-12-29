// model-look.test.ts — before a run's first step Realm asks the vendor whether each model exists and
// whether its end is announced. The owner's case: the step that answers Maria names a model that doesn't
// exist, and nothing of her refund may be paid first. The BUILT `realm` on a real home. The vendors' own
// addresses must be the ones asked, so a preload sends those two hosts to a stand-in.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RunRecord } from '@sensigo/realm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeTempHome, runIds, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const [HAIKU, SONNET, TYPO] = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonet-5-5'];
const DAY_MS = 24 * 60 * 60 * 1000;
/** Loaded before `realm`, in each process of it: the vendors' hosts, and a day that passes at once. */
const PRELOAD = `const [ask, every] = [globalThis.fetch, globalThis.setInterval];
globalThis.fetch = (url, init) =>
  ask(String(url).replace(/^https:\\/\\/api\\.(anthropic|openai)\\.com/, process.env.STAND_IN), init);
globalThis.setInterval = (run, ms, ...more) => every(run, ms === ${DAY_MS} ? 300 : ms, ...more);
`;
/** An answer to the question about a model, in the shape of Anthropic's \`ModelInfo\` (its SDK's types). */
const info = (id: string, more: object) => ({
  type: 'model',
  id,
  display_name: id,
  created_at: '2026-05-01T00:00:00Z',
  lifecycle: 'active',
  deprecated_at: null,
  retires_at: null,
  ...more,
});
// OpenAI's own answers of 2026-12-29, the ID made up (plans/openai-tools/probe/out-2026-12-29T12-47-14-488Z, 07 to 20).
const LISTED = (id: string, shutdown_date: string | null = null) => ({
  id,
  object: 'model',
  created: 1754425928,
  owned_by: 'system',
  shutdown_date,
});
const YES = (model: string, content = 'Yes.') => ({
  id: 'chatcmpl-0000',
  object: 'chat.completion',
  created: 1798548442,
  model,
  choices: [
    { index: 0, message: { role: 'assistant', content, refusal: null }, finish_reason: 'stop' },
  ],
  usage: { prompt_tokens: 9, completion_tokens: 5, total_tokens: 14 },
});
const NO_MODEL = (message: string, param: string | null = null) =>
  [
    404,
    { error: { message, type: 'invalid_request_error', param, code: 'model_not_found' } },
  ] as const;
const retiring = { lifecycle: 'deprecated', deprecated_at: '2026-11-20T00:00:00Z' };

let h: TempHome & { readonly root: string };
let service: Server;
let address: string;
/** The models asked about, sorted by a test where the order is free; and each step's request. */
let asked: string[];
let sent: string[];
/** What the vendor says of a model, where it isn't simply there. */
let vendor: Record<string, 'gone' | 'error' | 'silent' | object>;
/** What OpenAI answers about a model, `<list or chat> <id>`; any other has its first answer below. */
let openai: Record<string, readonly [status: number, body: object] | 'silent'>;
/** The step whose request fails, so that the drive stops there. */
let failing: string | undefined;
beforeEach(async () => {
  h = await makeTempHome();
  writeFileSync(join(h.root, 'preload.mjs'), PRELOAD);
  [asked, sent, vendor, openai, failing] = [[], [], {}, {}, undefined];
  service = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += String(chunk)));
    req.on('end', () => {
      const reply = (status: number, body: object): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const refuse = (status: number, type: string, message: string): void =>
        reply(status, { type: 'error', error: { type, message }, request_id: 'req_1' });
      const question =
        req.method === 'GET' ? 'list' : raw.includes('Say yes.') ? 'chat' : undefined;
      if (question !== undefined && req.headers.authorization === 'Bearer fake-openai-0000') {
        const id =
          question === 'list'
            ? req.url!.split('/').at(-1)!
            : (JSON.parse(raw) as { model: string }).model;
        asked.push(`${question} ${id}`);
        const answer = openai[`${question} ${id}`] ?? [
          200,
          question === 'list' ? LISTED(id) : YES(id),
        ];
        return answer === 'silent' ? undefined : reply(...answer);
      }
      if (req.method === 'GET') {
        const id = decodeURIComponent(req.url!.split('/').at(-1)!);
        asked.push(id);
        const said = vendor[id] ?? {};
        if (said === 'silent') return;
        // The body captured on 2026-10-04 (anthropic-provider.ts, explainFailure).
        if (said === 'gone') refuse(404, 'not_found_error', `model: ${id}`);
        else if (said === 'error') refuse(500, 'api_error', 'Internal server error');
        else reply(200, info(id, said as object));
        return;
      }
      const { model } = JSON.parse(raw) as { model: string };
      const step = /STEP (\w+)/.exec(raw)![1]!;
      sent.push(`${step} ${model}`);
      if (req.url!.includes('chat/completions')) {
        return reply(200, YES(model, '{"done":true}'));
      }
      if (step === failing) return refuse(400, 'invalid_request_error', 'no');
      const content = [{ type: 'text', text: '{"done":true}' }];
      const usage = { input_tokens: 1, output_tokens: 1 };
      const message = { id: 'm', type: 'message', role: 'assistant', model, usage };
      reply(200, { ...message, content, stop_reason: 'end_turn' });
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

/** Runs the built `realm` to its end; `until` is asked at each thing it says, and can stop it. */
async function realm(args: string[], until?: (said: string, stop: () => void) => void) {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: h.root,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'dana',
      ANTHROPIC_API_KEY: 'fake-anthropic-0000',
      OPENAI_API_KEY: 'fake-openai-0000',
      STAND_IN: address,
      NODE_OPTIONS: `--import ${pathToFileURL(join(h.root, 'preload.mjs')).href}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => {
      said += String(chunk);
      until?.(said, () => child.kill());
    });
  const code = await new Promise((done) => child.on('close', done));
  return { code, said };
}
const agent = (...args: string[]) =>
  realm(['agent', '--provider', 'anthropic', ...args, '--llm-timeout', '20']);

const step = (name: string, after: string, model: string): string =>
  `  ${name}:\n    description: ${name}.\n    execution: agent\n    prompt: STEP ${name}\n    model: ${model}\n` +
  (after === '' ? '' : `    depends_on: [${after}]\n`);
const write = (top: string, ...steps: string[]): void =>
  writeFileSync(
    join(h.root, 'refund.yaml'),
    `id: refund\nname: Refund\nversion: 1\n${top}steps:\n${steps.join('')}`,
  );
const read = async (id: string): Promise<RunRecord> => (await h.home.runStore.get(id)).record;
const lines = (said: string, ...words: string[]): string[] =>
  said.split('\n').filter((line) => words.some((word) => line.includes(word)));
const NO_SUCH = (id: string): string =>
  `Anthropic offers no model named ${id} to this API key. Check the name, given with --model or in the workflow; current models are listed at https://platform.claude.com/docs/en/models/overview and retired ones at https://platform.claude.com/docs/en/about-claude/model-deprecations.`;

it('check 1: the last step names a model that does not exist: refused before a run is made or a step is sent', async () => {
  vendor = { [TYPO!]: 'gone' };
  write('', step('sort', '', HAIKU!), step('answer', 'sort', TYPO!));
  const { code, said } = await agent('--workflow', 'refund.yaml');
  // (1) red when it is found only at that step, or one model alone is asked about; (2) prints what was
  //     said, asked, sent and made.
  expect({ code, said, asked: asked.sort(), sent, runs: await runIds(h.home.runStore) }).toEqual({
    code: 1,
    said: `Error: Step 'answer': ${NO_SUCH(TYPO!)} Nothing was started.\n`,
    asked: [HAIKU, TYPO],
    sent: [],
    runs: [],
  });
}, 60_000);

it('check 2: the end of one of two models is announced: one warning names the day and its step, and the run goes on', async () => {
  vendor = { [SONNET!]: { ...retiring, retires_at: '2099-01-22T00:00:00Z' } };
  write('', step('sort', '', HAIKU!), step('answer', 'sort', SONNET!));
  const { code, said } = await agent('--workflow', 'refund.yaml');
  // (1) red when nothing is said of it, or the run is refused; (2) prints the lines and the requests.
  expect({ code, said: lines(said, '⚠', 'Error', 'not checked'), sent }).toEqual({
    code: 0,
    said: [
      `⚠ Anthropic retires the model ${SONNET} on 2099-01-22, and the steps that use it (answer) will fail from then on. Choose another model before that day.`,
    ],
    sent: [`sort ${HAIKU}`, `answer ${SONNET}`],
  });
}, 60_000);

it("check 3: Maria's open refund: a finished step's model may be gone; when the next one's is, the run is refused, stays open, and the move is named", async () => {
  write('', step('sort', '', HAIKU!), step('answer', 'sort', SONNET!));
  failing = 'answer';
  await agent('--workflow', 'refund.yaml', '--register');
  const id = (await runIds(h.home.runStore))[0]!;
  const { drive_failures: _was, version: _v, updated_at: _at, ...before } = await read(id);

  [asked, sent, failing, vendor] = [[], [], undefined, { [SONNET!]: 'gone' }];
  const refused = await agent('--run-id', id);
  const { drive_failures: marks, version: _w, updated_at: _bt, ...after } = await read(id);
  const why = `Step 'answer': ${NO_SUCH(SONNET!)} This run keeps its version: name another model in the workflow, register it, then realm run move ${id} --force.`;
  // (1) red when the finished step is asked about, or the run is changed beyond its mark; (2) prints
  //     what was said, asked and sent, and the run.
  expect({ said: refused.said, asked, sent, after, kept: marks?.entries.at(-1)?.message }).toEqual({
    said: `Error: ${why} Run ${id} keeps this failure under Drive failures; realm run list --stuck lists it until the run next records a step or a question, or ends.\n`,
    asked: [SONNET],
    sent: [],
    after: before,
    kept: why,
  });

  [asked, vendor] = [[], { [HAIKU!]: 'gone' }];
  const { code } = await agent('--run-id', id);
  // (1) red when a finished step's model stops the run; (2) prints the code, what was asked and sent.
  expect({ code, asked, sent }).toEqual({
    code: 0,
    asked: [SONNET],
    sent: [`answer ${SONNET}`],
  });
}, 60_000);

it.each([
  ['an error', 'error', 'HTTP 500'],
  ['silence', 'silent', 'no answer in 5 seconds'],
] as const)(
  'check 4: the vendor answers the question with %s: the run goes on, and Realm says that it did not check',
  async (_, answer, reason) => {
    vendor = { [HAIKU!]: answer, [SONNET!]: answer };
    write('', step('sort', '', HAIKU!), step('answer', 'sort', SONNET!));
    const { code, said } = await agent('--workflow', 'refund.yaml');
    // (1) red when it refuses, asks twice, or waits on; (2) prints the lines, what was asked and sent.
    expect({ code, said: lines(said, 'not checked', 'Error'), asked: asked.sort(), sent }).toEqual({
      code: 0,
      said: [
        `Models not checked: Anthropic gave no usable answer about ${HAIKU}, ${SONNET} (${reason}).`,
      ],
      asked: [HAIKU, SONNET],
      sent: [`sort ${HAIKU}`, `answer ${SONNET}`],
    });
  },
  60_000,
);

const WEBHOOK = 'trigger: { type: webhook, path: /refund, auth: { mode: none } }\n';
const LISTEN = ['listen', 'refund.yaml', '--port', '0', '--provider', 'anthropic'];

it('check 5: `realm listen` does not start on a model that does not exist, and nothing is registered', async () => {
  vendor = { [TYPO!]: 'gone' };
  write(WEBHOOK, step('sort', '', HAIKU!), step('answer', 'sort', TYPO!));
  const { code, said } = await realm(LISTEN, (so_far, stop) => {
    if (so_far.includes('realm listen on')) stop();
  });
  const registered = await h.home.workflowStore.get('refund').catch(() => 'no copy');
  // (1) red when it is left to the first webhook, or comes after the registration; (2) prints them.
  expect({ code, said, registered }).toEqual({
    code: 1,
    said: `Error: workflow 'refund': Step 'answer': ${NO_SUCH(TYPO!)} Nothing was started.\n`,
    registered: 'no copy',
  });
}, 60_000);

it('check 5: an end announced while `realm listen` serves is logged at the next daily look', async () => {
  write(WEBHOOK, step('answer', '', SONNET!));
  const end = `listen: Anthropic retires the model ${SONNET} on 2099-01-22, and the steps that use it (answer of 'refund') will fail from then on. Choose another model before that day.`;
  let log = '';
  let stopIt = (): void => {};
  const serving = realm(LISTEN, (said, stop) => {
    [log, stopIt] = [said, stop];
    if (said.includes('realm listen on')) {
      vendor = { [SONNET!]: { ...retiring, retires_at: '2099-01-22T00:00:00Z' } };
    }
  });
  // (1) red when only the start looks; (2) prints the log.
  await vi
    .waitFor(() => expect(lines(log, 'retires'), log).toContain(end), 30_000)
    .finally(() => stopIt());
  const { said } = await serving;
  // (1) red when the start already said it, so no daily look is seen; (2) prints the log.
  expect(said.indexOf('realm listen on')).toBeLessThan(said.indexOf(end));
}, 60_000);

const NONE_AT_OPENAI = (id: string): string =>
  `OpenAI offers no model named ${id} to this API key. Check the name, given with --model or in the workflow; models are listed at https://developers.openai.com/api/docs/models, and retired ones at https://developers.openai.com/api/docs/deprecations.`;
/** What OpenAI's list says: it doesn't know a name its chat takes, and has a model that was shut down. */
const LIST = {
  'list gpt-5.6': NO_MODEL("The model 'gpt-5.6' does not exist", 'model'),
  'list gpt-5-mini': [200, LISTED('gpt-5-mini', '2026-12-11')],
  'list gpt-9-none': NO_MODEL("The model 'gpt-9-none' does not exist", 'model'),
} as const;
const withOpenAi = async (first: string, second: string) => {
  write('', step('sort', '', first), step('answer', 'sort', second));
  const { code, said } = await realm([
    'agent',
    '--provider',
    'openai',
    '--workflow',
    'refund.yaml',
  ]);
  return {
    code,
    said: lines(said, '⚠', 'Error', 'not checked', 'Nothing'),
    asked: asked.sort(),
    sent,
  };
};

it("piece 6c, checks 1 and 4: a name that only OpenAI's chat knows runs, with no word about it; a listed model gets one question", async () => {
  openai = LIST;
  // (1) red when the list's no refuses, or the chat is asked about each model; (2) prints what was
  //     said, asked and sent.
  expect(await withOpenAi('gpt-4.1', 'gpt-5.6')).toEqual({
    code: 0,
    said: [],
    asked: ['chat gpt-5.6', 'list gpt-4.1', 'list gpt-5.6'],
    sent: ['sort gpt-4.1', 'answer gpt-5.6'],
  });
}, 60_000);

it('piece 6c, check 2: a name nobody knows, and a model that was shut down but is listed: both refused, nothing sent', async () => {
  openai = {
    ...LIST,
    'chat gpt-9-none': NO_MODEL(
      'The model `gpt-9-none` does not exist or you do not have access to it.',
    ),
    'chat gpt-5-mini': NO_MODEL(
      'The model `gpt-5-mini` has been deprecated, learn more here: https://platform.openai.com/docs/deprecations',
    ),
  };
  const { said, ...rest } = await withOpenAi('gpt-9-none', 'gpt-5-mini');
  // (1) red when either isn't asked for at the chat; (2) prints what was said, asked, sent and made.
  expect({ said, ...rest, runs: await runIds(h.home.runStore) }).toEqual({
    code: 1,
    said: [
      `Error: Step 'sort': ${NONE_AT_OPENAI('gpt-9-none')}`,
      `Error: Step 'answer': ${NONE_AT_OPENAI('gpt-5-mini')}`,
      'Nothing was started.',
    ],
    asked: ['chat gpt-5-mini', 'chat gpt-9-none', 'list gpt-5-mini', 'list gpt-9-none'],
    sent: [],
    runs: [],
  });
}, 60_000);

const NOT_CHECKED = (why: string): string =>
  `Models not checked: OpenAI gave no usable answer about gpt-5.6 (${why}).`;
it.each<[string, (typeof openai)[string] | undefined, string[]]>([
  [
    'too many requests',
    [
      429,
      {
        error: {
          message: 'Rate limit reached',
          type: 'requests',
          param: null,
          code: 'rate_limit_exceeded',
        },
      },
    ],
    [NOT_CHECKED('HTTP 429')],
  ],
  ['silence', 'silent', [NOT_CHECKED('no answer in 5 seconds')]],
  ['an answer to both', undefined, []],
])(
  'piece 6c, check 3: the chat says %s: the run goes on, and Realm says what it knows',
  async (_, answer, unknown) => {
    openai = {
      ...LIST,
      ...(answer !== undefined ? { 'chat gpt-5.6': answer, 'chat gpt-5-mini': answer } : {}),
    };
    // (1) red when it refuses or waits on, or a passed end is no longer said; (2) prints what was said.
    const { code, said, sent: steps } = await withOpenAi('gpt-5.6', 'gpt-5-mini');
    expect({ code, said: said.sort(), steps }).toEqual({
      code: 0,
      said: [
        ...unknown,
        '⚠ OpenAI planned to retire the model gpt-5-mini on 2026-12-11: it can stop at any moment, and the steps that use it (answer) will fail then. Choose another model.',
      ],
      steps: ['sort gpt-5.6', 'answer gpt-5-mini'],
    });
  },
  60_000,
);
