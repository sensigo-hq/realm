// listen-needs-key.test.ts — Maria sends a lamp back, and the shop's form calls a webhook. A `realm listen`
// whose runs have no model key would answer her "accepted" and then do nothing. So it doesn't start; it
// looks for the key where the `realm agent` it starts will find it. The BUILT `realm`, with a stand-in
// for both vendors. That a workflow without an agent step needs none: check 5 of
// `runner-models-doors.test.ts`.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { errors, makeModelShop, step, type ModelShop } from '../test-support/model-shop.js';

const HAIKU = 'claude-haiku-5-5';

let shop: ModelShop;
beforeEach(async () => {
  shop = await makeModelShop();
});
afterEach(() => shop.close());

/** A project of its own with one workflow behind a webhook, and what else its folder has. */
function project(name: string, steps: string[], files: Record<string, string> = {}): void {
  const folder = join(shop.h.root, name);
  mkdirSync(join(folder, '.git'), { recursive: true });
  const trigger = `trigger: { type: webhook, path: /${name}, auth: { mode: none } }\n`;
  const all = {
    ...files,
    'workflow.yaml': `id: ${name}\nname: Shop\nversion: 1\n${trigger}steps:\n${steps.join('')}`,
  };
  for (const [file, text] of Object.entries(all)) writeFileSync(join(folder, file), text);
}
/** Runs `realm listen` on these folders, from outside them; `then` is what happens once it serves. */
async function listen(
  folders: string[],
  env: Record<string, string> = {},
  then: (at: string) => Promise<unknown> = () => Promise.resolve(),
) {
  const before = readdirSync(shop.h.root);
  let isServing = false;
  const { code, said } = await shop.realm(
    env,
    ['listen', ...folders, '--port', '0'],
    (all, stop) => {
      const at = /realm listen on (\S+) /.exec(all)?.[1];
      if (at === undefined || isServing) return;
      isServing = true;
      void then(`http://${at}`).finally(stop);
    },
  );
  const made = readdirSync(shop.h.root).filter((entry) => !before.includes(entry));
  return { said, start: { code, isServing, errors: errors(said), made } };
}
const refused = (...lines: string[]) => ({ code: 1, isServing: false, errors: lines, made: [] });
/** What is piped reads as a log, which hides the home folder. */
const noKey = (name: string): string =>
  `Error: workflow '${name}': no API key, so each of its runs would be refused. ` +
  `Set ANTHROPIC_API_KEY or OPENAI_API_KEY here, or in [REDACTED]/${name}/.env.`;

it('check 1: no key anywhere: `realm listen` says which file could bring it, and does not start; of two workflows it names both', async () => {
  project('returns', [step('sort', '', HAIKU)]);
  project('refund', [step('answer', '', HAIKU)]);
  // (1) red when the missing key is only a warning, or something is opened first; (2) prints the errors,
  // whether it served, and what it made in the home.
  expect((await listen(['returns'])).start).toEqual(
    refused(`${noKey('returns')} Nothing was started.`),
  );
  expect((await listen(['returns', 'refund'])).start).toEqual(
    refused(noKey('returns'), noKey('refund'), 'Nothing was started.'),
  );
}, 60_000);

it('check 2: the keys stand only in the workflow’s own folder: it starts, asks no vendor with them, and Maria’s run sends them', async () => {
  project('returns', [step('sort', '', HAIKU), step('answer', 'sort', 'shop')], {
    '.env': 'ANTHROPIC_API_KEY=folder-key\nSHOP_KEY=shop-key\n',
    'realm.yaml':
      'version: 1\nsecrets: { sources: [env] }\nrunner:\n  models:\n' +
      "    shop: { provider: openai, model: gpt-6.1, key: '${secret:SHOP_KEY}' }\n",
  });
  let atStart: unknown;
  const { said, start } = await listen(['returns'], {}, async (at) => {
    atStart = shop.got.splice(0);
    const headers = { 'content-type': 'application/json' };
    await fetch(`${at}/returns`, { method: 'POST', headers, body: '{}' });
    await vi.waitFor(() => expect(shop.bodies.length).toBe(2), 30_000);
  });
  const sent = shop.got
    .filter(([what]) => !what.endsWith('?'))
    .map(([what, its]) => `${what}: ${String(its['x-api-key'] ?? its['authorization'])}`);
  // (1) red when listen judges by its own environment, or leaves the folder's out for a name of
  // realm.yaml, or asks a vendor with a key of the folder; (2) prints the errors, listen's questions
  // with their keys, and the key each step was sent with.
  expect({ errors: start.errors, isServing: start.isServing, atStart, sent }, said).toEqual({
    errors: [],
    isServing: true,
    atStart: [],
    sent: [`anthropic <- sort ${HAIKU}: folder-key`, 'openai <- answer gpt-6.1: Bearer shop-key'],
  });
}, 90_000);

it('check 3: the folder has the key of the other vendor only: it does not start, and says why', async () => {
  project('returns', [step('answer', '', 'openai:gpt-6.2')], {
    '.env': 'ANTHROPIC_API_KEY=folder-key\n',
  });
  // (1) red when it is only a warning; (2) prints the errors and whether it served.
  expect((await listen(['returns'])).start).toEqual(
    refused(
      "Error: workflow 'returns': Step 'answer' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends data only to Anthropic. To allow both, write 'vendors: [anthropic, openai]' under 'runner' in realm.yaml. Or start the run with --provider openai, or give the step a model of Anthropic. Nothing was started.",
    ),
  );
}, 60_000);

it('check 5: the key of one workflow’s folder is not the other’s', async () => {
  project('returns', [step('sort', '', HAIKU)], { '.env': 'ANTHROPIC_API_KEY=folder-key\n' });
  project('refund', [step('answer', '', HAIKU)]);
  // (1) red when a folder's `.env` is read into listen's own environment; (2) prints the errors.
  expect((await listen(['returns', 'refund'])).start).toEqual(
    refused(`${noKey('refund')} Nothing was started.`),
  );
}, 60_000);
