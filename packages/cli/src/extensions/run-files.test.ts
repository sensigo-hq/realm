// run-files.test.ts — a step runs the script, and sends the PDF, that the run began with. The case behind
// it: a refund waits for the manager; its step starts `refund.sh`, which uses `fees.sh` beside it, and
// sends `terms.pdf`. Somebody changes all three before the yes. Through the BUILT `realm`, in a terminal and
// in an AI app.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  type App,
  beginShop,
  codeIn,
  copies,
  endShop,
  machine,
  mariasShop,
  put,
  realm,
  shop,
  stored,
  T,
} from '../test-support/marias-shop.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

/** The payment: it starts the script, and sends the PDF under its own name; the rate is a file it opens. */
const PAY = `import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
export const pay = () => ({ id: 'pay', async execute({ params: { scripts, terms, ...more } }, { run_params }) {
  const said = String(execFileSync(join(scripts, 'refund.sh'))).trim();
  const row = [run_params.order, said, basename(terms), readFileSync(terms, 'latin1'), readFileSync(join(import.meta.dirname, 'rate.txt'), 'utf8'), ...Object.values(more)];
  appendFileSync(join(import.meta.dirname, 'sent.txt'), JSON.stringify(row) + '\\n');
  return { data: { paid: true } };
} });
`;
const WORKFLOW = `id: refund
name: refund
version: 1
workflow_context:
  scripts: { source: { path: ./scripts } }
  terms: { source: { path: ./terms.pdf } }
steps:
  ask:
    description: Ask the manager.
    execution: auto
    trust: human_confirmed
    gate: { choices: [approve, refuse], message: Refund? }
  pay:
    description: Pay and send.
    execution: auto
    depends_on: [ask]
    handler: pay
    input_map: { scripts: workflow.context.scripts.path, terms: workflow.context.terms.path }
`;
/** What the shop has of version `v`. The PDF is not text. */
const save = (v: string): void => {
  put(
    'shop/scripts/refund.sh',
    `#!/bin/sh\n. "$(dirname "$0")/fees.sh"\necho "script ${v}, fee $FEE"\n`,
  );
  fs.chmodSync(join(shop, 'scripts/refund.sh'), 0o755);
  put('shop/scripts/fees.sh', `FEE=${v}\n`);
  fs.writeFileSync(join(shop, 'terms.pdf'), pdf(v), 'latin1');
  put('shop/rate.txt', v);
};
const pdf = (v: string): string => `%PDF-1.7 \xe2\xe3 ${v}`;
async function shopWithScripts(): Promise<TempHome> {
  mariasShop();
  put('shop/pay.ts', PAY);
  put('shop/realm.yaml', 'version: 1\nhandlers:\n  pay: { use: ./pay.ts#pay }\n');
  save('1');
  return machine();
}
const register = (h: TempHome, text = WORKFLOW): Promise<{ code: unknown; said: string }> => {
  put('shop/refund.yaml', text);
  return realm(h, 'workflow', 'register', 'refund.yaml');
};
/** Starts a refund, which asks the manager at once. */
const asked = async (call: App, order: string): Promise<{ id: string; gate: string }> => {
  const reply = await call('start_run', { workflow_id: 'refund', params: { order } });
  const text = JSON.stringify(await call('advance_run', { run_id: reply['run_id'] }));
  return { id: String(reply['run_id']), gate: /"gate_id":"([^"]+)"/.exec(text)?.[1] ?? text };
};
const yes = async (call: App, { id, gate }: { id: string; gate: string }): Promise<string> => {
  const said = await call('submit_human_response', {
    run_id: id,
    gate_id: gate,
    choice: 'approve',
  });
  return JSON.stringify([said, await call('advance_run', { run_id: id })]);
};
/** What was paid and sent, by order. */
const sent = (): Record<string, unknown> =>
  fs.existsSync(join(shop, 'sent.txt'))
    ? Object.fromEntries(
        fs
          .readFileSync(join(shop, 'sent.txt'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as [string, ...string[]])
          .map(([order, ...rest]) => [order, rest]),
      )
    : {};
const runsOf = async (h: TempHome): Promise<number> => {
  let n = 0;
  for await (const page of h.home.runStore.scan({}, { pageSize: 50 })) n += page.items.length;
  return n;
};

it('check 1: the script, the file it uses and the PDF change while the question waits: the old ones are run and sent, in the terminal and in the app; a file that is not listed is the one of the day; a refund started later has the new ones', async () => {
  const h = await shopWithScripts();
  // (1) red when register doesn't say what is kept; (2) prints what it said.
  expect((await register(h)).said).toMatch(
    /^Kept with each run: scripts \(2 files, \d+ B\), terms\.pdf$/m,
  );
  const call = await app(h);
  const [typed, inApp] = [await asked(call, 'typed'), await asked(call, 'in-app')];
  save('2');
  await realm(h, 'run', 'respond', typed.id, '--gate', typed.gate, '--choice', 'approve');
  await realm(h, 'run', 'advance', typed.id);
  const said = await yes(call, inApp);
  await yes(call, await asked(call, 'later'));
  put(
    'shop/fixtures/refund.yaml',
    'name: refund\nparams: { order: tested }\nmocks: {}\nagent_responses: {}\ngate_responses: { ask: approve }\nexpected: { final_state: completed }\n',
  );
  const tested = await realm(h, 'workflow', 'test', 'refund.yaml', '-f', 'fixtures');
  const old = ['script 1, fee 1', 'terms.pdf', pdf('1'), '2'];
  // (1) red when the step is handed the project's path; (2) prints what was run and sent for each, and
  //     what the app and `realm workflow test` said.
  const now = ['script 2, fee 2', 'terms.pdf', pdf('2'), '2'];
  expect([sent(), said, tested]).toEqual([
    { typed: old, 'in-app': old, later: now, tested: now },
    expect.any(String),
    expect.objectContaining({ code: 0 }),
  ]);
}, 120_000);

it('check 2: a secret in the folder: a `.env`, a key, a database: refused at register, naming the file; a `.env` put in later: no run is started; a script that only mentions a private key is kept', async () => {
  const h = await shopWithScripts();
  const secrets: Array<[file: string, text: string]> = [
    ['.env.local', 'PASSWORD=x'],
    ['key.pem', '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA7\n'],
    ['google.json', '{"private_key": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqh\\n"}'],
    ['orders.db', 'SQLite format 3\0'],
  ];
  for (const [file, text] of secrets) {
    put(`shop/scripts/${file}`, text);
    const { code, said } = await register(h);
    // (1) red when that kind is let into a copy; (2) prints the file and what register said.
    expect([file, code, said]).toEqual([
      file,
      1,
      expect.stringContaining(
        `Step 'pay' is handed the place of 'scripts' (workflow_context), but no copy of it can be kept: ${join(shop, 'scripts', file)} `,
      ),
    ]);
    fs.rmSync(join(shop, 'scripts', file));
  }
  const heading = '-----BEGIN PRIVATE KEY-----';
  put('shop/scripts/check.sh', `grep -q "${heading}" "$1" && echo "${heading}\\n$KEY"\n`);
  // (1) red when the words alone are refused; (2) prints what register said.
  expect(await register(h)).toMatchObject({ code: 0 });
  put('shop/scripts/.env', 'PASSWORD=x');
  const call = await app(h);
  const reply = await call('start_run', { workflow_id: 'refund', params: { order: 'a' } }).then(
    JSON.stringify,
    String,
  );
  // (1) red when only registering looks; (2) prints the app's answer and the runs there are.
  expect([reply, await runsOf(h)]).toEqual([
    expect.stringContaining(`${join(shop, 'scripts/.env')} can hold passwords`),
    0,
  ]);
}, 120_000);

/** The refund whose question shows a letter, which its step sends too. */
const LETTER = WORKFLOW.replace('steps:', '  letter: { source: { path: ./letter.txt } }\nsteps:')
  .replace('Refund?', "'Send this? {{ workflow.context.letter.raw }}'")
  .replace('terms.path }', 'terms.path, letter: workflow.context.letter.raw }');

it('check 3: a bug in the script is corrected while the question waits: the step fails, and the terminal and the app name the command; typed as printed, the corrected script runs and the approved letter is sent; the letter can not be taken', async () => {
  const h = await shopWithScripts();
  put('shop/scripts/fees.sh', 'exit 3\n');
  put('shop/letter.txt', 'The approved letter.');
  await register(h, LETTER);
  const call = await app(h);
  const [typed, inApp] = [await asked(call, 'typed'), await asked(call, 'in-app')];
  put('shop/scripts/fees.sh', 'FEE=2\n');
  put('shop/letter.txt', 'Another letter.');
  const preview = (await realm(h, 'run', 'move', typed.id)).said;
  const letter = await realm(h, 'run', 'move', typed.id, '--take', 'letter', '--force');
  await realm(h, 'run', 'respond', typed.id, '--gate', typed.gate, '--choice', 'approve');
  const failed = (await realm(h, 'run', 'advance', typed.id)).said;
  const inReply = await yes(call, inApp);
  const resumed = (await realm(h, 'run', 'resume', inApp.id, '--from', 'pay')).said;
  const command = (id: string): string => `realm run move ${id} --take scripts --force`;
  // (1) red when the difference is not looked for, or a person's text can be taken; (2) prints what the
  //     preview, the refusal, the terminal, the app and resume said.
  expect({ preview, letter, failed, inReply, resumed }).toEqual({
    preview: expect.stringContaining("'scripts', 'letter' have changed since."),
    letter: { code: 1, said: expect.stringContaining('For a new one, start a new run.') },
    failed: expect.stringContaining(command(typed.id)),
    inReply: expect.stringContaining(command(inApp.id)),
    resumed: expect.stringContaining(command(inApp.id)),
  });
  for (const { id } of [typed, inApp]) await realm(h, ...command(id).split(' ').slice(1));
  await realm(h, 'run', 'resume', typed.id, '--from', 'pay');
  for (const { id } of [typed, inApp]) await realm(h, 'run', 'advance', id);
  const now = ['script 1, fee 2', 'terms.pdf', pdf('1'), '1', 'The approved letter.'];
  // (1) red when the move brings no file, or the letter with it; (2) prints what was run and sent.
  expect(sent()).toEqual({ typed: now, 'in-app': now });
}, 120_000);

it('a newer version uses the letter in the other way: it is made of what the run has, never of the file of the day', async () => {
  const h = await shopWithScripts();
  put('shop/letter.txt', 'The approved letter.');
  const sends = PAY.replace(
    '...Object.values(more)',
    "...Object.values(more).map((l) => (l.startsWith('/') ? readFileSync(l, 'utf8') : l))",
  );
  put('shop/pay.ts', sends);
  const text =
    LETTER +
    "  tell: { description: Tell the buyer., execution: agent, depends_on: [ask], prompt: 'Tell them: {{ workflow.context.letter.raw }}' }\n";
  const place = text
    .replaceAll('{{ workflow.context.letter.raw }}', '')
    .replace('letter.raw', 'letter.path');
  const flows = { text, place };
  const call = await app(h);
  const prompts: unknown[] = [];
  for (const [began, now] of [
    ['text', 'place'],
    ['place', 'text'],
  ] as const) {
    fs.writeFileSync(join(shop, 'letter.txt'), 'The approved letter.');
    await register(h, flows[began]);
    const run = await asked(call, began);
    put('shop/letter.txt', 'Another letter.');
    await register(h, flows[now]);
    await realm(h, 'run', 'move', run.id, '--force');
    prompts.push(/Tell them: [^"\\]*/.exec(await yes(call, run))?.[0]);
  }
  const old = ['script 1, fee 1', 'terms.pdf', pdf('1'), '1', 'The approved letter.'];
  // (1) red when today's file is read; (2) prints what was run and sent, and the model's prompts.
  expect([sent(), prompts]).toEqual([
    { text: old, place: old },
    ['Tell them: ', 'Tell them: The approved letter.'],
  ]);
}, 120_000);

it('check 4: over 2 GB: refused at register, with the size and the biggest entry', async () => {
  const h = await shopWithScripts();
  // A file with a hole in it: it takes no place on the disk.
  fs.truncateSync(join(shop, 'terms.pdf'), 2_100_000_000);
  // (1) red when no size is asked for; (2) prints what register said.
  expect(await register(h)).toEqual({
    code: 1,
    said: expect.stringContaining(
      "the workflow's listed files are 2.1 GB together, over the limit of 2 GB, and the biggest is 'terms' (2.1 GB)",
    ),
  });
}, 120_000);

it('check 5: two refunds share the copies: they stay when one is purged, and go with the other; a copy deleted by hand: the step is refused, nothing is started or recorded, and the printed way on works', async () => {
  const h = await shopWithScripts();
  await register(h);
  const call = await app(h);
  const [one, two] = [await asked(call, 'one'), await asked(call, 'two')];
  save('2');
  const kept = Object.values((await stored(h, two.id)).workflow_context_snapshots!).map(
    ({ kept }) => kept!,
  );
  const aDayPasses = (): void => {
    const then = new Date(Date.now() - 25 * 60 * 60 * 1000);
    for (const copy of copies(h)) {
      const mark = join(codeIn(h), copy, 'code.json');
      if (fs.existsSync(mark)) fs.utimesSync(mark, then, then);
    }
  };
  const purged = async (id: string): Promise<{ said: string; there: string[] }> => {
    await realm(h, 'run', 'abandon', id);
    aDayPasses();
    const { said } = await realm(h, 'run', 'purge', id, '--force');
    return { said, there: kept.filter((copy) => copies(h).includes(copy)) };
  };
  await realm(h, 'run', 'respond', one.id, '--gate', one.gate, '--choice', 'approve');
  const first = await purged(one.id);
  // Both copies are deleted by hand. The PDF is the same as it was; the scripts are not.
  fs.writeFileSync(join(shop, 'terms.pdf'), pdf('1'), 'latin1');
  for (const copy of kept) fs.renameSync(join(codeIn(h), copy), join(T, copy));
  const before = await stored(h, two.id);
  const said = await yes(call, two);
  // (1) red when a run that needs a copy is not counted, or the step runs without its copy; (2) prints the
  //     copies that are there, what the app said, and what was run.
  expect([first, said, sent()]).toEqual([
    { said: expect.stringContaining('Purged 1/1'), there: kept },
    expect.stringContaining(
      `Step 'pay' is handed the place of 'scripts' (workflow_context), but this run's copy of it is no longer in Realm's folder`,
    ),
    {},
  ]);
  expect((await stored(h, two.id)).evidence.length).toBe(before.evidence.length + 1);
  const command = `realm run move ${two.id} --take scripts --force`;
  expect(said).toContain(`can go on with today's: ${command}`);
  await realm(h, ...command.split(' ').slice(1));
  await realm(h, 'run', 'advance', two.id);
  // (1) red when a copy whose file is still the same is not made again, or the command brings nothing; (2)
  //     prints what was run and sent.
  expect(sent()).toEqual({ two: ['script 2, fee 2', 'terms.pdf', pdf('1'), '2'] });
  const last = await purged(two.id);
  // (1) red when a listed copy is not taken for one that can go; (2) prints them, and what purge said.
  expect(last).toEqual({
    said: expect.stringMatching(/Removed .*2 copies of listed files that no run needs/),
    there: [],
  });
}, 120_000);
