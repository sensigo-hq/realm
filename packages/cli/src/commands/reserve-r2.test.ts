// reserve-r2.test.ts — Maria writes twice, and is made one offer: a lookup with `reserve:`, and the check
// just before the send, through the BUILT `realm` command on a SQLite home with a test clock. The step
// that sends writes each call to a file, so an offer is counted, never assumed. Checks 1 to 6 of
// plans/memory-overlap/brief-r2.md.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHome, type TestHome } from '@sensigo/realm-testing';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
const MARIA = 'maria@example.test';

let scratch = '';
let location: TestHome;
let located: TempHome;

/**
 * Drafting an offer asks me; `send_offer` sends it and saves it. A "no" goes on to a plain reply, which
 * waits for me too, so the run is still open after it.
 */
const support = (id: string): string => `id: ${id}
name: Support
version: 1
extensions: ./steps.mjs
params_schema:
  type: object
  properties: { sender: { type: string } }
  required: [sender]
steps:
  check_offers:
    description: Is this customer's offer free, waiting or made?
    execution: auto
    recall:
      memory: offers
      key: { customer_email: run.params.sender }
      within_days: 90
      reserve: { for_days: 3 }
  draft_offer:
    description: Draft the offer.
    execution: auto
    depends_on: [check_offers]
    when: check_offers.reserved == true
    trust: human_confirmed
    gate: { choices: [approve, reject] }
  send_offer:
    description: Send the offer.
    execution: auto
    depends_on: [draft_offer]
    when: draft_offer.choice == 'approve'
    handler: send
    timeout_seconds: 60
    retry: { max_attempts: 3, backoff: fixed, base_delay_ms: 1 }
    remember:
      as: offers
      key: { customer_email: run.params.sender }
      keep_days: 365
  plain_reply:
    description: Write a reply with no offer.
    execution: auto
    depends_on: [draft_offer]
    when: draft_offer.choice == 'reject'
    trust: human_confirmed
  reply_without_offer:
    description: Answer without an offer.
    execution: auto
    depends_on: [check_offers]
    when: check_offers.reserved == false
    handler: reply
`;

/** `send` writes each call down, then fails if a file says so; with \`gone\` there, it is not registered. */
const STEPS = `import { appendFileSync, existsSync } from 'node:fs';
const at = (name) => new URL(name, import.meta.url);
const send = {
  id: 'send',
  execute: async (_input, context) => {
    appendFileSync(at('./sent.txt'), context.run_id + '\\n');
    if (existsSync(at('./breaks'))) throw new Error('the mail server hung up');
    return { data: { percent: 20 } };
  },
};
const reply = { id: 'reply', execute: async () => ({ data: { said: 'no offer' } }) };
const call = async () => {
  appendFileSync(at('./sent.txt'), 'by a service\\n');
  return { status: 200, data: { percent: 20 } };
};
const post = { id: 'post', fetch: call, create: call, update: call };
export default { adapters: { post }, handlers: { reply, ...(existsSync(at('./gone')) ? {} : { send }) } };
`;

function realm(...args: string[]): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: scratch,
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '', HOME: located.root!, NO_COLOR: '1' },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

/** A folder with the steps' code in it. */
function folder(name: string): string {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(join(dir, 'steps.mjs'), STEPS);
  return dir;
}

