// wait-for-model.test.ts — `runner.wait_for_model` in realm.yaml. The owner's case: Maria asks for her
// money back, the step that answers her needs Claude, and Anthropic is overloaded for a while. The BUILT
// `realm agent` on a real home, against a stand-in for the vendor. No test waits for real: a preload
// moves the program's clock on by each of its pauses instead of spending them.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { abandonRun, type ModelAttempt, type RunRecord } from '@sensigo/realm';
import { handleGetRunState } from '@sensigo/realm-mcp/dist/tools/get-run-state.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeTempHome, runIds, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const sdk = (path: string): string =>
  import.meta.resolve(`@modelcontextprotocol/sdk/server/${path}.js`);
const PROVIDERS = new URL('../../dist/agent/providers/llm-provider.js', import.meta.url).href;
const SONNET = 'claude-sonnet-5-5';

/**
 * Loaded before `realm`, in each process of it: the vendor's own address is the stand-in's, no pause has
 * jitter, a pause of a step that waits passes at once (or, with HOLD set, when that file is there), and
 * so do the model client's own short ones.
 */
const PRELOAD = `import { existsSync } from 'node:fs';
const [ask, later, now, Then] = [globalThis.fetch, globalThis.setTimeout, performance.now.bind(performance), Date];
globalThis.fetch = (url, init) =>
  ask(String(url).replace('https://api.anthropic.com', process.env.STAND_IN), init);
Math.random = () => 0;
let passed = 0;
performance.now = () => now() + passed;
globalThis.Date = class extends Then {
  constructor(...at) { super(...(at.length === 0 ? [Then.now() + passed] : at)); }
  static now() { return Then.now() + passed; }
};
globalThis.setTimeout = (run, ms, ...more) => {
  const from = new Error().stack;
  if (from.includes('model-wait.js')) {
    const look = () => (existsSync(process.env.HOLD) ? run() : later(look, 20));
    if (process.env.HOLD) return look();
    return later(() => { passed += ms; run(); }, 1);
  }
  return later(run, ms <= 8000 && from.includes('utils/sleep') ? 1 : ms, ...more);
};
`;
/** An MCP server with one tool, which notes each call. */
const TOOL = `import { McpServer } from ${JSON.stringify(sdk('mcp'))};
import { StdioServerTransport } from ${JSON.stringify(sdk('stdio'))};
import { appendFileSync } from 'node:fs';
const server = new McpServer({ name: 'shop', version: '1.0.0' });
server.tool('order', 'Reads the order.', async () => {
  appendFileSync(process.argv[2], 'read\\n');
  return { content: [{ type: 'text', text: '{"paid":49}' }] };
});
await server.connect(new StdioServerTransport());
`;
/** A provider module: it asks the stand-in once and says the status it got. */
const MODULE = `import { ToolCapableLlmProvider } from ${JSON.stringify(PROVIDERS)};
const ask = async () => {
  const answer = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{}' });
  if (!answer.ok) throw Object.assign(new Error('refused'), { status: answer.status });
  return { done: true };
};
export default new (class extends ToolCapableLlmProvider {
  callStep() { return ask(); }
  async callStepWithTools() { return { output: await ask(), toolCalls: [] }; }
})();
`;

type Answer =
  | number
  | 'drop'
  | 'silent'
  | 'order'
  | 'empty'
  | { status: number; retryAfter?: number; message?: string };
