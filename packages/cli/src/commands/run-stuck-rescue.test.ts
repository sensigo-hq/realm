// run-stuck-rescue.test.ts — a run that cannot go on because its workflow has a mistake, brought to its
// end by the commands Realm prints, run in the order it prints them; and what registering says about
// the runs it leaves on an earlier version. The real commands on a real home.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { advanceRun, ExtensionRegistry, type RunRecord } from '@sensigo/realm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keepProjectCode } from '../extensions/keep-project-code.js';
import { versionOfRun } from '../test-support/run-version.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { registerCommand } from './register.js';
import { resumeCommand } from './resume.js';
import { runAdvanceCommand } from './run-advance.js';
import { runMoveCommand } from './run-move.js';

let h: TempHome & { readonly root: string };
let said: string[];
const EXITED = new Error('exited');
beforeEach(async () => {
  h = await makeTempHome();
  said = [];
  for (const way of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, way).mockImplementation((...words) => void said.push(words.join(' ')));
  // A command that did not finish the run ends with exit code 1.
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw EXITED;
  });
  vi.stubEnv('HOME', h.root);
  vi.stubEnv('NO_COLOR', '1');
  writeFileSync(join(h.root, 'package.json'), '{ "type": "module" }\n');
});
afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await h.cleanup();
});

const COMMANDS: Record<string, Command> = {
  'workflow register': registerCommand,
  'run move': runMoveCommand,
  'run advance': runAdvanceCommand,
  'run resume': resumeCommand,
};
/** Runs one command line as it is printed; what it said, line by line. */
async function realm(line: string): Promise<string[]> {
  const [group, name, ...args] = line.replace(/^realm /, '').split(' ');
  said = [];
  await COMMANDS[`${group} ${name}`]!.parseAsync(args, { from: 'user' }).catch((err: unknown) => {
    if (err !== EXITED) throw err;
  });
  return said.join('\n').split('\n');
}

const CODE = `export default { handlers: {
  pay: { id: 'pay', execute: async () => ({ data: { paid: true } }) },
  bank: { id: 'bank', execute: async (_input, ctx) => {
    if (ctx.config?.currency !== 'EUR') throw new Error('no such currency');
    return { data: { paid: true } };
  } },
} };
`;
/** Writes the refund workflow with this as its `pay` step. */
function write(pay: string, more = ''): void {
  mkdirSync(join(h.root, 'refund'), { recursive: true });
  writeFileSync(join(h.root, 'refund', 'code.mjs'), CODE);
  writeFileSync(
    join(h.root, 'refund', 'workflow.yaml'),
    `id: refund\nname: refund\nversion: 1\nextensions: ./code.mjs\nsteps:\n  pay:\n    description: Pay Maria.\n    execution: auto\n${pay}${more}`,
  );
}
const REGISTER = (): string => `realm workflow register ${join(h.root, 'refund')}`;
const start = async (params = {}): Promise<string> => {
  const definition = await h.home.workflowStore.get('refund');
  // As a run that is started for real: it names the code its project has now.
  const projectCode = (await keepProjectCode(definition, undefined))!;
  const made = { workflowId: 'refund', workflowVersion: 1, params, definition, projectCode };
  return (await h.home.runStore.create(made)).record.id;
};
const read = async (id: string): Promise<RunRecord> => (await h.home.runStore.get(id)).record;

/** Corrects the workflow, registers it, and runs the commands of the one line that says to. */
async function follow(lines: string[], corrected: string): Promise<string[]> {
  const ways = lines.filter((line) => /regist\w+ (it|the workflow) again/.test(line));
  // (1) red when no line, or more than one, tells the person what to do; (2) prints them.
  expect(ways).toHaveLength(1);
  const commands = ways[0]!
    .split(' — or end it')[0]!
    .match(/realm run (?:move \S+ --force|advance \S+)/g)!;
  write(corrected);
  await realm(REGISTER());
  for (const command of commands) await realm(command);
  return commands;
}

