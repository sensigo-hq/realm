// old-code.test.ts — a kept copy of a project's code runs in a process of its own. The case behind it:
// Maria's refund waits for her manager while the shop saves a new `pay.ts`; the refund is then paid by
// the code it began with. Through the BUILT `realm`, its app and its commands.
//
// Nothing in Realm chooses a copy yet: the test tells its loader which one ({@link payFromCopy}).
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RunRecord } from '@sensigo/realm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  alsoSet,
  app,
  type App,
  beginShop,
  CLI,
  codeIn,
  endShop,
  envOf,
  hashOf,
  type Json,
  machine,
  mariasShop,
  open,
  put,
  realm,
  realmYaml,
  shop,
  stored,
  T,
  under,
  workflow,
} from '../test-support/marias-shop.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

const BANK = 'bank-pass-first-777888';
const PAY = 'pay-pass-111';

/**
 * What pays, of version `v`: it writes in the ledger beside itself, prints both passwords, and then does
 * what the refund's id says. `bank.env` is read by the code itself; Realm never hears of it. The amount
 * comes from Maria's linked `handlers/pay.ts`, loaded only when it pays; what that file imports is
 * found from the link's place, not from its own.
 */
const paying = (v: string): string => `import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkflowError } from '@sensigo/realm';
process.loadEnvFile(join(import.meta.dirname, 'bank.env'));
console.error('loaded with bank ' + process.env['BANK_PASSWORD']);
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
export async function paid(by: string, order: string, password: string): Promise<object> {
  const linked = await import(join(import.meta.dirname, 'handlers/pay.ts'));
  const amount = (await linked.pay().execute()).data.paid;
  const row = { order, by, code: '${v}', amount, password, bank: process.env['BANK_PASSWORD'], pid: process.pid };
  appendFileSync(join(import.meta.dirname, 'ledger.txt'), JSON.stringify(row) + '\\n');
  console.log('paying ' + order + ' with ' + password);
  console.error('and bank ' + process.env['BANK_PASSWORD']);
  if (order.startsWith('slow')) await wait(3000);
  if (order.startsWith('stuck')) for (;;);
  if (order.startsWith('dies')) { await wait(100); process.exit(3); }
  if (order.startsWith('refused'))
    throw new WorkflowError('refused: ' + password + ', ' + process.env['BANK_PASSWORD'], { code: 'SERVICE_HTTP_4XX', category: 'SERVICE', agentAction: 'report_to_user', retryable: false, details: { status: 402 } });
  if (order.startsWith('broken')) throw Object.assign(new TypeError('no such account'), { code: 'E_ACCOUNT' });
  return { receipt: order + ' with ' + password + ' and ' + process.env['BANK_PASSWORD'], at: new Date(0), scan: Buffer.from('slip') };
}
type Given = { config: { password: string } };
export const pay = ({ config }: Given): object => ({
  id: 'pay',
  async execute(_: unknown, context: { run_params: { order: string } }) {
    return { data: await paid('handler', context.run_params.order, config.password) };
  },
});
`;
/** The payment by an adapter, which its workflow names in `extensions:`. */
const BANK_TS = `import { paid } from './pay.ts';
const no = async (): Promise<never> => { throw new Error('not here'); };
export default { adapters: { bank: {
  id: 'bank',
  fetch: no,
  update: no,
  async create(_: string, { order }: { order: string }) {
    return { status: 200, data: await paid('adapter', order, 'no password') };
  },
} } };
`;
const saved = (v: string, currency: string): void => {
  put('shop/amount.ts', `export const amount: string = '${currency}';\n`);
  put('shop/pay.ts', paying(v));
};

/** Maria's shop with a payment by a handler (`refund`) and by an adapter (`transfer`). */
async function shopThatPays(): Promise<TempHome> {
  mariasShop();
  saved('old', 'EUR ');
  put('shop/bank.ts', BANK_TS);
  put('shop/bank.env', `BANK_PASSWORD=${BANK}\n`);
  realmYaml('./pay.ts#pay');
  const refund = workflow('refund', '', true) + '    timeout_seconds: 20\n';
  put('shop/refund.yaml', refund);
  put('shop/short.yaml', refund.replace('id: refund', 'id: short').replace('20', '1'));
  put(
    'shop/transfer.yaml',
    workflow(
      'transfer',
      'extensions: ./bank.ts\nservices:\n  bank: { adapter: bank, trust: engine_delivered }\n',
      true,
    )
      .replace('    handler: pay\n', '    uses_service: bank\n    service_method: create\n')
      .concat('    input_map:\n      order: run.params.order\n'),
  );
  const h = await machine();
  for (const w of ['refund', 'short', 'transfer']) {
    const { code, said } = await realm(h, 'workflow', 'register', `${w}.yaml`);
    if (code !== 0) throw new Error(said);
  }
  return h;
}

