// program-look.test.ts — Realm says that a program on the machine has changed. The case behind it: a
// refund waits for the manager; its step makes the invoice with `pdftool`, and the machine updates itself
// before the yes. Through the BUILT `realm`, in a terminal and in an AI app, with small scripts as programs
// in a `PATH` of the test's own.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  app,
  type App,
  beginShop,
  endShop,
  machine,
  mariasShop,
  pays,
  put,
  realm,
  stored,
  T,
} from '../test-support/marias-shop.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(() => {
  beginShop();
  vi.stubEnv('PATH', `${join(T, 'bin')}:/usr/bin:/bin`);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await endShop();
});

/** Puts a `pdftool` in `folder`: one that calls itself 1.2, notes each start, and prints what it is. */
function install(build: string, version = '1.2', folder = 'bin'): void {
  const file = `${folder}/pdftool`;
  put(
    `${file}.new`,
    `#!/bin/sh\necho "$*" >> '${join(T, 'starts.txt')}'\necho 'pdftool ${version}'\n# ${build}\n`,
  );
  fs.chmodSync(join(T, `${file}.new`), 0o755);
  fs.renameSync(join(T, `${file}.new`), join(T, file));
}
const starts = (): string[] =>
  fs.existsSync(join(T, 'starts.txt'))
    ? fs.readFileSync(join(T, 'starts.txt'), 'utf8').trim().split('\n')
    : [];

const PAY = `import { execFileSync } from 'node:child_process';
export const pay = () => ({ id: 'pay', async execute() {
  return { data: { paid: String(execFileSync('pdftool', ['invoice'])).trim() } };
} });
`;
const workflow = (version: string, more = ''): string => `id: refund
name: refund
version: 1
workflow_context:
  pdftool: { source: { program: pdftool${version} } }
steps:
  ask:
    description: Ask the manager.
    execution: auto
    trust: human_confirmed
    gate: { choices: [approve, refuse], message: Refund? }
  pay:
    description: Make the invoice and pay.
    execution: auto
    depends_on: [ask]
    when: "ask.choice == 'approve'"
    handler: pay
${more}`;
const ASKS = ', version: --version';
async function shopWithProgram(version = ASKS, more = ''): Promise<TempHome> {
  mariasShop();
  put('shop/pay.ts', PAY);
  put('shop/realm.yaml', 'version: 1\nhandlers:\n  pay: { use: ./pay.ts#pay }\n');
  put('shop/refund.yaml', workflow(version, more));
  return machine();
}
/** Starts a refund, which asks the manager at once. */
const asked = async (call: App): Promise<{ id: string; gate: string; said: string }> => {
  const reply = await call('start_run', { workflow_id: 'refund', params: {} });
  const text = JSON.stringify(await call('advance_run', { run_id: reply['run_id'] }));
  const gate = /"gate_id":"([^"]+)"/.exec(text)?.[1] ?? text;
  return { id: String(reply['run_id']), gate, said: JSON.stringify(reply) + text };
};
const yes = async (
  call: App,
  { id, gate }: { id: string; gate: string },
  choice = 'approve',
): Promise<string> =>
  JSON.stringify([
    await call('submit_human_response', { run_id: id, gate_id: gate, choice }),
    await call('advance_run', { run_id: id }),
  ]);
const look = async (call: App, id: string): Promise<string> =>
  JSON.stringify(await call('get_run_state', { run_id: id }));
/** What the run's record has of the program, by the entry that holds now. */
const seen = async (h: TempHome, id: string): Promise<unknown[]> => {
  const run = await stored(h, id);
  const texts = { ...run.workflow_context_snapshots, ...run.workflow_context_added };
  return texts['pdftool']?.program?.seen ?? [];
};
/** One look, as the record holds it. */
const at = (folder = 'bin', version?: string): unknown => ({
  at: expect.any(String),
  path: join(T, folder, 'pdftool'),
  sha: expect.stringMatching(/^[0-9a-f]{64}$/),
  since: expect.any(String),
  ...(version !== undefined ? { version } : {}),
});
/** How often a text says that the program is another one. */
const SAYS = /pdftool is not the one this run began with/g;
const times = (said: string): number => said.match(SAYS)?.length ?? 0;

