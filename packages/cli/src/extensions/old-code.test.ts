// old-code.test.ts — a kept copy of a project's code runs in a process of its own. The case behind it:
// Maria's refund waits for her manager while the shop saves a new `pay.ts`; the refund is then paid by
// the code it began with. Through the BUILT `realm`, its app and its commands.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  type App,
  beginShop,
  CLI,
  codeIn,
  endShop,
  envOf,
  hashOf,
  open,
  put,
  realm,
  realmYaml,
  shop,
  stored,
  under,
  workflow,
} from '../test-support/marias-shop.js';
import {
  BANK,
  ledger,
  paidFor,
  PAY,
  type Refund,
  runs,
  saved,
  shopThatPays,
  until,
  waiting,
  yes,
} from '../test-support/shop-that-pays.js';

beforeEach(beginShop);
afterEach(endShop);

it('an old refund is paid by its old code, in the shop’s one ledger, and what it gives back or throws arrives as today', async () => {
  const h = await shopThatPays();
  const today = await app(h);
  const orders = ['plain', 'refused', 'broken'];
  const parts = async (call: App, refund: Refund): Promise<unknown> => {
    await yes(call, refund);
    const run = await stored(h, refund.id);
    const last = run.evidence.at(-1)!;
    return [
      run.run_phase,
      last.output_summary,
      last.error,
      last['error_code' as keyof typeof last],
    ];
  };
  const folder: unknown[] = [];
  for (const o of orders) folder.push(await parts(today, await waiting(today, 'refund', o)));
  for (const o of orders) folder.push(await parts(today, await waiting(today, 'transfer', o)));
  const old: Refund[] = [];
  for (const o of orders) old.push(await waiting(today, 'refund', o));
  for (const o of orders) old.push(await waiting(today, 'transfer', o));
  saved('new', 'USD ');
  const later = await app(h);
  const copy: unknown[] = [];
  for (const refund of old) copy.push(await parts(later, refund));
  // (1) red when an error loses its class or its fields, or a Date or a Buffer arrives as something
  //     else; (2) prints how each run ended, what was recorded of it, from the folder and from the copy.
  expect(copy).toEqual(folder);
  const rows = ledger();
  // (1) red when the copy's code writes beside the copy, or today's code pays; (2) prints who paid.
  expect(rows.map((r) => [r.code, r.amount])).toEqual(
    Array(12).fill(['old', 'EUR 5000 package linked']),
  );
  // (1) red when each step gets a process of its own, or the old code runs inside Realm.
  expect(new Set(rows.map((r) => r.pid)).size).toEqual(2);
  // (1) red when jiti keeps its compiled files in the copy; (2) prints them.
  expect(
    under(join(codeIn(h), hashOf(await stored(h, old[0]!.id)))).filter((f) => f.includes('.cache')),
  ).toEqual([]);
}, 120_000);