/** The support workflow in a folder of its own, registered; and what its runs did. */
function shop(id: string, text = support(id)) {
  const dir = folder(id);
  writeFileSync(join(dir, 'workflow.yaml'), text);
  const registered = realm('workflow', 'register', dir);
  expect(registered.code, registered.out).toBe(0);
  const record = async (run: string) => (await located.home.runStore.get(run)).record;
  return {
    /** The runs \`send\` was called for, a line for each call. */
    sent: (): string[] => {
      const file = join(dir, 'sent.txt');
      return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
    },
    /** Puts \`breaks\` or \`gone\` there, or takes it away. */
    mark: (name: 'breaks' | 'gone', there: boolean): void => {
      if (there) writeFileSync(join(dir, name), '');
      else rmSync(join(dir, name));
    },
    /** Maria writes: a new run, taken as far as it goes on its own. */
    async writes() {
      const { record: made } = await located.home.runStore.create({
        workflowId: id,
        workflowVersion: 1,
        params: { sender: MARIA },
      });
      realm('run', 'advance', made.id);
      const now = await record(made.id);
      const lookup = now.evidence.find((e) => e.step_id === 'check_offers');
      const { reserved, state, holder, items } = lookup!.output_summary as Record<string, unknown>;
      return {
        id: made.id,
        told: { reserved, state, ...(holder !== undefined ? { holder } : {}) },
        items: (items as { run_id: string }[]).map((i) => i.run_id),
        phase: now.run_phase,
        done: now.completed_steps,
      };
    },
    /** I answer the question the run waits on, and the run goes on as far as it can. */
    async answer(run: string, choice: string) {
      const gate = (await record(run)).pending_gate!.gate_id;
      expect(realm('run', 'respond', run, '--gate', gate, '--choice', choice).code).toBe(0);
      realm('run', 'advance', run);
    },
    record,
  };
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'realm-reserve-r2-'));
  location = await createTestHome({
    start: '2026-03-01T09:00:00.000Z',
    root: join(scratch, '.realm'),
  });
  located = await makeTempHome({ home: location.root });
}, 30_000);

afterAll(async () => {
  await located?.cleanup();
  await location?.remove();
  rmSync(scratch, { recursive: true, force: true });
});

const FREE = { reserved: true, state: 'reserved' };

