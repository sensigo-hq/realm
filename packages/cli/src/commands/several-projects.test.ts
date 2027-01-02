// several-projects.test.ts — one server for the workflows of several projects, each with its own `.env`. The BUILT
// `realm mcp` (and once `realm serve`) is started in a folder of its own; an assistant pays refunds of shop A and
// of shop B, and each shop's code writes down which bank it was given, as it loads and as it pays.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CLI } from '../test-support/marias-shop.js';
import { makeModelShop, type ModelShop } from '../test-support/model-shop.js';
import { waiting, yes } from '../test-support/shop-that-pays.js';

let machine: ModelShop;
const open: (() => unknown)[] = [];
beforeEach(async () => {
  machine = await makeModelShop();
});
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
  await machine.close();
});

const at = (...path: string[]): string => join(machine.h.root, ...path);
function put(folder: string, files: Record<string, string>): string {
  mkdirSync(at(folder), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(at(folder, file), text);
  return at(folder);
}

/** A payment, of version `v`: the bank as the code loads and as it pays, and the password realm.yaml gives it. */
const steps = (v: string): string => `import { appendFileSync } from 'node:fs';
const put = (row) => appendFileSync(process.env.HOME + '/ledger.txt', JSON.stringify(row) + '\\n');
const bank = String(process.env.BANK);
put({ loaded: bank });
export const pay = ({ config }) => ({ id: 'pay', async execute(_, { run_params: { order } }) {
  put({ order, by: '${v}', loaded: bank, paid: String(process.env.BANK), password: config?.password, pid: process.pid });
  if (order.startsWith('slow')) await new Promise((done) => setTimeout(done, 1500));
  if (order.startsWith('dies')) process.exit(3);
  return { data: { receipt: order } };
} });
export default { handlers: { pay: pay({}) } };
`;
interface Row {
  order?: string;
  by: string;
  loaded: string;
  paid: string;
  password?: string;
  pid: number;
}
const rows = (): Row[] =>
  existsSync(at('ledger.txt'))
    ? readFileSync(at('ledger.txt'), 'utf8')
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row) as Row)
    : [];
const paid = (): Row[] => rows().filter(({ order }) => order !== undefined);
/** Each payment in one line: the order, which code paid it, and every bank and password that code was given. */
const banks = (): string[] =>
  paid()
    .map((r) => [r.order, r.by, r.loaded, r.paid, r.password ?? 'none'].join(' '))
    .sort();
/** The code of `shop` paid `order` at its own bank, with its own password. */
const own = (order: string, shop: string, by = 'today'): string =>
  `${order} ${by} bank-${shop} bank-${shop} pass-${shop}-123456`;

const CODE = {
  'package.json': '{"type":"module"}',
  'realm.yaml':
    'version: 1\nsecrets: { sources: [env] }\nhandlers:\n' +
    "  pay: { use: './steps.js#pay', config: { password: '${secret:PASSWORD}' } }\n",
  'steps.js': steps('today'),
};
/** A project with one workflow of the same name, whose payment waits for a person. */
async function shop(name: string, env: string | undefined, files: object = CODE): Promise<string> {
  const folder = put(`srv/${name}`, {
    ...files,
    'workflow.yaml':
      `id: ${name.split('/').at(-1)}\nname: Refund\nversion: 1\nsteps:\n` +
      '  ask: { description: Ask., execution: auto, trust: human_confirmed, gate: { choices: [approve, refuse], message: Refund? } }\n' +
      '  pay: { description: Pay., execution: auto, handler: pay, depends_on: [ask] }\n',
    ...(env === undefined ? {} : { '.env': env }),
  });
  const { code, said } = await machine.realm({}, ['workflow', 'register', folder]);
  if (code !== 0) throw new Error(said);
  return folder;
}
const env = (name: string): string => `BANK=bank-${name}\nPASSWORD=pass-${name}-123456\n`;
const trust = (...folders: string[]) =>
  machine.realm({}, ['trust', ...folders], undefined, put('none', {}), [['(y/N)', 'y\n']]);