it('check 1a: a step whose input_schema is wrong: corrected, then the printed commands bring the run to its end', async () => {
  const step = (type: string) =>
    `    handler: pay\n    input_map: { amount: run.params.amount }\n    input_schema:\n      type: object\n      properties:\n        amount: { type: ${type} }\n`;
  write(step('string'));
  await realm(REGISTER());
  const id = await start({ amount: 50 });
  const commands = await follow(await realm(`realm run advance ${id}`), step('number'));
  // (1) red when the way out leaves the move out (the run stays on the wrong schema); (2) prints the
  // commands that were printed and the run's phase.
  expect({ commands, phase: (await read(id)).run_phase }).toEqual({
    commands: [`realm run move ${id} --force`, `realm run advance ${id}`],
    phase: 'completed',
  });
});

it('check 1b: a step that names the wrong handler: the printed commands bring the run to its end, and the move drops the record of the missing handler only when the new version names another', async () => {
  const step = (handler: string) => `    handler: ${handler}\n`;
  write(step('pya'));
  await realm(REGISTER());
  const [id, other] = [await start(), await start()];
  // As a driver does that tries the step: the run records that the handler was missing.
  for (const run of [id, other])
    await advanceRun(h.home.runStore, await versionOfRun(h.home, run), {
      runId: run,
      registry: new ExtensionRegistry(),
    });
  const printed = await realm(`realm run advance ${id}`);
  const blocked = async (run: string) => Object.keys((await read(run)).capability_blocks ?? {});
  // (1) red when the fixture's step is not blocked, as the rest of the test needs; (2) prints the runs.
  expect([await blocked(id), await blocked(other)]).toEqual([['pay'], ['pay']]);

  // A version that still names the missing handler: what the run recorded is still true.
  write(step('pya'), '  note: { description: Note it., execution: agent, depends_on: [pay] }\n');
  await realm(REGISTER());
  await realm(`realm run move ${other} --force`);
  const kept = await blocked(other);
  // A version that names a handler the project has: it is not.
  write(step('pay'));
  await realm(REGISTER());
  const moved = await realm(`realm run move ${other} --force`);
  // (1) red when a move drops every record (kept: []), or none (gone: ['pay'], and the move's last
  // line says the step cannot run); (2) prints all three.
  expect({ kept, gone: await blocked(other), next: moved.at(-1) }).toEqual({
    kept: ['pay'],
    gone: [],
    next: `The engine still owes 'pay' — to run it: realm run advance ${other}`,
  });

  const commands = await follow(printed, step('pay'));
  // (1) red when a blocked step's lines say nothing of a wrong name, or leave the move out; (2)
  // prints the commands that were printed and the run's phase.
  expect({ commands, phase: (await read(id)).run_phase }).toEqual({
    commands: [`realm run move ${id} --force`, `realm run advance ${id}`],
    phase: 'completed',
  });
});

it('check 1c: a failed step: resume names the move when a newer version is registered, and says nothing on the newest', async () => {
  const step = (currency: string) => `    handler: bank\n    config: { currency: ${currency} }\n`;
  write(step('EURO'));
  await realm(REGISTER());
  const id = await start();
  await realm(`realm run advance ${id}`);
  const onNewest = await realm(`realm run resume ${id} --from pay`);
  await realm(`realm run advance ${id}`);
  write(step('EUR'));
  await realm(REGISTER());
  const behind = await realm(`realm run resume ${id} --from pay`);
  const line = `It goes on with an earlier version of refund. To use the newest: realm run move ${id} --force`;
  // (1) red when resume says nothing with a newer version registered, or says it on the newest
  // one; (2) prints the second line of both.
  expect([onNewest.includes(line), behind[1]]).toEqual([false, line]);

  await realm(`realm run move ${id} --force`);
  await realm(`realm run advance ${id}`);
  // (1) red when the run goes on with the version it failed on; (2) prints the phase.
  expect((await read(id)).run_phase).toBe('completed');
});

