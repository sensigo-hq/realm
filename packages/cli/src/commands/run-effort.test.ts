// run-effort.test.ts — `--effort` says how hard the run's own model is asked to think, for one run; and an
// open run whose workflow is changed gets the new effort when it is moved. The BUILT `realm`, with a
// stand-in for both vendors.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  BOTH_KEYS,
  errors,
  makeModelShop,
  step,
  type ModelShop,
} from '../test-support/model-shop.js';
import { runIds } from '../test-support/temp-home.js';

const [HAIKU, SONNET, OPUS] = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
const ANTHROPIC = ['--register', '--provider', 'anthropic'];

let shop: ModelShop;
beforeEach(async () => {
  shop = await makeModelShop();
});
afterEach(() => shop.close());

/** What each step's requests asked for; the questions about models, and the same twice, left out. */
const sent = (): string[] => [
  ...new Set(shop.got.splice(0).flatMap(([what]) => (what.endsWith('?') ? [] : [what]))),
];

it('check 4: `--effort` is for the steps that name neither; one that no step uses is refused; the printed command repeats it', async () => {
  shop.write(
    `defaults: { model: ${SONNET} }\n`,
    step('sort', '', HAIKU),
    step('answer', 'sort'),
    step('log', 'answer', undefined, ', effort: low'),
  );
  shop.refuses.add('answer');
  const stopped = await shop.agent(BOTH_KEYS, ...ANTHROPIC, '--effort', 'high');
  const command = /realm (agent --run-id .*)/.exec(stopped.said)?.[1] ?? stopped.said;
  const first = sent();
  shop.refuses.clear();
  const later = await shop.realm(BOTH_KEYS, command.trim().split(' '));
  // (1) red when a step with its own model or effort gets the option's, when the shared model's step
  // doesn't, or when the command leaves the option out; (2) prints both drives' requests and the command.
  expect({ first, command, then: sent() }, later.said).toEqual({
    first: [`anthropic <- sort ${HAIKU}`, `anthropic <- answer ${SONNET}, high`],
    command: expect.stringContaining('--effort high'),
    then: [`anthropic <- answer ${SONNET}, high`, `anthropic <- log ${SONNET}, low`],
  });

  shop.write('', step('sort', '', HAIKU), step('answer', 'sort', OPUS));
  const own = await shop.agent(BOTH_KEYS, ...ANTHROPIC, '--effort', 'low');
  // (1) red when an option of no use is taken in silence; (2) prints the refusal and what was sent.
  expect({ refused: errors(own.said), sent: sent() }, own.said).toEqual({
    refused: [
      'Error: --effort low changes nothing: every agent step names its own model. Write the effort on the step. Nothing was started.',
    ],
    sent: [],
  });

  const two = ['--effort', 'low', '--effort', 'high'];
  const twice = [
    await shop.agent(BOTH_KEYS, ...ANTHROPIC, ...two),
    await shop.realm({}, ['listen', ...two]),
  ];
  // (1) red when the last of two counts in silence; (2) prints both commands' refusals and what was sent.
  expect({ twice: twice.map(({ said }) => said.trim()), sent: sent() }).toEqual({
    twice: Array(2).fill(
      "error: option '--effort <low|medium|high|xhigh|max>' argument 'high' is invalid. --effort was given twice, 'low' first. To give one step another effort, write it on the step.",
    ),
    sent: [],
  });
}, 90_000);

it('check 6: the effort of a step still to come is changed while a refund is open: the preview shows it, and after the move it is sent', async () => {
  const version = (effort: string): void =>
    shop.write('', step('sort', '', HAIKU, effort), step('answer', 'sort', SONNET, effort));
  version(', effort: low');
  shop.refuses.add('answer');
  await shop.agent(BOTH_KEYS, ...ANTHROPIC);
  const [run] = await runIds(shop.h.home.runStore);
  const before = sent();
  shop.refuses.clear();
  version(', effort: high');
  await shop.realm({}, ['workflow', 'register', 'refund.yaml']);
  const { said } = await shop.realm({}, ['run', 'move', run!]);
  await shop.realm({}, ['run', 'move', run!, '--force']);
  const on = await shop.realm(BOTH_KEYS, ['agent', '--run-id', run!, '--provider', 'anthropic']);
  // (1) red when the comparison leaves the effort out, or the run goes on with the old one; (2) prints
  // the preview's line, and what was sent before and after.
  expect(
    {
      before,
      preview: said.split('\n').filter((line) => line.includes('effort')),
      then: sent(),
      told: on.said.split('\n').filter((line) => line.includes('with effort')),
    },
    said,
  ).toEqual({
    before: [`anthropic <- sort ${HAIKU}, low`, `anthropic <- answer ${SONNET}, low`],
    preview: ['  Asks for another effort: answer (low → high)'],
    then: [`anthropic <- answer ${SONNET}, high`],
    told: [
      `Step 'answer' was tried on ${SONNET} at Anthropic with effort low. Now it goes to ${SONNET} at Anthropic with effort high.`,
    ],
  });
}, 90_000);
