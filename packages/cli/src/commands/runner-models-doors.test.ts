// runner-models-doors.test.ts — Maria writes to the shop at night, and a webhook starts the refund
// workflow. The shop's `realm.yaml` sends the answering step to OpenAI. So `realm listen` speaks of the
// models that are really used, and `validate` says when no run can start. The BUILT `realm`, with
// stand-ins for both vendors and for the shop's machine.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  BOTH_KEYS,
  errors,
  makeModelShop,
  step,
  type ModelShop,
} from '../test-support/model-shop.js';
import { runIds } from '../test-support/temp-home.js';

const SONNET = 'claude-sonnet-4-6';
const WEBHOOK = 'trigger: { type: webhook, path: /refund, auth: { mode: none } }\n';
const LISTEN = ['listen', 'refund.yaml', '--port', '0'];

let shop: ModelShop;
beforeEach(async () => {
  shop = await makeModelShop();
});
afterEach(() => shop.close());

const lines = (said: string, ...words: string[]): string[] =>
  said.split('\n').filter((line) => words.some((word) => line.includes(word)));
const asked = (): string[] => shop.got.map(([what]) => what);
/** Runs `realm listen` until it serves; `then` is what happens meanwhile. */
const listen = (
  env: Record<string, string>,
  args: string[],
  then: (at: string) => Promise<unknown> = () => Promise.resolve(),
) => {
  let isServing = false;
  return shop.realm(env, args, (said, stop) => {
    const at = /realm listen on (\S+) /.exec(said)?.[1];
    if (at === undefined || isServing) return;
    isServing = true;
    void then(`http://${at}`).finally(stop);
  });
};
/** Sends the shop a message, as its form does, and waits for the run's end. */
const mail = async (at: string): Promise<void> => {
  const headers = { 'content-type': 'application/json' };
  const answer = await fetch(`${at}/refund`, { method: 'POST', headers, body: '{}' });
  const { run_id } = (await answer.json()) as { run_id: string };
  await vi.waitFor(async () => {
    const { record } = await shop.h.home.runStore.get(run_id);
    expect(record.terminal_state).toBe(true);
  }, 30_000);
};

it('check 1: `realm listen` says where each step goes, asks OpenAI about the model that will answer, and the webhook’s run is answered by it', async () => {
  shop.write(WEBHOOK, step('sort', '', 'claude-haiku-5-5'), step('answer', 'sort', SONNET));
  shop.swap(`${SONNET}: openai:gpt-6.1`);
  let atStart: string[] = [];
  const { said } = await listen(BOTH_KEYS, [...LISTEN, '--provider', 'anthropic'], async (at) => {
    atStart = asked().sort();
    await mail(at);
  });
  // Red if: the file's own model is looked up; the start names it in the place of the one that is used;
  // the run is answered by another. On failure prints: the questions, the line, and who got which step.
  expect(
    { atStart, said: lines(said, 'listen: models'), steps: asked().filter((w) => !/\?/.test(w)) },
    said,
  ).toEqual({
    atStart: ['anthropic <- is there claude-haiku-5-5?', 'openai <- is there gpt-6.1?'],
    said: [
      'listen: models {"workflow":"refund","models":"claude-haiku-5-5 at Anthropic (sort), gpt-6.1 at OpenAI (answer)",' +
        '"replaced":"realm.yaml replaces claude-sonnet-4-6 with gpt-6.1 (answer)"}',
    ],
    steps: ['anthropic <- sort claude-haiku-5-5', 'openai <- answer gpt-6.1'],
  });
}, 120_000);

it('check 2: two projects behind one `realm listen`, each judged by its own `realm.yaml`', async () => {
  for (const [project, model] of [
    ['shoes', 'openai:gpt-6.1'],
    ['hats', 'claude-opus-5-5'],
  ]) {
    mkdirSync(join(shop.h.root, project!, '.git'), { recursive: true });
    writeFileSync(
      join(shop.h.root, project!, 'workflow.yaml'),
      `id: ${project}\nname: Refund\nversion: 1\n${WEBHOOK.replace('/refund', `/${project}`)}steps:\n${step('answer', '', SONNET)}`,
    );
    writeFileSync(
      join(shop.h.root, project!, 'realm.yaml'),
      `version: 1\nrunner: { models: { ${SONNET}: '${model}' } }\n`,
    );
  }
  const args = ['listen', 'shoes', 'hats', '--port', '0', '--provider', 'anthropic'];
  const { said } = await listen(BOTH_KEYS, args);
  // Red if: one project's file is read for both. On failure prints: the lines and the questions.
  expect({ said: lines(said, 'listen: models'), asked: asked().sort() }, said).toEqual({
    said: [
      'listen: models {"workflow":"shoes","models":"gpt-6.1 at OpenAI (answer)","replaced":"realm.yaml replaces claude-sonnet-4-6 with gpt-6.1 (answer)"}',
      'listen: models {"workflow":"hats","models":"claude-opus-5-5 at Anthropic (answer)","replaced":"realm.yaml replaces claude-sonnet-4-6 with claude-opus-5-5 (answer)"}',
    ],
    asked: ['anthropic <- is there claude-opus-5-5?', 'openai <- is there gpt-6.1?'],
  });
}, 60_000);