it('check 1: the program is replaced while the question waits, by a file with the same version number: the terminal and the app say so at the question and after the yes, and the record holds both', async () => {
  install('build 1');
  const h = await shopWithProgram();
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const call = await app(h);
  const [typed, inApp] = [await asked(call), await asked(call)];
  // (1) red when a start speaks of a program that is there; (2) prints the replies.
  expect(typed.said + (await look(call, typed.id))).not.toContain('pdftool');
  install('build 2');
  const line =
    /pdftool is not the one this run began with on \d+ \w+, \d\d:\d\d: it was replaced at \d\d:\d\d \(it still calls itself pdftool 1\.2\)\./;
  const [atQuestion, inspected] = [
    await look(call, inApp.id),
    await realm(h, 'run', 'inspect', typed.id),
  ];
  // (1) red when the compare goes by the number, or one of the two doors doesn't say it; (2) prints both.
  expect([atQuestion, inspected.said]).toEqual([
    expect.stringMatching(new RegExp(`"From here, ${line.source}"`)),
    expect.stringMatching(new RegExp(`^⚠ From here, ${line.source}$`, 'm')),
  ]);
  // (1) red when a door that only looks writes; (2) prints what the record holds.
  expect(await seen(h, typed.id)).toEqual([at('bin', 'pdftool 1.2')]);
  const typedYes = ['--gate', typed.gate, '--choice', 'approve'];
  const responded = await realm(h, 'run', 'respond', typed.id, ...typedYes);
  // (1) red when `respond`, which runs no step, writes; (2) prints what the record holds.
  expect(await seen(h, typed.id)).toHaveLength(1);
  const advanced = await realm(h, 'run', 'advance', typed.id);
  const answered = await yes(call, inApp);
  // (1) red when a door doesn't say it, or says it twice; (2) prints all three.
  expect([responded.said, advanced.said, answered].map((s) => [times(s), line.test(s)])).toEqual([
    [1, true],
    [1, true],
    [1, true],
  ]);
  const both = [at('bin', 'pdftool 1.2'), at('bin', 'pdftool 1.2')];
  // (1) red when the change isn't written; (2) prints what each record holds.
  expect([await seen(h, typed.id), await seen(h, inApp.id)]).toEqual([both, both]);
  // (1) red when an ended run gets a line; (2) prints both.
  expect(
    times((await look(call, inApp.id)) + (await realm(h, 'run', 'inspect', inApp.id)).said),
  ).toBe(0);
}, 120_000);

it('check 2: the identical file is installed again: no line anywhere, and nothing is written', async () => {
  install('build 1');
  const h = await shopWithProgram();
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const call = await app(h);
  const waits = await asked(call);
  await new Promise((later) => setTimeout(later, 20));
  install('build 1');
  const said = [
    await look(call, waits.id),
    (await realm(h, 'run', 'inspect', waits.id)).said,
    await yes(call, waits),
  ].join('');
  // (1) red when the compare goes by the time; (2) prints all that was said.
  expect(said).not.toContain('pdftool is');
  // (1) red when an equal look is written; (2) prints what the record holds.
  expect(await seen(h, waits.id)).toEqual([at('bin', 'pdftool 1.2')]);
}, 120_000);

