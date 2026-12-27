// keep-project-code.test.ts — a run records which project code it was started with, and Realm keeps a
// copy of it. The case behind it: Maria's refund waits for her manager while the shop saves a new
// `pay.ts`; for the refund to go on with the code it began with, that code must be somewhere, whole,
// under a name the run knows, and nothing that is not code may be copied with it. On a real project
// folder, through the BUILT `realm`; nothing loads from a copy yet.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { RunRecord, WorkflowDefinition } from '@sensigo/realm';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCommand } from '../commands/run.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { keepProjectCode } from './keep-project-code.js';

/** Called before each file `keep-project-code.ts` reads, when a test sets it. */
const reading = vi.hoisted(() => ({ file: undefined as undefined | ((path: string) => void) }));
vi.mock('node:fs', async (real) => {
  const actual = await real<typeof fs>();
  const readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
    reading.file?.(String(args[0]));
    return actual.readFileSync(...args);
  }) as typeof fs.readFileSync;
  return { ...actual, readFileSync };
});

vi.mock('node:readline/promises', () => ({
  createInterface: () => ({ question: async () => '', close: () => undefined }),
}));

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const CLI = join(REPO, 'packages/cli/dist/index.js');
const SECRETS = ['pay-pass-111', 'labels-pass-222', 'key-333', 'maria@shop.example'];