let h: TempHome & { readonly root: string };
let service: Server;
let address: string;
/** What the model says to each request in turn; after the last, it answers. One try is three requests. */
let model: Answer[];
let asked: number;
/** Done before the model answers its `asked`th request. */
let meanwhile: (() => Promise<unknown>) | undefined;
const started: ChildProcess[] = [];
beforeEach(async () => {
  h = await makeTempHome();
  writeFileSync(join(h.root, 'preload.mjs'), PRELOAD);
  [model, asked, meanwhile] = [[], 0, undefined];
  const reply = (res: ServerResponse, status: number, body: object, headers = {}): void => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  service = createServer((req, res) => {
    req.resume().on('end', async () => {
      if (req.method === 'GET') return reply(res, 200, { id: SONNET, lifecycle: 'active' });
      asked += 1;
      await meanwhile?.();
      const answer = model.shift() ?? 200;
      if (answer === 'silent') return;
      if (answer === 'drop') return res.destroy();
      if (answer === 'order' || answer === 'empty' || answer === 200) {
        const content =
          answer === 'order'
            ? [{ type: 'tool_use', id: 'toolu_1', name: 'order', input: {} }]
            : [{ type: 'text', text: answer === 'empty' ? '{}' : '{"done":true}' }];
        const stop_reason = answer === 'order' ? 'tool_use' : 'end_turn';
        const usage = { input_tokens: 1, output_tokens: 1 };
        const message = { id: 'm', type: 'message', role: 'assistant', model: SONNET, usage };
        return reply(res, 200, { ...message, content, stop_reason });
      }
      const {
        status,
        retryAfter,
        message = 'no',
      } = typeof answer === 'number' ? { status: answer } : answer;
      // The SDK's error shape (`{ type: 'error', error: { type, message } }`).
      const error = { type: status === 529 ? 'overloaded_error' : 'api_error', message };
      const headers = retryAfter === undefined ? {} : { 'retry-after': String(retryAfter) };
      reply(res, status, { type: 'error', error }, headers);
    });
  });
  await new Promise<void>((ready) => service.listen(0, '127.0.0.1', ready));
  address = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
});
afterEach(async () => {
  // A test that runs out of time leaves its program running.
  for (const child of started.splice(0)) kill(child, 'SIGKILL');
  service.closeAllConnections();
  await new Promise((closed) => service.close(closed));
  await h.cleanup();
});

/** `realm agent` is two processes: it passes a signal on to the second, but a kill has to go to both. */
function kill(child: ChildProcess, signal: NodeJS.Signals): void {
  const second = ['-P', String(child.pid)];
  if (signal === 'SIGKILL') {
    for (const pid of spawnSync('pgrep', second, { encoding: 'utf8' }).stdout.split('\n'))
      if (pid !== '') process.kill(Number(pid), signal);
  }
  child.kill(signal);
}
type Until = (said: string, stop: (signal?: NodeJS.Signals) => void) => void;
/** Runs the built `realm` to its end; `until` is asked at each thing it says, and can stop it. */
async function realm(args: string[], { env = {}, until }: { env?: object; until?: Until } = {}) {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: h.root,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'dana',
      ANTHROPIC_API_KEY: 'fake-anthropic-0000',
      STAND_IN: address,
      NODE_OPTIONS: `--import ${pathToFileURL(join(h.root, 'preload.mjs')).href}`,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  started.push(child);
  let said = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => {
      said += String(chunk);
      until?.(said, (signal = 'SIGINT') => kill(child, signal));
    });
  const [code, signal] = await new Promise<[number | null, string | null]>((done) =>
    child.on('close', (...end) => done(end)),
  );
  return { code, signal, said };
}

const agent = (args: string[], options = {}) => realm(['agent', ...args], options);
const REALM: readonly string[] = ['--provider', 'anthropic', '--model', SONNET];
/** One agent step `answer`, with `more` of its keys, in a project that waits `wait` for its model. */
function write(wait: string | undefined, more = '', top = ''): void {
  writeFileSync(
    join(h.root, 'refund.yaml'),
    `id: refund\nname: Refund\nversion: 1\n${top}steps:\n  answer:\n    description: Answer Maria.\n` +
      `    execution: agent\n    prompt: Answer Maria.\n${more}`,
  );
  writeFileSync(
    join(h.root, 'realm.yaml'),
    `version: 1\n${wait === undefined ? '' : `runner:\n  wait_for_model: ${wait}\n`}`,
  );
}
const start = (args = REALM, options = {}) =>
  agent(['--workflow', 'refund.yaml', '--register', ...args], options);
