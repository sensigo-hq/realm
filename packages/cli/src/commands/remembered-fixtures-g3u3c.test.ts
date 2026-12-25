// remembered-fixtures-g3u3c.test.ts — gap 3, unit 3c: a workflow's test starts from a customer who has
// been here before, through the BUILT `realm workflow test`. Checks 4 and 5 of
// plans/memory-recall/brief-unit-3c.md.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

let scratch = '';
let folders = 0;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'realm-remembered-fixtures-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A step that saves an offer; `more` are lines of its own. */
const saver = (name: string, keepDays: number, more: string[] = []): string => `  ${name}:
    description: Offer a discount.
    execution: agent
    depends_on: [recall_offers]
    when: ${name === 'decide' ? 'recall_offers.items.length == 0' : "run.params.sender == 'nobody'"}
    prompt: Offer a discount.
    input_schema:
      type: object
      properties: { percent: { type: number } }
      required: [percent]
${more.map((l) => `    ${l}\n`).join('')}\
    remember:
      as: offers
      key: { customer_email: run.params.sender }
      value: { percent: context.resources.${name}.percent }
      keep_days: ${keepDays}
`;

/** The support workflow: no new offer for a customer who had one in the last 90 days. */
const support = (savers = saver('decide', 365)): string => `id: support
name: Support
version: 1
params_schema:
  type: object
  properties: { sender: { type: string } }
  required: [sender]
steps:
  recall_offers:
    description: Look up earlier offers.
    execution: auto
    recall:
      memory: offers
      key: { customer_email: run.params.sender }
      within_days: 90
${savers}`;

/** An entry of the `remembered` list, as an author writes it. */
const entry = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    memory: 'offers',
    key: { customer_email: 'maria@shop.com' },
    value: { percent: 20 },
    days_ago: 7,
    ...over,
  });

/** A test of the workflow for Maria: `list` is what earlier runs saved, `skipped` what must not run. */
const maria = (name: string, list: string, skipped: string[]): string => `name: ${name}
params: { sender: maria@shop.com }
agent_responses:
  decide: { percent: 10 }
${list}
expected:
  final_state: completed
  skipped_steps: [${skipped.join(', ')}]
`;
const remembered = (...entries: string[]): string =>
  ['remembered:', ...entries.map((e) => `  - ${e}`)].join('\n');

/** Runs `realm workflow test` on a workflow and its test files; its exit code and result lines. */
function realmTest(workflow: string, files: string[]): { code: number | null; says: string[] } {
  const dir = join(scratch, `w${++folders}`);
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'workflow.yaml'), workflow);
  files.forEach((text, i) => writeFileSync(join(dir, 'tests', `${10 + i}.yaml`), text));
  const r = spawnSync(
    process.execPath,
    [CLI, 'workflow', 'test', dir, '--fixtures', join(dir, 'tests')],
    {
      cwd: scratch,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '', HOME: scratch, NO_COLOR: '1' },
    },
  );
  const lines = (r.stdout + r.stderr).split('\n').map((l) => l.trim());
  return { code: r.status, says: lines.filter((l) => /^(PASS|FAIL|Error)/.test(l)) };
}

