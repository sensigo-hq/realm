// kept-code-words.test.ts — what Realm says of the code a run keeps, at the moment it matters. The case
// behind it: Maria corrects a bug in `pay.ts`, types what Realm prints, and the refund fails again on the
// same bug, because it goes by the code it began with. Through the BUILT `realm`, in a terminal and in
// an app.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  beginShop,
  copies,
  endShop,
  type Json,
  machine,
  mariasShop,
  pay,
  put,
  realm,
  realmYaml,
  shop,
} from '../test-support/marias-shop.js';
import {
  paidFor,
  type Refund,
  saved,
  shopThatPays,
  waiting,
} from '../test-support/shop-that-pays.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

const read = (file: string): string => fs.readFileSync(join(shop, file), 'utf8');
const approve = (h: TempHome, { id, gate }: Refund): ReturnType<typeof realm> =>
  realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve');
const who = (order: string): unknown[] => paidFor(order).map((r) => r.code);
/** Each command that Realm printed, in its order, as a person types it. */
const commands = (said: string): string[] =>
  [...said.matchAll(/realm (run (?:move \S+ --force|resume \S+ --from \w+|advance [0-9a-f-]+))/g)]
    .map(([, command]) => command!)
    .filter((command, i, all) => all.indexOf(command) === i);
/** What Realm said, without the run's id and the time its code was kept. */
const words = (said: string, { id }: Refund): string =>
  said.replaceAll(id, '<run>').replace(/\d{1,2} [A-Z][a-z]+, \d\d:\d\d/g, '<then>');
const hint = async (reply: Promise<Json>, run: Refund): Promise<string> =>
  words(String((await reply)['context_hint']), run);

const SINCE =
  "This run uses the code kept on <then>. The project's code has changed since: `pay.ts`.";
const MOVE = "To use today's: realm run move <run> --force";
/** A bug in the code that pays; correcting it leaves the code as it is saved. */
const BUG = "  if (Date.now() > 0) throw new Error('no field');\n";
const withABug = (): string => {
  const line = '  const linked =';
  const good = read('pay.ts');
  put('shop/pay.ts', good.replace(line, BUG + line));
  return good.replaceAll("code: 'old'", "code: 'corrected'");
};

it('check 1: a payment fails on a bug that is corrected already: the terminal, realm agent and the app say that the refund keeps the older code, before the way back; typed in that order, each is paid once by the corrected code; nothing is said while the code is the same', async () => {
  const h = await shopThatPays();
  const corrected = withABug();
  const call = await app(h);
  const [early, typed, agent, inApp] = [
    await waiting(call, 'refund', 'early'),
    await waiting(call, 'refund', 'typed'),
    await waiting(call, 'refund', 'agent'),
    await waiting(call, 'refund', 'in-app'),
  ];
  for (const refund of [early, typed, agent, inApp]) await approve(h, refund);
  const same = await realm(h, 'run', 'advance', early.id);
  expect(same.said).toContain("'pay' failed: Handler 'pay' threw: no field");
  // (1) red when it is said of every failure; (2) prints what was said.
  expect(same.said).not.toMatch(/code kept|run move/);
  put('shop/pay.ts', corrected);

  const failed = await realm(h, 'run', 'advance', typed.id);
  // (1) red when the sentence is taken out, or stands after `resume`; (2) prints what was said.
  const [before, after] = words(failed.said, typed).split(`no field\n${SINCE} ${MOVE}\nStopped: `);
  expect({ before, after }).toEqual({
    before: expect.not.stringContaining('realm run resume'),
    after: expect.stringContaining('realm run resume <run>'),
  });
  const byAgent = await realm(
    h,
    ...['agent', '--run-id', agent.id, '--model', 'm', '--provider', 'anthropic'],
  );
  for (const [refund, { said }] of [
    [typed, failed],
    [agent, byAgent],
  ] as const) {
    expect(words(said, refund)).toContain(`${SINCE} ${MOVE}\n`);
    const [move, resume] = commands(said);
    expect([move, resume]).toEqual([
      `run move ${refund.id} --force`,
      `run resume ${refund.id} --from pay`,
    ]);
    await realm(h, ...move!.split(' '));
    const resumed = await realm(h, ...resume!.split(' '));
    // (1) red when `resume` says it of a run that has today's code; (2) prints what it said.
    expect(resumed.said).not.toContain('code kept');
    await realm(h, ...commands(resumed.said)[0]!.split(' '));
  }

  const told = await hint(call('advance_run', { run_id: inApp.id }), inApp);
  // (1) red when the sentence is taken out, or stands after `resume`; (2) prints the hint.
  expect(told).toMatch(
    /The project's code has changed since: `pay\.ts`\. To use today's, have someone run `realm run move <run> --force`\. .*realm run resume <run> --from pay/,
  );
  const [move, resume] = commands(told.replaceAll('<run>', inApp.id));
  await realm(h, ...move!.split(' '));
  await realm(h, ...resume!.split(' '));
  await call('advance_run', { run_id: inApp.id });
  expect(['typed', 'agent', 'in-app'].map(who)).toEqual([
    ['corrected'],
    ['corrected'],
    ['corrected'],
  ]);
}, 180_000);

