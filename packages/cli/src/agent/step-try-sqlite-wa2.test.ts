// step-try-sqlite-wa2.test.ts: write-ahead pieces 2 and 3 and their correction, the agreed checks. Maria's parcel is lost and her
// step sends a refund; then the drive is cut before the step's result is saved. Realm has kept what the
// step had done, and the next `realm agent` names the refund before it runs the step again. Piece 3, at
// the end: `realm run inspect` and `realm run export` show it.
//
// The drives are the built `realm agent` in a child process, on a real SQLite home, with a real MCP
// tool server (the shop, which logs what it really did) and Anthropic's own SDK against a local HTTP
// server that plays the model. "Killed" is SIGKILL to every process of the drive at once.
//
// Each check says (1) the change that turns it red; (2) what it prints when it fails.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { UnsavedTry } from '@sensigo/realm';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { AnthropicProvider } from './providers/anthropic-provider.js';
import type { LlmClock } from './providers/agent-utils.js';
import type { ToolCapableLlmProvider } from './providers/llm-provider.js';
import { beforeEachSend, type ModelTextReport } from './providers/model-text.js';
import { OpenAIProvider } from './providers/openai-provider.js';
import { OpenAIReasoningProvider } from './providers/openai-reasoning-provider.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '../../dist/index.js');
const sdk = (file: string): string =>
  JSON.stringify(
    pathToFileURL(join(HERE, '../../../../node_modules/@modelcontextprotocol/sdk/dist/esm', file))
      .href,
  );
const SECRET = 'fake-shop-token-4471-maria';

/**
 * The shop's tools. Each writes to the shop's own log what it did; `slow` names the one that waits,
 * `notFound` the one that answers with a protocol error, `ends` the one in which the server ends.
 */
const SHOP = `import { McpServer } from ${sdk('server/mcp.js')};
import { StdioServerTransport } from ${sdk('server/stdio.js')};
import { CallToolRequestSchema, McpError } from ${sdk('types.js')};
import { appendFileSync } from 'node:fs';
const [log, slow, answer, notFound, ends] = process.argv.slice(2);
const shop = new McpServer({ name: 'shop', version: '1.0.0' });
for (const name of ['send_refund', 'update_ticket', 'lookup_parcel'])
  shop.tool(name, name, async () => {
    appendFileSync(log, name + '\\n');
    if (name === slow) await new Promise((r) => setTimeout(r, 60000));
    if (name === ends) process.exit(1);
    return { content: [{ type: 'text', text: name + ' done ' + answer }] };
  });
if (notFound)
  shop.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    appendFileSync(log, params.name + '\\n');
    throw new McpError(-32603, 'Not Found');
  });
await shop.connect(new StdioServerTransport());
`;
/** The automatic step after hers: says it started, then waits (or ends at once). */
const HANDLERS = `import { writeFileSync } from 'node:fs';
export const makeTell = ({ id }) => ({ id, execute: async () => {
  writeFileSync('told.log', 'started');
  if (process.env.SLOW_TELL) await new Promise((r) => setTimeout(r, 60000));
  return { data: {} };
} });
`;

/** A provider module: calls the refund, then its next model request never ends. */
const MODULE = `import { writeFileSync } from 'node:fs';
import { ToolCapableLlmProvider } from ${JSON.stringify(pathToFileURL(join(HERE, '../../dist/agent/providers/llm-provider.js')).href)};
class P extends ToolCapableLlmProvider {
  async callStep() { return {}; }
  async callStepWithTools(prompt, tools, call) {
    await call('shop:send_refund', {});
    writeFileSync('asking.log', 'the next request');
    await new Promise((r) => setTimeout(r, 60000));
  }
}
export default new P();
`;

type Content = Array<Record<string, unknown>>;
/** What the model does at turn N: answers (OpenAI's shape has `choices`), fails, or never answers. */
type Turn = Content | number | 'hold' | { choices: unknown[] };
const use = (...names: string[]): Content =>
  names.map((name, i) => ({ type: 'tool_use', id: `toolu_${i}`, name, input: {} }));
