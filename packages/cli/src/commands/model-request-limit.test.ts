// model-request-limit.test.ts — a model may take as long as Realm says. Claude thinks for six minutes
// about Maria's refund; Realm gives a request ten, but Node's own HTTP client hangs up after five. The
// BUILT `realm agent` against a stand-in for the vendor; no test waits for minutes: Node's limits are
// made 300 ms, and the model takes a second to begin its answer and another to end it.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
/**
 * Loaded before `realm`: Node's limits, made small for each request that doesn't set its own (Node 26
 * keeps its dispatcher in a second place); the vendor's own address is the stand-in's.
 */
const PRELOAD = `const ask = globalThis.fetch;
globalThis.fetch = (url, init) => ask(String(url).replace('https://api.anthropic.com', process.env.STAND_IN), init);
void Request;
for (const place of ['1', '2'].map((n) => Symbol.for('undici.globalDispatcher.' + n))) {
  const inForce = globalThis[place];
  const dispatch = (options, handler) => inForce.dispatch({ headersTimeout: 300, bodyTimeout: 300, ...options }, handler);
  if (inForce) globalThis[place] = { dispatch };
}
`;

let h: TempHome & { readonly root: string };
const servers: Server[] = [];
/** The requests that reached the model, by path. */
let asked: string[];
/** How long the model takes to begin its answer, and again to end it; it may never begin. */
let thinks: number | 'for ever';
let model: string;

const open = async (server: Server): Promise<string> => {
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
};
beforeEach(async () => {
  h = await makeTempHome();
  [asked, thinks] = [[], 0];
  writeFileSync(
    join(h.root, 'refund.yaml'),
    'id: refund\nname: Refund\nversion: 1\nsteps:\n  answer:\n    description: Answer Maria.\n' +
      '    execution: agent\n    prompt: Answer Maria.\n',
  );
  writeFileSync(join(h.root, 'preload.mjs'), PRELOAD);
  const text = '{"done":true}';
  const openAi = { choices: [{ message: { content: text }, finish_reason: 'stop' }] };
  const anthropic = { content: [{ type: 'text', text }], stop_reason: 'end_turn' };
  model = await open(
    createServer((req, res) => {
      req.resume().on('end', () => {
        const reply = (body: object): void => void res.end(JSON.stringify(body));
        if (req.method === 'GET') return reply({ id: 'slow' });
        asked.push(req.url!);
        if (thinks === 'for ever') return;
        const [wait, isOpenAi] = [thinks, req.url!.includes('chat')];
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' }).flushHeaders();
          setTimeout(() => reply({ model: 'slow', ...(isOpenAi ? openAi : anthropic) }), wait);
        }, wait);
      });
    }),
  );
});
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
  await h.cleanup();
});

/** Runs the built `realm agent` to its end; `limit` is what Realm gives a request, in seconds. */
async function agent(limit: number, asks: string[], env: Record<string, string>) {
  const args = [
    'agent',
    '--workflow',
    'refund.yaml',
    '--model',
    'slow',
    '--llm-timeout',
    `${limit}`,
  ];
  const child = spawn(process.execPath, [CLI, ...args, ...asks], {
    cwd: h.root,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'dana',
      OPENAI_API_KEY: 'fake-openai-0000',
      ANTHROPIC_API_KEY: 'fake-anthropic-0000',
      STAND_IN: `http://${model}`,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => void (said += String(chunk)));
  const code = await new Promise((done) => child.on('close', done));
  return { code, said };
}
const smallLimits = (): Record<string, string> => ({
  NODE_OPTIONS: `--import ${pathToFileURL(join(h.root, 'preload.mjs')).href}`,
});
const openAi = (): string[] => ['--provider', 'openai', '--base-url', `http://${model}/v1`];

it.each([
  ['OpenAI', openAi, '/v1/chat/completions'],
  ['Anthropic', () => ['--provider', 'anthropic'], '/v1/messages'],
])(
  "check 1: %s: an answer that comes after Node's limits is heard",
  async (_, asks, path) => {
    thinks = 1000;
    const { code, said } = await agent(20, asks(), smallLimits());
    // (1) red when either of Node's limits stays in force: the request is made again, or the step fails;
    // (2) prints the exit code, the requests and whether the run completed.
    expect([code, asked, said.includes('Run complete')]).toEqual([0, [path], true]);
  },
  30_000,
);

it("check 2: a model that never answers is given up at Realm's limit", async () => {
  thinks = 'for ever';
  const { code, said } = await agent(1, openAi(), smallLimits());
  // (1) red when Realm's limit is taken out: nothing ends the request; (2) prints the exit code, the
  // requests (the first and the client's two more) and the line of the failed step.
  expect([code, asked.length, said.split('\n').find((line) => line.startsWith('✗'))]).toEqual([
    1,
    3,
    "✗ Step 'answer' LLM call failed: Request timed out.",
  ]);
}, 30_000);

it('check 3: behind a proxy the request goes through it', async () => {
  /** The addresses the proxy was asked for. */
  const through: string[] = [];
  const [host, port] = model.split(':') as [string, string];
  const proxy = createServer((req, res) => {
    through.push(new URL(req.url!).host);
    const { method, headers } = req;
    const path = new URL(req.url!).pathname;
    req.pipe(
      request({ host, port, path, method, headers }, (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      }),
    );
  }).on('connect', (req, socket) => {
    through.push(String(req.url));
    const on = connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      on.pipe(socket).pipe(on);
    });
    on.on('error', () => socket.destroy());
    socket.on('error', () => on.destroy());
  });
  const env = { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://${await open(proxy)}` };
  const far = ['--provider', 'openai', '--base-url', 'http://model.shop.example/v1'];
  const { code } = await agent(20, far, env);
  // (1) red when the request is given a dispatcher of Realm's own, which knows no proxy: the address
  // doesn't exist; (2) prints the exit code, whom the proxy was asked for, and the requests.
  expect([code, through.map((to) => to.replace(':80', '')), asked]).toEqual([
    0,
    ['model.shop.example'],
    ['/v1/chat/completions'],
  ]);
}, 30_000);
