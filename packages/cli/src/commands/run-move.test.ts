// run-move.test.ts — `realm run move`: Maria's refund loses its finance question while the manager is
// asked; runs that do not fit are refused, each for its own reason, and stay as they were; a run with
// nothing left to do ends; a failed run is moved, resumed and finished. The real command on a real home.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunRecord, WorkflowDefinition } from '@sensigo/realm';
import {
  ExtensionRegistry,
  executeChain,
  loadWorkflowFromFile,
  submitHumanResponse,
  workflowVersionOf,
} from '@sensigo/realm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { versionOfRun } from '../test-support/run-version.js';
import { drainCommand } from './drain.js';
import { resumeCommand } from './resume.js';
import { runMoveCommand } from './run-move.js';

let h: TempHome & { readonly root: string };
let said: string[];
beforeEach(async () => {
  h = await makeTempHome();
  said = [];
  for (const way of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, way).mockImplementation((...words) => void said.push(words.join(' ')));
  vi.stubEnv('HOME', h.root);
  vi.stubEnv('NO_COLOR', '1');
  vi.stubEnv('REALM_OPERATOR', 'dana');
  writeFileSync(join(h.root, 'package.json'), '{ "type": "module" }\n');
});
afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await h.cleanup();
});

/** Runs one command; what it printed, line by line, and its exit code. */
async function realm(command: typeof runMoveCommand, ...args: string[]) {
  said = [];
  process.exitCode = 0;
  await command.parseAsync(args, { from: 'user' });
  const code = process.exitCode;
  return { code, said: said.join('\n').split('\n') };
}
const move = (...args: string[]) => realm(runMoveCommand, ...args);

/** An agent step, or with `handler` one the engine runs. */
const step = (name: string, after = '', more = '', handler = ''): string =>
  `  ${name}:\n    description: ${name}\n${after && `    depends_on: [${after}]\n`}${more}` +
  (handler
    ? `    execution: auto\n    handler: ${handler}\n`
    : `    execution: agent\n    prompt: Do ${name}.\n`);
const ask = (name: string, after = '', more = ''): string =>
  `  ${name}:\n    description: ${name}\n    execution: auto\n${after && `    depends_on: [${after}]\n`}${more}` +
  `    trust: human_confirmed\n    gate:\n      choices: [approve, refuse]\n      message: 'Pay Maria?'\n`;

const CODE = `const does = (id, execute) => [id, { id, execute }];
export default { handlers: Object.fromEntries([
  does('desk', async () => ({ data: { closed: true } })),
  does('old_bank', async () => { throw new Error('this address is closed'); }),
]) };
`;
/** Writes a version of workflow `id` and registers it. */
async function register(id: string, steps: string, more = ''): Promise<WorkflowDefinition> {
  const dir = join(h.root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'desk.mjs'), CODE);
  writeFileSync(
    join(dir, 'workflow.yaml'),
    `id: ${id}\nname: ${id}\nversion: 1\nextensions: ./desk.mjs\n${more}steps:\n${steps}`,
  );
  const definition = loadWorkflowFromFile(join(dir, 'workflow.yaml'));
  await h.home.workflowStore.register(definition);
  return definition;
}
const start = async (workflowId: string, params = {}): Promise<string> => {
  const definition = await h.home.workflowStore.get(workflowId);
  const made = { workflowId, workflowVersion: 1, params, definition };
  return (await h.home.runStore.create(made)).record.id;
};
const read = async (id: string): Promise<RunRecord> => (await h.home.runStore.get(id)).record;
const bytes = async (id: string): Promise<string> => JSON.stringify(await read(id));

const registry = new ExtensionRegistry();
for (const [id, fails] of [
  ['desk', false],
  ['old_bank', true],
] as const)
  registry.register('handler', id, {
    id,
    execute: async () => {
      if (fails) throw new Error('this address is closed');
      return { data: { done: true } };
    },
  });
/** Runs `command`, and the engine's own steps after it, by the version the run is held to. */
const does = async (runId: string, command: string): Promise<unknown> =>
  executeChain(h.home.runStore, await versionOfRun(h.home, runId), {
    runId,
    command,
    input: {},
    dispatcher: async () => ({ done: true }),
    registry,
  });