it('check 3: registering says how many open runs stay on an earlier version: three, one, none; a failed run is not counted, and the same text again says nothing', async () => {
  const step = (currency: string) => `    handler: bank\n    config: { currency: ${currency} }\n`;
  const stay = (lines: string[]) => lines.filter((line) => line.includes('earlier version'));
  write(step('EURO'));
  const none = stay(await realm(REGISTER()));
  const ids = [await start(), await start(), await start(), await start()];
  await realm(`realm run advance ${ids[3]}`);
  write(step('EUR'));
  const three = stay(await realm(REGISTER()));
  const again = stay(await realm(REGISTER()));
  for (const id of ids.slice(0, 2)) await realm(`realm run move ${id} --force`);
  for (const id of ids.slice(0, 2)) await realm(`realm run advance ${id}`);
  write(step('EUR'), '  note: { description: Note it., execution: agent, depends_on: [pay] }\n');
  const one = stay(await realm(REGISTER()));
  // (1) red when nothing is said, the failed run is counted (4 and 2), the same text says it again,
  // or one run reads as several; (2) prints the lines of all four.
  expect({ none, three, again, one }).toEqual({
    none: [],
    three: [
      '3 open runs stay on an earlier version, the latest changed today. See what moving them would change: realm run move --workflow refund',
    ],
    again: [],
    one: [
      '1 open run stays on an earlier version, changed today. See what moving it would change: realm run move --workflow refund',
    ],
  });
});

it('registering a new version of a workflow with a trigger says to restart a realm listen that is running; nothing is said when that changes nothing', async () => {
  const TRIGGER = `trigger:
  type: webhook
  path: /refund
  auth: { mode: none }
  dedup: { id_from: body.id }
  params_map: { order: body.order }
params_schema: { type: object, properties: { order: { type: string } } }
`;
  const PAY = '    handler: pay\n';
  const finance = (id: string, more = '') =>
    `  ${id}: { description: Ask finance., execution: agent, depends_on: [pay]${more} }\n`;
  /** Writes each text in `folder`, registers it, and gives what each registering said of listen. */
  const say = async (folder: string, ...files: [string, string?][]): Promise<string[][]> => {
    const answers: string[][] = [];
    for (const [more, flag] of files) {
      write(PAY, more);
      const dir = join(h.root, folder);
      if (folder !== 'refund') cpSync(join(h.root, 'refund'), dir, { recursive: true });
      const lines = await realm(`realm workflow register ${dir}${flag ?? ''}`);
      answers.push(lines.filter((line) => line.includes('realm listen that')));
    }
    return answers;
  };
  const one = finance('one') + TRIGGER;
  const two = finance('two') + TRIGGER;

  const [first, newText, sameAgain] = await say('refund', [one], [two], [two]);
  const [newFolder] = await say('refund-copy', [two]);
  const [refused] = await say('refund-copy', [`${finance('three')}${TRIGGER}no_such_field: 1\n`]);
  const why = [said.join('\n')];
  const [strict] = await say('refund-copy', [
    finance('three', ', model: nobody_named_it') + TRIGGER,
    ' --strict',
  ]);
  why.push(said.join('\n'));
  const [, noTrigger] = await say('refund', [finance('four')], [finance('five')]);
  const [, toFollow, follows, fromFollow] = await say(
    'refund',
    [one],
    [`${one}open_runs: follow\n`],
    [`${two}open_runs: follow\n`],
    [two],
  );
  const line =
    'A realm listen that is already running starts new runs on the version it read at its start. Restart it, so that they use this one.';
  // (1) red when the line is missing, or when one part of its condition is taken out: the trigger,
  // `open_runs` in the new copy or in the one before, a copy before this one, another version than
  // that one; (2) prints the lines of each.
  expect({
    newText,
    newFolder,
    toFollow,
    fromFollow,
    sameAgain,
    first,
    noTrigger,
    follows,
    refused,
    strict,
  }).toEqual({
    newText: [line],
    newFolder: [line],
    toFollow: [line],
    fromFollow: [line],
    sameAgain: [],
    first: [],
    noTrigger: [],
    follows: [],
    refused: [],
    strict: [],
  });
  // (1) red when those two were registered, or refused for another reason; (2) prints what they said.
  expect(why).toEqual([
    expect.stringContaining('no_such_field'),
    expect.stringContaining('refusing to register due to --strict'),
  ]);
  expect(why.join()).not.toContain('Registered:');
});