let T: string;
let shop: string;
const open: Array<() => unknown> = [];
beforeEach(() => {
  T = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'realm-code-')));
  shop = join(T, 'shop');
});
afterEach(async () => {
  reading.file = undefined;
  vi.unstubAllEnvs();
  for (const close of open.splice(0).reverse()) await close();
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const put = (file: string, text: string): void => {
  fs.mkdirSync(dirname(join(T, file)), { recursive: true });
  fs.writeFileSync(join(T, file), text);
};
const link = (file: string, target: string): void => {
  fs.mkdirSync(dirname(join(T, file)), { recursive: true });
  fs.symlinkSync(target, join(T, file));
};
/** Every file under `folder`, sorted; a link is not entered. */
const under = (folder: string): string[] =>
  fs
    .readdirSync(folder, { withFileTypes: true })
    .flatMap((e) => {
      const path = join(folder, e.name);
      return e.isDirectory() ? under(path) : e.isFile() ? [path] : [];
    })
    .sort();

/** The pay step, as its file is found through the link in `shop/handlers`. */
const pay = (amount: string): string => `import { amount } from '../amount.ts';
import { money } from 'money-format';
export const pay = () => ({ id: 'pay', async execute() { return { data: { paid: amount + '${amount} ' + money } }; } });
`;
const realmYaml = (use = './steps.ts#pay', more = ''): void =>
  put(
    'shop/realm.yaml',
    `version: 1\nsecrets:\n  dotenv: .env\nhandlers:\n  pay:\n    use: ${use}\n    config:\n      password: \${secret:PAY_PASSWORD}\n${more}`,
  );
const ASK = `  ask:
    description: Ask the manager.
    execution: auto
    trust: human_confirmed
    gate:
      choices: [approve, refuse]
      message: Refund?
`;
const workflow = (id: string, more: string, ask = false): string =>
  `id: ${id}\nname: refund\nversion: 1\n${more}steps:\n${ask ? ASK : ''}  pay:\n    description: Pay.\n    execution: auto\n${ask ? '    depends_on: [ask]\n' : ''}    handler: pay\n`;
const TRIGGER = `trigger:
  type: webhook
  path: /refunds
  auth: { mode: shared_secret, header: X-Token, secret_from: WH_SECRET }
  dedup: { id_from: body.id }
`;

/** Maria's shop: a project in TypeScript whose steps are found in a folder, one of them linked in. */
function mariasShop(): void {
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
async function machine(at = join(T, 'home')): Promise<TempHome> {
  fs.mkdirSync(at, { recursive: true });
  const h = await makeTempHome({ home: join(at, '.realm') });
  open.push(() => h.home.close());
  return h;
}
const envOf = (h: TempHome): Record<string, string> => ({
  PATH: process.env['PATH'] ?? '',
  HOME: h.root!,
  NO_COLOR: '1',
  ANTHROPIC_API_KEY: 'k-fake-shop',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  WH_SECRET: 'wh-secret-0123456789',
});
/** The built `realm` in the shop's folder: its exit code and what it printed. */
async function realm(h: TempHome, ...args: string[]): Promise<{ code: unknown; said: string }> {
  const child = spawn(process.execPath, [CLI, ...args], {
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
const pays = (h: TempHome, file = 'quick.yaml'): Promise<{ code: unknown; said: string }> =>
  realm(h, 'agent', '--workflow', file, '--model', 'm', '--provider', 'anthropic');
/** The same by `realm workflow run`, which wants a terminal: its command, in this process. */
async function inTerminal(h: TempHome): Promise<string> {
  vi.stubEnv('HOME', h.root!);
  vi.stubEnv('NO_COLOR', '1');
  let said = '';
  for (const way of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, way).mockImplementation((...words) => void (said += words.join(' ')));
  const terminal = process.stdin.isTTY;
  process.stdin.isTTY = true;
  try {
    await runCommand.parseAsync([join(shop, 'quick.yaml')], { from: 'user' });
  } finally {
    process.stdin.isTTY = terminal;
    vi.restoreAllMocks();
  }
  return runIn(said);
}
type Json = Record<string, unknown>;
/** An AI app that keeps one `realm mcp` open: calls a tool, answers with its reply. */
async function app(h: TempHome): Promise<(name: string, args: Json) => Promise<Json>> {
  const client = new Client({ name: 'shop-desk', version: '1' });
  const args = [CLI, 'mcp', '--project', shop, '--gate-answers', 'permitted'];
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args,
      cwd: shop,
      env: envOf(h),
      stderr: 'ignore',
    }),
  );
  open.push(() => client.close());
  return async (name, input) => {
    const reply = (await client.callTool({ name, arguments: input })) as {
      content: Array<{ text: string }>;
    };
    const { text } = reply.content[0]!;
    if (!text.startsWith('{')) throw new Error(`the tool answered: ${text}`);
    return JSON.parse(text) as Json;
  };
}
/** `realm listen`, serving the quick refund: sends it an event and answers with the run's id. */
async function listen(h: TempHome): Promise<(id: string) => Promise<string>> {
  const args = [CLI, 'listen', 'quick.yaml', '--model', 'm', '--provider', 'anthropic'];
  const child = spawn(process.execPath, [...args, '--port', '0'], {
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
  return async (id) => {
    const reply = await fetch(`http://127.0.0.1:${port}/refunds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': envOf(h)['WH_SECRET']! },
      body: JSON.stringify({ id }),
    });
    return String(((await reply.json()) as Json)['run_id']);
  };
}

const stored = async (h: TempHome, id: string): Promise<RunRecord> =>
  (await h.home.runStore.get(id)).record;
/** The run `realm` says it made. */
const runIn = (said: string): string => {
  const m = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(said);
  if (m === null) throw new Error(`no run in: ${said}`);
  return m[0];
};
const hashOf = (run: RunRecord): string => {
  const code = run.project_code;
  if (code?.kept !== true) throw new Error(`no copy: ${JSON.stringify(code)}`);
  return code.hash;
};
const codeIn = (h: TempHome): string => join(h.path, 'code');
/** The names of the copies, without the store of their contents. */
const copies = (h: TempHome): string[] =>
  fs.existsSync(codeIn(h)) ? fs.readdirSync(codeIn(h)).filter((n) => n !== 'files') : [];

it("check 1: Maria's refund records its code in each of the five ways of starting, under one name, and the copy holds the code and nothing else", async () => {
  mariasShop();
  const h = await machine();
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const call = await app(h);
  const event = await listen(h);
  const items = [{ params: {} }, { params: {} }];
  const batch = await call('start_run_batch', { workflow_id: 'refund', items });
  const ids = {
    start_run: String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']),
    start_run_batch: (batch['started'] as Array<{ run_id: string }>)[1]!.run_id,
    'realm listen': await event('order-1'),
    'realm workflow run': await inTerminal(h),
    'realm agent': runIn((await pays(h)).said),
  };
  const code: Json = {};
  for (const [way, id] of Object.entries(ids)) code[way] = (await stored(h, id)).project_code;
  const hash = hashOf(await stored(h, ids['start_run']));
  const same = { hash, kept: true };
  // (1) red when one of the five places does not record it, or two programs name one folder
  //     differently; (2) prints what each way recorded.
  expect(code).toEqual(Object.fromEntries(Object.keys(ids).map((way) => [way, same])));

  const copy = join(codeIn(h), hash);
  const installed = join(shop, 'node_modules');
  const expected = [
    ...['shop/package.json', 'shop/steps.ts', 'shop/amount.ts', 'shop/handlers/receipt.ts'],
    ...['shop/pay.test.ts', 'desk/pay.ts', 'desk/package.json', 'labels/package.json'],
    ...['labels/index.js', 'outside/rate.ts', 'outside/package.json'],
  ].map((f) => join(T, f));
  for (const p of ['money-format', 'ledger-db', '.pnpm', 'jiti'])
    expected.push(...under(join(installed, p)));
  // (1) red when a file the code needs is missing (the linked handler, a package's machine-built
  //     part, what Prisma generated), or one it does not import is there; (2) prints the paths.
  expect(under(copy).map((f) => f.slice(copy.length))).toEqual(
    [...expected, '/code.json'].sort((a, b) => (a < b ? -1 : 1)),
  );
  const said = JSON.parse(fs.readFileSync(join(copy, 'code.json'), 'utf8')) as Json;
  // (1) red when a link is not kept as a link, the import only known while the code runs is not
  //     named, or the package only a test imports is not; (2) prints the three.
  expect({
    links: ['handlers/pay.ts', 'node_modules/@shop/labels', 'node_modules/@prisma/client']
      .map((l) => fs.realpathSync(join(copy, shop, l)))
      .map((real) => relative(join(copy, T), real)),
    realm: fs.realpathSync(join(copy, installed, '@sensigo')),
    notFollowed: said['notFollowed'],
    leftOut: said['leftOut'],
  }).toEqual({
    links: [
      'desk/pay.ts',
      'labels',
      'shop/node_modules/.pnpm/@prisma+client@6/node_modules/@prisma/client',
    ],
    realm: join(REPO, 'node_modules/@sensigo'),
    notFollowed: [{ file: join(shop, 'steps.ts'), line: 5, text: 'import(join(folder, file))' }],
    leftOut: ['test-kit'],
  });

  put('desk/pay.ts', pay('50'));
  const [later, asked] = [
    await event('order-2'),
    await call('start_run', { workflow_id: 'refund', params: {} }),
  ];
  const now = [await stored(h, later), await stored(h, String(asked['run_id']))].map(hashOf);
  // (1) red when a program works the name out once and keeps it; (2) prints the names.
  expect([now[0] === now[1], now[0] === hash]).toEqual([true, false]);
}, 120_000);

it('check 2: what is not code is never copied: passwords, a key, the database, the customers, the home itself, and the same in a linked package', async () => {
  mariasShop();
  put('shop/bank.key', SECRETS[2]!);
  put('shop/ledger.db', SECRETS[3]!);
  put('shop/customers/maria.json', JSON.stringify({ email: SECRETS[3] }));
  // The machine's home is a folder of the project, so its copies are too.
  const h = await machine(join(shop, 'data'));
  const first = await pays(h);
  put('desk/pay.ts', pay('50'));
  const second = await pays(h);
  const names = new Set<string>();
  for (const { said } of [first, second]) names.add(hashOf(await stored(h, runIn(said))));
  const kept = under(codeIn(h));
  const wrong = kept.filter((f) => {
    const text = fs.readFileSync(f, 'latin1');
    const here = f.slice(codeIn(h).length);
    return SECRETS.some((s) => text.includes(s)) || here.includes(join(shop, 'data'));
  });
  // (1) red when a linked package is kept whole, a data file is taken, or Realm's home is entered (the
  //     second copy would hold the first); (2) prints the files.
  expect([names.size, kept.length > 100, wrong]).toEqual([2, true, []]);
}, 60_000);

it('check 3: the name changes with each part of the code alone, and with nothing else', async () => {
  mariasShop();
  const h = await machine();
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const call = await app(h);
  const name = async (): Promise<string> =>
    hashOf(
      await stored(
        h,
        String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']),
      ),
    );
  const changes: Array<[string, () => void]> = [
    ['an own file', () => put('shop/amount.ts', "export const amount: string = 'USD ';\n")],
    ['a new code file', () => put('shop/handlers/extra.ts', 'export {};\n')],
    ['a file outside', () => put('outside/rate.ts', "export const rate = 'new';\n")],
    ['what kind of code it is', () => put('outside/package.json', '{"type":"module","v":2}')],
    ["a linked package's file", () => put('labels/index.js', "export const label = 'new';\n")],
    [
      "an installed package's file, same version",
      () => put('shop/node_modules/money-format/index.js', "exports.money = 'new';\n"),
    ],
    [
      'what Prisma generated',
      () =>
        put(
          'shop/node_modules/.pnpm/@prisma+client@6/node_modules/.prisma/client/index.js',
          "exports.models = ['order', 'refund'];\n",
        ),
    ],
    ['a use: line', () => realmYaml('./steps.ts#pay_twice')],
    ['nothing: .env', () => put('shop/.env', 'PAY_PASSWORD=another\n')],
    ['nothing: a text file', () => put('shop/README.md', 'Hello.\n')],
    [
      'nothing: another line of realm.yaml',
      () => realmYaml('./steps.ts#pay_twice', '      limit: 5000\n'),
    ],
  ];
  let before = await name();
  const seen: Array<[string, boolean]> = [];
  for (const [what, change] of changes) {
    change();
    const after = await name();
    seen.push([what, after !== before]);
    before = after;
  }
  // (1) red when packages are compared by version number, or a part is not in the name; (2) prints
  //     each change with whether the name changed.
  expect(seen).toEqual(changes.map(([what]) => [what, !what.startsWith('nothing')]));
}, 120_000);

it('check 4: after a change to one file the second copy adds that file, and shares the rest', async () => {
  mariasShop();
  const h = await machine();
  await pays(h);
  const [first] = copies(h);
  const contents = (): string[] => fs.readdirSync(join(codeIn(h), 'files'));
  const before = contents();
  put('desk/pay.ts', pay('50'));
  await pays(h);
  const second = copies(h).find((n) => n !== first)!;
  const inode = (copy: string, f: string): number => fs.statSync(join(codeIn(h), copy, f)).ino;
  const files = under(join(codeIn(h), second))
    .map((f) => f.slice(join(codeIn(h), second).length))
    .filter((f) => f !== '/code.json');
  // (1) red when a copy's files are written again; (2) prints how many contents were added, and the
  //     files the two copies do not share.
  expect([
    contents().length - before.length,
    files.filter((f) => inode(first!, f) !== inode(second, f)),
  ]).toEqual([1, [join(T, 'desk/pay.ts')]]);
}, 60_000);

it('check 5: code that cannot be kept: the refund starts and ends as today, says why, and leaves nothing behind', async () => {
  mariasShop();
  const h = await machine();
  const today = await pays(h);
  fs.rmSync(codeIn(h), { recursive: true });
  const masked = (said: string): string =>
    said
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'ID')
      .replace(/\d+(\.\d+)?\s*m?s\b/g, 'TIME');
  const ran = async (): Promise<unknown[]> => {
    const { code, said } = await pays(h);
    const run = await stored(h, runIn(said));
    return [code, masked(said), run.run_phase, run.project_code, copies(h)];
  };
  const asToday = [today.code, masked(today.said), 'completed'];
  const big = join(shop, 'node_modules/money-format/model.bin');
  fs.writeFileSync(big, '');
  fs.truncateSync(big, 500_000_001);
  // (1) red when the start fails, or part of a copy stays; (2) prints the exit code, what `realm`
  //     said, how the run ended, why there is no copy, and what is left.
  expect(await ran()).toEqual([...asToday, { kept: false, why: 'too_big' }, []]);
  fs.truncateSync(big, 10);
  fs.chmodSync(big, 0o000);
  // (1) red when the start fails on a file it may not read; (2) prints the same.
  expect(await ran()).toEqual([...asToday, { kept: false, why: 'could_not_copy' }, []]);
}, 60_000);

it('check 6: two files saved while the copy is made: the copy holds both as they are after, never one of each', async () => {
  mariasShop();
  vi.stubEnv('HOME', join(T, 'home'));
  const path = (f: string): string => join(T, f);
  const definition = { trust_root: shop, source_dir: shop } as WorkflowDefinition;
  let reads = 0;
  reading.file = (file) => {
    // Its first read gives the name, its second is for the copy: `amount.ts` is copied by then, and
    // `steps.ts` isn't.
    if (file !== path('shop/handlers/receipt.ts') || ++reads !== 2) return;
    put('shop/amount.ts', "export const amount: string = 'USD ';\n");
    put('shop/steps.ts', "export { pay } from './handlers/pay.ts';\n");
  };
  const code = await keepProjectCode(definition, undefined);
  reading.file = undefined;
  const store = path('home/.realm/code');
  const [copy, ...more] = fs.readdirSync(store).filter((n) => n !== 'files');
  const held = (f: string): string => fs.readFileSync(join(store, copy!, path(f)), 'utf8');
  // (1) red when a file's content is not compared again as it is copied: the copy would have the old
  //     `amount.ts` with the new `steps.ts`; (2) prints what the run says, the copies and the two files.
  expect([code, more, held('shop/amount.ts'), held('shop/steps.ts')]).toEqual([
    { hash: copy, kept: true },
    [],
    "export const amount: string = 'USD ';\n",
    "export { pay } from './handlers/pay.ts';\n",
  ]);
  // (1) red when the name is not the copied content's; (2) prints both names.
  expect(await keepProjectCode(definition, undefined)).toEqual(code);
});

it('check 8: a step back to the format of 0.51.0: the refunds that wait lose the name of their code, the ended one keeps it', async () => {
  mariasShop();
  put('shop/five.yaml', workflow('5', '', true));
  const h = await machine();
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const call = await app(h);
  const start = async (): Promise<string> =>
    String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']);
  const [held, follows] = [await start(), await start()];
  const noVersion = runIn((await pays(h, 'five.yaml')).said);
  const ended = runIn((await pays(h)).said);
  // What `open_runs: follow` will write, which this Realm does not do yet.
  const { definition, ...rest } = await stored(h, follows);
  await h.home.runStore.update({
    ...rest,
    definition: { ...definition!, follows: true },
  } as RunRecord);
  // fixture: that run has its code's name, and no version.
  expect(Object.keys(await stored(h, noVersion))).toContain('project_code');
  expect(Object.keys(await stored(h, noVersion))).not.toContain('definition');
  for (const close of open.splice(0).reverse()) await close();
  const { said } = await realm(h, 'db', 'migrate', '--to', '3');
  const after = await openForeignConnection(h.path);
  const has = (id: string): string[] => {
    const row = after.prepare('SELECT record FROM runs WHERE id = ?').get(id);
    const record = JSON.parse(String(row!['record'])) as Json;
    return ['definition', 'project_code'].filter((f) => record[f] !== undefined);
  };
  const left = {
    held: has(held),
    noVersion: has(noVersion),
    follows: has(follows),
    ended: has(ended),
  };
  after.close();
  // (1) red when the step takes only runs with a `definition`, or leaves the code's name on the run
  //     that follows its workflow; (2) prints which of the two fields each run still has.
  expect(left).toEqual({
    held: [],
    noVersion: [],
    follows: ['definition'],
    ended: ['definition', 'project_code'],
  });
  // (1) red when the count's words or its statement change; (2) prints what the command said. The run
  //     that follows is counted too until this Realm knows such runs.
  expect(said).toContain(
    '2 run(s) that can still go on are no longer held to their workflow version',
  );
}, 60_000);