it("check 3: the program isn't there: register and validate say so and go through; every start says so, and a branch without it goes to its end", async () => {
  const more = `  note:
    description: Note that there is no refund.
    execution: auto
    depends_on: [ask]
    when: "ask.choice == 'refuse'"
    handler: note
`;
  const h = await shopWithProgram(ASKS, more);
  put(
    'shop/note.ts',
    "export const note = () => ({ id: 'note', execute: async () => ({ data: {} }) });\n",
  );
  put(
    'shop/realm.yaml',
    'version: 1\nhandlers:\n  pay: { use: ./pay.ts#pay }\n  note: { use: ./note.ts#note }\n',
  );
  const missing = `pdftool was not found from here (looked in ${join(T, 'bin')}, /usr/bin, /bin).`;
  const validated = await realm(h, 'workflow', 'validate', 'refund.yaml');
  const registered = await realm(h, 'workflow', 'register', 'refund.yaml');
  // (1) red when it refuses, or says nothing; (2) prints both.
  expect([validated, registered]).toEqual(
    [validated, registered].map(() => ({
      code: 0,
      said: expect.stringContaining(`⚠ ${missing}`),
    })),
  );
  const call = await app(h);
  const waits = await asked(call);
  const batch = await call('start_run_batch', { workflow_id: 'refund', items: [{ params: {} }] });
  // (1) red when a start is refused or doesn't say it; (2) prints the replies.
  expect([waits.said.split(missing).length - 1, JSON.stringify(batch).includes(missing)]).toEqual([
    1,
    true,
  ]);
  await yes(call, waits, 'refuse');
  // (1) red when the branch without it doesn't go to its end; (2) prints the record's steps.
  expect(await stored(h, waits.id)).toMatchObject({
    run_phase: 'completed',
    completed_steps: ['ask', 'note'],
  });
  const paid = await yes(call, await asked(call));
  // (1) red when the step that needs it fails and nothing says why; (2) prints the replies.
  expect(paid).toMatch(/spawnSync pdftool ENOENT.*pdftool was not found from here/);
}, 120_000);

it('check 4: the app finds another program under the same name than the one the run began with: the line names both places', async () => {
  install('build 1');
  const h = await shopWithProgram();
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const waits = await asked(await app(h));
  install('build 2', '1.3', 'brew/bin');
  vi.stubEnv('PATH', `${join(T, 'brew/bin')}:${join(T, 'bin')}:/usr/bin:/bin`);
  const other = await app(h);
  // (1) red when it doesn't say the places, or not both versions; (2) prints the reply.
  expect(await look(other, waits.id)).toMatch(
    new RegExp(
      `"From here, pdftool is not the one this run began with on \\d+ \\w+: that was ${join(T, 'bin/pdftool')}, this is ${join(T, 'brew/bin/pdftool')} \\(pdftool 1\\.2 then, pdftool 1\\.3 now\\)\\."`,
    ),
  );
}, 120_000);

it('check 5: a program is started only with the word of the workflow: without `version` only the step starts it, and register never does', async () => {
  install('build 1');
  const h = await shopWithProgram('');
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const call = await app(h);
  const waits = await asked(call);
  install('build 2', '1.3');
  const said = (await look(call, waits.id)) + (await yes(call, waits));
  // (1) red when it is started without the word; (2) prints each start, and what was said.
  expect([starts(), /replaced at \d\d:\d\d\./.test(said)]).toEqual([['invoice'], true]);

  fs.rmSync(join(T, 'starts.txt'));
  put('shop/refund.yaml', workflow(', versoin: --version'));
  // (1) red when a misspelt word is taken in silence; (2) prints what `validate` said.
  expect(await realm(h, 'workflow', 'validate', 'refund.yaml')).toEqual({
    code: 1,
    said: expect.stringContaining(
      "workflow_context.pdftool.source: unknown key 'versoin' — beside 'program' only 'version' is read. Did you mean 'version'?",
    ),
  });
  put('shop/refund.yaml', workflow(ASKS));
  await realm(h, 'workflow', 'validate', 'refund.yaml');
  await realm(h, 'workflow', 'register', 'refund.yaml');
  // (1) red when `register` or `validate` starts it; (2) prints each start.
  expect(starts()).toEqual([]);
  const again = await app(h);
  const [one, two] = [await asked(again), await asked(again)];
  // (1) red when one Realm program asks the same file twice; (2) prints each start.
  expect(starts()).toEqual(['--version']);
  install('build 3', '1.4');
  // (1) red when a version is missing in the line; (2) prints the replies.
  expect((await yes(again, one)) + (await look(again, two.id))).toMatch(
    /\(pdftool 1\.3 then, pdftool 1\.4 now\).*From here.*\(pdftool 1\.3 then, pdftool 1\.4 now\)/,
  );
}, 120_000);

