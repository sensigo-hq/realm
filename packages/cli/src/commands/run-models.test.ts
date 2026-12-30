// run-models.test.ts — the shop runs a refund workflow that somebody else wrote. It wants the answer to
// Maria from a better model, always (`runner.steps` in `realm.yaml`), and one evening it wants to see
// what the same refund looks like on GPT-6.1 (`--bind`, `--force-model`, `--allow-vendor`). The BUILT
// `realm`, with a stand-in for both vendors.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  BOTH_KEYS,
  errors,
  makeModelShop,
  step,
  type ModelShop,
} from '../test-support/model-shop.js';
import { runIds } from '../test-support/temp-home.js';

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-4-6';
const TO_OPENAI = ['--bind', `${SONNET}=openai:gpt-6.1`];

let shop: ModelShop;
beforeEach(async () => {
  shop = await makeModelShop();
});
afterEach(() => shop.close());

/** Who was sent which step, since the last time this was asked; the questions about models left out. */
const sent = (): string[] =>
  shop.got.splice(0).flatMap(([what]) => (what.endsWith('?') ? [] : [what]));
const runner = (...lines: string[]): void =>
  writeFileSync(join(shop.h.root, 'realm.yaml'), `version: 1\nrunner:\n${lines.join('\n')}\n`);
/** The lines of `realm run inspect` that say each try's model. */
const models = async (run: string): Promise<string[]> => {
  const { said } = await shop.realm({}, ['run', 'inspect', run]);
  return said.split('\n').flatMap((line) => /Model: .*/.exec(line)?.[0] ?? []);
};
const starting = (said: string, ...words: string[]): string[] =>
  said.split('\n').filter((line) => words.some((word) => line.trim().startsWith(word)));

it('check 1: one step of the workflow keeps its own model while every other Sonnet goes to OpenAI, and `inspect` says why', async () => {
  shop.write('', step('sort', '', SONNET), step('answer', 'sort', HAIKU), step('log', 'answer'));
  runner(
    `  models: { ${SONNET}: openai:gpt-6.1 }`,
    `  steps: { refund: { answer: ${SONNET} }, exchange: { sort: ${HAIKU} } }`,
  );
  const { said } = await shop.agent(
    BOTH_KEYS,
    '--register',
    '--provider',
    'anthropic',
    '--model',
    SONNET,
  );
  const [run] = await runIds(shop.h.home.runStore);
  // Red if: `runner.models` swaps the line's model too; the line isn't read; another workflow's line is.
  // On failure prints: who got which step, what the start said, and `inspect`'s three lines.
  expect(
    {
      sent: sent(),
      said: starting(said, 'realm.yaml', '--'),
      models: await models(run!),
    },
    said,
  ).toEqual({
    sent: ['openai <- sort gpt-6.1', `anthropic <- answer ${SONNET}`, 'openai <- log gpt-6.1'],
    said: [
      `realm.yaml replaces ${SONNET} with gpt-6.1 (sort, log)`,
      `realm.yaml sends answer to ${SONNET} (its own: ${HAIKU})`,
    ],
    models: [
      `Model: gpt-6.1 (realm.yaml replaces the step's own ${SONNET})`,
      `Model: ${SONNET} (realm.yaml's line for this step; its own is ${HAIKU})`,
      `Model: gpt-6.1 (realm.yaml replaces ${SONNET}, given with --model)`,
    ],
  });

  // Only a line for another workflow: this one goes where it would go without it.
  shop.write('', step('sort', '', 'gpt-6.1'));
  runner('  steps: { exchange: { sort: openai:gpt-5.6 } }');
  const alone = await shop.agent(BOTH_KEYS, '--register');
  // Red if: another workflow's line makes it unclear whose this one's model is.
  // On failure prints: the refusal and who got which step.
  expect({ refused: errors(alone.said), sent: sent() }, alone.said).toEqual({
    refused: [],
    sent: ['openai <- sort gpt-6.1'],
  });
}, 90_000);

