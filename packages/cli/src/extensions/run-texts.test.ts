// run-texts.test.ts — a step sends the letter that was approved. The case behind it: the manager says yes
// to a refund whose question shows Maria's letter; two days later somebody edits `letter.txt`, and the
// step must still send the approved text. Through the BUILT `realm`, in a terminal and in an AI app.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  type App,
  beginShop,
  endShop,
  listen,
  machine,
  mariasShop,
  put,
  realm,
  realmYaml,
  shop,
  stored,
  TRIGGER,
} from '../test-support/marias-shop.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

const LETTER = 'workflow.context.letter.raw';
/** The payment: it sends the client what its input holds. */
const SEND = `import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
export const send = () => ({ id: 'send', async execute({ params }, { run_params }) {
  appendFileSync(join(import.meta.dirname, 'sent.txt'), JSON.stringify([run_params.order, params]) + '\\n');
  return { data: { sent: true } };
} });
`;
/** A letter is written, the manager is asked, and the step sends it. */
const letters = (
  id: string,
  { more = '', files = ['letter'], ask = LETTER, map = LETTER }: Record<string, unknown> = {},
): string => `id: ${id}
name: refund
version: 1
${more as string}workflow_context:
${(files as string[]).map((f) => `  ${f}: { source: { path: ./texts/${f}.txt } }\n`).join('')}steps:
  check:
    description: Check the order.
    execution: agent
    prompt: 'The client gets: {{ ${ask as string} }}'
  ask:
    description: Ask the manager.
    execution: auto
    trust: human_confirmed
    depends_on: [check]
    gate: { choices: [approve, refuse], message: 'Send this? {{ ${LETTER} }}' }
  pay:
    description: Pay and send.
    execution: auto
    depends_on: [ask]
    handler: pay
    input_map: { text: ${map as string} }
`;
async function shopWithLetters(): Promise<TempHome> {
  mariasShop();
  put('shop/send.ts', SEND);
  realmYaml('./send.ts#send');
  put('shop/texts/letter.txt', 'The first letter.');
  return machine();
}
const register = async (h: TempHome, text: string): Promise<{ code: unknown; said: string }> => {
  put('shop/letters.yaml', text);
  return realm(h, 'workflow', 'register', 'letters.yaml');
};
const start = async (call: App, workflow_id: string, order: string) => {
  const reply = await call('start_run', { workflow_id, params: { order } });
  return { id: String(reply['run_id']), reply: JSON.stringify(reply) };
};
/** The check's answer, which opens the question. Answers with the question's reply and its gate. */
const checked = async (call: App, run_id: string): Promise<{ said: string; gate: string }> => {
  const said = JSON.stringify(
    await call('execute_step', { run_id, command: 'check', params: { ok: true } }),
  );
  return { said, gate: /"gate_id":"([^"]+)"/.exec(said)?.[1] ?? said };
};
const yes = async (call: App, run_id: string, gate_id: string): Promise<string> => {
  const said = await call('submit_human_response', { run_id, gate_id, choice: 'approve' });
  return JSON.stringify([said, await call('advance_run', { run_id })]);
};
/** What was sent for an order; one for each time. */
const sent = (order: string): unknown[] =>
  fs.existsSync(join(shop, 'sent.txt'))
    ? fs
        .readFileSync(join(shop, 'sent.txt'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as [string, { text: string }])
        .filter(([o]) => o === order)
        .map(([, params]) => params.text)
    : [];
const runsOf = async (h: TempHome): Promise<number> => {
  let n = 0;
  for await (const page of h.home.runStore.scan({}, { pageSize: 50 })) n += page.items.length;
  return n;
};

it('checks 1 and 3: the letter is edited before the first step and again while the question waits: the first prompt, the question and the step have the text of the start, by the terminal and in the app; a refund started then sends the new one', async () => {
  const h = await shopWithLetters();
  expect(await register(h, letters('refund'))).toMatchObject({ code: 0 });
  const call = await app(h);
  const typed = await start(call, 'refund', 'typed');
  const items = [{ params: { order: 'in-app' } }];
  const batch = await call('start_run_batch', { workflow_id: 'refund', items });
  const inApp = (batch['started'] as Array<{ run_id: string }>)[0]!.run_id;
  // (1) red when the files are not read as a run is made: the batch's prompt has the expression in it,
  //     and its run gets the second letter; (2) prints the two replies.
  const filled = expect.stringMatching(/The client gets: .*The first letter\./);
  expect([typed.reply, JSON.stringify(batch)]).toEqual([filled, filled]);
  put('shop/texts/letter.txt', 'The second letter.');
  const asked = [await checked(call, typed.id), await checked(call, inApp)];
  put('shop/texts/letter.txt', 'The third letter.');
  expect(asked[0]!.said).toContain('The first letter.');
  await realm(h, 'run', 'respond', typed.id, '--gate', asked[0]!.gate, '--choice', 'approve');
  await realm(h, 'run', 'advance', typed.id);
  await yes(call, inApp, asked[1]!.gate);
  const later = await start(call, 'refund', 'new');
  await yes(call, later.id, (await checked(call, later.id)).gate);
  // (1) red when the step gets today's text ("The third letter."); (2) prints what each client was sent.
  expect(['typed', 'in-app', 'new'].map(sent)).toEqual([
    ['The first letter.'],
    ['The first letter.'],
    ['The third letter.'],
  ]);
}, 120_000);

it('check 2: the letter is missing or is a PDF: registering is refused; deleted later, a start is refused in the terminal, in the app and through the webhook; an event for a refund that is there gets that refund', async () => {
  const h = await shopWithLetters();
  const file = join(shop, 'texts/letter.txt');
  const hook = letters('refund', { more: TRIGGER });
  fs.rmSync(file);
  const missing = await register(h, hook);
  fs.writeFileSync(file, Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3', 'latin1'));
  const pdf = await register(h, hook);
  // (1) red when the file loader doesn't read what a step is handed; (2) prints both refusals.
  expect([missing.code, missing.said, pdf.code, pdf.said]).toEqual([
    1,
    expect.stringContaining(
      `Step 'pay' is handed the text of 'letter' (workflow_context), but there is no such file: ${file}`,
    ),
    1,
    expect.stringContaining(`its file is not text in UTF-8: ${file}`),
  ]);
  put('shop/texts/letter.txt', 'The first letter.');
  await register(h, hook);
  const event = await listen(h, 'letters.yaml');
  const call = await app(h);
  const there = await event('order-1');
  const keyed = { workflow_id: 'refund', params: { order: 'keyed' }, idempotency_key: 'k' };
  const first = await call('start_run', keyed);
  const before = await runsOf(h);
  fs.rmSync(file);
  const items = [{ params: { order: 'a' } }];
  const refused = {
    terminal: (
      await realm(
        h,
        'agent',
        '--workflow',
        'letters.yaml',
        '--model',
        'm',
        '--provider',
        'anthropic',
      )
    ).said,
    app: await call('start_run', { workflow_id: 'refund', params: {} }).then(
      JSON.stringify,
      String,
    ),
    batch: JSON.stringify(await call('start_run_batch', { workflow_id: 'refund', items })),
    webhook: (await event.reply('order-2')).status,
    log: event.log(),
  };
  const gone = expect.stringContaining(`there is no such file: ${file}`);
  // (1) red when a door creates the run and leaves the refusal to the step; (2) prints what each said,
  //     and how many runs there are.
  expect([refused, await runsOf(h), sent('a')]).toEqual([
    { terminal: gone, app: gone, batch: gone, webhook: 500, log: gone },
    before,
    [],
  ]);
  // (1) red when the refusal comes before the key is matched; (2) prints the two replies.
  expect([await event('order-1'), (await call('start_run', keyed))['run_id']]).toEqual([
    there,
    first['run_id'],
  ]);
}, 120_000);

it('check 4: a newer version lists a second letter: a refund that is moved and one that follows get its text in the prompt and in the step, and keep the first letter; with the second file missing, the move leaves the refund as it was, and the step of one that follows is refused until the file is there', async () => {
  const h = await shopWithLetters();
  const follow = 'open_runs: follow\n';
  await register(h, letters('refund'));
  await register(h, letters('gift', { more: follow }));
  const call = await app(h);
  const [moved, follows, waits] = [
    await start(call, 'refund', 'moved'),
    await start(call, 'gift', 'follows'),
    await start(call, 'gift', 'waits'),
  ];
  const { gate } = await checked(call, waits.id);
  const more = {
    files: ['letter', 'thanks'],
    ask: `${LETTER} }} and {{ workflow.context.thanks.raw`,
    map: `{ first: ${LETTER}, then: workflow.context.thanks.raw }`,
  };
  put('shop/texts/letter.txt', 'An edited letter.');
  put('shop/texts/thanks.txt', 'Thank you.');
  await register(h, letters('refund', more));
  await register(h, letters('gift', { more: follow, ...more }));
  const file = join(shop, 'texts/thanks.txt');
  fs.rmSync(file);
  const before = await stored(h, moved.id);
  const left = await realm(h, 'run', 'move', moved.id, '--force');
  const stopped = await yes(call, waits.id, gate);
  // (1) red when the move doesn't ask for the file, or the step runs without it; (2) prints what the
  //     terminal and the app said, and what was sent.
  expect([left.said, stopped, sent('waits')]).toEqual([
    expect.stringContaining(`there is no such file: ${file}`),
    expect.stringContaining(`there is no such file: ${file}`),
    [],
  ]);
  expect(await stored(h, moved.id)).toEqual(before);
  put('shop/texts/thanks.txt', 'Thank you.');
  expect(await realm(h, 'run', 'move', moved.id, '--force')).toMatchObject({ code: 0 });
  await call('advance_run', { run_id: waits.id });
  for (const { id } of [moved, follows]) {
    const prompt = JSON.stringify(await call('get_run_state', { run_id: id }));
    // (1) red when only what the run began with is looked at; (2) prints the run's state.
    expect(prompt).toContain('The first letter.');
    expect(prompt).toContain('Thank you.');
    await yes(call, id, (await checked(call, id)).gate);
  }
  const both = { first: 'The first letter.', then: 'Thank you.' };
  // (1) red when the newer version's text is not kept, or the edited letter replaces the first; (2)
  //     prints what each client was sent.
  expect(['moved', 'follows', 'waits'].map(sent)).toEqual([[both], [both], [both]]);
}, 120_000);

it.each([
  [
    'without .raw',
    letters('refund', { map: 'workflow.context.letter' }),
    "reads 'workflow.context.letter'. Write it as 'workflow.context.letter.raw'",
  ],
  [
    'an unknown name',
    letters('refund', { map: 'workflow.context.leter.raw' }),
    "workflow_context declares no entry 'leter'. Did you mean 'letter'?",
  ],
  [
    'in a remember key',
    `${letters('refund')}    remember: { as: told, keep_days: 30, key: { text: ${LETTER} } }\n`,
    `reads '${LETTER}', which can never be found`,
  ],
])(
  'check 5: written wrongly: %s: refused when the file is loaded',
  async (what, text, words) => {
    const h = await shopWithLetters();
    // (1) red when the path is let through, and the step gets nothing; (2) prints what register said.
    const { code, said } = await register(h, text);
    expect([code, said]).toEqual([1, expect.stringContaining(words)]);
    if (what !== 'without .raw') return;
    const args = ['--params', '{"order":"typed"}', '--model', 'm', '--provider', 'anthropic'];
    const run = await realm(h, 'agent', '--workflow', 'letters.yaml', ...args);
    // (1) red when only registering refuses: a run is made, and its letter would be empty; (2) prints what
    //     the terminal said, and how many runs there are.
    expect([run, await runsOf(h)]).toEqual([{ code: 1, said: expect.stringContaining(words) }, 0]);
  },
  120_000,
);
