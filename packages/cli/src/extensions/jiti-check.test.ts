// jiti-check.test.ts — a project's own TypeScript loader is tried before old code runs. The case behind
// it: Maria's shop brings a jiti that looks for files its own way. A refund waits; the file that
// refuses too big refunds is deleted; the old code would pay without that limit, and nobody would know.
// Through the BUILT `realm`.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  beginShop,
  endShop,
  machine,
  put,
  realm,
  REPO,
  shop,
  stored,
  under,
  workflow,
} from '../test-support/marias-shop.js';
import { ledger, type Refund, waiting, yes } from '../test-support/shop-that-pays.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

/** The step loads what is in `rules` when it pays. */
const STEPS = `import { appendFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const here = import.meta.dirname, rules = join(here, 'rules');
export const pay = () => ({ id: 'pay', async execute(_, { run_params: { order } }) {
  const found = {};
  for (const file of readdirSync(rules)) Object.assign(found, await import(join(rules, file)));
  if (order.startsWith('big')) found.limit?.();
  appendFileSync(join(here, 'ledger.txt'), JSON.stringify({ order, code: found.amount }) + '\\n');
  return { data: { receipt: order } };
} });
`;
/** Maria's shop, its files ending in `ending`; `jiti`: what becomes of the text of its jiti. */
async function shopWith(ending: string, jiti = (text: string): string => text): Promise<TempHome> {
  put('shop/package.json', '{"type":"module"}');
  const own = join(shop, 'node_modules/jiti');
  fs.cpSync(join(REPO, 'node_modules/jiti'), own, { recursive: true });
  const main = join(own, 'dist/jiti.cjs');
  const text = fs.readFileSync(main, 'utf8');
  if (jiti(text) !== text) {
    fs.writeFileSync(main, jiti(text));
    const about = JSON.parse(fs.readFileSync(join(own, 'package.json'), 'utf8')) as object;
    put('shop/node_modules/jiti/package.json', JSON.stringify({ ...about, version: '9.9.9' }));
  }
  put(`shop/steps.${ending}`, STEPS);
  put(`shop/rules/amount.${ending}`, `export const amount = 'old';\n`);
  put(
    `shop/rules/limit.${ending}`,
    `export const limit = () => { throw new Error('over the limit'); };\n`,
  );
  put('shop/vitest.config.ts', 'export default {};\n'); // as many a JavaScript project has
  put('shop/realm.yaml', `version: 1\nhandlers:\n  pay:\n    use: ./steps.${ending}#pay\n`);
  put('shop/refund.yaml', workflow('refund', '', true));
  const h = await machine();
  const { code, said } = await realm(h, 'workflow', 'register', 'refund.yaml');
  if (code !== 0) throw new Error(said);
  return h;
}
/** It asks the disk itself where a file is, and not with the function that Realm replaces. */
const itsOwnWay = (text: string): string => text.replaceAll('.statSync)', '.lstatSync)');
/** The manager's yes in a terminal, and the payment it leads to. Answers with what was printed. */
async function typed(h: TempHome, { id, gate }: Refund): Promise<string> {
  const yes = await realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve');
  return yes.said + (await realm(h, 'run', 'advance', id)).said;
}
const paid = (): string[] => ledger().map((r) => `${r.order}: ${r.code}`);
const checkFiles = (h: TempHome): string[] =>
  fs.existsSync(join(h.path, 'code-cache'))
    ? under(join(h.path, 'code-cache')).filter((f) => f.includes('jiti-check'))
    : [];

it('checks 1 and 2: with a jiti that breaks the method an old refund is refused before anything runs, and its question stays open; a new one in the app that was open is told to open it again, and is paid then', async () => {
  const h = await shopWith('ts', itsOwnWay);
  const call = await app(h);
  const old = [
    await waiting(call, 'refund', 'big, terminal'),
    await waiting(call, 'refund', 'big, app'),
  ];
  fs.rmSync(join(shop, 'rules/limit.ts'));
  put('shop/rules/amount.ts', "export const amount = 'new';\n");
  const said = [await typed(h, old[0]!), await yes(call, old[1]!)];
  // (1) red when the check is taken out: both are paid, without their limit; (2) prints who was paid.
  expect(paid()).toEqual([]);
  // (1) red when the refusal has other words, or doesn't name the run; (2) prints what each was told.
  for (const [i, { id, gate }] of old.entries()) {
    expect(said[i]).toContain(
      "This run keeps the code it began with, and Realm can't do that with jiti 9.9.9, which this project " +
        `uses to load TypeScript. Ways out: realm run move ${id} (today's code), or 'open_runs: follow' in the workflow file.`,
    );
    const run = await stored(h, id);
    // (1) red when the refusal is recorded, or the yes is taken.
    expect([run.pending_gate?.gate_id, run.run_phase]).toEqual([gate, 'gate_waiting']);
  }
  const fresh = await call('start_run', { workflow_id: 'refund', params: { order: 'big, new' } });
  // (1) red when a refund that has not begun is told that it keeps its code; (2) prints what it was told.
  expect(JSON.stringify(fresh)).toContain(
    "The project's code has changed since this program was started, and Realm can't run the changed code here " +
      'with jiti 9.9.9, which this project uses to load TypeScript. Start the program again.',
  );
  // (1) red when a run was begun all the same; (2) prints the runs.
  expect((await realm(h, 'run', 'list')).said.trim().split('\n')).toHaveLength(2);
  const again = await app(h);
  await yes(again, await waiting(again, 'refund', 'big, new'));
  // (1) red when a program opened since runs the changed code from a copy as well; (2) who was paid.
  expect(paid()).toEqual(['big, new: new']);
}, 120_000);

it("check 3: one of the check's own files is gone: it is made again, and the next old refund is paid", async () => {
  const h = await shopWith('ts');
  const call = await app(h);
  const [first, next] = [
    await waiting(call, 'refund', 'first'),
    await waiting(call, 'refund', 'next'),
  ];
  put('shop/rules/amount.ts', "export const amount = 'new';\n");
  await typed(h, first);
  const file = checkFiles(h).find(
    (f) => f.endsWith('project/changed/0.ts') && f.includes('/copy/'),
  );
  fs.rmSync(file!);
  const said = await typed(h, next);
  // (1) red when it is not made again: the refund is refused and jiti blamed; (2) prints what was said.
  expect([paid(), said]).toEqual([
    ['first: old', 'next: old'],
    expect.not.stringContaining('jiti'),
  ]);
}, 120_000);

it('check 4: a project whose steps are plain JavaScript doesn’t run the check', async () => {
  const h = await shopWith('js');
  const call = await app(h);
  const old = await waiting(call, 'refund', 'old');
  put('shop/rules/amount.js', "export const amount = 'new';\n");
  await yes(call, old);
  // (1) red when the check runs for every project; (2) prints who was paid, and the check's files.
  expect([paid(), checkFiles(h)]).toEqual([['old: old'], []]);
}, 120_000);