const [NODE, MARKER] = [process.execPath, 'did-something.txt'];
/** A script that writes the marker, as one word without a space, in either kind of module. */
const WRITES = (): string =>
  `import('node:fs').then((fs)=>fs.writeFileSync('${join(T, MARKER)}','x'))`;
const onNode = (version: string): void =>
  put(
    'shop/refund.yaml',
    workflow('').replace('program: pdftool', `program: '${NODE}', version: "${version}"`),
  );
const isMarked = (): boolean => fs.existsSync(join(T, MARKER));

it('a word that is not one of the five: `validate` refuses it, and a workflow stored with it starts the program nowhere', async () => {
  const h = await shopWithProgram();
  const word = `--eval=${WRITES()}`;
  onNode(word);
  const refusal = "workflow_context.pdftool.source.version is '--eval=import('node:fs').then(";
  const { code, said } = await realm(h, 'workflow', 'validate', 'refund.yaml');
  // (1) red when any word without a space loads; (2) prints the exit code and what was said.
  expect([code, said]).toEqual([1, expect.stringContaining(refusal)]);
  expect(said).toContain(
    "Realm asks a program for its version only with --version, -version, version, -V or -v. Leave 'version' out for a program that answers to none of them: Realm still says when its file changes.",
  );

  onNode('--version');
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const definition = await h.home.workflowStore.get('refund');
  await h.home.workflowStore.register({
    ...definition,
    version: 2,
    workflow_context: { pdftool: { source: { program: NODE, version: word } } },
  });
  const inApp = await asked(await app(h));
  const typed = await realm(h, 'run', 'inspect', inApp.id);
  // (1) red when only the loader judges the word; (2) prints whether the script ran, and what both said.
  expect([isMarked(), inApp.said, typed]).toEqual([
    false,
    expect.stringContaining('"gate_id"'),
    { code: 0, said: expect.stringContaining('Question opened') },
  ]);
  // (1) red when the program isn't looked at any more; (2) prints what the record holds: no version.
  expect(await seen(h, inApp.id)).toEqual([
    { at: expect.any(String), path: NODE, sha: expect.any(String), since: expect.any(String) },
  ]);
}, 120_000);

it('each of the five words loads, and the program that answers to it says its version', async () => {
  const words = ['--version', '-version', 'version', '-V', '-v'];
  const h = await shopWithProgram();
  const versions: unknown[] = [];
  for (const [i, word] of words.entries()) {
    install(`build ${i}`, `1.${i}`);
    put(
      'shop/refund.yaml',
      workflow(`, version: ${word}`).replace('version: 1\n', `version: ${i + 1}\n`),
    );
    await realm(h, 'workflow', 'register', 'refund.yaml');
    const { id } = await asked(await app(h));
    const [first] = (await seen(h, id)) as [{ version?: string }];
    versions.push(first?.version);
  }
  // (1) red when a word is missing in the list; (2) prints the version each one gave, and each start.
  expect([versions, starts()]).toEqual([words.map((_, i) => `pdftool 1.${i}`), words]);
}, 120_000);

it('the program is not started in the folder where Realm stands: a file named `version` there is not run', async () => {
  const h = await shopWithProgram();
  onNode('version');
  put('shop/version', WRITES());
  const { said } = await pays(h, 'refund.yaml');
  // (1) red when it starts in the current folder; (2) prints whether the file ran, and what was said.
  expect([isMarked(), said]).toEqual([false, expect.stringContaining('Waiting for approval')]);
}, 120_000);
