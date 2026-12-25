// recall-g3u3b.test.ts — gap 3, unit 3b: a returning customer, through the BUILT `realm` command. The
// model is the repository's stub on the wire; the home is a SQLite home on a test clock, so months
// pass at once. Checks 1 to 4 of plans/memory-recall/brief-unit-3b.md.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvidenceSnapshot } from '@sensigo/realm';
import { createTestHome, type TestHome } from '@sensigo/realm-testing';
import { startOpenAiStub, type OpenAiStub } from '../agent/test-support/openai-stub.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
const MARIA = { customer_email: 'maria@example.test' };
const DAN = { customer_email: 'dan@example.test' };

let scratch = '';
let location: TestHome;
let located: TempHome;
let stub: OpenAiStub;
/** What the model answers next. */
const answer = { percent: 0 };

/** The support workflow: look the customer's offers up, then decide one and keep it `keepDays`. */
function supportWorkflow(id: string, options: { keepDays?: number; onMissingKey?: string } = {}) {
  const dir = join(scratch, id);
  mkdirSync(dir);
  writeFileSync(
    join(dir, 'workflow.yaml'),
    `id: ${id}
name: Support
version: 1
steps:
  recall_offers:
    description: Look up earlier offers.
    execution: auto
    recall:
      memory: offers
      key: { customer_email: run.params.customer_email }
      within_days: 90
${options.onMissingKey !== undefined ? `      on_missing_key: ${options.onMissingKey}\n` : ''}\
  decide:
    description: Decide the discount.
    execution: agent
    depends_on: [recall_offers]
    prompt: 'Earlier offers: {{ context.resources.recall_offers.items }}'
    input_schema:
      type: object
      properties: { percent: { type: number } }
      required: [percent]
    remember:
      as: offers
      key: { customer_email: run.params.customer_email }
      keep_days: ${options.keepDays ?? 365}
  look_again:
    description: Look up the earlier offers again, after this run saved its own.
    execution: auto
    depends_on: [decide]
    recall:
      memory: offers
      key: { customer_email: run.params.customer_email }
      within_days: 90
${options.onMissingKey !== undefined ? `      on_missing_key: ${options.onMissingKey}\n` : ''}\
`,
  );
  return dir;
}

async function realm(args: string[]): Promise<{ code: number | null; out: string }> {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: scratch,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: located.root!,
      OPENAI_API_KEY: 'sk-test-recall-g3u3b-0000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((done) => child.on('close', done));
  return { code, out };
}

/** One customer's message: a whole `realm agent` run, the model offering `percent`. */
async function message(dir: string, params: Record<string, unknown>, percent = 0) {
  answer.percent = percent;
  const asked = stub.requests.length;
  const { code, out } = await realm([
    ...['agent', '--workflow', dir, '--params', JSON.stringify({ ticket: 'T-1', ...params })],
    ...['--provider', 'openai', '--model', 'gpt-x', '--base-url', stub.baseUrl],
  ]);
  const id = /Run ID: (\S+)/.exec(out)?.[1] ?? `no run: ${out}`;
  const { record } = await located.home.runStore.get(id);
  const entry = record.evidence.find((e) => e.step_id === 'recall_offers') as EvidenceSnapshot;
  const again = record.evidence.find((e) => e.step_id === 'look_again');
  const items = entry.output_summary['items'] as Array<Record<string, unknown>> | undefined;
  return {
    id,
    code,
    out,
    entry,
    again: again?.output_summary['items'],
    items,
    offers: items?.map((i) => (i['value'] as { percent: number }).percent),
    prompt: stub.requests.slice(asked).map((r) => String(r.messages?.at(-1)?.content))[0],
  };
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'realm-recall-g3u3b-'));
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