const read = async (): Promise<RunRecord> =>
  (await h.home.runStore.get((await runIds(h.home.runStore))[0]!)).record;
const lines = (said: string, ...words: string[]): string[] =>
  said.split('\n').filter((line) => words.some((word) => line.includes(word)));
/** The tries of an entry: what each got, how long the pause after it was, why they ended. */
const tries = (entry: { model_attempts?: ModelAttempt[] } | undefined) =>
  entry?.model_attempts?.map((t) => [
    t.status ?? t.error_class,
    t.wait_ms,
    ...(t.exhausted_by !== undefined ? [t.exhausted_by] : []),
  ]);
/** `n` failed tries, each the model client's three requests. */
const outage = (n: number, answer: Answer = 529): Answer[] => Array(n * 3).fill(answer);
const clock = (s: string): string => s.replace(/until \d\d:\d\d( on [\d-]+)?\./, 'until HH:MM.');

const TOOLS = '    tools: ["shop:order"]\n    input_schema: { type: object }\n';
const SHOP = (): string =>
  `mcp_servers:\n  - id: shop\n    transport: stdio\n    command: ${process.execPath}\n    args: [${join(h.root, 'tool.mjs')}, ${join(h.root, 'calls')}]\n`;
it('check 1: Anthropic is overloaded for a while: the step waits, longer each time, and goes on with the same model', async () => {
  write('1h');
  model = outage(3);
  const { code, said } = await start();
  const answer = (await read()).evidence.find((e) => e.step_id === 'answer');
  // (1) red when nothing waits, the pauses don't grow, or the tries are not kept; (2) prints the lines,
  //     the tries and the number of requests.
  expect({
    code,
    said: lines(said, 'overloaded', '⏳', 'answers again').map(clock),
    tries: tries(answer),
    asked,
  }).toEqual({
    code: 0,
    said: [
      'If a model is overloaded, a step waits up to 1h for it (wait_for_model in realm.yaml), and one request may then take 31 min more.',
      `⏳ Step 'answer': ${SONNET} is not answering (HTTP 529). Next try in 5 s; Realm waits until HH:MM.`,
      `⏳ Step 'answer': ${SONNET} is not answering (HTTP 529). Next try in 10 s; Realm waits until HH:MM.`,
      `⏳ Step 'answer': ${SONNET} is not answering (HTTP 529). Next try in 20 s; Realm waits until HH:MM.`,
      `✓ Step 'answer': ${SONNET} answers again, after 36 s.`,
    ],
    tries: [
      [529, 5000],
      [529, 10000],
      [529, 20000],
    ],
    asked: 10,
  });
}, 60_000);

it.each<[string, Answer[], string, string[]]>([
  ['a request timeout', outage(1, 408), '', []],
  ['no answer in time', outage(1, 'silent'), '    llm_timeout_seconds: 1\n', []],
  ['a dropped connection, at an address that has answered', outage(1, 'drop'), '', []],
  ['an overloaded service behind a provider module', [529], '', ['--provider-module', 'm.mjs']],
])(
  'check 1: waited for as well: %s',
  async (_, answers, key, args) => {
    writeFileSync(join(h.root, 'm.mjs'), MODULE);
    write('1h', key);
    model = answers;
    const { code, said } = await start(args.length > 0 ? args : REALM);
    // (1) red when this failure is left out of the ones waited for, or the start says how long one
    //     request may take of a module, which keeps its own time; (2) prints what was said.
    expect(
      {
        code,
        waits: lines(said, '⏳').length,
        limit: said.includes('and one request may then take'),
      },
      said,
    ).toEqual({ code: 0, waits: 1, limit: args.length === 0 });
  },
  60_000,
);