it('check 2: `realm run resume` alone says that the run goes on with older code; when the workflow has a newer version, it says that and nothing more', async () => {
  const h = await shopThatPays();
  const corrected = withABug();
  const call = await app(h);
  const refund = await waiting(call, 'refund', 'a');
  await approve(h, refund);
  await realm(h, 'run', 'advance', refund.id);
  put('shop/pay.ts', corrected);
  const resume = async (): Promise<string> =>
    words((await realm(h, 'run', 'resume', refund.id, '--from', 'pay')).said, refund);
  // (1) red when `resume` leaves it to the next failure; (2) prints what it said.
  expect(await resume()).toContain(`\n${SINCE} ${MOVE}\n`);
  await realm(h, 'run', 'advance', refund.id);
  put('shop/refund.yaml', read('refund.yaml').replace('Pay.', 'Pay the customer.'));
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const said = await resume();
  expect(said).toContain('It goes on with an earlier version of refund');
  // (1) red when both lines are printed: the move brings both; (2) prints what it said.
  expect(said).not.toContain('code kept');
}, 120_000);

it('check 3: the code that a step needs is missing: the terminal and the app say to add it and to move the run; done as printed, it is paid', async () => {
  const h = await shopThatPays();
  put(
    'shop/bank.yaml',
    read('refund.yaml')
      .replace('id: refund\n', 'id: bank\n')
      .replace('handler: pay\n', 'handler: bank\n'),
  );
  await realm(h, 'workflow', 'register', 'bank.yaml');
  const call = await app(h);
  const typed = await waiting(call, 'bank', 'typed');
  const inApp = await waiting(call, 'bank', 'in-app');
  await approve(h, typed);
  await approve(h, inApp);
  const blocked = await realm(h, 'run', 'advance', typed.id);
  // (1) red when the line goes by today's words, "load the missing extension"; (2) prints them.
  expect(words(blocked.said, typed)).toContain(
    `handler 'bank' is not registered here.\n` +
      `If realm.yaml doesn't have 'bank' yet: add it, then realm run move <run> --force and realm run advance <run>\n` +
      'If the workflow names the wrong handler: ',
  );
  const told = await hint(call('advance_run', { run_id: inApp.id }), inApp);
  expect(told).toContain(
    "handler 'bank' is not registered here. If realm.yaml doesn't have 'bank' yet: add it, have someone run `realm run move <run> --force`, then call advance_run. If the workflow names the wrong handler: ",
  );
  expect(blocked.said + told).not.toMatch(/load the missing|runner that has/);

  realmYaml(
    './pay.ts#pay',
    '  bank:\n    use: ./pay.ts#pay\n    config:\n      password: ${secret:PAY_PASSWORD}\n',
  );
  const [move, advance] = commands(blocked.said.slice(blocked.said.indexOf('If realm.yaml')));
  await realm(h, ...move!.split(' '));
  await realm(h, ...advance!.split(' '));
  await realm(h, 'run', 'move', inApp.id, '--force');
  await call('advance_run', { run_id: inApp.id });
  // (1) red when the move that is named doesn't bring the handler; (2) prints who paid.
  expect([who('typed'), who('in-app')]).toEqual([['old'], ['old']]);
}, 120_000);