it("check 1: Maria's refund: the preview says finance is not asked and writes nothing; moved, the manager's yes pays", async () => {
  const v1 = await register(
    'refund',
    ask('manager_ok') + ask('finance_ok', 'manager_ok') + step('pay', 'finance_ok'),
  );
  const maria = await start('refund');
  await does(maria, 'manager_ok');
  const v2 = await register('refund', ask('manager_ok') + step('pay', 'manager_ok'));
  const before = await bytes(maria);

  // (1) red when the preview does not compare the steps still to come, or writes; (2) prints both.
  const preview = await move(maria);
  expect(preview).toEqual({
    code: 0,
    said: [
      `Run ${maria} (refund, waiting for an answer to 'manager_ok'):`,
      '  Will not run any more: finance_ok',
      '  Changed, still to come: pay',
      'It fits. Nothing was changed. To move it:',
      `  realm run move ${maria} --force`,
    ],
  });
  expect(await bytes(maria)).toBe(before);

  expect((await move(maria, '--force')).code).toBe(0);
  const gate = (await read(maria)).pending_gate!.gate_id;
  const now = await versionOfRun(h.home, maria);
  await submitHumanResponse(h.home.runStore, now, {
    runId: maria,
    gateId: gate,
    choice: 'approve',
    registry,
  });
  await does(maria, 'pay');
  const end = await read(maria);
  const [one, two] = [workflowVersionOf(v1).hash, workflowVersionOf(v2).hash];
  // (1) red when the move keeps the old text (finance is asked: no `pay`, the old version on it);
  // (2) prints the end, each entry's step and version, and the moves.
  expect({
    phase: end.run_phase,
    entries: end.evidence.map((e) => [e.step_id, e.definition_hash]),
    moves: end.moves?.map(({ from, to, door, by }) => ({ from, to, door, by: by?.by })),
  }).toEqual({
    phase: 'completed',
    entries: [
      ['manager_ok', one],
      ['manager_ok', two],
      ['pay', two],
    ],
    moves: [{ from: one, to: two, door: 'realm_run_move', by: 'dana' }],
  });
});

it('check 2: runs that do not fit are refused, each for its own reason, and stay as they were; the one that fits moves', async () => {
  const at = (word: string) => `    when: "run.params.at == '${word}'"\n`;
  const v1 = await register(
    'payout',
    step('look_up') +
      ask('boss_ok', 'look_up', at('question')) +
      step('pay', 'look_up', at('pay'), 'old_bank') +
      step('charge', 'look_up', at('stop'), 'old_bank') +
      step('note', 'pay', `    trigger_rule: all_done\n${at('pay')}`),
  );
  await register('other', step('look_up'));
  const run = (where: string) => start('payout', { at: where, region: 'eu' });
  const ids = {
    question: await run('question'),
    busy: await run('busy'),
    failedStep: await run('pay'),
    input: await start('payout', { at: 'none' }),
    fits: await run('fits'),
  };
  const [other, failed] = [await start('other'), await run('stop')];
  for (const id of [ids.question, ids.failedStep, failed]) await does(id, 'look_up');
  await h.home.runStore.claimStep(ids.busy, 'look_up', v1);
  await register(
    'payout',
    step('look_up') + step('pay_refund', 'look_up', at('pay')) + step('note', 'pay_refund'),
    'params_schema:\n  type: object\n  properties:\n    at: { type: string }\n    region: { type: string }\n  required: [region]\n',
  );
  await register('other', step('look_up') + step('note', 'look_up'));
  const stay = [ids.question, ids.busy, ids.failedStep, ids.input, other, failed];
  const before = await Promise.all(stay.map(bytes));

  const moved = await move('--workflow', 'payout', '--force');
  const twice = (name: string) =>
    `  '${name}' has already run (it failed), and the newest version doesn't have it but has new steps: pay_refund. ` +
    `If one of them does the same work, moving would do it twice. If '${name}' was renamed, say so: --renamed ${name}=<new name>. If it was really removed: --dropped ${name}`;
  const no = "It doesn't fit the newest version, and nothing was changed:";
  const about = (id: string) => {
    const from = moved.said.findIndex((line) => line.startsWith(`Run ${id} `));
    const to = moved.said.indexOf('', from);
    return moved.said.slice(from, to);
  };
  // (1) red when any one reason is taken out of `misfitReasons`; (2) prints what each run was told.
  expect({
    question: about(ids.question),
    busy: about(ids.busy),
    failedStep: about(ids.failedStep),
    input: about(ids.input),
    fits: about(ids.fits).slice(1, 4),
    last: moved.said.at(-1),
    code: moved.code,
  }).toEqual({
    question: [
      `Run ${ids.question} (payout, waiting for an answer to 'boss_ok'):`,
      no,
      "  'boss_ok' is asking a question now, and the newest version has no such step. If 'boss_ok' was renamed, say so: --renamed boss_ok=<new name>",
    ],
    busy: [
      `Run ${ids.busy} (payout, running):`,
      no,
      "  'look_up' is being worked on now. Wait until it is done.",
    ],
    failedStep: [`Run ${ids.failedStep} (payout, running):`, no, twice('pay')],
    input: [
      `Run ${ids.input} (payout, running):`,
      no,
      "  The newest version needs an input this run wasn't given: (root) must have required property 'region'.",
    ],
    // (1) also red when a step is promised that its condition can still skip.
    fits: [
      '  Will not run any more: boss_ok, pay, charge',
      '  Will run now: pay_refund (only if its condition holds)',
      '  Changed, still to come: note',
    ],
    last: '1 of 5 runs was moved.',
    code: 1,
  });
  // (1) red when a refused run, the failed one or the other workflow's is written; (2) prints it.
  expect(await Promise.all(stay.map(bytes))).toEqual(before);
  expect((await read(ids.fits)).moves).toHaveLength(1);

  // The ended run whose failed step is gone could not be resumed on the new version: refused, also
  // with --dropped. (1) red when that reason is taken out; (2) prints what it was told.
  expect((await move(failed, '--dropped', 'charge', '--force')).said).toEqual([
    `Run ${failed} (payout, failed):`,
    no,
    '  No step that failed is in the newest version, so this run could not be resumed after the move: charge. ' +
      "If 'charge' was renamed, say so: --renamed charge=<new name>",
  ]);
  expect(await bytes(failed)).toBe(before.at(-1));

  // --dropped: an open run whose finished step was really removed, while there is another new step.
  await register('desk', step('look_up') + step('pay', 'look_up'));
  const open = await start('desk');
  await does(open, 'look_up');
  await register('desk', step('check') + step('pay', 'check'));
  // (1) red when --dropped is not read, or not kept on the run; (2) prints the code and the move.
  expect((await move(open, '--force')).code).toBe(1);
  expect((await move(open, '--dropped', 'look_up', '--force')).code).toBe(0);
  expect((await read(open)).moves?.map((m) => m.dropped)).toEqual([['look_up']]);
});