describe('one offer for Maria (R2)', () => {
  it('check 1: while her first offer waits for my approval, her second run ends without one and names the first run', async () => {
    const s = shop('waits');
    const since = location.clock.now().toISOString();
    const first = await s.writes();
    // (a) red when the lookup never reserves; (b) prints what the run was told and where it stands.
    expect([first.told, first.phase]).toEqual([FREE, 'gate_waiting']);
    await location.clock.advance(60 * 60 * 1000);
    const second = await s.writes();
    // (a) red when the lookup answers `reserved` whatever the store says (the run then waits for me
    //     with a second offer); (b) prints what it was told, where it stands and the steps it did.
    expect([second.told, second.phase, second.done]).toEqual([
      {
        reserved: false,
        state: 'waiting',
        holder: { run_id: first.id, since, until: '2026-03-04T09:00:00.000Z' },
      },
      'completed',
      ['check_offers', 'reply_without_offer'],
    ]);
    // (a) red when the holder comes last in the lookup's output, which this command cuts; (b) prints
    //     what the command shows of the second run.
    expect(realm('run', 'inspect', second.id).out).toContain(first.id);
  }, 60_000);

  it('check 2: my yes sends one offer and her next run is told it was made; my no frees it at once', async () => {
    const yes = shop('approved');
    const first = await yes.writes();
    await yes.answer(first.id, 'approve');
    const third = await yes.writes();
    // (a) red when the send is not called, or its entry is not saved; (b) prints the calls, and what
    //     the next run was told and found.
    expect([yes.sent(), third.told, third.items]).toEqual([
      [first.id],
      { reserved: false, state: 'made' },
      [first.id],
    ]);

    const no = shop('refused');
    const refused = await no.writes();
    await no.answer(refused.id, 'reject');
    const next = await no.writes();
    // (a) red when the steps that save the offer are not named to the store: the first run is still
    //     open, waiting on its plain reply; (b) prints both runs.
    expect([(await no.record(refused.id)).run_phase, next.told, next.phase]).toEqual([
      'gate_waiting',
      FREE,
      'gate_waiting',
    ]);
  }, 60_000);

  /** `send_offer` sends through a service, not a handler: `post` writes each call down as `send` does. */
  const withService = (text: string): string =>
    text
      .replace('steps:\n', 'services:\n  mail: { adapter: post }\nsteps:\n')
      .replace('handler: send\n', 'uses_service: mail\n    service_method: create\n');

  it.each([
    ['a handler', support('late')],
    ['a service', withService(support('late-service'))],
  ])(
    'check 3: the send is %s; after the limit another run makes the offer; when I then approve the first, it calls nothing and names that run',
    async (_what, text) => {
      const s = shop(/id: (.*)/.exec(text)![1]!, text);
      const first = await s.writes();
      await location.clock.advance(3 * DAY_MS);
      const second = await s.writes();
      await s.answer(second.id, 'approve');
      const at = location.clock.now().toISOString();
      await location.clock.advance(60 * 60 * 1000);
      await s.answer(first.id, 'approve');
      const { run_phase, evidence } = await s.record(first.id);
      // (a) red when the check before the send is left out: `send` is then called for the first run
      //     too; (b) prints how many calls there were.
      expect([s.sent().length, (await s.record(second.id)).run_phase]).toEqual([1, 'completed']);
      const tries = evidence.filter((e) => e.step_id === 'send_offer');
      // (a) red when the run goes on, or a step that lost its turn is tried again (three entries, not
      //     one); (b) prints the run's phase, and each try's error.
      expect([run_phase, tries.map((e) => [e.error_code, e.error])]).toEqual([
        'failed',
        [
          [
            'STATE_MEMORY_HELD',
            `Step 'send_offer' was not started: run ${second.id} already saved 'offers' for this key at ${at}.`,
          ],
        ],
      ]);
    },
    60_000,
  );

  it('check 4: a send that failed halfway keeps the offer until the limit; a run abandoned before its send does not', async () => {
    const s = shop('halfway');
    s.mark('breaks', true);
    const first = await s.writes();
    await s.answer(first.id, 'approve');
    const { run_phase } = await s.record(first.id);
    const soon = await s.writes();
    // (a) red when the store is told of the start only after the call: the failed run then holds
    //     nothing; (b) prints the calls, the first run's end, and what the next was told.
    expect([s.sent(), run_phase, soon.told.state]).toEqual([[first.id], 'failed', 'waiting']);
    await location.clock.advance(3 * DAY_MS);
    // (a) red when the limit is not `for_days` long from the send; (b) prints what the run was told.
    expect((await s.writes()).told).toEqual(FREE);

    // One step more, `noted`, just before the send: the same `realm run advance` that does it goes on
    // to the send, and finds that the project has no such handler.
    const noted = `  noted:
    description: Note my answer.
    execution: auto
    depends_on: [draft_offer]
    handler: reply
`;
    const gone = shop(
      'stopped',
      support('stopped')
        .replace('  send_offer:\n', `${noted}  send_offer:\n`)
        .replace(
          "depends_on: [draft_offer]\n    when: draft_offer.choice == 'approve'",
          "depends_on: [draft_offer, noted]\n    when: draft_offer.choice == 'approve'",
        ),
    );
    const stopped = await gone.writes();
    gone.mark('gone', true);
    await gone.answer(stopped.id, 'approve');
    const { capability_blocks } = await gone.record(stopped.id);
    expect(realm('run', 'abandon', stopped.id).code).toBe(0);
    const next = await gone.writes();
    // (a) red when the check comes before the handler is looked up: the send then counts as started;
    //     (b) prints the step that was stopped, the calls, and what the next run was told.
    expect([Object.keys(capability_blocks ?? {}), gone.sent(), next.told]).toEqual([
      ['send_offer'],
      [],
      FREE,
    ]);
  }, 90_000);
});