it('check 6: the old code dies right after paying, in a handler and in an adapter, while another old refund is paid: one payment each, none recorded as failed, and none runs again by itself', async () => {
  const h = await shopThatPays();
  const before = await app(h);
  const all: Refund[] = [];
  for (const [w, order] of [
    ['refund', 'dies-1'],
    ['refund', 'slow-1'],
    ['transfer', 'dies-2'],
    ['transfer', 'slow-2'],
    ['refund', 'dies-3'],
    ['refund', 'dies-4'],
    ['refund', 'next'],
  ] as const)
    all.push(await waiting(before, w, order));
  saved('new', 'USD ');
  const call = await app(h);
  const told: string[] = [];
  for (const [dies, slow] of [all.slice(0, 2), all.slice(2, 4)] as Refund[][]) {
    const other = yes(call, slow!);
    await until(() => paidFor(slow!.order).length > 0);
    told.push(await yes(call, dies!));
    await other;
  }
  // The same in a terminal: by the command, and by an agent.
  const typed: string[] = [];
  for (const [refund, ...go] of [
    [all[4]!, 'run', 'advance', all[4]!.id],
    [all[5]!, 'agent', '--model', 'm', '--provider', 'anthropic', '--run-id', all[5]!.id],
  ] as Array<[Refund, ...string[]]>) {
    await realm(h, 'run', 'respond', refund.id, '--gate', refund.gate, '--choice', 'approve');
    typed.push((await realm(h, ...go)).said);
  }
  const cut = all.slice(0, 6);
  const how: unknown[] = [];
  for (const { id, order } of cut) {
    const resume = await realm(h, 'run', 'resume', id, '--from', 'pay');
    await realm(h, 'run', 'advance', id);
    await call('advance_run', { run_id: id }).catch(() => undefined);
    const run = await stored(h, id);
    const { run_phase, failed_steps, in_progress_steps, drive_failures } = run;
    how.push([paidFor(order).length, run_phase, failed_steps, in_progress_steps, resume.code]);
    // (1) red when `realm agent` keeps it as a failed drive; (2) prints what it kept.
    expect(drive_failures).toBeUndefined();
  }
  // (1) red when a catch in the engine takes the process's end for a failed step: `resume` is then
  //     accepted, and pays again; (2) prints each run's payments, how it stands, and resume's exit code.
  expect(how).toEqual(cut.map(() => [1, 'running', [], ['pay'], 1]));
  const words = ({ id }: Refund, then: string): string =>
    "The code of step 'pay' stopped (exit 3) before it answered. Realm can't tell whether the step did its work, " +
    `so it recorded nothing and won't run it again by itself. ${then}: realm run reclaim ${id}`;
  const inApp = 'Ask the person to check that first. What they can do then';
  const here = 'Check that first. What you can do then';
  // (1) red when the caller is not told which step it was, how its process ended and what to do;
  // (2) prints what the app was told, and what the terminal said.
  expect(told[0]).toContain(`"errors":["${words(all[0]!, inApp)}"]`);
  expect(told[1]).toContain(`"errors":["${words(all[2]!, inApp)}"]`);
  expect(typed[0]).toContain(words(all[4]!, here));
  expect(typed[1]).toContain(words(all[5]!, here));
  expect((await realm(h, 'run', 'reclaim', all[4]!.id)).said).toContain('pay');
  await yes(call, all[6]!);
  const [dead, next] = [paidFor('dies-2')[0]!, paidFor('next')];
  // (1) red when the next step is sent to the process that is gone; (2) prints who paid.
  expect(next.map((r) => [r.code, r.pid === dead.pid])).toEqual([['old', false]]);
}, 120_000);

it('check 7: the passwords old code uses, one that Realm gives it and one it loads itself, are in no log, no terminal and no reply; a new password is used for the next old refund', async () => {
  const h = await shopThatPays();
  const before = await app(h);
  const refunds: Refund[] = [];
  for (const order of ['refused in the app', 'in a terminal', 'after a change'])
    refunds.push(await waiting(before, 'refund', order));
  saved('new', 'USD ');
  const call = await app(h);
  const reply = await yes(call, refunds[0]!); // the bank refuses, in words that hold both passwords
  const { id, gate } = refunds[1]!;
  const typed = [
    await realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve'),
    await realm(h, 'run', 'advance', id),
  ].map(({ said }) => said);
  const seen = { log: call.log(), reply, terminal: typed.join('\n') };
  expect(seen.log).toContain('loaded with bank'); // fixture: old code prints one as it loads, too
  // fixture: each of the three has the place where a password was.
  expect(Object.values(seen).map((text) => text.includes('[REDACTED'))).toEqual([true, true, true]);
  // (1) red when a variable the old code sets is not told to Realm, or comes after the text that holds
  //     it; (2) prints which of the two passwords is where.
  expect(
    Object.entries(seen).flatMap(([where, text]) =>
      [PAY, BANK].filter((p) => text.includes(p)).map((p) => [where, p]),
    ),
  ).toEqual([]);
  put('shop/.env', 'PAY_PASSWORD=pay-pass-second-999\n');
  await yes(call, refunds[2]!);
  // (1) red when old code keeps the password it was first given; (2) prints what each refund used.
  expect(ledger().map((r) => [r.order, r.code, r.password, r.bank])).toEqual([
    ['refused in the app', 'old', PAY, BANK],
    ['in a terminal', 'old', PAY, BANK],
    ['after a change', 'old', 'pay-pass-second-999', BANK],
  ]);
}, 120_000);

