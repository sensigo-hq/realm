// recall-keys-m4.test.ts — memory unit 4: a lookup with several keys, and only the newest per ticket,
// through the BUILT `realm` command. The model is the repository's stub on the wire; the home is a
// SQLite home on a test clock. Checks 1 to 3 of plans/memory-recall/brief-unit-4.md.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHome, type TestHome } from '@sensigo/realm-testing';
import { startOpenAiStub, type OpenAiStub } from '../agent/test-support/openai-stub.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const HOUR_MS = 60 * 60 * 1000;
const HOME = 'maria@home.test';
const WORK = 'maria@work.test';

let scratch = '';
let location: TestHome;
let located: TempHome;
let stub: OpenAiStub;
/** What the model answers next. */
const answer = { percent: 0 };

const SENDER = 'key: { customer_email: run.params.sender }\n';
/** Her order's address, when an order was found, then the one she writes from. */
const BOTH = `key:
        - { customer_email: run.params.order_email }
        - { customer_email: run.params.sender }
`;

/** Look Maria's offers up, then decide one and save it under the address she writes from. */
const support = (id: string, recall: string, value = ''): string => `id: ${id}
name: Support
version: 1
params_schema:
  type: object
  required: [sender]
  properties:
    sender: { type: string }
    order_email: { type: string }
    ticket: {}
steps:
  check_offers:
    description: Look up earlier offers.
    execution: auto
    recall:
      memory: offers
      within_days: 90
      ${recall}
  decide:
    description: Decide the discount.
    execution: agent
    depends_on: [check_offers]
    prompt: '{{ context.resources.check_offers.items }}'
    input_schema:
      type: object
      properties: { percent: { type: number } }
      required: [percent]
    remember:
      as: offers
      ${SENDER}${value}      keep_days: 365
`;

function file(id: string, text: string): string {
  const dir = join(scratch, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'workflow.yaml'), text);
  return dir;
}

async function realm(...args: string[]): Promise<{ code: number | null; out: string }> {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: scratch,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: located.root!,
      NO_COLOR: '1',
      OPENAI_API_KEY: 'sk-test-recall-keys-0000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((done) => child.on('close', done));
  return { code, out };
}

/** Maria writes: a whole `realm agent` run, an hour after the last, the model offering `percent`. */
async function writes(dir: string, params: Record<string, unknown>, percent = 0) {
  await location.clock.advance(HOUR_MS);
  answer.percent = percent;
  const asked = stub.requests.length;
  const { out } = await realm(
    ...['agent', '--workflow', dir, '--params', JSON.stringify(params)],
    ...['--provider', 'openai', '--model', 'gpt-x', '--base-url', stub.baseUrl],
  );
  const id = /Run ID: (\S+)/.exec(out)?.[1] ?? `no run: ${out}`;
  const { record } = await located.home.runStore.get(id);
  const { input_summary, output_summary } = record.evidence.find(
    (e) => e.step_id === 'check_offers',
  )!;
  const prompt = stub.requests.slice(asked).map((r) => String(r.messages?.at(-1)?.content))[0];
  const items = JSON.parse(prompt ?? '[]') as { value: { percent: number } }[];
  return {
    /** The offers in the prompt the AI was given, in its order. */
    offers:
      prompt === undefined ? `the AI was not asked: ${out}` : items.map((i) => i.value.percent),
    key: output_summary['key'],
    input: input_summary,
    truncated: output_summary['truncated'],
  };
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'realm-recall-keys-'));
  location = await createTestHome({
    start: '2026-03-01T09:00:00.000Z',
    root: join(scratch, '.realm'),
  });
  located = await makeTempHome({ home: location.root });
  stub = await startOpenAiStub({ finalContent: answer });
}, 30_000);

afterAll(async () => {
  await stub?.close();
  await located?.cleanup();
  await location?.remove();
  rmSync(scratch, { recursive: true, force: true });
});