it('check 4: registering says when no copy of the code can be kept and which folder is to blame, where a file is loaded by a name nobody knows yet, and which open runs keep earlier code; else it says what it said', async () => {
  mariasShop();
  fs.rmSync(join(shop, 'steps.ts'));
  put('shop/pay.ts', pay('50').replace('../amount.ts', './amount.ts'));
  realmYaml('./pay.ts#pay');
  const h = await machine();
  const register = async (): Promise<string> =>
    (await realm(h, 'workflow', 'register', 'refund.yaml')).said;
  const REGISTERED = 'Registered: refund v1 (2 steps)\n';
  const call = await app(h);
  expect(await register()).toBe(REGISTERED);
  const { id } = await waiting(call, 'refund', 'open');
  // (1) red when a run on today's code is counted; (2) prints what registering said.
  expect(await register()).toBe(REGISTERED);

  put('shop/pay.ts', pay('5').replace('../amount.ts', './amount.ts'));
  // (1) red when only the version is looked at: the text is the same; (2) prints what it said.
  expect(await register()).toBe(
    REGISTERED +
      '1 open run stays on earlier code, changed today. See what moving it would change: realm run move --workflow refund\n',
  );
  const { said } = await realm(h, 'run', 'move', '--workflow', 'refund');
  expect(said).toContain('    changed: pay.ts\n');
  await realm(h, 'run', 'move', id, '--force');

  put('shop/steps.ts', 'export const later = (name: string) =>\n  import(name);\n');
  put('shop/pay.ts', read('pay.ts') + "import { x } from 'not-installed';\n");
  // (1) red when a package that is not found is named too; (2) prints what registering said.
  expect(await register()).toContain(
    "\nLoads files whose names are only known while it runs: steps.ts:2. Files in the project's folder are kept with a run; one outside it is used as it is on that day.\n",
  );
  put('shop/data/models/weights.js', '');
  fs.truncateSync(join(shop, 'data/models/weights.js'), 600_000_000);
  // (1) red when the folder that is named is the one above; (2) prints what registering said.
  expect(await register()).toContain(
    REGISTERED +
      'The code of refund is not kept: it is over the limit of 500 MB (the biggest folder: data/models). Its open runs will use the code in the folder on that day.\n',
  );
  expect(copies(h)).toHaveLength(2);
}, 120_000);

it('check 5: `realm run inspect` says which code a refund goes by: kept and changed since, moved to today’s, over; --check-drift compares the files, and not the folder of a copy', async () => {
  const h = await shopThatPays();
  const call = await app(h);
  const [paid, moved, waits] = [
    await waiting(call, 'refund', 'paid'),
    await waiting(call, 'refund', 'broken-moved'),
    await waiting(call, 'refund', 'waits'),
  ];
  const inspect = async (refund: Refund, ...more: string[]): Promise<string> =>
    words((await realm(h, 'run', 'inspect', refund.id, ...more)).said, refund);
  // (1) red when it looks at nothing but the copy's name; (2) prints the lines.
  expect(await inspect(waits)).toContain(
    "\nCode: kept on <then>. The project's code is still the same.\nPhase: ",
  );
  await approve(h, paid);
  await realm(h, 'run', 'advance', paid.id);
  saved('new', 'EUR ');
  await realm(h, 'run', 'move', moved.id, '--force');
  // (1) red when a run that is over gets a way to move; (2) prints the lines.
  expect(await inspect(paid)).toContain("\nCode: the project's code of <then>.\nPhase: ");
  expect(await inspect(waits)).toContain(
    "\nCode: kept on <then>. The project's code has changed since: pay.ts. realm run move <run> shows what it would change.\nPhase: ",
  );
  expect(await inspect(moved)).toMatch(
    /\nCode: kept on <then>\. The project's code is still the same\.\nMoved to the project's code of that day, .*, by .*\.\nPhase: /,
  );
  // Its payment fails in the code it was moved to, which its project has changed again.
  saved('newer', 'EUR ');
  await approve(h, moved);
  await realm(h, 'run', 'advance', moved.id);
  const drift = await inspect(moved, '--check-drift');
  // (1) red when the entry of a copy is refused as "unknown rules"; (2) prints the drift check.
  expect(drift.slice(drift.indexOf('Drift check'))).toMatch(
    /pay\.ts: DIFFERS .*\n.*realm\.yaml: same\n {2}tree: not compared \(this run goes by its own copy of the code\)\n {2}lockfile: not compared \(this run goes by its own copy of the code\)\n/,
  );
  expect(drift).not.toMatch(/unknown rules|0\.50\.0/);
}, 120_000);