/** An assistant with one \`realm mcp\`, or one \`realm serve\`, that is started in a folder of no project. */
async function assistant(how: 'mcp' | 'serve' = 'mcp', ...more: string[]) {
  const args = [CLI, how, '--gate-answers', 'permitted', ...more];
  const cwd = put('none', {});
  const given = { PATH: process.env['PATH'] ?? '', HOME: machine.h.root, NO_COLOR: '1' };
  let log = '';
  const hear = (d: Buffer): void => void (log += String(d));
  let pid: number;
  let way: Transport;
  const client = new Client({ name: 'desk', version: '1' }, {});
  if (how === 'mcp') {
    const server = new StdioClientTransport({
      command: process.execPath,
      args,
      cwd,
      env: given,
      stderr: 'pipe',
    });
    server.stderr!.on('data', hear);
    way = server;
    await client.connect(way);
    pid = server.pid!;
  } else {
    const child = spawn(process.execPath, [...args, '--port', '0', '--dev'], {
      cwd,
      env: given,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const gone = new Promise((done) => child.on('close', done));
    open.push(() => (child.kill(), gone));
    const url = await new Promise<string>((ready, fail) => {
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (d: Buffer) => {
          hear(d);
          const found = /http:\/\/127\.0\.0\.1:\d+/.exec(log);
          if (found !== null) ready(found[0]);
        });
      void gone.then(() => fail(new Error(log)));
    });
    way = new StreamableHTTPClientTransport(new URL(url)) as unknown as Transport;
    await client.connect(way);
    pid = child.pid!;
  }
  open.push(() => client.close());
  const call = async (name: string, input: Record<string, unknown>) => {
    const reply = (await client.callTool({ name, arguments: input })) as {
      content: { text: string }[];
    };
    const { text } = reply.content[0]!;
    if (!text.startsWith('{')) throw new Error(`the tool answered: ${text}`);
    return JSON.parse(text) as Record<string, unknown>;
  };
  return Object.assign(call, { pid, log: () => log, close: () => client.close() });
}

it('check 1: a refund of each shop, one after the other and at the same time, is paid at its own bank', async () => {
  await trust(await shop('a', env('a')), await shop('b', env('b')));
  const call = await assistant();
  for (const name of ['a', 'b', 'a']) await yes(call, await waiting(call, name, `first-${name}`));
  const both = [await waiting(call, 'a', 'slow-a'), await waiting(call, 'b', 'slow-b')];
  await Promise.all(both.map((refund) => yes(call, refund)));
  // (1) red when a shop's values aren't in the name of its process, or come after its code has loaded, or
  //     realm.yaml's password is looked up in the server's own; (2) prints each payment with its banks.
  expect(banks()).toEqual([
    own('first-a', 'a'),
    own('first-a', 'a'),
    own('first-b', 'b'),
    own('slow-a', 'a'),
    own('slow-b', 'b'),
  ]);
  const pids = (name: string): number[] => [
    ...new Set(
      paid()
        .filter(({ order }) => order!.endsWith(name))
        .map(({ pid }) => pid),
    ),
  ];
  // (1) red when the first shop's code leaves the server, or a shop gets a process for each refund;
  // (2) prints the processes of each.
  expect([pids('-a'), pids('-b').length, pids('-b')[0] === call.pid]).toEqual([
    [call.pid],
    1,
    false,
  ]);

  // Two workflows of one project, each in a folder with settings of its own.
  put('srv/mono', CODE);
  await trust(await shop('mono/c', env('c'), {}), await shop('mono/d', env('d'), {}));
  const mono = await assistant();
  for (const name of ['c', 'd']) await yes(mono, await waiting(mono, name, `mono-${name}`));
  // (1) red when a project is loaded once, whatever its workflows' values; (2) prints each payment.
  expect(banks().filter((row) => row.startsWith('mono'))).toEqual([
    own('mono-c', 'c'),
    own('mono-d', 'd'),
  ]);
}, 120_000);

it("check 2: after a look at shop B's run, shop A's refund and then B's are right, and nothing was loaded with the other's bank", async () => {
  await trust(await shop('a', env('a')), await shop('b', env('b')));
  const before = await assistant();
  const b = await waiting(before, 'b', 'order-b');
  await before.close();
  const loadedBefore = rows().length;
  const call = await assistant();
  await call('get_run_state', { run_id: b.id });
  await yes(call, await waiting(call, 'a', 'order-a'));
  await yes(call, b);
  // (1) red when a look loads B's code with A's values, or takes the place of the first project from A;
  // (2) prints each payment with its banks, and with which bank each code was loaded.
  expect(banks()).toEqual([own('order-a', 'a'), own('order-b', 'b')]);
  const loaded = rows()
    .slice(loadedBefore)
    .filter(({ order }) => order === undefined);
  expect(loaded.map((row) => row.loaded).sort()).toEqual(['bank-a', 'bank-b']);
}, 120_000);

it("check 3: a waiting refund of shop B, which is too big for a copy, is paid at B's bank after a restart in which shop A came first", async () => {
  const folder = await shop('b', env('b'));
  await trust(await shop('a', env('a')), folder);
  for (let i = 0; i < 50_010; i++) {
    if (i % 1000 === 0) mkdirSync(join(folder, `lib${i / 1000}`));
    writeFileSync(join(folder, `lib${Math.floor(i / 1000)}`, `f${i}.js`), '');
  }
  const before = await assistant();
  const b = await waiting(before, 'b', 'order-b');
  // Fixture: nothing was kept of B's code.
  expect((await machine.h.home.runStore.get(b.id)).record.project_code).toMatchObject({
    kept: false,
  });
  await before.close();
  const call = await assistant();
  await yes(call, await waiting(call, 'a', 'order-a'));
  await yes(call, b);
  // (1) red when a second project runs only from a copy; (2) prints each payment with its banks.
  expect(banks()).toEqual([own('order-a', 'a'), own('order-b', 'b')]);
}, 120_000);

it("check 4: a refund of shop B that began with older code is paid by that code at B's bank, and a module given with --extensions-module gets each shop's own", async () => {
  const folder = await shop('b', env('b'));
  await trust(await shop('a', env('a')), folder, await shop('c', env('c')));
  const before = await assistant();
  const b = await waiting(before, 'b', 'order-b');
  await before.close();
  writeFileSync(join(folder, 'steps.js'), steps('later'));
  const call = await assistant();
  await yes(call, await waiting(call, 'a', 'order-a'));
  await yes(call, b);
  // (1) red when the copy's process is not told B's values; (2) prints each payment with its banks.
  expect(banks()).toEqual([own('order-a', 'a'), own('order-b', 'b')]);

  writeFileSync(at('ledger.txt'), '');
  for (const name of ['a', 'b', 'c']) writeFileSync(at('srv', name, 'realm.yaml'), 'version: 1\n');
  const repair = join(put('repair', { 'package.json': '{"type":"module"}' }), 'steps.js');
  writeFileSync(repair, steps('repair'));
  const repaired = await assistant('mcp', '--extensions-module', repair);
  for (const name of ['a', 'b', 'c'])
    await yes(repaired, await waiting(repaired, name, `order-${name}`));
  // (1) red when the module is loaded once for all shops, or once for those after the first; (2) prints each payment with its banks.
  expect(paid().map((r) => [r.order, r.by, r.loaded, r.paid])).toEqual([
    ['order-a', 'repair', 'bank-a', 'bank-a'],
    ['order-b', 'repair', 'bank-b', 'bank-b'],
    ['order-c', 'repair', 'bank-c', 'bank-c'],
  ]);
}, 120_000);

it.each(['mcp', 'serve'] as const)(
  "check 5 (realm %s): the code of shop B ends its process in the middle of a refund: the server goes on, says that it can't tell what was done, and keeps what it keeps when that code ran in the server",
  async (how) => {
    await trust(await shop('a', env('a')), await shop('b', env('b')));
    const call = await assistant(how);
    await yes(call, await waiting(call, 'a', 'order-a'));
    const b = await waiting(call, 'b', 'dies-b');
    const told = await yes(call, b);
    // (1) red when the end of that process is taken for a failed step; (2) prints what the assistant was told.
    expect(told).toContain(
      "The code of step 'pay' stopped (exit 3) before it answered. Realm can't tell whether the step did its work",
    );
    await yes(call, await waiting(call, 'b', 'next-b'));
    // (1) red when the next refund goes to the process that is gone; (2) prints each payment with its banks.
    expect(banks()).toEqual([own('dies-b', 'b'), own('next-b', 'b'), own('order-a', 'a')]);

    // The same where B is the first: the server itself ends.
    const alone = await assistant('mcp');
    const here = await waiting(alone, 'b', 'dies-b');
    await yes(alone, here);
    const kept = async (id: string) => {
      const { record } = await machine.h.home.runStore.get(id);
      const { run_phase, completed_steps, failed_steps, in_progress_steps, drive_failures } =
        record;
      const evidence = record.evidence.map(({ step_id, status }) => [step_id, status]);
      return {
        run_phase,
        completed_steps,
        failed_steps,
        in_progress_steps,
        drive_failures,
        evidence,
      };
    };
    // (1) red when something is recorded of the step that nobody can know; (2) prints both records.
    expect(await kept(b.id)).toEqual(await kept(here.id));
    expect((await kept(b.id)).in_progress_steps).toEqual(['pay']);
  },
  120_000,
);

it("check 6: without a person's yes for shop B its code finds no bank, and never A's, and the assistant is told once which file isn't used", async () => {
  const [a, b] = [await shop('a', env('a')), await shop('b', env('b'))];
  await trust(a);
  writeFileSync(
    join(b, 'realm.yaml'),
    "version: 1\nhandlers: { pay: { use: './steps.js#pay' } }\n",
  );
  const before = await assistant();
  const waits = await waiting(before, 'b', 'order-b');
  await before.close();
  const call = await assistant();
  const told = async (tool: string, input: Record<string, unknown>): Promise<unknown[]> =>
    (((await call(tool, input))['warnings'] ?? []) as string[]).filter((line) =>
      line.includes('.env'),
    );
  const id = { run_id: waits.id };
  const said = {
    a: await told('start_run', { workflow_id: 'a', params: { order: 'order-a' } }),
    look: await told('get_run_state', id),
    answer: await told('submit_human_response', { ...id, gate_id: waits.gate, choice: 'approve' }),
    next: await told('start_run', { workflow_id: 'b', params: { order: 'next' } }),
  };
  // (1) red when nobody is told, a look says it (it would be lost there), or it is said each time;
  // (2) prints what each reply said of a file.
  expect(said).toEqual({
    a: [],
    look: [],
    answer: [
      "Not used: ~/srv/b/.env (BANK, PASSWORD), because Realm wasn't started in its folder. " +
        'To use it from anywhere, in a terminal: realm trust ~/srv/b',
    ],
    next: [],
  });
  await yes(call, await waiting(call, 'a', 'order-a'));
  await call('advance_run', id);
  // (1) red when B's code falls into the server, where A's values are; (2) prints each payment with its banks.
  expect(banks()).toEqual([own('order-a', 'a'), 'order-b today undefined undefined none']);

  // The password of C stands only in its file, so its code can't even be loaded without the yes.
  const c = await shop('c', env('c'));
  const start = { workflow_id: 'c', params: { order: 'refused' } };
  // (1) red when the reply of a load that fails says nothing; (2) prints what it said of a file.
  expect(await told('start_run', start)).toEqual([expect.stringContaining('realm trust ~/srv/c')]);
  await trust(b, c);
  writeFileSync(at('ledger.txt'), '');
  for (const name of ['b', 'c', 'a']) await yes(call, await waiting(call, name, `then-${name}`));
  // (1) red when the server that runs reads the answers once; (2) prints each payment with its banks.
  expect(banks()).toEqual([
    own('then-a', 'a'),
    'then-b today bank-b bank-b none',
    own('then-c', 'c'),
  ]);
}, 120_000);