const DONE: Content = [{ type: 'text', text: '{"done":"refunded"}' }];

let h: TempHome & { readonly root: string };
let project: string;
let model: Server;
/** What the model does, by turn; a test changes it between two drives. */
let turns: Turn[] = [];
/** Every request's body, in order, and how many are held without an answer. */
let bodies: string[] = [];
let held = 0;
/** Runs as a request arrives, before the model does anything. */
let onRequest: () => unknown = () => {};
const children: ChildProcess[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const c of children.splice(0)) killAll(c);
  model.closeAllConnections();
  await new Promise((r) => model.close(r));
  await h.cleanup();
  rmSync(project, { recursive: true, force: true });
});

/** The program and every program it started, found by their parents. */
function family(pid: number): number[] {
  const { stdout } = spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' });
  const rows = stdout.split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const under = (p: number): number[] =>
    rows.filter(([, parent]) => parent === p).flatMap(([child]) => [child!, ...under(child!)]);
  return [pid, ...under(pid)];
}
/**
 * Kills a drive whole. With its output piped, `realm agent` works in a second process, which would
 * see the first one die and stop in good order: so each is stopped where it is before any is killed.
 */
function killAll(c: ChildProcess): void {
  if (c.exitCode !== null || c.signalCode !== null) return;
  const all = family(c.pid!);
  for (const signal of ['SIGSTOP', 'SIGKILL'] as const)
    for (const pid of all) {
      try {
        process.kill(pid, signal);
      } catch {
        /* it has ended */
      }
    }
}

function answer(res: ServerResponse, turn: Turn): void {
  if (turn === 'hold') {
    held++;
    return;
  }
  const failed = typeof turn === 'number';
  // `x-should-retry`: the SDK gives up at once, as after its own tries.
  res.writeHead(failed ? turn : 200, {
    'content-type': 'application/json',
    'x-should-retry': 'false',
  });
  res.end(
    JSON.stringify(
      failed
        ? { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }
        : 'choices' in turn
          ? turn
          : {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model: 'claude-sonnet-4-5',
              content: turn,
              stop_reason: turn === DONE ? 'end_turn' : 'tool_use',
              usage: { input_tokens: 10, output_tokens: 2 },
            },
    ),
  );
}

async function shop(
  over: {
    slow?: string;
    toolTimeout?: number;
    answer?: string;
    notFound?: string;
    ends?: string;
  } = {},
) {
  h = await makeTempHome();
  project = realpathSync(mkdtempSync(join(tmpdir(), 'realm-wa2-')));
  mkdirSync(join(project, 'wf'));
  const write = (name: string, text: string): void => writeFileSync(join(project, name), text);
  write('package.json', '{"name":"shop","private":true}');
  write('shop.mjs', SHOP);
  write('handlers.mjs', HANDLERS);
  write('module.mjs', MODULE);
  write('shop.env', `SHOP_TOKEN=${SECRET}\n`);
  write(
    'realm.yaml',
    [
      'version: 1',
      'secrets: { sources: [dotenv], dotenv: shop.env }',
      'adapters:',
      "  stock: { use: http, config: { base_url: 'https://shop.invalid', auth: { type: bearer, token: '${secret:SHOP_TOKEN}' } } }",
      'handlers: { tell: { use: ./handlers.mjs#makeTell } }',
    ].join('\n'),
  );
  write(
    'wf/workflow.yaml',
    JSON.stringify({
      id: 'refund-desk',
      name: 'Refund desk',
      version: 1,
      params_schema: { type: 'object', properties: { note: { type: 'string' } } },
      mcp_servers: [
        {
          id: 'shop',
          transport: 'stdio',
          command: process.execPath,
          args: [
            join(project, 'shop.mjs'),
            join(project, 'shop.log'),
            ...[over.slow, over.answer, over.notFound, over.ends].map((a) => a ?? ''),
          ],
        },
      ],
      steps: {
        refund: {
          description: 'Refund Maria.',
          execution: 'agent',
          input_schema: { type: 'object', properties: { done: { type: 'string' } } },
          prompt: "Maria's parcel is lost. Refund her. {{ run.params.note }}",
          tools: ['shop:send_refund', 'shop:update_ticket', 'shop:lookup_parcel'],
          ...(over.toolTimeout !== undefined ? { tool_timeout: over.toolTimeout } : {}),
        },
        tell: {
          description: 'Tell her.',
          execution: 'auto',
          handler: 'tell',
          depends_on: ['refund'],
        },
      },
    }),
  );
  bodies = [];
  held = 0;
  onRequest = () => {};
  model = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString()));
    req.on('end', async () => {
      bodies.push(body);
      await onRequest();
      const { messages } = JSON.parse(body) as { messages: Array<{ role: string }> };
      answer(res, turns[messages.filter((m) => m.role === 'assistant').length] ?? DONE);
    });
  });
  await new Promise<void>((r) => model.listen(0, '127.0.0.1', r));
}

