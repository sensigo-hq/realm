// run-move-renamed.test.ts — `realm run move --renamed`: a step has a new name in the newest version. A
// payment that failed is not made again by the move; each rename that cannot be right is refused, with
// nothing changed; and the step back to 0.51.0's format names the runs that can't be finished there.
// The real commands on a real home.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import type { RunRecord, WorkflowDefinition } from '@sensigo/realm';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  executeChain,
  ExtensionRegistry,
  type StepDefinition,
} from '@sensigo/realm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { versionOfRun } from '../test-support/run-version.js';
import { dbMigrateCommand } from './db-migrate.js';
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

type Step = Partial<StepDefinition>;
const PAY: Step = { description: 'Pay Maria.', execution: 'auto', handler: 'bank' };
const ASK: Step = {
  execution: 'auto',
  trust: 'human_confirmed',
  gate: { choices: ['approve', 'refuse'], message: 'Pay Maria?' },
};
/** The receipt, sent by the engine with the number of the payment that `pay` made. */
const receiptOf = (pay: string): Step => ({
  execution: 'auto',
  handler: 'mail',
  input_map: { number: `context.resources.${pay}.number` },
});
/** Registers a version of the refund with these steps, one after the other. */
async function register(steps: Record<string, Step>): Promise<WorkflowDefinition> {
  const names = Object.keys(steps);
  const definition = {
    id: 'refund',
    name: 'Refund',
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    steps: Object.fromEntries(
      names.map((name, i) => [
        name,
        {
          description: name,
          execution: 'agent',
          depends_on: names.slice(Math.max(0, i - 1), i),
          ...steps[name],
        },
      ]),
    ),
  } as WorkflowDefinition;
  await h.home.workflowStore.register(definition);
  return definition;
}
const start = async (): Promise<string> => {
  const definition = await h.home.workflowStore.get('refund');
  const made = { workflowId: 'refund', workflowVersion: 1, params: {}, definition };
  return (await h.home.runStore.create(made)).record.id;
};
const read = async (id: string): Promise<RunRecord> => (await h.home.runStore.get(id)).record;