/** What another program shows of the wait: `realm run inspect`, `realm run list` and `get_run_state`. */
async function seen() {
  const { id } = await read();
  const times = (text: string): string => text.replace(/\d{4}-[\d-]+T[\d:.]+Z/g, 'TIME').trim();
  const inspect = await realm(['run', 'inspect', id]);
  const list = await realm(['run', 'list']);
  const state = await handleGetRunState({ run_id: id }, { runStore: h.home.runStore });
  const wait = state.step_claims?.[0]?.model_wait;
  return {
    inspect: lines(inspect.said, 'its model').map(times),
    list: lines(list.said, 'its model').map((line) => times(line).split('  ').at(-1)),
    state: wait && {
      ...wait,
      since: times(wait.since),
      until: Date.parse(wait.until) - Date.parse(wait.since),
    },
  };
}
const WAITS = {
  inspect: ['waiting for its model since TIME (HTTP 529), until TIME at the latest'],
  list: ['answer waits for its model until TIME'],
  state: { since: 'TIME', until: 3_600_000, error_class: 'api_status', status: 529 },
};
const NOTHING = { inspect: [], list: [], state: undefined };

it('check 2: other programs see that a step waits and until when, and no longer once its model has answered', async () => {
  writeFileSync(join(h.root, 'tool.mjs'), TOOL);
  write('1h', TOOLS, SHOP());
  model = [...outage(1), 'order'];
  const go = join(h.root, 'go');
  const views: unknown[] = [];
  // The model's second request of the step: it has answered the first, and the step goes on.
  meanwhile = async () => {
    if (asked === 5) views.push(await seen());
  };
  let looked: Promise<void> | undefined;
  const { code, said } = await start(REALM, {
    env: { HOLD: go },
    until: (so_far: string) => {
      if (!so_far.includes('⏳')) return;
      looked ??= vi
        .waitFor(async () =>
          expect(Object.values((await read()).claims ?? {})[0]).toHaveProperty('model_wait'),
        )
        .catch(() => undefined)
        .then(async () => {
          views.push(await seen());
        })
        .finally(() => writeFileSync(go, ''));
    },
  });
  await looked;
  // (1) red when the wait is not written on the claim, or not taken off it; (2) prints both views.
  expect({ code, views }, said).toEqual({ code: 0, views: [WAITS, NOTHING] });
}, 60_000);

it('check 2: the program is killed while it waits: no other program says that the step waits', async () => {
  write('1h');
  model = outage(1);
  let looked: Promise<void> | undefined;
  const { signal, said } = await start(REALM, {
    env: { HOLD: 'never' },
    until: (so_far: string, stop: (signal: NodeJS.Signals) => void) => {
      if (!so_far.includes('⏳')) return;
      looked ??= vi
        .waitFor(async () => expect(await seen()).toEqual(WAITS), { timeout: 20_000 })
        .catch(() => undefined)
        .finally(() => stop('SIGKILL'));
    },
  });
  await looked;
  const views = await seen();
  const left = (await read()).claims?.['answer'];
  // (1) red when the lease is not asked: the record still says that it waits; (2) prints the views.
  expect({ signal, left: left?.model_wait?.status, views }, said).toEqual({
    signal: 'SIGKILL',
    left: 529,
    views: NOTHING,
  });
}, 60_000);

it('check 2: the note on the run costs the step nothing: an answer after a wait can still be corrected', async () => {
  write('1h', '    input_schema: { type: object, required: [done] }\n');
  model = [...outage(1), 'empty'];
  const { code, said } = await start();
  // (1) red when a write on the run by this program ends the corrections; (2) prints the code and the
  //     number of requests: three of the try that waited, the empty answer, the corrected one.
  expect({ code, asked }, said).toEqual({ code: 0, asked: 5 });
}, 60_000);

