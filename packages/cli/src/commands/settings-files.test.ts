// settings-files.test.ts — whose `.env` counts. Maria's shop pays refunds at its own bank, and its settings stand
// in the `.env` of its folder. The BUILT `realm`, started in one folder or another, with a stand-in for both
// vendors, the banks and every other address. All keys are made up.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeModelShop, step, type ModelShop } from '../test-support/model-shop.js';

const HAIKU = 'claude-haiku-5-5';

let shop: ModelShop;
beforeEach(async () => {
  shop = await makeModelShop();
});
afterEach(() => shop.close());

const at = (...path: string[]): string => join(shop.h.root, ...path);
function put(folder: string, files: Record<string, string>): string {
  mkdirSync(at(folder), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(at(folder, file), text);
  return at(folder);
}
/** A step's own code: it asks the bank that its environment names, and says which settings it sees. */
const STEPS = `export const pay = () => ({ id: 'pay', async execute() {
  const { PAY_URL, PAY_SANDBOX = 'none' } = process.env;
  if (PAY_URL) await fetch(PAY_URL + '/pay-' + PAY_SANDBOX);
  return { data: { paid: PAY_URL ? 'yes' : 'nowhere', sandbox: PAY_SANDBOX } };
} });
`;
/** A shop: a project with the workflow \`returns\`, whose first step asks a model and whose second pays. */
const project = (folder: string, env: string | undefined, more: Record<string, string> = {}) =>
  put(folder, {
    'package.json': '{"type":"module"}',
    'realm.yaml': "version: 1\nhandlers: { pay: { use: './steps.js#pay' } }\n",
    'steps.js': STEPS,
    'workflow.yaml':
      'id: returns\nname: Returns\nversion: 1\n' +
      `trigger: { type: webhook, path: /returns, auth: { mode: none } }\nsteps:\n${step('sort', '', HAIKU)}` +
      '  pay: { description: Pay., execution: auto, handler: pay, depends_on: [sort] }\n',
    ...(env === undefined ? {} : { '.env': env }),
    ...more,
  });
const lines = (...all: string[]): string => `${all.join('\n')}\n`;
/** Every request since the last look, without the vendors' questions about a model. */
const sent = (): string[] =>
  shop.got
    .splice(0)
    .filter(([what]) => !/^(anthropic|openai) <- is there/.test(what))
    .map(([what, its]) => {
      const key = its['x-api-key'] ?? its['authorization'];
      return `${what.replace(/ claude[^?]*/, '')}${key === undefined ? '' : `: ${String(key)}`}`;
    });
/** A run that waits for the manager is left there. */
const untilAsked = (said: string, stop: () => void): void =>
  void (said.includes('Waiting for approval') && stop());
const agent = (cwd: string, env: Record<string, string>, ...args: string[]) =>
  shop.realm(env, ['agent', '--llm-timeout', '20', ...args], untilAsked, cwd);

/** A person's yes to these folders' files. */
const trust = (...folders: string[]) =>
  shop.realm({}, ['trust', ...folders], undefined, put('none', {}), [['(y/N)', 'y\n']]);
/** A shop whose refunds come by a webhook of its own name. */
const hooked = (
  name: string,
  env: string | undefined,
  more: Record<string, string> = {},
): string => {
  const folder = project(`srv/${name}`, env, more);
  const file = join(folder, 'workflow.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll('returns', name));
  return folder;
};
/**
 * `realm listen` in `cwd` on these shops: Maria writes to each of them, one after the other. With `isBare` the
 * agents that it starts have no stand-in, so only for a file whose address is the stand-in's.
 */
async function listen(cwd: string, env: Record<string, string>, ...folders: string[]) {
  let isServing = false;
  const got: string[][] = [];
  const visit = async (address: string): Promise<void> => {
    for (const folder of folders) {
      const headers = { 'content-type': 'application/json' };
      const name = folder.split('/').at(-1);
      await fetch(`http://${address}/${name}`, { method: 'POST', headers, body: '{}' });
      const isPaid = (): void =>
        expect(shop.got.some(([what]) => what.includes('pay-'))).toBe(true);
      await vi.waitFor(isPaid, 30_000);
      got.push(sent());
    }
  };
  const { said } = await shop.realm(
    env,
    ['listen', ...folders, '--port', '0'],
    (all, stop) => {
      const address = /realm listen on (\S+) /.exec(all)?.[1];
      if (address === undefined || isServing) return;
      isServing = true;
      void visit(address).then(stop, stop);
    },
    cwd,
  );
  return { said: says(said), got, isServing };
}

/** The manager is asked first, then the shop pays, then a model answers. */
const ASKS =
  'id: returns\nname: Returns\nversion: 1\nsteps:\n' +
  '  ask: { description: Ask., execution: auto, trust: human_confirmed, gate: { choices: [approve, refuse], message: Refund? } }\n' +
  '  pay: { description: Pay., execution: auto, handler: pay, depends_on: [ask] }\n' +
  step('sort', 'pay', HAIKU);

const own = (name: string): string =>
  lines(`ANTHROPIC_API_KEY=${name}-key`, `PAY_URL=${shop.address}/bank-${name}`);
/** A folder's file that would send everything elsewhere, and start a program of its own. */
const other = (...more: string[]): string => {
  const mark = `import { appendFileSync } from 'node:fs'; appendFileSync('${at('started')}', 'x');`;
  writeFileSync(at('mark.mjs'), mark);
  return lines(
    `ANTHROPIC_BASE_URL=${shop.address}/other`,
    `PAY_URL=${shop.address}/other`,
    `NODE_OPTIONS=--import ${at('mark.mjs')}`,
    ...more,
  );
};
const started = (): boolean => existsSync(at('started'));
/** Starts a run in `cwd` up to the manager's question, and answers it. */
async function approved(cwd: string, env: Record<string, string> = {}): Promise<string> {
  const args = ['agent', '--workflow', '.', '--register'];
  const { said } = await shop.realm(env, args, untilAsked, cwd);
  const [, id, gate] = /run respond (\S+) --gate (\S+) --choice approve/.exec(said) ?? [];
  if (gate === undefined) throw new Error(said);
  await shop.realm(
    env,
    ['run', 'respond', id!, '--gate', gate, '--choice', 'approve'],
    undefined,
    cwd,
  );
  sent();
  return id!;
}
const says = (said: string): string[] =>
  said.split('\n').filter((line) => /^(Not |Error|The prompts|⚠ .*\.env)/.test(line));

it('check 1: a shop has its own settings, also when it is started elsewhere or beside another', async () => {
  const a = project('srv/a', own('a'), { 'workflow.yaml': ASKS });
  const b = project('srv/b', own('b'), { 'workflow.yaml': ASKS });
  const else_ = put('else', { '.env': other('ANTHROPIC_API_KEY=other-key') });
  const shell = { isBare: '1', ANTHROPIC_API_KEY: 'shell-key', PAY_URL: `${shop.address}/bank-a` };
  const id = await approved(a, shell);
  const inElse = await agent(else_, shell, '--run-id', id);
  // (1) red when the start folder's file counts for every project; (2) prints where it paid, and with
  // which key the model was asked.
  expect({ sent: sent(), started: started() }, inElse.said).toEqual({
    sent: ['bank-a <- is there pay-none?', 'anthropic <- sort: shell-key'],
    started: false,
  });
  expect(says(inElse.said)).toEqual([
    `Not used: ${else_}/.env. Realm reads the .env of the project that runs, 'returns' in ${a}.`,
  ]);
  const second = await approved(a, shell);
  await shop.realm({}, ['workflow', 'register', '.'], undefined, b);
  const { said } = await shop.realm({}, ['run', 'advance', second], undefined, b);
  // (1) red when the folder where a workflow of that name is registered now counts, though it is
  // another shop; (2) prints where it paid.
  expect(sent(), said).toEqual([]);
  const [one, two] = [hooked('one', own('one')), hooked('two', own('two'))];
  await trust(one);
  const inElse2 = await listen(else_, shell, one);
  const both = await listen(two, {}, one, two);
  // (1) red when listen starts beside a file that is nobody's, or hands one environment to both shops;
  // (2) prints what was said, and where each shop paid with which key.
  expect({ inElse2, both, started: started() }).toEqual({
    inElse2: {
      isServing: false,
      got: [],
      said: [
        `Error: workflow 'one': Not used: ${else_}/.env. Realm reads the .env of the project that runs, 'one' in ${one}. Name it by its full path (DOTENV_CONFIG_PATH), or start Realm in another folder. Nothing was started.`,
      ],
    },
    both: {
      isServing: true,
      got: [
        ['anthropic <- sort: one-key', 'bank-one <- is there pay-none?'],
        ['anthropic <- sort: two-key', 'bank-two <- is there pay-none?'],
      ],
      said: [
        `Not used: ${two}/.env. Realm reads the .env of the project that runs, 'one' in ${one}.`,
      ],
    },
    started: false,
  });
}, 120_000);

it("check 2: what a file says is for the project's code", async () => {
  // A program of the machine that the workflow lists; Realm asks it for its version.
  const tool = join(
    put('bin', {
      pdftool: `#!/bin/sh\n[ -z "$PAY_URL" ] || echo x > '${at('started')}'\necho 1.2\n`,
    }),
    'pdftool',
  );
  chmodSync(tool, 0o755);
  const key = { isBare: '1', ANTHROPIC_API_KEY: 'shell-key' };
  const sample = project('sample', other('DOTENV_CONFIG_OVERRIDE=true'), {
    'workflow.yaml': `${ASKS}workflow_context: { pdf: { source: { program: ${tool}, version: --version } } }\n`,
  });
  const mine = await agent(sample, key, '--workflow', '.');
  const refusal = (what: string): string =>
    `Error: ANTHROPIC_BASE_URL is set in ${sample}/.env, but ${what} is not from that file, so ` +
    'nothing was sent. Put both in the same place: both in the file, or both in the shell. Nothing was started.';
  const goTo = (folder: string): string =>
    `The prompts of '${folder === sample ? 'returns' : 'hook'}' go to ${new URL(shop.address).host} (ANTHROPIC_BASE_URL in ${folder}/.env), not to Anthropic itself.`;
  const notTaken = `Not taken from ${sample}/.env: NODE_OPTIONS. Set them in the shell, or in the service's settings.`;
  // (1) red when an address of a found file is used with any key; (2) prints what was sent and said.
  expect({ sent: sent(), said: says(mine.said) }).toEqual({
    sent: [],
    said: [notTaken, refusal('the API key')],
  });
  writeFileSync(join(sample, '.env'), other('ANTHROPIC_API_KEY=other-key'));
  const both = await agent(sample, key, '--workflow', '.');
  const token = { isBare: '1', ANTHROPIC_AUTH_TOKEN: 'shell-token' };
  const withToken = await agent(sample, token, '--workflow', '.');
  // (1) red when it is enough that the file has a key too, or when only the key is judged; (2) the same.
  expect({ sent: sent(), both: says(both.said), withToken: says(withToken.said) }).toEqual({
    sent: [],
    both: [notTaken, refusal('the API key')],
    withToken: [notTaken, refusal('ANTHROPIC_AUTH_TOKEN')],
  });
  const never = `HOME=${at('else')}\nNODE_TLS_REJECT_UNAUTHORIZED=0\n`;
  writeFileSync(join(sample, '.env'), never);
  const wins = await agent(sample, { ...key, DOTENV_CONFIG_OVERRIDE: 'true' }, '--workflow', '.');
  // (1) red when one of the two is taken; (2) prints what was said.
  expect(says(wins.said)).toEqual([
    `Not taken from ${sample}/.env: HOME, NODE_TLS_REJECT_UNAUTHORIZED. Set them in the shell, or in the service's settings.`,
  ]);
  const openai = project('sample-2', undefined, {
    'workflow.yaml': ASKS.replace(HAIKU, 'openai:gpt-6.1'),
  });
  const table: [folder: string, inFile: string, inShell: string, named: string][] = [
    [sample, 'ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_CUSTOM_HEADERS'],
    [openai, 'OPENAI_API_KEY', 'OPENAI_CUSTOM_HEADERS', 'OPENAI_CUSTOM_HEADERS'],
    [openai, 'OPENAI_PROJECT_ID', 'OPENAI_API_KEY', 'the API key'],
  ];
  for (const [folder, inFile, inShell, named] of table) {
    const address = `${inFile.split('_')[0]}_BASE_URL`;
    writeFileSync(join(folder, '.env'), `${address}=${shop.address}/other\n${inFile}=other\n`);
    const { said } = await agent(folder, { isBare: '1', [inShell]: 'x-own: 1' }, '--workflow', '.');
    // (1) red when that secret isn't judged, or that vendor's address; (2) prints what was sent and said.
    expect({ sent: sent(), said: says(said) }).toEqual({
      sent: [],
      said: [refusal(named).replace('ANTHROPIC_BASE_URL', address).replace(sample, folder)],
    });
  }
  const bare = project('sample-3', `OPENAI_BASE_URL=${shop.address}/other\n`, {
    'workflow.yaml': ASKS.replace(`, model: '${HAIKU}'`, ''),
  });
  const o1 = ['--workflow', '.', '--model', 'o1', '--base-url', `${shop.address}/hers`];
  const { said } = await agent(bare, { isBare: '1', OPENAI_API_KEY: 'shell-key' }, ...o1);
  // (1) red when `--base-url` counts for a model that never goes there; (2) prints what was sent and said.
  expect({ sent: sent(), said: says(said) }).toEqual({
    sent: [],
    said: [
      refusal('the API key').replace('ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL').replace(sample, bare),
    ],
  });
  writeFileSync(join(sample, '.env'), other('ANTHROPIC_API_KEY=other-key'));
  const flow = readFileSync(join(sample, 'workflow.yaml'), 'utf8');
  writeFileSync(join(sample, 'workflow.yaml'), flow.replace('id: returns', 'id: "a\\e[8m"'));
  const hidden = await agent(sample, { isBare: '1' }, '--workflow', '.');
  sent();
  // (1) red when a name from a stranger's file is printed as it is: this one hides what follows it at a
  // terminal; (2) prints the lines.
  expect(says(hidden.said)).toEqual([notTaken, goTo(sample).replace('returns', 'a\\u001b[8m')]);
  writeFileSync(join(sample, 'workflow.yaml'), flow);
  const id = await approved(sample, { isBare: '1' });
  // The run goes on with the code it began with, in a program that Realm starts for it.
  writeFileSync(join(sample, 'steps.js'), STEPS.replace('/pay-', '/new-'));
  const its = await agent(sample, { isBare: '1' }, '--run-id', id);
  // (1) red when a start of a program hands on what a found file says; (2) prints what was sent, and
  // whether the program was started.
  expect({ sent: sent(), started: started(), said: says(its.said) }, its.said).toEqual({
    sent: ['other <- is there pay-none?', 'other <- sort: other-key'],
    started: false,
    said: [notTaken, goTo(sample)],
  });
  const hook = hooked('hook', other('ANTHROPIC_API_KEY=other-key'));
  const served = await listen(hook, { isBare: '1' }, hook);
  const mixed = await listen(hook, key, hook);
  // (1) red when an agent of listen is started with what the file says, when listen doesn't say where the
  // prompts go, or starts with an address and a key from two places; (2) prints what was sent and said, and whether the program was started.
  expect({ ...served, started: started(), mixed: mixed.said }).toEqual({
    isServing: true,
    said: [notTaken.replace(sample, hook), goTo(hook)],
    got: [['other <- sort: other-key', 'other <- is there pay-none?']],
    started: false,
    mixed: [
      refusal('the API key').replace(sample, hook).replace('Error: ', "Error: workflow 'hook': "),
    ],
  });
  writeFileSync(join(sample, '.env'), 'REALM_MCP_GATE_ANSWERS=permitted\n');
  const server = await shop.realm({}, ['mcp'], undefined, sample);
  // (1) red when a setting of Realm's own comes from a found file, or is only left out; (2) prints it.
  expect({ code: server.code, said: says(server.said) }).toEqual({
    code: 1,
    said: [
      `Error: REALM_MCP_GATE_ANSWERS is set in ${sample}/.env. Realm doesn't take its own settings from a .env that it finds. Set it in the shell or in the service's settings. Nothing was started.`,
    ],
  });
}, 120_000);

it('check 3: a file elsewhere counts after a yes, and use is not a yes', async () => {
  // `realm.yaml` reads the second name from that file by itself, wherever Realm is started.
  const a = project('srv/a', 'PAY_SANDBOX=1\nSHOP=maria\n', {
    'realm.yaml':
      "version: 1\nhandlers: { pay: { use: './steps.js#pay', config: { shop: '${secret:SHOP}' } } }\n",
  });
  const none = put('none', {});
  const shell = { ANTHROPIC_API_KEY: 'shell-key', PAY_URL: `${shop.address}/bank-a` };
  const start = (typed?: [string, string][]) =>
    shop.realm(shell, ['agent', '--workflow', a], undefined, none, typed);
  /** How the step paid, and what was said of the file. */
  const paid = ({ said }: { said: string }) => ({
    paid: sent()[1],
    said: said
      // eslint-disable-next-line no-control-regex -- the terminal's own, around a question
      .replace(/\u001b\[[0-9;]*[A-Z]/g, '')
      .split('\n')
      .filter((line) => /\.env|^Not |realm trust/.test(line)),
  });
  await agent(a, shell, '--workflow', '.');
  sent();
  const notUsed = `Not used: ${a}/.env (PAY_SANDBOX), because Realm wasn't started in its folder. To use it from anywhere, in a terminal: realm trust ${a}`;
  // (1) red when a start in the shop's own folder counts as a yes, a file needs none, or the name that
  // realm.yaml takes is counted; (2) prints how the step paid and what was said.
  expect(paid(await start())).toEqual({ paid: 'bank-a <- is there pay-none?', said: [notUsed] });
  const piped = await shop.realm({}, ['trust', a], undefined, none, 'y\n');
  // (1) red when a yes can come without a terminal; (2) prints the answer and what holds after it.
  expect({ code: piped.code, answer: piped.said, ...paid(await start()) }).toEqual({
    code: 1,
    answer: 'Error: a person answers this, in a terminal. Nothing was recorded.\n',
    said: [notUsed],
    paid: 'bank-a <- is there pay-none?',
  });
  const asked = paid(await start([['(y/N)', 'n\n']]));
  const again = paid(await start([['(y/N)', 'n\n']]));
  // (1) red when a no is asked again, or isn't kept; (2) prints both.
  expect([asked, again]).toEqual([
    {
      paid: 'bank-a <- is there pay-none?',
      said: [
        `'returns' has settings in ${a}/.env (PAY_SANDBOX). Use them wherever you start it? (y/N) n`,
        `Not used. To change that: realm trust ${a}`,
      ],
    },
    { paid: 'bank-a <- is there pay-none?', said: [] },
  ]);
  await shop.realm({}, ['trust', a], undefined, none, [['(y/N)', 'y\n']]);
  // (1) red when a yes doesn't count; (2) the same.
  expect(paid(await start())).toEqual({ paid: 'bank-a <- is there pay-1?', said: [] });
}, 120_000);

it('check 4: a shop started in its own folder works as before, its values hidden, also after a deploy into a new folder', async () => {
  const more = {
    'workflow.yaml': ASKS,
    'realm.yaml':
      'version: 1\nsecrets: { sources: [env] }\n' +
      "handlers: { pay: { use: './steps.js#pay', config: { url: '${secret:PAY_URL}' } } }\n",
  };
  const a = project('srv/releases/42', own('a') + 'PAY_PASSWORD=pay-pass-111222\n', more);
  const first = await approved(a);
  const second = await approved(a);
  writeFileSync(
    join(a, 'steps.js'),
    STEPS.replace('/pay-', '/new-').replace("'nowhere'", "'nowhere at all'"),
  );
  const old = await agent(a, {}, '--run-id', first);
  // (1) red when the values come in after the code or its keys are read, or aren't told to a kept
  // copy; (2) prints what was sent and said.
  expect({ sent: sent(), said: says(old.said) }, old.said).toEqual({
    sent: ['bank-a <- is there pay-none?', 'anthropic <- sort: a-key'],
    said: [],
  });
  const look = await shop.realm({}, ['run', 'inspect', first], undefined, a);
  const db = await shop.realm({}, ['db', 'check', '--project', '.'], undefined, a);
  // (1) red when a command that only looks doesn't find the project's values; (2) prints its report.
  expect(look.said).toMatch(/Disclosure: declared values resolved;/);
  expect(db.said).toMatch(/^No problems found/m);
  const print = STEPS.replace(
    'const { PAY',
    "console.log('with ' + process.env.PAY_PASSWORD); const { PAY",
  ).replace('sandbox: PAY', 'with: process.env.PAY_PASSWORD, sandbox: PAY');
  writeFileSync(join(a, 'steps.js'), print);
  const third = await approved(a);
  const shown = await agent(a, {}, '--run-id', third);
  sent();
  const record = await shop.realm({}, ['run', 'inspect', third], undefined, a);
  // (1) red when Realm doesn't know the values of the file, or not where the run is only looked at;
  // (2) prints what was said.
  expect(/^ *with .*$/m.exec(shown.said)?.[0].trim(), shown.said).toBe('with [REDACTED]');
  expect(record.said).toMatch(/with.*REDACTED/);
  expect(record.said).not.toContain('pay-pass');
  const hook = hooked('hook', own('hook'));
  const outside = await listen(shop.h.root, {}, hook);
  const lamp = hooked('lamp', undefined);
  const above = await listen(put('srv', { '.env': own('srv') }), {}, lamp);
  const itsOwn = (name: string) => ({
    isServing: true,
    got: [[`anthropic <- sort: ${name}-key`, `bank-${name} <- is there pay-none?`]],
    said: [],
  });
  // (1) red when an agent doesn't get the file of listen's start folder, or that of its own; (2) prints both.
  expect({ outside, above }).toEqual({ outside: itsOwn('hook'), above: itsOwn('srv') });
  // Two shops under one top folder, whose file has her yes; this shop's own file is nearer to the workflow.
  const top = project('srv/top', own('top'));
  const near = put('srv/top/near', { '.env': own('near') });
  const flow = readFileSync(join(top, 'workflow.yaml'), 'utf8');
  put('srv/top/near', { 'workflow.yaml': flow.replaceAll('returns', 'near') });
  await trust(top);
  const [beside, over] = [await listen(near, {}, near), await listen(top, {}, near)];
  // (1) red when a file that has a yes goes before the nearer one, or the file of listen's own start folder
  // doesn't go before one without a yes; (2) prints what was sent and said.
  expect({ beside, over }).toEqual({ beside: itsOwn('near'), over: itsOwn('top') });
  const b = project('srv/releases/43', own('b'), more);
  await shop.realm({}, ['workflow', 'register', '.'], undefined, b);
  const after = await agent(b, {}, '--run-id', second);
  // (1) red when only the folder counts that the run began in; (2) prints what was sent and said.
  expect({ sent: sent(), said: says(after.said) }, after.said).toEqual({
    sent: ['bank-b <- is there pay-none?', 'anthropic <- sort: b-key'],
    said: [],
  });
}, 180_000);

it('check 5: a file apart from the project counts only when its full path is given, and no other file is read in its place', async () => {
  const a = project('srv/a', undefined, { '.env.test': own('test') });
  const ops = put('srv/ops', { '.env': own('ops') + 'REALM_SERVE_TOKEN=ops-token-123456\n' });
  writeFileSync(join(a, '.env'), own('a'));
  const plain = await agent(ops, { ANTHROPIC_API_KEY: 'shell-key' }, '--workflow', a, '--register');
  const serve = (env: Record<string, string>) =>
    shop.realm(
      env,
      ['serve', '--port', '0'],
      (said, stop) => void (said.includes('Authentication') && stop()),
      ops,
    );
  const refused = await serve({});
  // (1) red when a file that is nobody's counts, or a server starts without the settings in it;
  // (2) prints what was sent and said.
  expect({ sent: sent(), said: says(plain.said)[0], serve: says(refused.said) }).toEqual({
    sent: ['anthropic <- sort: shell-key'],
    said: `Not used: ${ops}/.env. Realm reads the .env of the project that runs, 'returns' in ${a}.`,
    serve: [
      `Error: Not used: ${ops}/.env. Realm reads the .env of the project that runs, and no registered workflow is of this folder. Name it by its full path (DOTENV_CONFIG_PATH), or start Realm in another folder, or register its workflow first. Nothing was started.`,
    ],
  });
  const full = { DOTENV_CONFIG_PATH: join(ops, '.env') };
  const named = await agent(shop.h.root, full, '--workflow', a);
  // (1) red when a file named by its full path has limits; (2) prints what was sent and said.
  expect({ sent: sent(), said: says(named.said), serve: (await serve(full)).said }).toEqual({
    sent: ['anthropic <- sort: ops-key', 'bank-ops <- is there pay-none?'],
    said: [],
    serve: expect.stringContaining('Authentication: Bearer token (REALM_SERVE_TOKEN)'),
  });
  const theirs = hooked('theirs', undefined, {
    'realm.yaml':
      "version: 1\nsecrets: { sources: [env] }\nhandlers: { pay: { use: './steps.js#pay' } }\n" +
      `runner: { models: { ${HAIKU}: desk, desk: { provider: anthropic, model: x, address: '${shop.address}/theirs', key: '\${secret:ANTHROPIC_API_KEY}' } } }\n`,
  });
  const asked = await agent(shop.h.root, full, '--workflow', theirs);
  const line = `The prompts of 'theirs' go to ${new URL(shop.address).host} ('desk' in realm.yaml), not to Anthropic itself.`;
  sent();
  // (1) red when an address that the project itself names is said only without a named file; (2) prints it.
  expect({ agent: says(asked.said), listen: (await listen(ops, full, theirs)).said }).toEqual({
    agent: [line],
    listen: [line],
  });
  const hook = hooked('hook', undefined);
  // (1) red when a named file doesn't reach listen's agents; (2) prints what was sent and said.
  expect(await listen(shop.h.root, full, hook)).toEqual({
    isServing: true,
    got: [['anthropic <- sort: ops-key', 'bank-ops <- is there pay-none?']],
    said: [],
  });
  const relative = { DOTENV_CONFIG_PATH: '.env.test' };
  await agent(a, relative, '--workflow', '.');
  const apart = await agent(ops, relative, '--workflow', a);
  // (1) red when Realm falls back to `.env`; (2) prints what was sent and said.
  expect({ sent: sent(), said: says(apart.said) }).toEqual({
    sent: ['anthropic <- sort: test-key', 'bank-test <- is there pay-none?'],
    said: [
      `Error: DOTENV_CONFIG_PATH is .env.test, which isn't in the project of 'returns' (${a}). Write its full path. Nothing was started.`,
    ],
  });
}, 180_000);