let bankIsDown = false;
let payments = 0;
const receipts: unknown[] = [];
const registry = new ExtensionRegistry();
registry.register('handler', 'bank', {
  id: 'bank',
  execute: async () => {
    if (bankIsDown) throw new Error('the bank is down');
    payments += 1;
    return { data: { number: `P-${payments}` } };
  },
});
registry.register('handler', 'mail', {
  id: 'mail',
  execute: async (inputs) => {
    receipts.push(inputs.params['number']);
    return { data: {} };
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
beforeEach(() => {
  bankIsDown = false;
  payments = 0;
  receipts.length = 0;
});
/** `25 Dec`, as the command prints today. */
const TODAY = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const NO = "It doesn't fit the newest version, and nothing was changed:";

it('check 1: a payment that failed was renamed: refused without --renamed, moved with it, and paid once, by the resume', async () => {
  await register({ pay: PAY, receipt: {} });
  const run = await start();
  bankIsDown = true;
  await does(run, 'pay');
  bankIsDown = false;
  await register({ pay_refund: PAY, receipt: {} });

  // (1) red when the refusal leaves the option out; (2) prints what was said.
  expect(await move(run, '--force')).toEqual({
    code: 1,
    said: [
      `Run ${run} (refund, failed):`,
      NO,
      "  'pay' has already run (it failed), and the newest version doesn't have it but has new steps: pay_refund. " +
        'If one of them does the same work, moving would do it twice. ' +
        "If 'pay' was renamed, say so: --renamed pay=<new name>. If it was really removed: --dropped pay",
      '  No step that failed is in the newest version, so this run could not be resumed after the move: pay.',
    ],
  });
  const moved = await move(run, '--renamed', 'pay=pay_refund', '--force');
  const after = await read(run);
  const paidByTheMove = payments;
  await realm(resumeCommand, run, '--from', 'pay_refund');
  await does(run, 'pay_refund');
  // (1) red when the move pays or leaves the step to be run without a resume, or the preview says less;
  // (2) prints what was said, the run's failed steps, and the payments made by then and in the end.
  expect({ moved, failed: after.failed_steps, paidByTheMove, payments }).toEqual({
    moved: {
      code: 0,
      said: [
        `Run ${run} (refund, failed):`,
        `  'pay', which failed on ${TODAY}, becomes 'pay_refund'. It runs again only when you resume the run.`,
        '  Changed, still to come: receipt',
        'Moved.',
        `Go on with: realm run resume ${run} --from pay_refund`,
      ],
    },
    failed: ['pay_refund'],
    paidByTheMove: 0,
    payments: 1,
  });
});

it('check 4: a rename that cannot be right is refused in its own words, and nothing is changed', async () => {
  await register({ pay: PAY, answer: {}, note: {}, manager_ok: ASK, survey: {} });
  const run = await start();
  for (const step of ['pay', 'answer', 'note', 'manager_ok']) await does(run, step);
  const asked = [run];
  await register({ pay_refund: PAY, ask_first: ASK, note: {}, boss_ok: ASK, survey: {} });
  const before = JSON.stringify(await read(run));
  const refused = async (...renames: string[]) => {
    const pairs = renames.flatMap((pair) => ['--renamed', pair]);
    const { code, said: lines } = await move(...asked, ...pairs, '--force');
    const at = lines.indexOf(NO);
    return [code, ...(at < 0 ? lines : lines.slice(at + 1))];
  };
  const all = {
    noSuchNewName: await refused('pay=pay_refnd'),
    noSuchOldName: await refused('pya=pay_refund'),
    oldNameStillThere: await refused('note=pay_refund'),
    oneNameForTwo: await refused('pay=pay_refund', 'answer=pay_refund'),
    twoNamesForOne: await refused('pay=pay_refund', 'pay=boss_ok'),
    notAPair: await refused('pay'),
    alreadyAnother: await refused('pay=note'),
    anotherKind: await refused('answer=ask_first'),
    question: (await refused('pay=pay_refund', 'answer=survey'))[1],
    questionGone: (await refused('pay=pay_refund')).slice(1, 2),
  };
  // (1) red when any one of these is not judged, or is judged after a write; (2) prints each answer.
  expect(all).toEqual({
    noSuchNewName: [
      1,
      "The newest version has no step 'pay_refnd', so 'pay' can't be renamed to it. Did you mean 'pay_refund'? Nothing was changed.",
    ],
    noSuchOldName: [
      1,
      "This run has no step 'pya', so --renamed can't name it. Did you mean 'pay'? Nothing was changed.",
    ],
    oldNameStillThere: [
      1,
      "The newest version still has a step 'note', so it was not renamed. Nothing was changed.",
    ],
    oneNameForTwo: [1, "'pay' and 'answer' are both renamed to 'pay_refund'. Nothing was changed."],
    twoNamesForOne: [
      1,
      "'pay' is given two new names, 'pay_refund' and 'boss_ok'. Nothing was changed.",
    ],
    notAPair: [1, "--renamed takes <old name>=<new name>, not 'pay'. Nothing was changed."],
    alreadyAnother: [
      1,
      "  'note' is already another step of this run, so 'pay' can't take its name.",
    ],
    anotherKind: [
      1,
      "  'answer' is an agent step, and 'ask_first' is a question to a person: that is another step, not a new name.",
    ],
    question: "  'survey' is already another step of this run, so 'answer' can't take its name.",
    questionGone: [
      "  'manager_ok' is asking a question now, and the newest version has no such step. If 'manager_ok' was renamed, say so: --renamed manager_ok=<new name>",
    ],
  });
  expect(JSON.stringify(await read(run))).toBe(before);
});

it('check 5: the step back to 0.51.0 names the run that was moved with a renamed step; brought forward again, it finishes', async () => {
  await register({ pay: PAY, thanks: {}, receipt: receiptOf('pay') });
  const [run, plain] = [await start(), await start()];
  await does(run, 'pay');
  await register({ pay_refund: PAY, thanks: {}, receipt: receiptOf('pay_refund') });
  const all = await move('--workflow', 'refund', '--renamed', 'pay=pay_refund', '--force');
  expect(all.said.at(-1)).toBe('2 of 2 runs were moved.');
  await h.home.close();
  const back = await realm(dbMigrateCommand, '--to', '3');
  // (1) red when a run whose renamed step had not run is counted, or one whose step had is not;
  //     (2) prints what the step back said.
  expect(back.said.join('\n')).toContain(
    `1 run(s) that can still go on were moved with a renamed step: ${run}. ` +
      "Version 0.51.0 doesn't find that step's result, because it looks for it under the new name, and goes on without it: a later step's text can go out with a gap. " +
      'To finish them first, run `realm db migrate`, finish them, then step back again.',
  );
  expect(back.said.join('\n')).not.toContain(plain);
  // What that sentence says to do.
  await realm(dbMigrateCommand);
  h = { ...h, home: (await makeTempHome({ home: h.path })).home };
  await does(run, 'thanks');
  // (1) red when the step back drops the run's moves (the receipt finds no payment); (2) prints the
  //     run's end, the payments made and the number on each receipt.
  expect({ end: (await read(run)).run_phase, payments, receipts }).toEqual({
    end: 'completed',
    payments: 1,
    receipts: ['P-1'],
  });
});