describe("a test file's `remembered` list (gap 3, unit 3c)", { timeout: 60_000 }, () => {
  it('check 4: with an offer from 7 days ago the workflow skips the new one; without it, it does not', () => {
    const tests = [
      maria('returning customer', remembered(entry()), ['decide']),
      maria('the same, the entry left out', '', ['decide']),
    ];
    // (a) red when the entry is not put in the test's store; (b) prints both results.
    expect(realmTest(support(), tests)).toEqual({
      code: 1,
      says: [
        'PASS returning customer',
        'FAIL the same, the entry left out: Expected skipped_steps ["decide"] but got []',
      ],
    });
  });

  it('check 4: two entries are two earlier runs, and both come back', () => {
    const twice = support().replace('items.length == 0', 'items.length != 2');
    const tests = [maria('two offers', remembered(entry(), entry({ days_ago: 30 })), ['decide'])];
    // (a) red when the entries share one run's id: the second is then taken for the first; (b)
    // prints the result.
    expect(realmTest(twice, tests)).toEqual({ code: 0, says: ['PASS two offers'] });
  });

  it('check 4: an entry past the keep time of the step that saved it does not come back', () => {
    const tests = [maria('offered 7 days ago, kept 5', remembered(entry()), [])];
    // (a) red when the entry's keep time does not count from the day it was saved; (b) prints it.
    expect(realmTest(support(saver('decide', 5)), tests)).toEqual({
      code: 0,
      says: ['PASS offered 7 days ago, kept 5'],
    });
  });

  it('check 4: an entry is saved by the first step in the file that could have saved it', () => {
    // `ask` asks a person and keeps 5 days; `decide` asks no one and keeps 365.
    const gate = ['trust: human_confirmed', 'gate: { choices: [send, drop] }'];
    const workflow = support(saver('ask', 5, gate) + saver('decide', 365));
    const tests = [
      maria('no choice, so decide saved it', remembered(entry()), ['ask', 'decide']),
      maria('a choice, so ask saved it', remembered(entry({ choice: 'send' })), ['ask']),
    ];
    // (a) red when the first step that saves the memory is taken whatever the entry says (both then
    // fail or expire as `ask`'s); (b) prints both results.
    expect(realmTest(workflow, tests)).toEqual({
      code: 0,
      says: ['PASS no choice, so decide saved it', 'PASS a choice, so ask saved it'],
    });
  });

  describe('check 5: an entry no step could have saved fails its own test, and says why', () => {
    const plain: Array<[string, Record<string, unknown>, string]> = [
      [
        'a memory no step saves',
        { memory: 'offer' },
        "no step in this workflow saves a memory called 'offer'. Saved here: 'offers'.",
      ],
      [
        'another key name',
        { key: { email: 'maria@shop.com' } },
        "its key uses 'email', but 'offers' is saved under 'customer_email'.",
      ],
      [
        'a key that is not text or a number',
        { key: { customer_email: true } },
        "its key 'customer_email' was not text or a number.",
      ],
      ['a blank key', { key: { customer_email: ' ' } }, "its key 'customer_email' was empty."],
      [
        'a key over 1 KB',
        { key: { customer_email: 'm'.repeat(1025) } },
        "its key 'customer_email' was over 1 KB.",
      ],
      [
        'a value over 32 KB',
        { value: { percent: 'x'.repeat(32 * 1024) } },
        'its value is over 32 KB, the most a step can save.',
      ],
      [
        'a value the step does not save',
        { value: { discount: 20 } },
        "step 'decide' saves no 'discount'; it saves 'percent'.",
      ],
      [
        'a choice where no one is asked',
        { choice: 'send' },
        "step 'decide' asks no person, so what it saves has no 'choice'.",
      ],
    ];
    const gated: typeof plain = [
      [
        'no choice where a person is asked',
        {},
        "step 'decide' saves when a person has answered, so the entry needs the 'choice': 'send', 'drop'.",
      ],
      [
        'a choice the question does not offer',
        { choice: 'sent' },
        "step 'decide' offers no choice 'sent'; it offers 'send', 'drop'.",
      ],
    ];
    let says: string[] = [];
    beforeAll(() => {
      const files = (rows: typeof plain): string[] => [
        ...rows.map(([name, over]) => maria(name, remembered(entry(over)), [])),
        maria('a right test beside them', '', []),
      ];
      const gate = ['trust: human_confirmed', 'gate: { choices: [send, drop] }'];
      const asks = files(gated).map((f) =>
        f.replace('expected:', 'gate_responses: { decide: send }\nexpected:'),
      );
      says = [
        ...realmTest(support(), files(plain)).says,
        ...realmTest(support(saver('decide', 365, gate)), asks).says,
      ];
    }, 60_000);

    // (a) each is red when its own condition is taken out of `savedBy` or `whyNotSavedBy`; (b) prints
    // every result line.
    it.each([...plain, ...gated])('%s', (name, _over, words) => {
      expect(says).toContain(`FAIL ${name}: 'remembered' entry 1: ${words}`);
    });

    it('and the right tests beside them still pass', () => {
      // (a) red when one bad entry stops the folder; (b) prints every result line.
      expect(says.filter((l) => l.startsWith('PASS'))).toEqual([
        'PASS a right test beside them',
        'PASS a right test beside them',
      ]);
    });
  });

  // (a) each is red when its name is taken out of the misspelled ones (`remember` and `remembred`: when the file's
  // names are not compared with `remembered`); (b) prints what the command said.
  it.each(['memory', 'memories', 'remember', 'recall', 'recalled', 'remembred'])(
    'check 5: a list called `%s` is refused',
    (list) => {
      const text = maria('returning customer', remembered(entry()).replace('remembered', list), []);
      expect(realmTest(support(), [text])).toEqual({
        code: 1,
        says: [
          `Error: Test 'returning customer': unknown list '${list}'. Did you mean 'remembered'?`,
        ],
      });
    },
  );

  it.each([
    ['no days_ago', { days_ago: undefined }, "needs 'days_ago': a whole number from 0 to 3650."],
    [
      'days_ago past ten years',
      { days_ago: 3651 },
      "'days_ago' must be a whole number from 0 to 3650.",
    ],
    [
      'a field an entry does not take',
      { when: 'last week' },
      "has no field 'when'. It takes memory, key, value, choice, days_ago, waiting.",
    ],
  ])('check 5: an entry with %s is refused', (_what, over, words) => {
    const text = maria('returning customer', remembered(entry(over)), []);
    // (a) red when that field of an entry is not checked; (b) prints what the command said.
    expect(realmTest(support(), [text])).toEqual({
      code: 1,
      says: [`Error: Test 'returning customer': 'remembered' entry 1 ${words}`],
    });
  });
});