it('check 3: `--bind` sends one run to OpenAI, over realm.yaml’s lines; the next run is as before, and one that no step asks for is refused', async () => {
  shop.write('', step('sort', '', HAIKU), step('answer', 'sort', HAIKU));
  runner(`  models: { ${SONNET}: claude-opus-5-5 }`, `  steps: { refund: { answer: ${SONNET} } }`);
  const args = ['--register', '--provider', 'anthropic'];
  const bound = await shop.agent(BOTH_KEYS, ...args, ...TO_OPENAI);
  const [first] = await runIds(shop.h.home.runStore);
  const onRun = { sent: sent(), models: await models(first!) };
  const { record } = await shop.h.home.runStore.get(first!);
  await shop.agent(BOTH_KEYS, ...args);
  const next = sent();
  const refused = await shop.agent(BOTH_KEYS, ...args, '--bind', 'gpt-6.1=claude-opus-5-5');
  // Red if: a line of realm.yaml wins over the option; who replaced it isn't kept; the option outlives
  // its run; one that is of no use is taken in silence. On failure prints: who got which step in both
  // runs, what the record holds, and the refusal with what was sent.
  expect(
    {
      onRun,
      said: starting(bound.said, '--bind', 'realm.yaml'),
      kept: record.evidence.at(-1)!.model_choice,
      next,
      refused: errors(refused.said),
      then: [shop.got.length, (await runIds(shop.h.home.runStore)).length],
    },
    bound.said,
  ).toEqual({
    onRun: {
      sent: [`anthropic <- sort ${HAIKU}`, 'openai <- answer gpt-6.1'],
      models: [
        `Model: ${HAIKU} (the step's own)`,
        `Model: gpt-6.1 (--bind replaces ${SONNET}, realm.yaml's line for this step)`,
      ],
    },
    said: [`--bind replaces ${SONNET} with gpt-6.1 (answer)`],
    kept: {
      model: 'gpt-6.1',
      vendor: 'openai',
      source: 'runner_step',
      wrote: HAIKU,
      replaced: SONNET,
      replaced_by: 'bind',
    },
    next: [`anthropic <- sort ${HAIKU}`, `anthropic <- answer ${SONNET}`],
    refused: [
      `Error: --bind gpt-6.1=…: no step asks for 'gpt-6.1'. The steps ask for ${HAIKU} (sort), ${SONNET} (answer, by realm.yaml's line). Nothing was started.`,
    ],
    then: [0, 2],
  });
}, 90_000);

it('check 4: a shop that lists only Anthropic is not sent past it by `--force-model`; `--allow-vendor` is the word that does it', async () => {
  shop.write('', step('sort', '', HAIKU), step('answer', 'sort'));
  runner('  vendors: [anthropic]');
  const force = ['--register', '--force-model', 'openai:gpt-6.1'];
  const refused = await shop.agent(BOTH_KEYS, ...force);
  const before = shop.got.length;
  const { said } = await shop.agent(BOTH_KEYS, ...force, '--allow-vendor', 'openai');
  const [run] = await runIds(shop.h.home.runStore);
  // Red if: the option lets its vendor in over the list, or `--allow-vendor` doesn't.
  // On failure prints: the refusal, what was sent with it, then who got which step and why.
  expect(
    {
      refused: errors(refused.said),
      before,
      sent: sent(),
      said: starting(said, '--force-model'),
      models: await models(run!),
    },
    said,
  ).toEqual({
    refused: [
      "Error: --force-model sends to OpenAI (model 'gpt-6.1'), and runner.vendors in realm.yaml lists only anthropic. To allow it for this run, start it with --allow-vendor openai. Nothing was started.",
    ],
    before: 0,
    sent: ['openai <- sort gpt-6.1', 'openai <- answer gpt-6.1'],
    said: ['--force-model sends every step to gpt-6.1'],
    models: [
      `Model: gpt-6.1 (given with --force-model; the step's own is ${HAIKU})`,
      'Model: gpt-6.1 (given with --force-model)',
    ],
  });

  // A name with its own address: the line to it is good for that address, not for OpenAI.
  shop.write('', step('sort', '', 'openai:gpt-6.1'), step('answer', 'sort', HAIKU));
  runner(
    "  models: { shop: { provider: openai, model: 'qwen3:8b', address: 'http://127.0.0.1:1/v1' } }",
    '  steps: { refund: { answer: shop } }',
  );
  const shut = await shop.agent(BOTH_KEYS, '--register', '--provider', 'anthropic');
  // Red if: the name's provider is let in without a look at its address.
  // On failure prints: the refusal and what was sent.
  expect({ refused: errors(shut.said), sent: shop.got }, shut.said).toEqual({
    refused: [
      "Error: Step 'sort' asks for OpenAI (model 'openai:gpt-6.1'), and this run sends data only to Anthropic. To allow OpenAI too, start it with --allow-vendor openai, or write 'vendors: [anthropic, openai]' under 'runner' in realm.yaml for every run. Or give the step a model of Anthropic. Nothing was started.",
    ],
    sent: [],
  });
}, 90_000);

it('check 5: a run that stopped goes on with the same models by the command that was printed', async () => {
  shop.write('', step('sort', '', SONNET), step('answer', 'sort', SONNET));
  runner('  vendors: [anthropic]');
  shop.refuses.add('answer');
  const args = ['--register', '--provider', 'anthropic', ...TO_OPENAI, '--allow-vendor', 'openai'];
  const { said } = await shop.agent(BOTH_KEYS, ...args);
  const command = /realm (agent --run-id .*)/.exec(said)?.[1] ?? said;
  const stopped = sent();
  shop.refuses.clear();
  const { said: later } = await shop.realm(BOTH_KEYS, command.trim().split(' '));
  // Red if: the printed command leaves an option out. On failure prints: who got which step, the
  // command, and what following it said.
  expect(
    { stopped, command: command.replace(/run-id \S+/, 'run-id …'), then: sent() },
    later,
  ).toEqual({
    stopped: ['openai <- sort gpt-6.1', 'openai <- answer gpt-6.1'],
    command: `agent --run-id … --provider anthropic --bind ${SONNET}=openai:gpt-6.1 --allow-vendor openai --llm-timeout 20`,
    then: ['openai <- answer gpt-6.1'],
  });
}, 90_000);