/** From here on the shop's programs load the copy that `run` was started with, in place of the folder. */
function payFromCopy(run: RunRecord): void {
  const loader = 'packages/cli/dist/extensions/load-project-extensions.js';
  put(
    'tell.mjs',
    `import { registerHooks } from 'node:module';
const told = 'opts?.keptCode !== undefined ? keptCodeNamed(opts.keptCode)';
registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith('${loader}')) return loaded;
  const source = String(loaded.source);
  if (!source.includes(told)) throw new Error('the loader no longer reads: ' + told);
  return { ...loaded, source: source.replace(told, 'true ? keptCodeNamed(${JSON.stringify(hashOf(run))})') };
} });
`,
  );
  alsoSet['NODE_OPTIONS'] = `--import=${pathToFileURL(join(T, 'tell.mjs')).href}`;
}

interface Refund {
  id: string;
  gate: string;
  order: string;
}
async function waiting(call: App, workflow_id: string, order: string): Promise<Refund> {
  const reply = await call('start_run', { workflow_id, params: { order } });
  const gate = /"gate_id":"([^"]+)"/.exec(JSON.stringify(reply))![1]!;
  return { id: String(reply['run_id']), gate, order };
}
/** The manager's yes in the app, and the payment it leads to. Answers with what the app was told. */
async function yes(call: App, { id, gate }: Refund): Promise<string> {
  const said: string[] = [];
  const tell = async (name: string, args: Json): Promise<void> =>
    void said.push(await call(name, args).then(JSON.stringify, String));
  await tell('submit_human_response', { run_id: id, gate_id: gate, choice: 'approve' });
  if (!said[0]!.includes('receipt')) await tell('advance_run', { run_id: id });
  return said.join('\n');
}
interface Row {
  order: string;
  by: string;
  code: string;
  amount: string;
  password: string;
  bank: string;
  pid: number;
}
const ledger = (): Row[] =>
  fs.existsSync(join(shop, 'ledger.txt'))
    ? fs
        .readFileSync(join(shop, 'ledger.txt'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Row)
    : [];
const paidFor = (order: string): Row[] => ledger().filter((r) => r.order === order);
async function until<T>(what: () => T | undefined | false, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const now = what();
    if (now !== undefined && now !== false) return now;
  }
  throw new Error(`not within ${ms} ms: ${what.toString()}`);
}
const runs = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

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
  payFromCopy(await stored(h, old[0]!.id));
  saved('new', 'USD ');
  const later = await app(h);
  const copy: unknown[] = [];
  for (const refund of old) copy.push(await parts(later, refund));
  // (1) red when an error loses its class or its fields, or a Date or a Buffer arrives as something
  //     else; (2) prints how each run ended, what was recorded of it, from the folder and from the copy.
  expect(copy).toEqual(folder);
  const rows = ledger();
  // (1) red when the copy's code writes beside the copy, or today's code pays; (2) prints who paid.
  expect(rows.map((r) => [r.code, r.amount])).toEqual(Array(12).fill(['old', 'EUR 5000 package']));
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
    ['refund', 'next'],
  ] as const)
    all.push(await waiting(before, w, order));
  payFromCopy(await stored(h, all[0]!.id));
  saved('new', 'USD ');
  const call = await app(h);
  const told: string[] = [];
  for (const [dies, slow] of [all.slice(0, 2), all.slice(2, 4)] as Refund[][]) {
    const other = yes(call, slow!);
    await until(() => paidFor(slow!.order).length > 0);
    told.push(await yes(call, dies!));
    await other;
  }
  const cut = all.slice(0, 4);
  const how: unknown[] = [];
  for (const { id, order } of cut) {
    const resume = await realm(h, 'run', 'resume', id, '--from', 'pay');
    await realm(h, 'run', 'advance', id);
    await call('advance_run', { run_id: id }).catch(() => undefined);
    const { run_phase, failed_steps, in_progress_steps } = await stored(h, id);
    how.push([paidFor(order).length, run_phase, failed_steps, in_progress_steps, resume.code]);
  }
  // (1) red when a catch in the engine takes the process's end for a failed step: `resume` is then
  //     accepted, and pays again; (2) prints each run's payments, how it stands, and resume's exit code.
  expect(how).toEqual(cut.map(() => [1, 'running', [], ['pay'], 1]));
  // (1) red when the caller is not told how the process ended; (2) prints what the app was told.
  expect(told.map((t) => t.includes('stopped (exit 3) before it answered'))).toEqual([true, true]);
  await yes(call, all[4]!);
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
  payFromCopy(await stored(h, refunds[0]!.id));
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
  payFromCopy(await stored(h, late.id));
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
