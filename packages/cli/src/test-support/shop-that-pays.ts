// shop-that-pays.ts — test support: Maria's shop with a payment that writes in the shop's ledger who paid:
// which code, with which passwords, in which process.
import * as fs from 'node:fs';
import { join } from 'node:path';
import {
  type App,
  type Json,
  machine,
  mariasShop,
  pay,
  put,
  realm,
  realmYaml,
  shop,
  workflow,
} from './marias-shop.js';
import type { TempHome } from './temp-home.js';

export const BANK = 'bank-pass-first-777888';
export const PAY = 'pay-pass-111';

/**
 * What pays, of version `v`: it writes in the ledger beside itself, prints both passwords, and then does
 * what the refund's id says. `bank.env` is read by the code itself; Realm never hears of it. The amount
 * comes from Maria's linked `handlers/pay.ts`, loaded only when it pays; what that file imports is
 * found from the link's place, not from its own.
 */
const paying = (v: string): string => `import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkflowError } from '@sensigo/realm';
import { label } from '@shop/labels';
process.loadEnvFile(join(import.meta.dirname, 'bank.env'));
console.error('loaded with bank ' + process.env['BANK_PASSWORD']);
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
export async function paid(by: string, order: string, password: string): Promise<object> {
  const linked = await import(join(import.meta.dirname, 'handlers/pay.ts'));
  const amount = (await linked.pay().execute()).data.paid + ' ' + label;
  const row = { order, by, code: '${v}', amount, password, bank: process.env['BANK_PASSWORD'], node: process.versions.node.split('.')[0], pid: process.pid, file: /[^( ]*pay\\.ts/.exec(new Error().stack)[0] };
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
export const saved = (v: string, currency: string): void => {
  put('shop/amount.ts', `export const amount: string = '${currency}';\n`);
  put('shop/pay.ts', paying(v));
};

/** Maria's shop with a payment by a handler (`refund`) and by an adapter (`transfer`). */
export async function shopThatPays(): Promise<TempHome> {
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

export interface Refund {
  id: string;
  gate: string;
  order: string;
}
export async function waiting(call: App, workflow_id: string, order: string): Promise<Refund> {
  const reply = await call('start_run', { workflow_id, params: { order } });
  const gate = /"gate_id":"([^"]+)"/.exec(JSON.stringify(reply))![1]!;
  return { id: String(reply['run_id']), gate, order };
}
/** The manager's yes in the app, and the payment it leads to. Answers with what the app was told. */
export async function yes(call: App, { id, gate }: Refund): Promise<string> {
  const said: string[] = [];
  const tell = async (name: string, args: Json): Promise<void> =>
    void said.push(await call(name, args).then(JSON.stringify, String));
  await tell('submit_human_response', { run_id: id, gate_id: gate, choice: 'approve' });
  if (!said[0]!.includes('receipt')) await tell('advance_run', { run_id: id });
  return said.join('\n');
}
export interface Row {
  order: string;
  by: string;
  code: string;
  amount: string;
  password: string;
  bank: string;
  /** The major version of the Node that made the payment. */
  node: string;
  pid: number;
  /** Where the code that paid says it is. */
  file: string;
}
export const ledger = (): Row[] =>
  fs.existsSync(join(shop, 'ledger.txt'))
    ? fs
        .readFileSync(join(shop, 'ledger.txt'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Row)
    : [];
export const paidFor = (order: string): Row[] => ledger().filter((r) => r.order === order);
export async function until<T>(what: () => T | undefined | false, ms = 30_000): Promise<T> {
  for (let waited = 0; waited < ms; waited += 50) {
    const now = what();
    if (now !== undefined && now !== false) return now;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`not within ${ms} ms: ${what.toString()}`);
}
export const runs = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What the old code pays, of all its parts, and what today's does once {@link everythingChanges}. */
export const OLD = ['old', 'EUR 5000 package linked'];
export const NEW = ['new', 'USD 50 package 2 linked 2'];
/** The shop saves every part of what pays: its files, a package, a linked package and the password. */
export function everythingChanges(): void {
  saved('new', 'USD ');
  put('desk/pay.ts', pay('50'));
  put('shop/node_modules/money-format/index.js', "exports.money = 'package 2';\n");
  put('labels/index.js', "export const label = 'linked 2';\n");
  put('shop/.env', 'PAY_PASSWORD=pay-pass-second-999\n');
}