/** A drive: `realm agent` on a new run, or on `runId`. */
function drive(
  args: string[],
  extra: Record<string, string> = {},
  provider = ['--provider', 'anthropic', '--model', 'claude-sonnet-4-5'],
) {
  const child = spawn(process.execPath, [CLI, 'agent', ...args, ...provider], {
    cwd: project,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      ANTHROPIC_API_KEY: 'fake-key',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
      ...extra,
    },
  });
  children.push(child);
  const seen = { out: '', err: '' };
  child.stdout!.on('data', (d: Buffer) => (seen.out += d.toString()));
  child.stderr!.on('data', (d: Buffer) => (seen.err += d.toString()));
  const ended = new Promise<string>((resolve) =>
    child.on('close', (code, signal) => resolve(String(signal ?? code))),
  );
  return { child, seen, ended, runId: () => /Run ID: (\S+)/.exec(seen.out)?.[1] ?? '' };
}
const first = (note = 'Order 77.', extra: string[] = [], e: Record<string, string> = {}) =>
  drive(['--workflow', 'wf', '--register', '--params', JSON.stringify({ note }), ...extra], e);

async function until(what: string, test: () => boolean, d: ReturnType<typeof drive>) {
  const by = Date.now() + 30_000;
  while (!test()) {
    if (Date.now() > by) throw new Error(`waited 30 s for: ${what}\n${d.seen.out}\n${d.seen.err}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const shopDid = (): string[] => {
  const log = join(project, 'shop.log');
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
};
const tries = (runId: string): Promise<UnsavedTry[]> => h.home.runStore.unsavedTries!.read(runId);
const toolsOf = (rows: UnsavedTry[]): unknown[] => rows.map((t) => t.tools);
const kill = async (d: ReturnType<typeof drive>): Promise<void> => {
  killAll(d.child);
  await d.ended;
  // A drive that stopped in good order gives its step back; a killed one can't.
  const { record } = await h.home.runStore.get(d.runId());
  expect(record.in_progress_steps, 'the drive was stopped, not killed').toHaveLength(1);
};
const refund = (answered: boolean) => ({ name: 'shop:send_refund', answered });
const lookup = (answered: boolean) => ({ name: 'shop:lookup_parcel', answered });
const ticket = (answered: boolean) => ({ name: 'shop:update_ticket', answered });

/** The next drive names the refund on the lines right before the step starts. */
async function nextDriveNamesTheRefund(runId: string): Promise<void> {
  turns = [DONE];
  const next = drive(['--run-id', runId]);
  expect(await next.ended, next.seen.out + next.seen.err).toBe('0');
  expect(next.seen.out).toMatch(
    new RegExp(
      "⚠ An earlier try of 'refund' did not save its result, and it had called tools\\. This try may call them again:\\n" +
        '    last seen \\d+s ago \\(\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ\\): shop:send_refund answered\\n' +
        '\\n→ \\[agent\\] refund\\n',
    ),
  );
}

describe('write-ahead 2: `realm agent` keeps what a step had done, and says it before a rerun', () => {
  // (1) red if the drive-failure entry's write clears the row (its entry has no place for tool calls),
  // or if the line is printed after the step started; (2) prints the rows, or the second drive's output.
  it.each([
    ['texts kept', []],
    ['--no-record-model-text', ['--no-record-model-text']],
  ])(
    'check 1 (%s): the model is overloaded after the refund; the row names the refund, without text, and the next drive says it before the step starts',
    async (_name, flags) => {
      await shop();
      turns = [use('send_refund'), 529];
      const one = first(undefined, flags);
      expect(await one.ended, one.seen.out + one.seen.err).toBe('1');
      const rows = await tries(one.runId());
      expect(toolsOf(rows)).toEqual([[refund(true)]]);
      expect(rows[0]).not.toHaveProperty('model_text');
      await nextDriveNamesTheRefund(one.runId());
    },
    60_000,
  );

  // (1) red if a tool is saved after it ran, not before; (2) prints the row's tools and its last message.
  it('check 2: two tools in one answer; killed during the second, the refund is answered and the ticket is not', async () => {
    await shop({ slow: 'update_ticket' });
    turns = [use('send_refund', 'update_ticket')];
    const one = first();
    await until('the ticket tool', () => shopDid().includes('update_ticket'), one);
    await kill(one);
    const rows = await tries(one.runId());
    expect(toolsOf(rows)).toEqual([[refund(true), ticket(false)]]);
    // The answer that asked for the two tools is there too.
    const text = rows[0]!.model_text;
    expect(text?.recorded === true && text.messages.at(-1)?.text).toContain('update_ticket');
  }, 60_000);

  // (1) red if every tool of the answer is listed at once; (2) prints the row's tools.
  it('check 2: killed during the first, the second is not there', async () => {
    await shop({ slow: 'send_refund' });
    turns = [use('send_refund', 'update_ticket')];
    const one = first();
    await until('the refund tool', () => shopDid().includes('send_refund'), one);
    await kill(one);
    expect(toolsOf(await tries(one.runId()))).toEqual([[refund(false)]]);
  }, 60_000);

  // (1) red if a time-out counts as an answer, or the model reads only that it timed out; (2) prints
  // the row's tools, or what the model was sent.
  it('check 2: a refund past its tool_timeout has no answer, and the model reads that it may still have run', async () => {
    await shop({ slow: 'send_refund', toolTimeout: 1 });
    turns = [use('send_refund'), 'hold'];
    const one = first();
    await until('the second request', () => held === 1, one);
    expect(toolsOf(await tries(one.runId()))).toEqual([[refund(false)]]);
    expect(bodies[1]).toContain(
      'Error: tool call timed out after 1000ms. It may still have run: check before calling it again.',
    );
    await kill(one);
  }, 60_000);

  // (1) red if a stop removes the row, or the next drive doesn't read it; (2) prints its output.
  it('check 3: Ctrl+C after the refund; the next drive names it', async () => {
    await shop();
    turns = [use('send_refund'), 'hold'];
    const one = first();
    await until('the second request', () => held === 1, one);
    one.child.kill('SIGINT');
    expect(await one.ended).toBe('SIGINT');
    await nextDriveNamesTheRefund(one.runId());
  }, 60_000);

  // (1) red if the row goes only when the whole chain has returned; (2) prints the rows left.
  it('check 4: the step finishes and the drive is killed in the slow step after it: one refund on the evidence, no row', async () => {
    await shop();
    turns = [use('send_refund'), DONE];
    const one = first(undefined, [], { SLOW_TELL: '1' });
    await until('the step after', () => existsSync(join(project, 'told.log')), one);
    await kill(one);
    const { record } = await h.home.runStore.get(one.runId());
    expect(record.evidence.flatMap((e) => (e.tool_calls ?? []).map((c) => c.tool))).toEqual([
      'send_refund',
    ]);
    expect(await tries(one.runId())).toEqual([]);
  }, 60_000);

  // (1) red if a text is saved unmasked; (2) prints the row, whose secret is a fake.
  it("check 5: a declared secret in the prompt and in a tool's answer is nowhere in the row", async () => {
    await shop({ answer: SECRET });
    // The model repeats it as an argument: Realm masks nothing of that before the row.
    turns = [use('send_refund').map((t) => ({ ...t, input: { token: SECRET } })), 'hold'];
    const one = first(`Token ${SECRET}.`);
    await until('the second request', () => held === 1, one);
    await kill(one);
    const row = JSON.stringify(await tries(one.runId()));
    // The prompt and the tool's answer are in the row: only the secret is not.
    expect(row).toContain("Maria's parcel is lost. Refund her. Token ");
    expect(row).toContain('send_refund done ');
    expect(row).not.toContain(SECRET);
  }, 60_000);

  // (1) red if a failed save stops the step, or is said at each save; (2) prints the drive's stderr.
  it('check 6: the store refuses the save: the step finishes, with one warning', async () => {
    await shop();
    // The store opened well, and refuses from the first request on (Realm opens no changed store).
    onRequest = async () => {
      const db = await openForeignConnection(h.path);
      db.exec(
        "CREATE TRIGGER IF NOT EXISTS no_tries BEFORE INSERT ON unsaved_tries BEGIN SELECT RAISE(ABORT, 'refused'); END",
      );
      db.close();
    };
    turns = [use('send_refund'), DONE];
    const one = first();
    expect(await one.ended, one.seen.out + one.seen.err).toBe('0');
    expect(shopDid()).toEqual(['send_refund']);
    expect(one.seen.err.split('\n').filter((l) => l.includes('could not be saved'))).toEqual([
      "⚠ What step 'refund' has done so far could not be saved (the store failed). If the step is cut, Realm can't show which tools it had called.",
    ]);
  }, 60_000);

  // (1) red if a module's tool is not saved once more when it answers; (2) prints the row's tools.
  it("check 2: a provider module's refund answered, killed during its next model request: answered", async () => {
    await shop();
    const args = ['--workflow', 'wf', '--register', '--params', '{}'];
    const one = drive(args, {}, ['--provider-module', './module.mjs']);
    await until('the next request', () => existsSync(join(project, 'asking.log')), one);
    await kill(one);
    expect(toolsOf(await tries(one.runId()))).toEqual([[refund(true)]]);
  }, 60_000);

  // The three providers, each path that sends: the drive hears of a request before it leaves, awaited.
  // (1) red if one path doesn't pass its call's clock on; (2) prints what was heard when it arrived.
  it.each([
    ['anthropic, with tools', 'tools', () => new AnthropicProvider('claude-sonnet-4-5')],
    ['anthropic, without tools', 'plain', () => new AnthropicProvider('claude-sonnet-4-5')],
    ['openai, with tools', 'tools', () => new OpenAIProvider('gpt-4o')],
    ['openai, without tools', 'plain', () => new OpenAIProvider('gpt-4o')],
    ['openai, strict', 'strict', () => new OpenAIProvider('gpt-4o')],
    ['openai-reasoning', 'plain', () => new OpenAIReasoningProvider('o1')],
  ] as const)('check 2 (%s): a request is saved before it is sent', async (_name, path, make) => {
    await shop();
    const url = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
    vi.stubEnv('ANTHROPIC_API_KEY', 'fake-key');
    vi.stubEnv('OPENAI_API_KEY', 'fake-key');
    vi.stubEnv('ANTHROPIC_BASE_URL', url);
    vi.stubEnv('OPENAI_BASE_URL', url);
    const heard: Array<ModelTextReport | undefined> = [];
    const heardOnArrival: number[] = [];
    onRequest = () => heardOnArrival.push(heard.length);
    turns = [418];
    const llmClock: LlmClock = { ceilingMs: 20_000, perAttemptSource: 'default' };
    beforeEachSend(llmClock, async (_answered, sending) => {
      await new Promise((r) => setTimeout(r, 20));
      heard.push(sending);
    });
    const provider = make();
    const schema = { type: 'object', properties: {}, required: [], additionalProperties: false };
    const call =
      path === 'tools'
        ? (provider as ToolCapableLlmProvider).callStepWithTools(
            'Refund her.',
            [],
            async () => '',
            {
              llmClock,
            },
          )
        : provider.callStepWithMeta('Refund her.', schema, undefined, {
            llmClock,
            structuredOutputStrict: path === 'strict',
          });
    await expect(call).rejects.toThrow();
    expect(heardOnArrival[0]).toBe(1);
    expect(heard[0]).toMatchObject({ reply: [] });
    expect(JSON.stringify(heard[0]!.sent)).toContain('Refund her.');
  });

  // (1) red if OpenAI's own loop keeps the old sentence; (2) prints what the model was sent.
  it('check 2 (openai): the model reads that the tool may still have run', async () => {
    await shop();
    vi.stubEnv('OPENAI_API_KEY', 'fake-key');
    const url = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
    vi.stubEnv('OPENAI_BASE_URL', url);
    const call = { id: 'c1', type: 'function', function: { name: 'send_refund', arguments: '{}' } };
    turns = [
      { choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] } }] },
      418,
    ];
    await expect(
      new OpenAIProvider('gpt-4o').callStepWithTools(
        'Refund her.',
        [
          {
            id: 'shop:send_refund',
            serverId: 'shop',
            name: 'send_refund',
            description: 'x',
            inputSchema: {},
          },
        ],
        () => new Promise(() => {}),
        { toolTimeoutMs: 50 },
      ),
    ).rejects.toThrow();
    expect(bodies[1]).toContain(
      'Error: tool call timed out after 50ms. It may still have run: check before calling it again.',
    );
  });
});

/** One command on the shop's store, on the built program; each age it prints reads `<when>`. */
function realm(args: string[], home = h.root) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: project,
    env: { PATH: process.env['PATH'] ?? '', HOME: home, NO_COLOR: '1' },
    encoding: 'utf8',
  });
  const out = r.stdout.replace(/\d+s ago \(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\)/g, '<when>');
  return { code: r.status, out, err: r.stderr };
}
/** Inspect's block of the tries that are not on the record. */
function triesShown(runId: string, ...flags: string[]): string {
  const { out } = realm(['run', 'inspect', runId, ...flags]);
  const from = out.indexOf('Tries that are not on the record');
  if (from < 0) return `no block in:\n${out}`;
  return out.slice(from, out.indexOf('\n\n', from));
}
const REFUND_CUT = [
  'Tries that are not on the record:',
  '  refund, last seen <when>: did not save its result.',
  '    shop:send_refund: answered',
];
const LATER =
  'an earlier try; the step finished later. Its entry shows the calls of the try that finished.';

/** A refund cut during the next request, then a drive that sends it again and finishes. */
async function cutThenFinished(): Promise<string> {
  turns = [use('send_refund'), 'hold'];
  const one = first(`Token ${SECRET}.`);
  await until('the second request', () => held === 1, one);
  await kill(one);
  turns = [use('send_refund'), DONE];
  const two = drive(['--run-id', one.runId()]);
  expect(await two.ended, two.seen.out + two.seen.err).toBe('0');
  return one.runId();
}

describe('write-ahead 3: `realm run inspect` and `realm run export` show what a cut try had done', () => {
  // (1) red if inspect doesn't read the store's tries; (2) prints the block, or inspect's whole output.
  it.each([
    ['texts kept', []],
    ['--no-record-model-text', ['--no-record-model-text']],
  ])(
    'check 1 (%s): the model is overloaded after the refund; inspect names it as answered',
    async (_name, flags) => {
      await shop();
      turns = [use('send_refund'), 529];
      const one = first(undefined, flags);
      expect(await one.ended, one.seen.out + one.seen.err).toBe('1');
      expect(triesShown(one.runId())).toBe(REFUND_CUT.join('\n'));
    },
    60_000,
  );

  // (1) red if a try whose program still works reads as cut, if the tool with no answer reads as
  // answered, or if --verbose leaves the texts out; (2) prints the block.
  it('check 2: two tools, killed during the second: working now, then the refund answered and the ticket not', async () => {
    await shop({ slow: 'update_ticket' });
    turns = [
      use('send_refund', 'update_ticket').map((t) => ({ ...t, input: { sum: '49 euros' } })),
    ];
    const one = first();
    await until('the ticket tool', () => shopDid().includes('update_ticket'), one);
    const tools = [
      '    shop:send_refund: answered',
      '    shop:update_ticket: no answer (it may still have run)',
    ];
    expect(triesShown(one.runId())).toBe(
      [
        'Tries that are not on the record:',
        '  refund: working now, last seen <when>.',
        ...tools,
      ].join('\n'),
    );
    await kill(one);
    const shown = triesShown(one.runId(), '--verbose');
    expect(shown).toContain([...REFUND_CUT.slice(0, 2), ...tools].join('\n'));
    expect(shown).toContain('49 euros');
  }, 60_000);

  // (1) red if a finished step hides the cut try; (2) prints the block and the step's calls.
  it('check 3: a cut try, then one that finishes: both refunds are shown, the first as an earlier try', async () => {
    await shop();
    const runId = await cutThenFinished();
    expect(shopDid()).toEqual(['send_refund', 'send_refund']);
    expect(triesShown(runId)).toBe(
      [
        'Tries that are not on the record:',
        `  refund, last seen <when>: ${LATER}`,
        '    shop:send_refund: answered',
      ].join('\n'),
    );
    expect(realm(['run', 'inspect', runId]).out).toContain(
      'Tool calls (1):\n       [shop:send_refund]',
    );
  }, 60_000);

  // (1) red if a damaged row stops inspect or the export, or is left unsaid; (2) prints what they said.
  it('check 4: a damaged row: inspect prints all the rest, and the export names what it could not read', async () => {
    await shop();
    turns = [use('send_refund'), 529];
    const one = first();
    await one.ended;
    const before = realm(['run', 'inspect', one.runId()]).out;
    const db = await openForeignConnection(h.path);
    const guard = "SELECT name, sql FROM sqlite_master WHERE name = 'unsaved_tries_update_valid'";
    const { sql } = db.prepare(guard).get() as { sql: string };
    db.exec('DROP TRIGGER unsaved_tries_update_valid');
    db.exec("UPDATE unsaved_tries SET tools = '[{'");
    db.exec(sql);
    db.close();
    const after = realm(['run', 'inspect', one.runId()]);
    const from = before.indexOf('Tries that are not on the record');
    const block = before.slice(from, before.indexOf('\n\n', from));
    expect({ code: after.code, out: after.out }).toEqual({
      code: 0,
      out: before.replace(
        block,
        'Tries that are not on the record: could not be read. realm db check names the damaged row.',
      ),
    });
    const file = join(project, 'out.json');
    const exported = realm(['run', 'export', one.runId(), '--out', file]);
    const bundle = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect({ code: exported.code, complete: bundle['complete'] }).toEqual({
      code: 1,
      complete: false,
    });
    expect(exported.err).toContain('✗ unsaved tries (');
  }, 60_000);

  // (1) red if the export leaves the tries out or unmasked, or if the import still refuses version 6;
  // (2) prints the bundle's tries, the file (its secret is a fake) or the import's line.
  it('check 5: the export holds the cut try and no declared secret, and is imported, with a note', async () => {
    await shop({ answer: SECRET });
    const runId = await cutThenFinished();
    // A program that embeds Realm may save a text it did not mask.
    await h.home.runStore.unsavedTries!.save({
      run_id: runId,
      step_id: 'refund',
      try_id: 'unmasked',
      tools: [{ name: 'shop:send_refund', answered: true, said: SECRET }],
    });
    const file = join(project, 'out.json');
    const exported = realm(['run', 'export', runId, '--out', file]);
    expect(exported.code, exported.err).toBe(0);
    const text = readFileSync(file, 'utf8');
    const bundle = JSON.parse(text) as Record<string, unknown>;
    expect(bundle['realm_export_version']).toBe(6);
    expect(toolsOf(bundle['unsaved_tries'] as UnsavedTry[])).toEqual([
      [refund(true)],
      [{ ...refund(true), said: '[REDACTED]' }],
    ]);
    expect(text).not.toContain(SECRET);
    const other = await makeTempHome();
    try {
      const imported = realm(['run', 'import', file], other.root);
      expect(imported.out + imported.err).toMatch(
        /^imported {2}.*\[.*unsaved_tries_not_imported: 2 tries\]/m,
      );
    } finally {
      await other.cleanup();
    }
  }, 60_000);
});

describe('write-ahead, correction: what an error of a tool call says', () => {
  // (1) red if a thrown reply counts as no answer; (2) prints the row's tools.
  it.each([
    ['realm', []],
    ['a provider module', ['--provider-module', './module.mjs']],
  ])(
    'check 1 (%s): the shop answers "Not Found" as a protocol error, then the drive is cut: answered',
    async (_name, module) => {
      const own = module.length === 0;
      await shop({ notFound: 'every tool' });
      writeFileSync(
        join(project, 'module.mjs'),
        MODULE.replace("('shop:send_refund', {})", "('shop:lookup_parcel', {}).catch(() => {})"),
      );
      turns = [use('lookup_parcel'), 'hold'];
      const args = ['--workflow', 'wf', '--register', '--params', '{}'];
      const one = own ? first() : drive(args, {}, module);
      const asking = () => (own ? held === 1 : existsSync(join(project, 'asking.log')));
      await until('the next request', asking, one);
      await kill(one);
      expect(toolsOf(await tries(one.runId()))).toEqual([[lookup(true)]]);
      expect(shopDid()).toEqual(['lookup_parcel']);
    },
    60_000,
  );

  // (1) red if every error of the protocol counts as an answer, or one provider's loop does not say
  // that the tool may still have run; (2) prints the row's tools, or what the model was sent.
  it.each([
    ['anthropic', undefined, use('send_refund')],
    [
      'openai',
      ['--provider', 'openai', '--model', 'gpt-4o'],
      {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'c1', type: 'function', function: { name: 'send_refund', arguments: '{}' } },
              ],
            },
          },
        ],
      },
    ],
  ])(
    "check 2 (%s): the shop's server ends during the refund: no answer, and the model reads that it may still have run",
    async (_name, provider, asks) => {
      await shop({ ends: 'send_refund' });
      turns = [asks, 'hold'];
      const url = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
      const args = ['--workflow', 'wf', '--register', '--params', '{}'];
      const one = drive(args, { OPENAI_API_KEY: 'fake-key', OPENAI_BASE_URL: url }, provider);
      await until('the second request', () => held === 1, one);
      expect(toolsOf(await tries(one.runId()))).toEqual([[refund(false)]]);
      expect(bodies[1]).toMatch(
        /Error: [^"]*Connection closed\. It may still have run: check before calling it again\./,
      );
      await kill(one);
    },
    60_000,
  );
});
