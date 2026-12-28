// keep-project-code.test.ts — a run records which project code it was started with, and Realm keeps a
// copy of it. The case behind it: Maria's refund waits for her manager while the shop saves a new
// `pay.ts`; for the refund to go on with the code it began with, that code must be somewhere, whole,
// under a name the run knows, and nothing that is not code may be copied with it. On a real project
// folder, through the BUILT `realm`. Loading from a copy: old-code.test.ts.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join, relative } from 'node:path';
import type { WorkflowDefinition } from '@sensigo/realm';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCommand } from '../commands/run.js';
import {
  app,
  beginShop,
  codeIn,
  copies,
  endShop,
  hashOf,
  type Json,
  listen,
  machine,
  mariasShop,
  open,
  pay,
  pays,
  put,
  realm,
  realmYaml,
  REPO,
  runIn,
  SECRETS,
  shop,
  stored,
  T,
  under,
  workflow,
} from '../test-support/marias-shop.js';
import type { TempHome } from '../test-support/temp-home.js';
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

/** The major version of the Node that these tests run on, which each run names. */
const NODE = process.versions.node.split('.')[0];

beforeEach(beginShop);
afterEach(async () => {
  reading.file = undefined;
  vi.unstubAllEnvs();
  await endShop();
});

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
  const same = { hash, kept: true, node: NODE };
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
    { hash: copy, kept: true, node: NODE },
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
  put('shop/gift.yaml', workflow('gift', 'open_runs: follow\n', true));
  const h = await machine();
  for (const file of ['refund.yaml', 'gift.yaml']) await realm(h, 'workflow', 'register', file);
  const call = await app(h);
  const start = async (workflow_id: string): Promise<string> =>
    String((await call('start_run', { workflow_id, params: {} }))['run_id']);
  const [held, follows] = [await start('refund'), await start('gift')];
  const noVersion = runIn((await pays(h, 'five.yaml')).said);
  const ended = runIn((await pays(h)).said);
  const big = join(shop, 'node_modules/money-format/model.bin');
  fs.writeFileSync(big, '');
  fs.truncateSync(big, 500_000_001);
  const tooBig = await start('refund');
  expect((await stored(h, tooBig)).project_code).toEqual({ kept: false, why: 'too_big' }); // fixture
  // fixture: the run that follows has its code's name; so has the run without a version.
  expect(Object.keys(await stored(h, follows))).toContain('project_code');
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
  //     that follows its workflow was never held, so it is not counted.
  expect(said).toContain(
    '2 run(s) that can still go on are no longer held to their workflow version',
  );
  // (1) red when a run without a copy, one that follows or an ended one is counted; (2) as above.
  expect(said).toContain(
    "2 run(s) that can still go on had their own copy of the project's code: they go on with the code that is in the project's folder now.",
  );
}, 60_000);