it('check 3: the time runs out: the step is given back with its tries, and the printed command goes on', async () => {
  write('1m');
  model = outage(6);
  const { code, said } = await start();
  const run = await read();
  const next = `realm agent --run-id ${run.id} --provider anthropic --model ${SONNET}`;
  const failure = run.drive_failures?.entries.at(-1);
  // (1) red when the last pause is not cut to the limit, no try follows it, the word is lost, the
  //     command is missing, or the failure has only its last try's time; (2) prints the lines, the
  //     tries and that time.
  expect({
    code,
    said: lines(said, '✗', 'Go on').filter((line) => !line.includes('LLM call failed')),
    tries: tries(failure),
    took: failure?.elapsed_ms,
    open: run.terminal_state,
  }).toEqual({
    code: 1,
    said: [
      `✗ Step 'answer': ${SONNET} did not answer for 1m (wait_for_model in realm.yaml).`,
      `The run stays open. Go on with: ${next}`,
    ],
    tries: [
      [529, 5000],
      [529, 10000],
      [529, 20000],
      [529, expect.closeTo(25000, -4)],
      [529, null, 'wait_limit'],
    ],
    took: expect.closeTo(60_000, -4),
    open: false,
  });
  model = [];
  const again = await agent(next.split(' ').slice(2));
  // (1) red when the command does not go on with this run; (2) prints what was said.
  expect({ code: again.code, ended: (await read()).run_phase }, again.said).toEqual({
    code: 0,
    ended: 'completed',
  });
}, 60_000);

it('check 3: Anthropic asks to wait longer than what is left: given back at once', async () => {
  write('1h');
  model = outage(1, { status: 529, retryAfter: 3 * 3600 });
  const { code, said } = await start();
  const failure = (await read()).drive_failures?.entries.at(-1);
  // (1) red when it waits all the same; (2) prints the lines, the failure's wait and its tries.
  expect({
    code,
    said: lines(said, '⏳', 'asks to wait'),
    asked: failure?.retry_after_observed_ms,
    tries: tries(failure),
  }).toEqual({
    code: 1,
    said: [
      `✗ Step 'answer': ${SONNET} asks to wait 3h, longer than what is left of wait_for_model.`,
    ],
    asked: 3 * 3600 * 1000,
    tries: undefined,
  });
}, 60_000);

it('check 3: a later outage of the same step has what the first one left of the time', async () => {
  writeFileSync(join(h.root, 'tool.mjs'), TOOL);
  write('1m', TOOLS, SHOP());
  // 35 seconds before the first answer, so 25 for the second.
  model = [...outage(3), 'order', ...outage(4)];
  const { code, said } = await start();
  // (1) red when the second outage gets the whole time again; (2) prints the lines and the pauses.
  expect({
    code,
    said: lines(said, '✗ Step').slice(0, 1),
    pauses: tries((await read()).drive_failures?.entries.at(-1))?.map(([, pause]) => pause),
  }).toEqual({
    code: 1,
    said: [
      `✗ Step 'answer': ${SONNET} did not answer, and the step has waited 1m in all (wait_for_model in realm.yaml).`,
    ],
    pauses: [5000, 10000, 20000, 5000, 10000, expect.closeTo(9000, -4), null],
  });
}, 60_000);

it('check 4: the run is ended by someone else during a pause: nothing more is sent', async () => {
  write('1h');
  model = outage(3);
  meanwhile = async () => {
    if (asked === 3) await abandonRun(h.home.runStore, (await read()).id, 'Maria was paid');
  };
  const { said } = await start();
  // (1) red when the step is not looked up again after the pause; (2) prints what was said.
  expect({ asked, waits: lines(said, '⏳').length }, said).toEqual({ asked: 3, waits: 1 });
}, 60_000);

it('check 4: Ctrl+C in the middle of a pause ends at once, and the step can be run again', async () => {
  write('1h');
  model = outage(1);
  let stopped = false;
  const { signal, said } = await start(REALM, {
    env: { HOLD: '1' },
    until: (so_far: string, stop: () => void) => {
      if (stopped || !so_far.includes('⏳')) return;
      stopped = true;
      stop();
    },
  });
  // (1) red (never ends) when the pause finishes first: this one never does; (2) prints what was said.
  expect({ signal, asked, claims: (await read()).in_progress_steps }, said).toEqual({
    signal: 'SIGINT',
    asked: 3,
    claims: [],
  });
  const again = await agent(['--run-id', (await read()).id, ...REALM]);
  expect({ code: again.code, ended: (await read()).run_phase }, again.said).toEqual({
    code: 0,
    ended: 'completed',
  });
}, 60_000);