it('check 4: the only step left is gone: the preview says the run ends, the move ends it, and its cleanup step is delivered by realm run drain', async () => {
  const cleanup =
    '  close_ticket:\n    description: close it\n    execution: finalizer\n    handler: desk\n    on_outcome: always\n';
  await register('closing', step('answer') + step('survey', 'answer') + cleanup);
  const run = await start('closing');
  await does(run, 'answer');
  await register('closing', step('answer') + cleanup);

  // (1) red when the preview is not the move's own calculation; (2) prints the preview.
  expect((await move(run)).said).toContain('  Nothing is left to do: moving it ends the run.');
  await move(run, '--force');
  const ended = await read(run);
  // (1) red when a move does not settle what is left; (2) prints the ending and what is owed.
  expect([ended.run_phase, ended.finalizer_ledger?.['close_ticket']?.status]).toEqual([
    'completed',
    'pending',
  ]);
  expect((await realm(drainCommand, run, '--force')).code).toBe(0);
  expect((await read(run)).finalizer_ledger?.['close_ticket']?.status).toBe('completed');
});

it('check 5: a failed run whose handler name was wrong: moved, resumed and finished', async () => {
  const bank = (handler: string) => step('transfer', '', '', handler) + step('receipt', 'transfer');
  await register('bank', bank('old_bank'));
  const run = await start('bank');
  await does(run, 'transfer');
  expect((await read(run)).run_phase).toBe('failed');
  await register('bank', bank('desk'));

  // (1) red when a failed run cannot be moved, or the next command is not named; (2) prints it.
  expect((await move(run, '--force')).said).toEqual([
    `Run ${run} (bank, failed):`,
    '  Changed, still to come: transfer',
    'Moved.',
    `Go on with: realm run resume ${run} --from transfer`,
  ]);
  await realm(resumeCommand, run, '--from', 'transfer');
  await does(run, 'transfer');
  await does(run, 'receipt');
  // (1) red when the run still goes by the old version (its handler fails again); (2) prints the end.
  expect((await read(run)).run_phase).toBe('completed');
});
