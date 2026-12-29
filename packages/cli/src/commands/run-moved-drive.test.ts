// run-moved-drive.test.ts — `realm agent` keeps the workflow it began with in memory. While it waits for
// the manager's answer, the run is moved to a version that asks finance after her: the agent, its Slack
// listener and its deadline timer must go on by that version, or the refund ends without finance. The
// real command on a real home; only Slack is a stand-in.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunRecord } from '@sensigo/realm';
import { loadWorkflowFromFile, scanListedRuns } from '@sensigo/realm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SlackGateEvent } from '../agent/gate/slack-gate-server.js';
import { slackResponse } from '../agent/test-support/slack-response.js';
import { keepProjectCode } from '../extensions/keep-project-code.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

/** What listens to the thread of each question asked in Slack, in order. */
const threads: Array<(event: SlackGateEvent) => void> = [];
vi.mock('../agent/gate/slack-socket-client.js', () => ({
  connectSocketMode: (config: { onEvent: (event: SlackGateEvent) => void }) => {
    threads.push(config.onEvent);
    return { close: () => {} };
  },
}));
// Old code runs in a process of its own, which only the built `realm` has.
vi.mock('../extensions/old-code.js', () => import('../../dist/extensions/old-code.js'));
const { agentCommand } = await import('./agent.js');

/** A question that ends by itself after `seconds`, when given. */
const ask = (step: string, more = '', seconds?: number): string => `  ${step}:
    description: ${step} decides.
    execution: auto
    trust: human_confirmed${more}
    gate:
      choices: [approve, refuse]
      message: 'Refund 5000 EUR to Maria?'
${seconds === undefined ? '' : `      timeout_seconds: ${seconds}\n      on_expiry: settle_default\n      default_choice: approve\n`}`;
const refund = (code: string, steps: string): string => `id: refund
name: Refund
version: 1
extensions: ./${code}
steps:
${steps}`;
// Version 2's finance step looks the order up with a handler only version 2's code has.
const financeAfter = (step: string): string =>
  ask('finance_ok', `\n    depends_on: [${step}]\n    handler: look_up`);
const desk = (names: string[]): string =>
  `const answer = { execute: async () => ({ data: { found: true } }) };
export default { handlers: { ${names.map((n) => `${n}: { id: '${n}', ...answer }`).join(', ')} } };
`;

let h: TempHome & { readonly root: string };
let said: string[];
beforeEach(async () => {
  h = await makeTempHome();
  said = [];
  threads.length = 0;
  for (const way of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, way).mockImplementation((...words) => void said.push(words.join(' ')));
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => slackResponse({ json: { ok: true, ts: '1.0' } })),
  );
  vi.stubEnv('HOME', h.root);
  vi.stubEnv('ANTHROPIC_API_KEY', 'fake-moved-0000');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await h.cleanup();
});

const runNow = async (): Promise<RunRecord | undefined> => {
  for await (const page of scanListedRuns(h.home.runStore, {}, { pageSize: 10 }))
    for (const item of page.items)
      if (item.kind === 'run') return (await h.home.runStore.get(item.run.record.id)).record;
  return undefined;
};
/** The run, once it waits for an answer to `step`; `undefined` when it never does. */
async function waitsFor(step: string, whileGoing: () => boolean): Promise<RunRecord | undefined> {
  while (whileGoing()) {
    const run = await runNow();
    if (run?.pending_gate?.step_name === step) return run;
    await new Promise((done) => setTimeout(done, 50));
  }
  return undefined;
}

/**
 * The agent starts the refund by version 1 and waits for the manager; version 2, with finance after
 * her (or `then` in its place), is registered and the run is moved to it, her question under the name
 * `renamed` when given;
 * `answer` settles that question. What the agent did next: the exit code, who was asked, and the run at its end.
 */