const NOWHERE = { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' } };
const RETRY = '    retry:\n      max_attempts: 1\n';
it.each<
  [string, Answer[], { wait?: string | undefined; key?: string; options?: object; waits?: number }]
>([
  ['a rate limit', outage(1, 429), {}],
  ['a conflict', outage(1, 409), {}],
  ['a wrong key', [401], {}],
  ['a rate limit in the middle of a wait', [...outage(1), ...outage(1, 429)], { waits: 1 }],
  ['an address where nothing runs', [], { options: NOWHERE }],
  ['a step with retry', [529], { key: RETRY }],
  ['a step with on_model_failure', outage(1), { key: '    on_model_failure: fail\n' }],
  ['no key in realm.yaml', outage(1), { wait: undefined }],
])(
  'check 5: not waited for: %s',
  async (_, answers, { key, options, waits = 0, ...rest }) => {
    write('wait' in rest ? rest.wait : '1h', key);
    model = [...answers];
    const { code, said } = await start(REALM, options);
    const wayOut = 'Nothing has answered at 127.0.0.1:1 in this run yet, so Realm does not wait';
    const isOutOfIt = key !== undefined || 'wait' in rest;
    // (1) red when that case's own condition is taken out: it then waits, and ends well, or the start
    //     says that it may; (2) prints what was said.
    expect(
      {
        code,
        promised: lines(said, 'If a model is overloaded').length,
        waits: lines(said, '⏳').length,
        asked,
      },
      said,
    ).toEqual({ code: 1, promised: isOutOfIt ? 0 : 1, waits, asked: answers.length });
    expect(said.includes(wayOut), said).toBe(options === NOWHERE);
  },
  60_000,
);

it('check 5: a refusal of the strict format is answered at once by a request without it, as before', async () => {
  const schema =
    '{ type: object, properties: { done: { type: boolean } }, required: [done], additionalProperties: false }';
  write('1h', `    structured_output: strict\n    output_schema: ${schema}\n`);
  model = outage(1, { status: 503, message: 'Grammar compilation is temporarily unavailable' });
  const { code, said } = await start();
  // (1) red when it is waited for; (2) prints what was said and the number of requests.
  expect({ code, waits: lines(said, '⏳').length, asked }, said).toEqual({
    code: 0,
    waits: 0,
    asked: 4,
  });
}, 60_000);

it('check 6: the second request of a step with tools meets the outage: the tool is not called again', async () => {
  writeFileSync(join(h.root, 'tool.mjs'), TOOL);
  writeFileSync(join(h.root, 'calls'), '');
  write('1h', TOOLS, SHOP());
  model = ['order', ...outage(1)];
  const { code, said } = await start();
  // (1) red when the whole call is sent again; (2) prints what was said and the tool's calls.
  expect(
    { code, waits: lines(said, '⏳').length, calls: readFileSync(join(h.root, 'calls'), 'utf8') },
    said,
  ).toEqual({ code: 0, waits: 1, calls: 'read\n' });
}, 60_000);

it('check 6: a step with tools on a provider module is not waited for, and one line says so', async () => {
  writeFileSync(join(h.root, 'tool.mjs'), TOOL);
  writeFileSync(join(h.root, 'm.mjs'), MODULE);
  write('1h', TOOLS, SHOP());
  model = [529];
  const { code, said } = await start(['--provider-module', 'm.mjs']);
  // (1) red when its whole call is sent again, or the start says that it may be waited for;
  //     (2) prints the lines.
  expect({ code, said: lines(said, '⏳', 'wait_for_model') }).toEqual({
    code: 1,
    said: [
      "• Step 'answer': wait_for_model is not applied: a step with tools on a provider module is never sent again whole.",
    ],
  });
}, 60_000);