describe(
  'check 5: a workflow whose offer Realm could not guard is refused',
  { timeout: 60_000 },
  () => {
    const VALIDATED = support('validated');
    const saves = / {4}remember:\n(?: {6}.*\n)+/.exec(VALIDATED)![0];
    const moved = (from: string, to: string) => VALIDATED.replace(saves, '').replace(from, to);
    /** What \`realm workflow validate\` refuses in \`text\`, each problem without its line number. */
    const refused = (text: string): { code: number | null; says: string[] } => {
      const dir = folder('validated');
      const file = join(dir, 'workflow.yaml');
      writeFileSync(file, text);
      const { code, out } = realm('workflow', 'validate', file);
      const says = out.split('\n').filter((l) => /^(⚠|Invalid|\s*- |Step)/.test(l));
      return { code, says: says.map((l) => l.replace(/ \(line \d+\)$/, '')) };
    };
    const one = (words: string) => ({ code: 1, says: [`Invalid workflow: ${words}`] });
    const AGENT = 'execution: agent\n    prompt: Send it.\n';
    const RANGE = 'a whole number from 1 to 30.';

    it('and the workflow of checks 1 to 4 loads clean', () => {
      // (a) red when any of the six refuses or warns about a right file; (b) prints what validate said.
      expect(refused(VALIDATED)).toEqual({ code: 0, says: [] });
    });

    // (a) each is red when its rule is taken out; (b) prints what validate said.
    it.each<[string, () => string, string]>([
      [
        '1: the step that asks me saves the offer',
        () =>
          moved(
            '    gate: { choices: [approve, reject] }\n',
            `    handler: reply\n    gate: { choices: [approve, reject] }\n${saves}`,
          ),
        `Step 'draft_offer': it asks a person and also saves 'offers', which 'check_offers' reserves. A "no" would then be saved as if it were a yes. Move 'remember' to the step that acts on the answer.`,
      ],
      [
        '2: an AI step saves it',
        () =>
          VALIDATED.replace(
            /execution: auto\n( {4}depends_on: \[draft_offer\]\n {4}when: .*'approve'\n) {4}handler: send\n {4}timeout_seconds: 60\n {4}retry: .*\n/,
            `${AGENT}$1`,
          ),
        "Step 'send_offer': an AI step can't save 'offers', which 'check_offers' reserves: it could act before Realm checks that this run still has it. Move 'remember' to an auto step with 'handler' or 'uses_service' that does the work.",
      ],
      [
        '3: it is saved under another path',
        () =>
          VALIDATED.replace(
            saves,
            saves.replace('run.params.sender', 'context.resources.check_offers.key.customer_email'),
          ),
        "Step 'send_offer': it saves 'offers' under customer_email from 'context.resources.check_offers.key.customer_email', but 'check_offers' reserves it from 'run.params.sender'. Two spellings of one address would count as two keys. Use the same path in both.",
      ],
      [
        '4: a missing key gives an empty list',
        () =>
          VALIDATED.replace('within_days: 90\n', 'within_days: 90\n      on_missing_key: empty\n'),
        "Step 'check_offers': 'reserve' needs a key, so it doesn't go with 'on_missing_key: empty'. Remove one of them.",
      ],
      [
        '5: two steps reserve it',
        () => {
          const step = / {2}check_offers:\n(?: {4}.*\n)+/.exec(VALIDATED)![0];
          return VALIDATED + step.replace('check_offers', 'check_again');
        },
        "Steps 'check_offers' and 'check_again' both reserve 'offers'. Let one reserve it, and remove 'reserve' from the other.",
      ],
      [
        '6: no for_days',
        () => VALIDATED.replace('{ for_days: 3 }', '{}'),
        `Step 'check_offers': 'recall.reserve' needs 'for_days': how many days one run may hold the key, ${RANGE}`,
      ],
      [
        '6: for_days past a month',
        () => VALIDATED.replace('for_days: 3', 'for_days: 31'),
        `Step 'check_offers': 'recall.reserve.for_days' is 31; it must be ${RANGE}`,
      ],
      [
        '6: a name reserve does not take',
        () => VALIDATED.replace('for_days: 3', 'for_days: 3, hours: 4'),
        "Step 'check_offers': 'recall.reserve' has no 'hours'. It takes only for_days.",
      ],
    ])('%s', (_what, text, words) => {
      expect(refused(text())).toEqual(one(words));
    });

    it('a saving step whose own block is refused gets that one refusal', () => {
      const text = VALIDATED.replace(
        /execution: auto\n( {4}depends_on: \[draft_offer\]\n {4}when: .*'approve'\n) {4}handler: send\n {4}timeout_seconds: 60\n {4}retry: .*\n/,
        `${AGENT}$1`,
      ).replace('keep_days: 365', 'keep_days: 0');
      // (a) red when a refused block is held against the reservation too; (b) prints what validate said.
      expect(refused(text)).toEqual(
        one(
          "Step 'send_offer': 'remember.keep_days' is 0; it must be a whole number from 1 to 3650.",
        ),
      );
    });
  },
);

