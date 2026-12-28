// run-code.test.ts — which code a run's steps run. The case behind it: refunds wait for the manager while
// the shop saves new code; each is paid by the code it began with, wherever the manager says yes.
// Through the BUILT `realm`.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  beginShop,
  CLI,
  codeIn,
  endShop,
  envOf,
  hashOf,
  link,
  open,
  put,
  realm,
  runIn,
  shop,
  stored,
  T,
} from '../test-support/marias-shop.js';
import {
  everythingChanges,
  ledger,
  NEW,
  OLD,
  paidFor,
  saved,
  shopThatPays,
  until,
  waiting,
  yes,
} from '../test-support/shop-that-pays.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

/** A command left running, in a terminal of its own when it asks something there. */
function left(
  h: TempHome,
  args: string[],
  inTerminal = false,
): { said: () => string; type: (line: string) => void; ended: Promise<unknown> } {
  const command = [process.execPath, CLI, ...args];
  const [program, ...rest] = inTerminal
    ? ['python3', '-c', 'import pty, sys; sys.exit(pty.spawn(sys.argv[1:]) >> 8)', ...command]
    : command;
  const child = spawn(program!, rest, { cwd: shop, env: envOf(h) });
  let said = '';
  for (const s of [child.stdout, child.stderr])
    s.on('data', (d: Buffer) => void (said += String(d)));
  const ended = new Promise((done) => child.on('close', done));
  open.push(() => (child.kill(), ended));
  return { said: () => said, type: (line) => void child.stdin.write(line + '\n'), ended };
}
const AGENT = ['--model', 'm', '--provider', 'anthropic'];
const respond = (h: TempHome, id: string, gate: string): ReturnType<typeof realm> =>
  realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve');
const who = (order: string): unknown => paidFor(order).map((r) => [r.code, r.amount, r.password]);
/** Paid by the old code, with today's password. */
const byOldCode = [[...OLD, 'pay-pass-second-999']];

it('check 1 and 2: every place where the yes can come pays by the code the refund began with, a file that is loaded only then too; a refund started after the change is paid by the new code', async () => {
  const h = await shopThatPays();
  put(
    'shop/checked.yaml',
    `id: checked
name: checked refund
version: 1
steps:
  check:
    description: Check the order.
    execution: agent
    input_schema: { type: object }
  pay:
    description: Pay.
    execution: auto
    depends_on: [check]
    handler: pay
`,
  );
  for (const file of ['checked.yaml', 'quick.yaml']) await realm(h, 'workflow', 'register', file);
  let shown: () => void = () => undefined;
  const formIsShown = new Promise<void>((done) => (shown = done));
  let answer: (choice: string) => void = () => undefined;
  const byForm = await app(h, async () => {
    shown();
    return new Promise((done) => (answer = done));
  });
  const call = await app(h);
  const typed = await waiting(call, 'refund', 'in a terminal');
  const told = await waiting(call, 'refund', 'in the app');
  const checked = String(
    (await call('start_run', { workflow_id: 'checked', params: { order: 'after a check' } }))[
      'run_id'
    ],
  );
  const agent = left(h, [
    'agent',
    '--workflow',
    'refund.yaml',
    ...AGENT,
    '--params',
    '{"order":"by an agent"}',
  ]);
  const prompt = left(
    h,
    ['workflow', 'run', 'checked.yaml', '--params', '{"order":"at a prompt"}'],
    true,
  );
  const form = byForm('start_run', { workflow_id: 'refund', params: { order: 'in a form' } });
  await formIsShown;
  await until(() => agent.said().includes('Waiting for approval'));
  await until(() => prompt.said().includes('Agent output JSON'));
  everythingChanges();

  await respond(h, typed.id, typed.gate);
  await realm(h, 'run', 'advance', typed.id);
  await yes(call, told);
  await call('execute_step', { run_id: checked, command: 'check', params: {} });
  const id = runIn(agent.said());
  await respond(h, id, (await stored(h, id)).pending_gate!.gate_id);
  await until(() => paidFor('by an agent').length > 0);
  prompt.type('{}');
  await until(() => paidFor('at a prompt').length > 0);
  answer('approve');
  // The app that holds a copy says it is other code than the run's last, and leaves the payment owed.
  const paidFrom = await form;
  if (!JSON.stringify(paidFrom).includes('receipt'))
    await byForm('advance_run', { run_id: paidFrom['run_id'] });
  const orders = [
    'in a terminal',
    'in the app',
    'after a check',
    'by an agent',
    'at a prompt',
    'in a form',
  ];
  // (1) red when a place loads code without naming the run (it pays by the new code), or goes on with
  //     the code it had before the wait (the old code pays, but `desk/pay.ts` is today's: 50, or the
  //     password is the old one); (2) prints how each refund was paid.
  expect(orders.map((o) => [o, who(o)])).toEqual(orders.map((o) => [o, byOldCode]));

  await call('start_run', { workflow_id: 'quick', params: { order: 'after' } });
  // (1) red when the open app pays a new refund by the code it has in memory; (2) as above.
  expect(who('after')).toEqual([[...NEW, 'pay-pass-second-999']]);
}, 180_000);