it('check 3: `realm listen` does not start when no key can help, and starts with a warning when one can', async () => {
  shop.write(WEBHOOK, step('answer', '', 'shop'));
  const unknown = await listen(BOTH_KEYS, LISTEN);
  shop.write(WEBHOOK, step('answer', '', 'openai:gpt-6.1'));
  writeFileSync(join(shop.h.root, 'realm.yaml'), 'version: 1\nrunner: { vendors: [anthropic] }\n');
  const leftOut = await listen(BOTH_KEYS, LISTEN);
  shop.write(WEBHOOK, step('answer', '', SONNET));
  shop.swap(`${SONNET}: openai:gpt-6.1`);
  const noKey = await listen({ ANTHROPIC_API_KEY: 'anthropic-key' }, LISTEN);
  // Red if: a refusal is left to the first webhook, or made a warning; a missing key stops the start,
  // or isn't said. On failure prints: what each start said, and whether it served.
  expect({
    unknown: errors(unknown.said),
    leftOut: errors(leftOut.said),
    noKey: lines(noKey.said, 'Error', 'refused', 'realm listen on').map((line) =>
      line.replace(/on 127.*/, 'on …'),
    ),
  }).toEqual({
    unknown: [
      "Error: workflow 'refund': Step 'answer': 'shop' is not read as a model id, because a value of only letters and underscores is a name, and no such name is defined. Write the full id, for example 'shop:latest' for a model on Ollama. Nothing was started.",
    ],
    leftOut: [
      "Error: workflow 'refund': Step 'answer' asks for OpenAI (model 'openai:gpt-6.1'), and this run sends data only to Anthropic. To allow both, write 'vendors: [anthropic, openai]' under 'runner' in realm.yaml. Or give the step a model of Anthropic. Nothing was started.",
    ],
    noKey: [
      "listen: with the API key set here, each run of 'refund' will be refused: Step 'answer' sends to OpenAI (model 'gpt-6.1'), and OPENAI_API_KEY is not set or is empty. Set OPENAI_API_KEY.",
      'realm listen on …',
    ],
  });
}, 90_000);

it('check 4: `realm.yaml` changes while `realm listen` serves: the next daily look speaks of the new model', async () => {
  shop.write(WEBHOOK, step('answer', '', SONNET));
  shop.swap(`${SONNET}: openai:gpt-6.1`);
  const { said } = await listen(BOTH_KEYS, [...LISTEN, '--provider', 'anthropic'], async () => {
    shop.swap(`${SONNET}: openai:gpt-6.2`);
    await vi.waitFor(() => expect(asked()).toContain('openai <- is there gpt-6.2?'), 30_000);
    await vi.waitFor(() => expect(shop.got.length).toBeGreaterThan(4), 30_000);
  });
  // Red if: the file of the start is kept, or the same line is said again each day.
  // On failure prints: the lines about the models.
  expect(lines(said, 'listen: models').map((line) => /"models":"[^"]*"/.exec(line)![0])).toEqual([
    '"models":"gpt-6.1 at OpenAI (answer)"',
    '"models":"gpt-6.2 at OpenAI (answer)"',
  ]);
}, 60_000);

it('check 5: a workflow that sends nothing to a model runs under `realm agent` and `realm listen` without a key', async () => {
  shop.write(WEBHOOK, '  note: { description: Notes the refund., execution: auto }\n');
  const { code, said } = await shop.agent({}, '--register');
  const heard = await listen({}, LISTEN, mail);
  const ends = await Promise.all(
    (await runIds(shop.h.home.runStore)).map(
      async (id) => (await shop.h.home.runStore.get(id)).record.run_phase,
    ),
  );
  // Red if: a key is asked for before the workflow is known. On failure prints: what was said, and how
  // each run ended.
  expect({ code, errors: errors(said + heard.said), ends }, said + heard.said).toEqual({
    code: 0,
    errors: [],
    ends: ['completed', 'completed'],
  });
}, 90_000);