async function moveWhileAsked(
  seconds: number | undefined,
  answer: () => Promise<void>,
  renamed?: string,
  then?: string,
) {
  const question = renamed ?? 'manager_ok';
  const dir = join(h.root, 'refund');
  mkdirSync(dir, { recursive: true });
  // Each version has its own code file: Node keeps a file it has loaded.
  const write = (code: string, handlers: string[], steps: string) => {
    writeFileSync(join(dir, code), desk(handlers));
    writeFileSync(join(dir, 'workflow.yaml'), refund(code, steps));
  };
  const manager = ask('manager_ok', '', seconds);
  writeFileSync(join(h.root, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(
    join(h.root, 'realm.yaml'),
    'version: 1\nnotifiers:\n  slack_gate:\n    type: slack\n    config:\n      bot_token: xoxb-fake\n      channel_id: C0\n      app_token: xapp-fake\n',
  );
  write('desk-1.mjs', [], manager);
  let ended: string | undefined;
  const drive = agentCommand
    .parseAsync(
      ['--workflow', dir, '--project', h.root, '--provider', 'anthropic', '--model', 'm'],
      { from: 'user' },
    )
    .catch((err: Error) => (ended = err.message));
  const going = () => ended === undefined;
  const run = await waitsFor('manager_ok', going);
  write('desk-2.mjs', ['look_up'], ask(question, '', seconds) + (then ?? financeAfter(question)));
  const v2 = loadWorkflowFromFile(join(dir, 'workflow.yaml'));
  await h.home.workflowStore.register(v2);
  const code = await keepProjectCode(v2, undefined);
  const move = {
    kind: 'move_run',
    expected_version: run!.version,
    door: 'realm_run_move',
    project_code: code !== undefined ? { to: code } : {},
    ...(renamed !== undefined ? { renamed: { manager_ok: renamed } } : {}),
  } as const;
  await h.home.runStore.settleStep(run!.id, move, v2);
  await answer();
  const finance = await waitsFor('finance_ok', going);
  if (finance !== undefined) {
    const by = finance.settled?.[question];
    await approveInSlack(2);
    await drive;
    return { asked: ['manager_ok', 'finance_ok'], by, end: (await runNow())!.run_phase, ended };
  }
  await drive;
  return { asked: ['manager_ok'], end: (await runNow())!.run_phase, ended, said };
}
/** A person approves in the thread of question `n`, once the agent listens to it. */
async function approveInSlack(n: number): Promise<void> {
  while (threads.length < n) await new Promise((done) => setTimeout(done, 20));
  threads[n - 1]!({ event_id: `E${n}`, thread_ts: '1.0', user: 'U1', text: 'approve', ts: '1.1' });
}
const MOVED = "This run was moved to another version of 'refund'. Going on with that one.";

it('check 3: the manager answers in Slack after the move: finance is asked, by version 2 and its own code', async () => {
  const after = await moveWhileAsked(undefined, () => approveInSlack(1));
  // (1) red when the listener does not read the run's version again (its answer is refused), when the
  //     drive does not (the run ends without finance), or when it keeps version 1's code (the step
  //     needs `look_up`); (2) prints who was asked, the end, the exit code and the screen.
  expect(after).toEqual({
    asked: ['manager_ok', 'finance_ok'],
    by: { token: expect.any(String), outcome: 'gate', choice: 'approve' },
    end: 'completed',
    ended: 'exit 0',
  });
  // (1) red when the line is missing or said twice; (2) prints the lines.
  expect(said.filter((line) => line.includes('moved'))).toEqual([MOVED]);
}, 60_000);

it("check 7: the question's time runs out after the move: the agent's timer settles it, by version 2", async () => {
  const after = await moveWhileAsked(6, async () => {});
  // (1) red when the timer does not read the run's version again (its expiry is refused, the question
  //     stays open and nobody asks finance); (2) prints as above.
  expect(after).toEqual({
    asked: ['manager_ok', 'finance_ok'],
    by: { token: expect.any(String), outcome: 'gate', choice: 'approve', resolved_by: 'timeout' },
    end: 'completed',
    ended: 'exit 0',
  });
  expect(said.filter((line) => line.includes('moved'))).toEqual([MOVED]);
}, 60_000);

it('check 2: the question itself was renamed: the manager answers in Slack, finance is asked, and the thread says who answered', async () => {
  const after = await moveWhileAsked(undefined, () => approveInSlack(1), 'boss_ok');
  // (1) red when a reader of the question's own step goes by the name the agent knew; (2) prints who
  //     was asked, the answer, the end and the exit code.
  expect(after).toEqual({
    asked: ['manager_ok', 'finance_ok'],
    by: { token: expect.any(String), outcome: 'gate', choice: 'approve' },
    end: 'completed',
    ended: 'exit 0',
  });
  // (1) red when the closing words say that the run stopped, or name nobody; (2) prints every text
  //     the agent sent to Slack.
  const texts = vi
    .mocked(fetch)
    .mock.calls.flatMap(([, init]) => (typeof init?.body === 'string' ? [init.body] : []));
  const about = texts.filter((text) => text.includes('resolved') || text.includes('closed'));
  expect(about).toHaveLength(4);
  for (const text of about) expect(text).toMatch(/approve.*by <@U1>|approve.*by U1/);
}, 60_000);

it('step models, check 4: the version asks for the other vendor: her answer is on the record, the drive says why it stops, and no step is claimed', async () => {
  const write = `  write:
    description: The answer to Maria.
    execution: agent
    depends_on: [manager_ok]
    model: openai:gpt-6.2
    prompt: Write to Maria.
`;
  await moveWhileAsked(undefined, () => approveInSlack(1), undefined, write);
  const run = (await runNow())!;
  const why =
    "Step 'write' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends data only to Anthropic. To allow OpenAI too, start it with --allow-vendor openai, or write 'vendors: [anthropic, openai]' under 'runner' in realm.yaml for every run. Or give the step a model of Anthropic.";
  // (1) red when the listener's own reading of the version throws on the refusal (her answer is lost),
  //     or when the refused drive goes on and claims `write`; (2) prints the run and the screen.
  expect({
    answered: run.settled?.['manager_ok'],
    claimed: run.in_progress_steps,
    open: run.terminal_state === false,
    marks: run.drive_failures?.entries.map((mark) => [mark.step, mark.message]),
    moved: said.filter((line) => line.includes('moved')),
  }).toEqual({
    answered: { token: expect.any(String), outcome: 'gate', choice: 'approve' },
    claimed: [],
    open: true,
    marks: [['', why]],
    moved: [
      `\n✗ The drive stops: this run was moved to a version whose models it can't use.\n  ${why}\n  The run stays open. Change what is named above, then go on with: realm agent --run-id ${run.id} --provider anthropic --model m --project ${h.root}`,
    ],
  });
}, 60_000);
