// validate-lookup-fields-m5.test.ts — memory unit 5: a typo in what a step reads from a lookup is caught
// when the workflow loads, through the built `realm workflow validate`. Checks 1 to 3 of
// plans/memory-recall/brief-unit-5.md.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const ITEMS = 'context.resources.check_offers.items';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const KEY = { customer_email: 'run.params.sender' };
/** The step that sends the offer and saves it, saying what: its discount and its ticket. */
const SENDS = {
  handler: 'check_quotes',
  remember: {
    as: 'offers',
    key: KEY,
    value: { discount: 'run.params.discount', ticket_id: 'run.params.ticket' },
    keep_days: 365,
  },
};

/** Maria's earlier offers are looked up, a reply is drafted from them, and each of `savers` saves one. */
function validate(
  prompt: string,
  { recall = {}, savers = [SENDS] }: { recall?: object; savers?: object[] } = {},
): { status: number | null; lines: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'realm-lookup-fields-'));
  dirs.push(dir);
  const string = { type: 'string' };
  const workflow = {
    id: 'support',
    name: 'Support',
    version: 1,
    params_schema: {
      type: 'object',
      required: ['sender', 'ticket', 'discount'],
      properties: { sender: string, ticket: string, discount: string },
    },
    steps: {
      check_offers: {
        execution: 'auto',
        description: 'Look up earlier offers.',
        recall: { memory: 'offers', key: KEY, within_days: 90, ...recall },
      },
      draft_reply: {
        execution: 'agent',
        description: 'Draft a reply.',
        depends_on: ['check_offers'],
        prompt,
      },
      ...Object.fromEntries(
        savers.map((saver, i) => [
          `send_${i + 1}`,
          { execution: 'auto', description: 'Send.', depends_on: ['draft_reply'], ...saver },
        ]),
      ),
    },
  };
  // A YAML file may be written as JSON.
  writeFileSync(join(dir, 'workflow.yaml'), JSON.stringify(workflow), 'utf8');
  const run = spawnSync('node', [CLI, 'workflow', 'validate', join(dir, 'workflow.yaml')], {
    encoding: 'utf8',
    env: { ...process.env, HOME: dir },
  });
  const lines = `${run.stdout}${run.stderr}`
    .split('\n')
    .filter((line) => /^(⚠|ℹ|Not checked|Invalid workflow)/.test(line))
    .map((line) => line.replace(/ \(line \d+\)/, ''));
  return { status: run.status, lines };
}

/** The warning about `discnt` in the prompt, and what the run does there. */
const warned = (then: string): string =>
  `⚠ Step 'draft_reply': prompt reads 'discnt' of 'offers', and no step saves that. Saved here: ` +
  `'discount', 'ticket_id'. Did you mean 'discount'? When an entry has no 'discnt', ${then}.`;

const loop = (field: string): string =>
  `{% for o in ${ITEMS} %}{{ o.value.${field} }}% on {{ o.at }}{% endfor %}`;

describe('a typo in what a step reads from a lookup (memory unit 5)', { timeout: 60_000 }, () => {
  it('check 1: `itms` and a misspelled `newest_per` are refused; `discnt` is warned about with the right word', () => {
    expect({
      itms: validate(`{{ ${ITEMS.replace('items', 'itms')} }}`),
      newestPer: validate(loop('discount'), { recall: { newest_per: 'tickt_id' } }),
      plain: validate(`{{ ${ITEMS}.0.value.discnt }}`),
      withDefault: validate(`{{ ${ITEMS}.0.value.discnt | default: "none" }}`),
      inALoop: validate(loop('discnt')),
      right: validate(`${loop('discount')}{{ ${ITEMS}.0.value.ticket_id | default: "none" }}`, {
        recall: { newest_per: 'ticket_id' },
      }),
    }).toEqual({
      itms: {
        status: 1,
        lines: [
          `⚠ Step 'draft_reply': prompt reads 'context.resources.check_offers.itms' in ` +
            `'{{ context.resources.check_offers.itms }}', which can never be found: step ` +
            `'check_offers' has no field 'itms' there, and a lookup has only 'memory', 'key', ` +
            `'read_at', 'items', 'truncated', so the model is sent the placeholder as written. ` +
            `Did you mean 'items'?`,
        ],
      },
      newestPer: {
        status: 1,
        lines: [
          `Invalid workflow: Step 'check_offers': 'recall.newest_per' is 'tickt_id', and no step ` +
            `saves that in 'offers'. Saved here: 'discount', 'ticket_id'. Did you mean 'ticket_id'?`,
        ],
      },
      plain: { status: 0, lines: [warned('the model is sent the placeholder as written')] },
      withDefault: {
        status: 0,
        lines: [warned("the prompt shows what '| default' gives")],
      },
      inALoop: { status: 0, lines: [warned('the model is sent the placeholder as written')] },
      right: { status: 0, lines: [] },
    });
  });

  it('check 2: when a step that saves doesn’t say what, nothing is claimed and the field is listed as not checked', () => {
    // The first one says what it saves; the handler of the second returns `discount` and `ticket_ref`.
    const SAYS = {
      ...SENDS,
      remember: { ...SENDS.remember, value: { note: 'run.params.ticket' } },
    };
    const silent = {
      handler: 'check_quotes',
      remember: { as: 'offers', key: KEY, keep_days: 365 },
    };
    const said = validate(`${loop('discount')}{{ ${ITEMS}.0.value.discount | default: "none" }}`, {
      recall: { newest_per: 'ticket_ref' },
      savers: [SAYS, silent],
    });
    expect(said).toEqual({
      status: 0,
      lines: [
        `Not checked: 2 template reference(s) on data the workflow declares no shape for, or a ` +
          `context entry only a file adds: draft_reply.prompt: o.value.discount, ` +
          `draft_reply.prompt: ${ITEMS}.0.value.discount`,
        `Not checked: 1 recall path(s) on data the workflow declares no shape for: ` +
          `check_offers.newest_per: ticket_ref`,
      ],
    });
  });

  it('check 3: a lookup of 90 days over offers kept 30 days gets a note, unless a step keeps them longer', () => {
    const kept = (...days: number[]) =>
      validate(loop('discount'), {
        savers: days.map((keep_days) => ({ ...SENDS, remember: { ...SENDS.remember, keep_days } })),
      });
    const note =
      `ℹ Step 'check_offers' looks back 90 days, but 'offers' is kept 30. Set 'within_days' to 30, ` +
      `or keep it longer with 'keep_days' on the step that saves it.`;
    expect({ short: kept(30), long: kept(365), both: kept(30, 365) }).toEqual({
      short: { status: 0, lines: [note] },
      long: { status: 0, lines: [] },
      both: { status: 0, lines: [] },
    });
  });
});