describe('a lookup with several keys, and only the newest per ticket (memory unit 4)', () => {
  it('check 1: three rounds of ticket 7 and an older ticket 9: the AI gets the latest of each', async () => {
    const dir = file(
      'tickets',
      support(
        'tickets',
        `${SENDER}      newest_per: ticket_id\n      limit: 2`,
        '      value: { percent: context.resources.decide.percent, ticket_id: run.params.ticket }\n',
      ),
    );
    const sender = HOME;
    await writes(dir, { sender, ticket: 9 }, 90);
    await writes(dir, { sender, ticket: 7 }, 71);
    await writes(dir, { sender, ticket: '7' }, 72);
    await writes(dir, { sender, ticket: 7 }, 73);
    const next = await writes(dir, { sender }, 50);
    // (a) red when the store is asked for only `limit` entries (90 is then not reached), when the
    //     oldest of a ticket is kept (71), or when 7 and "7" are two tickets; (b) prints the offers in
    //     the prompt, and `truncated`.
    expect([next.offers, next.truncated]).toEqual([[73, 90], false]);
    const last = await writes(dir, { sender });
    // The run before saved its offer without a ticket.
    // (a) red when an entry that has no such field is left out, or `truncated` counts only what the
    //     store was asked for; (b) prints the same two.
    expect([last.offers, last.truncated]).toEqual([[50, 73], true]);
  }, 120_000);

  it('check 2: an offer under each of her two addresses: both come back, the newer first, each once', async () => {
    const dir = file('addresses', support('addresses', BOTH.trimEnd()));
    await writes(dir, { sender: HOME }, 20);
    await writes(dir, { sender: WORK }, 10);
    const both = await writes(dir, { sender: WORK, order_email: HOME }, 5);
    const keys = [{ customer_email: HOME }, { customer_email: WORK }];
    // (a) red when the lists are joined in the keys' order; (b) prints the offers in the prompt, the
    //     keys in the output, and the step's input.
    expect([both.offers, both.key, both.input]).toEqual([[10, 20], keys, { keys }]);
    const same = await writes(dir, { sender: HOME, order_email: HOME });
    // (a) red when a repeated key is looked up twice; (b) prints the offers and the keys.
    expect([same.offers, same.key]).toEqual([[20], [{ customer_email: HOME }]]);
    const noOrder = await writes(dir, { sender: WORK });
    // (a) red when the first missing key stops the lookup, or empties it; (b) prints the same two.
    expect([noOrder.offers, noOrder.key]).toEqual([[5, 10], [{ customer_email: WORK }]]);
  }, 120_000);

  describe('check 3: the load', { timeout: 60_000 }, () => {
    const validated = async (recall: string) => {
      const { code, out } = await realm(
        'workflow',
        'validate',
        file('load', support('load', recall)),
      );
      const says = out.split('\n').filter((l) => /^(⚠|Invalid|\s*- )/.test(l));
      return { code, says: says.map((l) => l.replace(/ \(line \d+\)$/, '')) };
    };

    it("check 2's file loads with no finding, though an order may not be found", async () => {
      // (a) red when a right list is refused, or a key that may be missing is warned about while
      //     another is sure to be there; (b) prints what validate said.
      expect(await validated(BOTH.trimEnd())).toEqual({ code: 0, says: [] });
    });

    const ONE = '        - { customer_email: run.params.sender }\n';
    // (a) each is red when it is accepted; (b) prints what validate said.
    it.each([
      [
        'a list beside `reserve`',
        `${BOTH}      reserve: { for_days: 3 }`,
        "'reserve' holds one key, and this step has a list of keys. Give it the key the memory is saved under, and look up the others in a second step without 'reserve'.",
      ],
      [
        'a list of one',
        `key:\n${ONE}`,
        "'recall.key' is a list of 1; it must be one key, or a list of 2 to 5.",
      ],
      [
        'a list of six',
        `key:\n${ONE.repeat(6)}`,
        "'recall.key' is a list of 6; it must be one key, or a list of 2 to 5.",
      ],
      [
        'a dot in `newest_per`',
        `${SENDER}      newest_per: ticket.id`,
        '\'recall.newest_per\' is "ticket.id"; it must be the name of one saved field, without a dot.',
      ],
    ])('%s is refused', async (_what, recall, words) => {
      expect(await validated(recall.trimEnd())).toEqual({
        code: 1,
        says: [`Invalid workflow: Step 'check_offers': ${words}`],
      });
    });
  });
});