it('check 2: a misspelt step under `runner.steps` is said by `realm agent`, `realm listen` and `validate`, and stops nothing', async () => {
  const hook = 'trigger: { type: webhook, path: /refund, auth: { mode: none } }\n';
  shop.write(hook, step('sort', '', HAIKU), step('answer', 'sort', HAIKU));
  runner(`  steps: { refund: { anwser: ${SONNET} } }`);
  const drive = await shop.agent({ ANTHROPIC_API_KEY: 'anthropic-key' }, '--register');
  const checked = await shop.realm({}, ['workflow', 'validate', 'refund.yaml', '--strict']);
  runner(`  steps: { refunds: { answer: ${SONNET} } }`);
  const heard = await shop.realm(
    { ANTHROPIC_API_KEY: 'anthropic-key' },
    ['listen', 'refund.yaml', '--port', '0'],
    (said, stop) => (said.includes('realm listen on') ? stop() : undefined),
  );
  const spoken = (said: string): string[] =>
    said.split('\n').filter((line) => line.includes('not used'));
  // Red if: a line without a use is passed over in silence, stops the run, or counts under `--strict`.
  // On failure prints: the exit codes, the lines, and who got which step.
  expect({
    codes: [drive.code, checked.code],
    drive: spoken(drive.said),
    checked: spoken(checked.said),
    heard: spoken(heard.said),
    sent: sent(),
  }).toEqual({
    codes: [0, 0],
    drive: [
      "⚠ realm.yaml: runner.steps.refund.anwser is not used: this run has no step 'anwser'. Did you mean 'answer'?",
    ],
    checked: [
      "ℹ realm.yaml: runner.steps.refund.anwser is not used: this workflow has no step 'anwser'. Did you mean 'answer'?",
    ],
    heard: [
      "listen: realm.yaml: runner.steps.refunds is not used: no workflow has that ID. Did you mean 'refund'?",
    ],
    sent: [`anthropic <- sort ${HAIKU}`, `anthropic <- answer ${HAIKU}`],
  });
}, 90_000);

it('check 6: Maria’s refund went to Sonnet 5.5 for its first step; whoever goes on with it on GPT-6.1 is told, and `inspect` shows both', async () => {
  shop.write('', step('sort', ''), step('answer', 'sort'), step('log', 'answer'));
  shop.refuses.add('answer');
  const first = ['--provider', 'anthropic', '--model', 'claude-sonnet-5-5'];
  await shop.agent(BOTH_KEYS, '--register', ...first);
  const [run] = await runIds(shop.h.home.runStore);
  const goOn = (...args: string[]) => shop.realm(BOTH_KEYS, ['agent', '--run-id', run!, ...args]);
  const same = await goOn(...first);
  shop.refuses.clear();
  const { said } = await goOn('--provider', 'openai', '--model', 'gpt-6.1');
  const changed = (all: string): string[] => starting(all, 'Before,', "Step '");
  // Red if: the comparison isn't made, or a run that goes on as before is said to have changed.
  // On failure prints: the lines of both, and `inspect`'s.
  expect(
    { same: changed(same.said), now: changed(said), models: await models(run!) },
    said,
  ).toEqual({
    same: [],
    now: [
      'Before, the steps that name no model went to claude-sonnet-5-5 at Anthropic. Now they go to gpt-6.1 at OpenAI (answer, log).',
    ],
    models: expect.arrayContaining([
      'Model: claude-sonnet-5-5 (given with --model)',
      'Model: gpt-6.1 (given with --model)',
    ]),
  });
}, 90_000);

it('`--model` given twice is refused by `realm agent` and by `realm listen`, each with what it has for one step', async () => {
  const two = ['--model', HAIKU, '--model', SONNET];
  const said = [await shop.realm({}, ['agent', ...two]), await shop.realm({}, ['listen', ...two])];
  const refusal = (use: string): string =>
    `error: option '--model <model>' argument '${SONNET}' is invalid. --model was given twice, '${HAIKU}' first. To give one step another model, use ${use}.`;
  // Red if: one of the two takes the last in silence. On failure prints: what each command said.
  expect(said.map((one) => one.said.trim())).toEqual([
    refusal('--bind, or runner.steps in realm.yaml'),
    refusal('runner.steps in realm.yaml'),
  ]);
}, 30_000);
