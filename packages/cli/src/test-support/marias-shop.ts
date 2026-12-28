// marias-shop.ts — test support: Maria's shop, a real project folder in TypeScript whose refund waits for
// her manager, driven through the BUILT `realm` on a machine with a throwaway home. Fake values only.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { RunRecord } from '@sensigo/realm';
import { makeTempHome, type TempHome } from './temp-home.js';

export const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
export const CLI = join(REPO, 'packages/cli/dist/index.js');
export const SECRETS = ['pay-pass-111', 'labels-pass-222', 'key-333', 'maria@shop.example'];

export let T: string;
export let shop: string;
export const open: Array<() => unknown> = [];
/** The Node that `realm` and the programs around it run on from now on: this one's, unless given. */
let node = process.execPath;
export const onNode = (path = process.execPath): void => void (node = path);
/** A new, empty machine folder for one test; `endShop` stops what the test started and removes it. */
export function beginShop(): void {
  onNode();
  T = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'realm-code-')));
  shop = join(T, 'shop');
}
export async function endShop(): Promise<void> {
  for (const close of open.splice(0).reverse()) await close();
  openFolders(T);
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

/** The folders of a kept copy are closed to writing, and so to removing what is in them. */
function openFolders(folder: string): void {
  fs.chmodSync(folder, 0o700);
  for (const e of fs.readdirSync(folder, { withFileTypes: true }))
    if (e.isDirectory()) openFolders(join(folder, e.name));
}

export const put = (file: string, text: string): void => {
  fs.mkdirSync(dirname(join(T, file)), { recursive: true });
  fs.writeFileSync(join(T, file), text);
};
export const link = (file: string, target: string): void => {
  fs.mkdirSync(dirname(join(T, file)), { recursive: true });
  fs.symlinkSync(target, join(T, file));
};
/** Every file under `folder`, sorted; a link is not entered. */
export const under = (folder: string): string[] =>
  fs
    .readdirSync(folder, { withFileTypes: true })
    .flatMap((e) => {
      const path = join(folder, e.name);
      return e.isDirectory() ? under(path) : e.isFile() ? [path] : [];
    })
    .sort();

/** The pay step, as its file is found through the link in `shop/handlers`. */
export const pay = (amount: string): string => `import { amount } from '../amount.ts';
import { money } from 'money-format';
export const pay = () => ({ id: 'pay', async execute() { return { data: { paid: amount + '${amount} ' + money } }; } });
`;
export const realmYaml = (use = './steps.ts#pay', more = ''): void =>
  put(
    'shop/realm.yaml',
    `version: 1\nsecrets:\n  dotenv: .env\nhandlers:\n  pay:\n    use: ${use}\n    config:\n      password: \${secret:PAY_PASSWORD}\n${more}`,
  );
export const ASK = `  ask:
    description: Ask the manager.
    execution: auto
    trust: human_confirmed
    gate:
      choices: [approve, refuse]
      message: Refund?
`;
export const workflow = (id: string, more: string, ask = false): string =>
  `id: ${id}\nname: refund\nversion: 1\n${more}steps:\n${ask ? ASK : ''}  pay:\n    description: Pay.\n    execution: auto\n${ask ? '    depends_on: [ask]\n' : ''}    handler: pay\n`;
export const TRIGGER = `trigger:
  type: webhook
  path: /refunds
  auth: { mode: shared_secret, header: X-Token, secret_from: WH_SECRET }
  dedup: { id_from: body.id }
`;

/** Maria's shop: a project in TypeScript whose steps are found in a folder, one of them linked in. */
export function mariasShop(): void {
  put(
    'shop/package.json',
    JSON.stringify({
      name: 'shop',
      type: 'module',
      dependencies: { 'money-format': '1.0.0', 'ledger-db': '1.0.0', '@shop/labels': '*' },
      devDependencies: { jiti: '2.7.0', 'test-kit': '1.0.0' },
    }),
  );
  put(
    'shop/steps.ts',
    `import { readdirSync } from 'node:fs';
import { join } from 'node:path';
const found: Record<string, unknown> = {};
const folder = join(import.meta.dirname, 'handlers');
for (const file of readdirSync(folder)) Object.assign(found, await import(join(folder, file)));
export const pay = found['pay'];
export const pay_twice = found['pay'];
`,
  );
  put('shop/amount.ts', "export const amount: string = 'EUR ';\n");
  put(
    'shop/handlers/receipt.ts',
    `import { PrismaClient } from '@prisma/client';
import { label } from '@shop/labels';
import { money } from 'money-format';
import { rate } from '../../outside/rate.ts';
export const receipt = [PrismaClient, label, money, rate];
`,
  );
  // The pay step is written in another folder, and linked in.
  put('desk/pay.ts', pay('5000'));
  put('desk/package.json', '{"type":"module"}');
  put('desk/notes.ts', 'export {};\n');
  link('shop/handlers/pay.ts', '../../desk/pay.ts');
  put('outside/rate.ts', "export const rate = 'outside';\n");
  put('outside/package.json', '{"type":"module"}');
  put('outside/other.ts', 'export {};\n');
  put('labels/package.json', '{"name":"@shop/labels","type":"module","exports":"./index.js"}');
  put('labels/index.js', "export const label = 'linked';\n");
  put('labels/.env', `LABELS_PASSWORD=${SECRETS[1]}\n`);
  link('shop/node_modules/@shop/labels', '../../../labels');
  put('shop/node_modules/money-format/package.json', '{"name":"money-format","version":"1.0.0"}');
  put('shop/node_modules/money-format/index.js', "exports.money = 'package';\n");
  // Installed, with a machine-built part and a package of its own.
  put(
    'shop/node_modules/ledger-db/package.json',
    '{"name":"ledger-db","version":"1.0.0","dependencies":{"bindings":"1"}}',
  );
  put('shop/node_modules/ledger-db/build/ledger.node', 'built for this machine');
  put('shop/node_modules/ledger-db/node_modules/bindings/package.json', '{"name":"bindings"}');
  // Prisma, as pnpm installs it: what it generated for the project is beside it, in no package.json.
  const store = 'shop/node_modules/.pnpm/@prisma+client@6/node_modules';
  put(`${store}/@prisma/client/package.json`, '{"name":"@prisma/client","main":"index.js"}');
  put(`${store}/@prisma/client/index.js`, "exports.PrismaClient = 'client';\n");
  put(`${store}/.prisma/client/index.js`, "exports.models = ['order'];\n");
  link('shop/node_modules/@prisma/client', '../.pnpm/@prisma+client@6/node_modules/@prisma/client');
  // Only a test imports this one.
  put('shop/node_modules/test-kit/package.json', '{"name":"test-kit"}');
  put('shop/pay.test.ts', "import 'test-kit';\nimport './amount.ts';\n");
  fs.cpSync(join(REPO, 'node_modules/jiti'), join(shop, 'node_modules/jiti'), { recursive: true });
  link('shop/node_modules/@sensigo', join(REPO, 'node_modules/@sensigo'));
  put('shop/.env', `PAY_PASSWORD=${SECRETS[0]}\n`);
  realmYaml();
  put('shop/refund.yaml', workflow('refund', '', true));
  put('shop/quick.yaml', workflow('quick', TRIGGER));
}

/** The home of the machine the shop runs on; `at` is what its programs take as HOME. */
export async function machine(at = join(T, 'home')): Promise<TempHome> {
  fs.mkdirSync(at, { recursive: true });
  const h = await makeTempHome({ home: join(at, '.realm') });
  open.push(() => h.home.close());
  return h;
}
export const envOf = (h: TempHome): Record<string, string> => ({
  PATH: process.env['PATH'] ?? '',
  HOME: h.root!,
  NO_COLOR: '1',
  ANTHROPIC_API_KEY: 'k-fake-shop',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  WH_SECRET: 'wh-secret-0123456789',
});
/** The built `realm` in the shop's folder: its exit code and what it printed. */
export async function realm(
  h: TempHome,
  ...args: string[]
): Promise<{ code: unknown; said: string }> {
  const child = spawn(node, [CLI, ...args], {
    cwd: shop,
    env: envOf(h),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  for (const s of [child.stdout, child.stderr])
    s.on('data', (d: Buffer) => {
      // An agent that waits for the manager is stopped; the refund waits on.
      if ((said += String(d)).includes('Waiting for approval')) child.kill();
    });
  const code = await new Promise((done) => child.on('close', done));
  return { code, said };
}
/** The quick refund, paid at once by `realm agent`. */
export const pays = (h: TempHome, file = 'quick.yaml'): Promise<{ code: unknown; said: string }> =>
  realm(h, 'agent', '--workflow', file, '--model', 'm', '--provider', 'anthropic');
export type Json = Record<string, unknown>;
/** An AI app that keeps one `realm mcp` open: calls a tool, answers with its reply. */
export interface App {
  (name: string, args: Json): Promise<Json>;
  pid: number;
  /** What its `realm mcp` wrote to the app's log. */
  log: () => string;
  /** The person closes the app. */
  close: () => Promise<void>;
}
/** With `ask`, the app shows Realm's questions as forms, and `ask` gives the person's choice. */
export async function app(h: TempHome, ask?: () => Promise<string>): Promise<App> {
  const client = new Client(
    { name: 'shop-desk', version: '1' },
    ask !== undefined ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  if (ask !== undefined)
    client.setRequestHandler(ElicitRequestSchema, async () => ({
      action: 'accept',
      content: { choice: await ask() },
    }));
  const answers = ask !== undefined ? 'asked' : 'permitted';
  const args = [CLI, 'mcp', '--project', shop, '--gate-answers', answers];
  const server = new StdioClientTransport({
    command: node,
    args,
    cwd: shop,
    env: envOf(h),
    stderr: 'pipe',
  });
  let log = '';
  server.stderr!.on('data', (d: Buffer) => void (log += String(d)));
  await client.connect(server);
  open.push(() => client.close());
  const call = async (name: string, input: Json): Promise<Json> => {
    const reply = (await client.callTool({ name, arguments: input })) as {
      content: Array<{ text: string }>;
    };
    const { text } = reply.content[0]!;
    if (!text.startsWith('{')) throw new Error(`the tool answered: ${text}`);
    return JSON.parse(text) as Json;
  };
  return Object.assign(call, { pid: server.pid!, log: () => log, close: () => client.close() });
}
/** `realm listen`: sends it an event and answers with the run's id. */
export interface Listener {
  (id: string): Promise<string>;
  /** The same, answering with the whole reply. */
  reply: (id: string) => Promise<{ status: number; body: Json }>;
  log: () => string;
}
export async function listen(h: TempHome, file = 'quick.yaml'): Promise<Listener> {
  const args = [CLI, 'listen', file, '--model', 'm', '--provider', 'anthropic'];
  const child = spawn(node, [...args, '--port', '0'], {
    cwd: shop,
    env: envOf(h),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const gone = new Promise((done) => child.on('close', done));
  open.push(() => (child.kill(), gone));
  let said = '';
  const port = await new Promise<string>((ready, fail) => {
    for (const s of [child.stdout, child.stderr])
      s.on('data', (d: Buffer) => {
        const at = /realm listen on 127\.0\.0\.1:(\d+)/.exec((said += String(d)));
        if (at !== null) ready(at[1]!);
      });
    void gone.then(() => fail(new Error(`realm listen ended: ${said}`)));
  });
  const reply: Listener['reply'] = async (id) => {
    const answer = await fetch(`http://127.0.0.1:${port}/refunds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': envOf(h)['WH_SECRET']! },
      body: JSON.stringify({ id }),
    });
    return { status: answer.status, body: (await answer.json()) as Json };
  };
  return Object.assign(async (id: string) => String((await reply(id)).body['run_id']), {
    reply,
    log: () => said,
  });
}

export const stored = async (h: TempHome, id: string): Promise<RunRecord> =>
  (await h.home.runStore.get(id)).record;
/** The run `realm` says it made. */
export const runIn = (said: string): string => {
  const m = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(said);
  if (m === null) throw new Error(`no run in: ${said}`);
  return m[0];
};
export const hashOf = (run: RunRecord): string => {
  const code = run.project_code;
  if (code?.kept !== true) throw new Error(`no copy: ${JSON.stringify(code)}`);
  return code.hash;
};
export const codeIn = (h: TempHome): string => join(h.path, 'code');
/** The names of the copies, without the store of their contents. */
export const copies = (h: TempHome): string[] =>
  fs.existsSync(codeIn(h)) ? fs.readdirSync(codeIn(h)).filter((n) => n !== 'files') : [];