it('check 8: a step past its limit that hears nothing, Ctrl+C, and the app killed: the process of the old code is gone each time', async () => {
  const h = await shopThatPays();
  const before = await app(h);
  const late = await waiting(before, 'short', 'stuck-1');
  const typed = await waiting(before, 'refund', 'stuck-2');
  const lost = await waiting(before, 'refund', 'stuck-3');
  saved('new', 'USD ');
  const gone = async (order: string, stop: () => unknown, ms: number): Promise<number> => {
    const { pid } = await until(() => paidFor(order)[0]);
    open.push(() => runs(pid) && process.kill(pid, 'SIGKILL'));
    stop();
    const from = Date.now();
    await until(() => !runs(pid), ms);
    return Date.now() - from;
  };
  const call = await app(h);
  const answered = yes(call, late);
  // (1) red when a step that hears nothing is not ended five seconds after its limit; (2) says so.
  await gone('stuck-1', () => undefined, 1000 + 5000 + 3000);
  await answered;
  expect((await stored(h, late.id)).failed_steps).toEqual(['pay']);

  await realm(h, 'run', 'respond', typed.id, '--gate', typed.gate, '--choice', 'approve');
  const terminal = spawn(process.execPath, [CLI, 'run', 'advance', typed.id], {
    cwd: shop,
    env: envOf(h),
    stdio: 'ignore',
    detached: true, // a group of its own, as a terminal gives it: Ctrl+C reaches both processes
  });
  // (1) red when the old code outlives the command; (2) says so.
  await gone('stuck-2', () => process.kill(-terminal.pid!, 'SIGINT'), 3000);

  void yes(call, lost);
  // (1) red when a process that hears nothing does not look for Realm itself; (2) says so.
  await gone('stuck-3', () => process.kill(call.pid, 'SIGKILL'), 3000);
}, 120_000);

it('a refund has ended, and the old code dies while its cleanup step releases the hold on the card: the step is left pending and not recorded as failed, the app goes on, and `realm run drain` runs it once its lease has passed', async () => {
  const h = await shopThatPays();
  put(
    'shop/release.ts',
    `import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
export const release = () => ({ id: 'release', async execute() {
  appendFileSync(join(import.meta.dirname, 'released.txt'), 'old\\n');
  if (existsSync(join(import.meta.dirname, 'down'))) process.exit(1);
  return { data: { released: true } };
} });
`,
  );
  realmYaml('./pay.ts#pay', "  release:\n    use: './release.ts#release'\n");
  const cleanup = `  release:
    description: Release the hold on the card.
    execution: finalizer
    on_outcome: always
    handler: release
    timeout_seconds: 5
`;
  put('shop/held.yaml', workflow('held', '', true) + cleanup);
  await realm(h, 'workflow', 'register', 'held.yaml');
  put('shop/down', '');
  const call = await app(h);
  const [refund, next] = [
    await waiting(call, 'held', 'held'),
    await waiting(call, 'refund', 'next'),
  ];
  saved('new', 'USD ');
  put('shop/release.ts', 'export const release = undefined;\n');
  const told = await yes(call, refund);
  const left = await stored(h, refund.id);
  const { status, lease_deadline } = left.finalizer_ledger!['release']!;
  // (1) red when the catch around the cleanup step records it; (2) prints the run and the step.
  expect([left.run_phase, status, left.evidence.filter((e) => e.step_id === 'release')]).toEqual([
    'completed',
    'pending',
    [],
  ]);
  // (1) red when nobody is told, or in other words; (2) prints what the app was told.
  expect(told).toContain(
    "finalizer 'release' left pending — its code stopped (exit 1) before it answered, so realm cannot tell " +
      `whether it did its work. Check that first. After ${lease_deadline}, to run it again: realm run drain ` +
      `${refund.id} --force; if it did its work: realm run drain ${refund.id} --void release`,
  );
  await yes(call, next);
  fs.rmSync(join(shop, 'down'));
  await until(() => Date.now() > Date.parse(lease_deadline!));
  const drained = await realm(h, 'run', 'drain', refund.id, '--force');
  const after = await stored(h, refund.id);
  // (1) red when it can't be run again, or more than once; (2) prints the drain, the step, the releases.
  expect([
    drained.code,
    after.finalizer_ledger!['release']!.status,
    after.evidence.filter((e) => e.step_id === 'release').map((e) => e.status),
    fs.readFileSync(join(shop, 'released.txt'), 'utf8'),
    paidFor('next').length,
  ]).toEqual([0, 'completed', ['success'], 'old\nold\n', 1]);
}, 120_000);