describe(
  "check 6: the docs' example and its three tests run as they are written",
  { timeout: 60_000 },
  () => {
    const page = (path: string): string =>
      readFileSync(fileURLToPath(new URL(`../../../../docs/${path}`, import.meta.url)), 'utf8');
    /** The yaml blocks of the part of a page that starts with `from`, up to the next heading. */
    const blocks = (text: string, from: string): string[] => {
      const part = text.slice(text.indexOf(from)).split(/\n#{2,3} /)[0]!;
      return [...part.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]!);
    };
    const [workflow] = blocks(page('reference/workflow/step-fields.md'), '### Make one offer');
    const tests = blocks(page('guides/test-a-workflow.md'), 'When the lookup [reserves the offer]');

    function realmTest(name: string, text: string, files: string[]): string[] {
      const dir = join(scratch, name);
      mkdirSync(join(dir, 'tests'), { recursive: true });
      writeFileSync(join(dir, 'workflow.yaml'), text);
      files.forEach((f, i) => writeFileSync(join(dir, 'tests', `${i}.yaml`), f));
      const { out } = realm('workflow', 'test', dir, '--fixtures', join(dir, 'tests'));
      return out.split('\n').flatMap((l) => (/^\s*(PASS|FAIL|Error)/.test(l) ? [l.trim()] : []));
    }

    it('nothing saved, another run waiting, an offer from 7 days ago: each takes its branch', () => {
      // (a) red when `waiting` puts no run in the test's store (the second then fails: it is asked to
      //     draft an offer), or the page's workflow or tests don't run; (b) prints each result.
      expect(realmTest('docs', workflow!, tests)).toEqual([
        'PASS a new customer is made an offer',
        'PASS a customer whose offer is waiting gets a reply without one',
        'PASS a customer who was made an offer last week gets no second one',
      ]);
    });

    it('a waiting entry that no run could have left fails its test, and says why', () => {
      const waiting = tests[1]!;
      const says = (name: string, words: string) => `FAIL ${name}: 'remembered' entry 1: ${words}`;
      const [name] = /(?<=name: ).*/.exec(waiting)!;
      // (a) red when what stands beside `waiting` is not looked at; (b) prints the result.
      expect(
        realmTest('beside', workflow!, [waiting.replace('true', 'true\n    days_ago: 7')]),
      ).toEqual([
        says(
          name!,
          "'waiting' says that another run hasn't saved 'offers' yet, so the entry takes no 'days_ago'.",
        ),
      ]);
      const plain = workflow!
        .replace(/ +reserve: .*\n/, '')
        .replaceAll(/check_offers.reserved == \w+/g, 'check_offers.truncated == false');
      // (a) red when the workflow is not asked whether it reserves the memory; (b) prints the result.
      expect(realmTest('plain', plain, [waiting])).toEqual([
        says(
          name!,
          "no step in this workflow reserves 'offers', so no run can be waiting. Add 'reserve' to the step that looks it up, or take the entry out.",
        ),
      ]);
    });
  },
);