it('check 3: while the code is unchanged the payment runs from the folder, in Realm’s own process, also when the copy is deleted', async () => {
  const h = await shopThatPays();
  const call = await app(h);
  const [one, two] = [await waiting(call, 'refund', 'one'), await waiting(call, 'refund', 'two')];
  await yes(call, one);
  const later = await app(h);
  fs.rmSync(join(codeIn(h), hashOf(await stored(h, two.id))), { recursive: true });
  await yes(later, two);
  // (1) red when an unchanged project is loaded from the copy; (2) prints who paid, and from where.
  expect(ledger().map((r) => [r.order, r.pid, r.file])).toEqual([
    ['one', call.pid, join(shop, 'pay.ts')],
    ['two', later.pid, join(shop, 'pay.ts')],
  ]);
}, 60_000);

it('check 4: a refund that follows its workflow, and one from before Realm kept code, are paid by today’s code', async () => {
  const h = await shopThatPays();
  const text = fs.readFileSync(join(shop, 'refund.yaml'), 'utf8');
  put('shop/gift.yaml', text.replace('id: refund\n', 'id: gift\nopen_runs: follow\n'));
  await realm(h, 'workflow', 'register', 'gift.yaml');
  const call = await app(h);
  const [follows, early] = [
    await waiting(call, 'gift', 'follows'),
    await waiting(call, 'refund', 'early'),
  ];
  const { project_code: _none, ...asBefore } = await stored(h, early.id);
  await h.home.runStore.update(asBefore);
  everythingChanges();
  for (const { id, gate } of [follows, early]) {
    await respond(h, id, gate);
    await realm(h, 'run', 'advance', id);
  }
  // (1) red when a run that names no code, or follows, gets the copy; (2) prints how each was paid.
  expect([who('follows'), who('early')]).toEqual(Array(2).fill([[...NEW, 'pay-pass-second-999']]));
}, 60_000);

it('check 5: the copy is gone and the code has changed: the yes is refused, nothing is paid, the question stays open', async () => {
  const h = await shopThatPays();
  const refund = await waiting(await app(h), 'refund', 'lost');
  const name = hashOf(await stored(h, refund.id));
  saved('new', 'USD ');
  fs.rmSync(join(codeIn(h), name, shop, 'pay.ts'));
  const words = (list: string): string =>
    `The code this run began with is no longer in Realm's folder (${name.slice(0, 12)}), and the project's code has changed since${list}. ` +
    "Nothing was run and nothing was recorded. To go on, put the project's code back as it was, " +
    `or go on with today's: realm run move ${refund.id}.`;
  const later = await app(h);
  const args = { run_id: refund.id, gate_id: refund.gate, choice: 'approve' };
  const inApp = await later('submit_human_response', args);
  const typed = await respond(h, refund.id, refund.gate);
  fs.rmSync(join(codeIn(h), name, 'code.json'));
  const attached = await realm(h, 'agent', '--run-id', refund.id, ...AGENT);
  // (1) red when the missing copy is replaced quietly, or named by Node's own words; (2) prints what
  //     each place said.
  expect(inApp['errors']).toEqual([words(': `amount.ts`, `pay.ts`')]);
  expect([typed.code, typed.said.trim()]).toEqual([1, words(': `amount.ts`, `pay.ts`')]);
  expect(attached.said).toContain(words(''));
  const { pending_gate, terminal_state, drive_failures } = await stored(h, refund.id);
  // (1) red when a refusal closes the question, ends the run or is kept as a failed drive.
  expect([pending_gate?.gate_id, terminal_state, drive_failures, ledger()]).toEqual([
    refund.gate,
    false,
    undefined,
    [],
  ]);
}, 60_000);

it('check 9: Realm’s home is reached through a link: an old refund is paid by its old code', async () => {
  fs.mkdirSync(join(T, 'disk/home'), { recursive: true });
  link('home', 'disk/home');
  const h = await shopThatPays();
  const refund = await waiting(await app(h), 'refund', 'linked');
  everythingChanges();
  await respond(h, refund.id, refund.gate);
  await realm(h, 'run', 'advance', refund.id);
  // (1) red when the copy is looked for by the link while its files know their real place.
  expect(who('linked')).toEqual(byOldCode);
}, 60_000);
