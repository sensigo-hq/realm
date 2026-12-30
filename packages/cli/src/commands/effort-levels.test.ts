// effort-levels.test.ts — a model that takes an effort, but not this one: Claude Sonnet 4.6 has no
// `xhigh`. The BUILT `realm agent` with a stand-in for Anthropic, which says of each model what it takes.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  BOTH_KEYS,
  errors,
  makeModelShop,
  step,
  type ModelShop,
} from '../test-support/model-shop.js';
import { runIds } from '../test-support/temp-home.js';

const SONNET_4_6 = 'claude-sonnet-4-6';
let shop: ModelShop;
beforeEach(async () => {
  shop = await makeModelShop();
  shop.takes.set(SONNET_4_6, ['low', 'medium', 'high', 'max']);
});
afterEach(() => shop.close());

/** What each step's requests asked for, the questions about models left out. */
const sent = (): string[] =>
  shop.got.splice(0).flatMap(([what]) => (what.endsWith('?') ? [] : [what]));
const lines = (said: string, word: RegExp): string[] =>
  said.split('\n').flatMap((line) => word.exec(line)?.[0] ?? []);

it('check 5: `xhigh` on Sonnet 4.6: refused where the step names both; where the model came from `--model`, `high` is sent and said', async () => {
  shop.write('', step('decide', '', SONNET_4_6, ', effort: xhigh'));
  const both = await shop.agent(BOTH_KEYS, '--register', '--provider', 'anthropic');
  // (1) red when only a model that takes none is refused: Anthropic then refuses the request itself, once
  // the run is open; (2) prints the refusal and what was sent.
  expect({ refused: errors(both.said), sent: sent() }, both.said).toEqual({
    refused: [
      `Error: Step 'decide' asks for effort 'xhigh', and its model ${SONNET_4_6} takes low, medium, high and max. Write one of these, or name another model. Nothing was started.`,
    ],
    sent: [],
  });

  // A step that waits for its model says at the start how long one request may take.
  writeFileSync(join(shop.h.root, 'realm.yaml'), 'version: 1\nrunner: { wait_for_model: 1h }\n');
  shop.write('', step('decide', '', undefined, ', effort: xhigh'));
  const run = ['--register', '--provider', 'anthropic', '--model', SONNET_4_6];
  const apart = await shop.realm(BOTH_KEYS, ['agent', '--workflow', 'refund.yaml', ...run]);
  const [id] = await runIds(shop.h.home.runStore);
  const { said } = await shop.realm({}, ['run', 'inspect', id!]);
  shop.write('', step('decide', '', undefined, ', effort: max'));
  const longest = await shop.realm(BOTH_KEYS, ['agent', '--workflow', 'refund.yaml', ...run]);
  // (1) red when `xhigh` is sent, or left out altogether, or not said; when a step at `max` has the ten
  // minutes of every other step; (2) prints what was sent, what the start said, and `inspect`'s line.
  const LIMIT = /one request may then take .*/;
  expect(
    {
      sent: sent(),
      said: lines(apart.said, /^Effort .*/),
      model: lines(said, /Model: .*/),
      limits: [lines(apart.said, LIMIT), lines(longest.said, LIMIT)],
    },
    apart.said,
  ).toEqual({
    sent: [`anthropic <- decide ${SONNET_4_6}, high`, `anthropic <- decide ${SONNET_4_6}, max`],
    said: [`Effort xhigh is not sent for decide: ${SONNET_4_6} doesn't take it. It gets high.`],
    model: [
      `Model: ${SONNET_4_6} (given with --model); asked for effort xhigh, sent high: ${SONNET_4_6} doesn't take xhigh`,
    ],
    limits: [['one request may then take 31 min more.'], ['one request may then take 3h 1m more.']],
  });
}, 90_000);

/** An hour passes in a second; the ten minutes and the hour that a request is given are said. */
const FAST_HOUR = `const later = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...more) => {
  if (ms === 600_000 || ms === 3_600_000) console.log('limit ' + ms / 1000);
  return later(run, ms === 3_600_000 ? 1000 : ms, ...more);
};
`;
it('a request at `xhigh` or `max` has an hour when nobody named a limit, at either vendor, and then it is given up', async () => {
  const files = ['preload.mjs', 'hour.mjs'].map((file) => join(shop.h.root, file));
  writeFileSync(files[1]!, FAST_HOUR);
  const NODE_OPTIONS = files.map((file) => `--import ${pathToFileURL(file).href}`).join(' ');
  const drive = (vendor: string) =>
    shop.realm({ ...BOTH_KEYS, NODE_OPTIONS }, [
      'agent',
      '--workflow',
      'refund.yaml',
      '--register',
      '--provider',
      vendor,
    ]);

  shop.write(
    '',
    step('decide', '', 'gpt-6.2-sol', ', effort: high'),
    step('answer', 'decide', 'gpt-6.2-sol', ', effort: xhigh'),
  );
  const openai = await drive('openai');
  // (1) red when the client keeps its own ten minutes; (2) prints the limit of each step's request.
  expect(lines(openai.said, /^limit .*/), openai.said).toEqual(['limit 600', 'limit 3600']);

  shop.write('', step('decide', '', 'claude-sonnet-5-5', ', effort: max'));
  shop.breaks['decide'] = ['for ever'];
  const { said } = await drive('anthropic');
  // (1) red when only the three requests together have a limit; (2) prints the line of the step.
  expect(lines(said, /^✗ .*/), said).toEqual([
    "✗ Step 'decide' LLM call failed: Anthropic had not finished its answer after 3600 s, so Realm did not use it; raise llm_timeout_seconds on the step or pass a larger --llm-timeout",
  ]);
}, 90_000);