it('check 6: `validate` says that no run can start on `model: sonnet`, until `realm.yaml` defines it; and its cache line judges the model that is used', async () => {
  shop.write('', step('sort', '', 'sonnet'), step('answer', 'sort', SONNET));
  const validate = (...more: string[]) =>
    shop.realm({}, ['workflow', 'validate', 'refund.yaml', ...more]);
  const before = await validate();
  const strictBefore = await validate('--strict');
  writeFileSync(
    join(shop.h.root, 'realm.yaml'),
    `version: 1\nrunner:\n  cache: { economics: prices.yaml }\n  models:\n    ${SONNET}: openai:gpt-6.1\n` +
      '    sonnet: { provider: anthropic, model: claude-sonnet-5-5 }\n',
  );
  const prices = 'prices: [{ per_million_tokens: { input: 3, output: 15 } }]';
  writeFileSync(
    join(shop.h.root, 'prices.yaml'),
    `version: 1\ncurrency: USD\nmodels:\n  gpt-6.1: { min_cacheable_tokens: 4096, ${prices} }\n`,
  );
  const after = await validate();
  const strictAfter = await validate('--strict');
  const cacheLine = lines(after.said, 'cache: answer')[0]!;
  // Red if: the judgement isn't given what realm.yaml says; the line doesn't count under `--strict`.
  // On failure prints: the four exit codes, the warnings, and the cache line without its sizes.
  expect({
    codes: [before, strictBefore, after, strictAfter].map(({ code }) => code),
    warned: [before, after].map(({ said }) => lines(said, '⚠')),
    cacheLine: cacheLine.replace(/— .*? \(estimate\)/, '— …'),
  }).toEqual({
    codes: [0, 1, 0, 0],
    warned: [
      [
        "⚠ realm agent will refuse every run in this project: Step 'sort': 'sonnet' is not read as a model id, because a value of only letters and underscores is a name, and no such name is defined. Write the full id, for example 'sonnet:latest' for a model on Ollama.",
      ],
      [],
    ],
    cacheLine:
      'cache: answer — … — below the floor for gpt-6.1 (4,096, your economics file): this step cannot cache on it — realm.yaml puts gpt-6.1 in the place of claude-sonnet-4-6',
  });
}, 90_000);

it('`validate` says that no run can start when a step is refused each way, though for another reason: its model takes no effort, or can’t call tools', async () => {
  const servers = "mcp_servers: [{ id: shop, transport: stdio, command: 'true' }]\n";
  const tools = ", input_schema: { type: object }, tools: ['shop:look']";
  const warned = async (top: string, ...steps: string[]): Promise<string[]> => {
    shop.write(top, ...steps);
    return lines((await shop.realm({}, ['workflow', 'validate', 'refund.yaml'])).said, '⚠ realm');
  };
  const low = ', effort: low';
  const bare = step('sort', '', 'gpt-4.1', low);
  // (1) red when a step counts only if it is refused for the same reason at OpenAI and at Anthropic,
  // or when a provider module, which can take the bare id, is left out; (2) prints the warnings of each.
  const warnings = {
    effort: await warned('', step('sort', '', 'openai:gpt-4.1', low)),
    default: await warned('defaults: { model: openai:gpt-4.1, effort: low }\n', step('sort', '')),
    tools: await warned(servers, step('sort', '', 'openai:o1', tools)),
    bare: await warned('', bare),
  };
  writeFileSync(join(shop.h.root, 'realm.yaml'), 'version: 1\nrunner: { vendors: [openai] }\n');
  expect({ ...warnings, bareAtOpenAI: await warned('', bare) }).toEqual({
    effort: [
      "⚠ realm agent will refuse every run in this project: Step 'sort' asks for effort 'low', and its model gpt-4.1 takes none. Remove the effort, or name another model.",
    ],
    default: [
      "⚠ realm agent will refuse every run in this project: 'defaults' asks for effort 'low', and its model gpt-4.1 takes none. Remove the effort, or name another model.",
    ],
    tools: [
      "⚠ realm agent will refuse every run in this project: Step 'sort' uses tools, and its model 'o1' can't call tools. Give the step another model.",
    ],
    bare: [],
    bareAtOpenAI: [],
  });
}, 60_000);