describe('gap 3 (3b) — a returning customer', () => {
  it("checks 1 and 3: Maria's third run gets her two offers, newest first, one from a deleted run; Dan gets none", async () => {
    const dir = supportWorkflow('support');
    const first = await message(dir, MARIA, 20);
    await location.clock.advance(DAY_MS);
    const second = await message(dir, MARIA, 10);
    await location.clock.advance(DAY_MS);
    const third = await message(dir, MARIA, 5);
    const item = (run: string, at: string, percent: number) => ({
      ...{ run_id: run, workflow_version: 1, step: 'decide', at, supplied_by: 'agent' },
      value: { percent },
    });
    const newest = item(second.id, '2026-03-02T09:00:00.000Z', 10);
    const oldest = item(first.id, '2026-03-01T09:00:00.000Z', 20);
    // (a) red when the engine has no branch for `recall` (the step then succeeds with the run's
    //     params), or it asks for another key; (b) prints the output.
    expect(third.entry.output_summary).toEqual({
      memory: 'offers',
      key: MARIA,
      read_at: '2026-03-03T09:00:00.000Z',
      items: [newest, oldest],
      truncated: false,
    });
    // (a) red when the lookup after `decide` also returns the offer this run has just saved; (b)
    //     prints the items.
    expect(third.again).toEqual([newest, oldest]);
    // (a) red when the entry records the run's params, not the key, or says its output was copied
    //     from somewhere; (b) prints both fields.
    expect([third.entry.input_summary, third.entry.output_source]).toEqual([MARIA, undefined]);
    // (a) red when the prompt is built without the step's output; (b) prints the prompt.
    expect(third.prompt).toBe(`Earlier offers: ${JSON.stringify([newest, oldest], null, 2)}`);

    const dan = await message(dir, DAN, 5);
    // (a) red when the lookup ignores the key, or an empty result stops the step; (b) prints them.
    expect([dan.code, dan.items, dan.prompt]).toEqual([0, [], 'Earlier offers: []']);

    const purged = await realm(['run', 'purge', first.id, '--force']);
    await expect(located.home.runStore.get(first.id), purged.out).rejects.toThrow();
    const after = await message(dir, MARIA);
    // (a) red when the read joins the runs table (the deleted run's offer is then gone); (b) prints
    //     each offer's run.
    expect(after.items?.map((i) => i['run_id'])).toEqual([third.id, second.id, first.id]);
  }, 120_000);

  it('check 2: an offer from before the 90-day window, or past its 30-day keep time, does not come back', async () => {
    const kept365 = supportWorkflow('support-window');
    const kept30 = supportWorkflow('support-keep', { keepDays: 30 });
    await message(kept365, MARIA, 20);
    await message(kept30, MARIA, 20);
    // Each later run saves an offer of its own, under Maria's key: 0 marks those.
    await location.clock.advance(29 * DAY_MS);
    const day29 = await message(kept30, MARIA);
    await location.clock.advance(2 * DAY_MS);
    const day31 = await message(kept30, MARIA);
    await location.clock.advance(58 * DAY_MS);
    const day89 = await message(kept365, MARIA);
    await location.clock.advance(2 * DAY_MS);
    const day91 = await message(kept365, MARIA);
    // (a) red when the engine passes the wrong window start (day 91 then returns the 20) or the
    //     wrong now (day 31 does); (b) prints each day's offers.
    expect({
      day29: day29.offers,
      day31: day31.offers,
      day89: day89.offers,
      day91: day91.offers,
    }).toEqual({ day29: [20], day31: [0], day89: [20], day91: [0] });
  }, 120_000);

  it('check 4: a ticket with no usable email stops and names the key; `empty` goes on only when it is missing', async () => {
    const stops = supportWorkflow('support-stops');
    const empty = supportWorkflow('support-empty', { onMissingKey: 'empty' });
    const REMEDY = " To go on with an empty list instead, set 'recall.on_missing_key: empty'.";
    const said = (r: { code: number | null; out: string }) => [
      r.code,
      /could not look up .*$/m.exec(r.out)?.[0],
    ];
    const stopped = (why: string) => [
      1,
      `could not look up 'offers': its key 'customer_email' ${why}`,
    ];
    for (const [params, why] of [
      [{}, 'was not there.'],
      [{ customer_email: null }, 'was null.'],
      [{ customer_email: ' ' }, 'was empty.'],
    ] as const) {
      // (a) red when a missing key is looked up, or the way on is not named; (b) prints the words.
      expect(said(await message(stops, params))).toEqual(stopped(why + REMEDY));
      const went = await message(empty, params);
      // (a) red when `empty` stops for this reason; (b) prints the exit code and the items.
      expect([went.code, went.items]).toEqual([0, []]);
    }
    for (const [customer_email, why] of [
      ['[REDACTED]', 'was a masked value.'],
      [`${'m'.repeat(1_024)}@example.test`, 'was over 1 KB.'],
      [{ address: 'maria@example.test' }, 'was not text or a number.'],
    ] as const) {
      // (a) red when a key that can never be one is treated as a missing one; (b) prints the words.
      expect(said(await message(empty, { customer_email }))).toEqual(stopped(why));
    }
    // (a) red when the masked key names a way on that would not help; (b) prints the words.
    expect(said(await message(stops, { customer_email: '[REDACTED]' }))).toEqual(
      stopped('was a masked value.'),
    );
  }, 180_000);
});
