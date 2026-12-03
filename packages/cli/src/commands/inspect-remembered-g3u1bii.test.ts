// inspect-remembered-g3u1bii.test.ts — gap 3, unit 1b-ii, check 7 (and check 2's inspect half):
// `realm run inspect` shows what each step remembered, or why not (Words 2), after the successful
// attempt's Output lines (single-entry and multi-attempt branches) and after a gated step's Answer
// line; key texts through formatSummary (escaped, masked, cut), stored words escaped.
// #1345 (#828 unit 3a-i), correction 2: the Remembered line is found within the step's block after
// `Output:` (or `Answer:`), past 3a-i's `Code:` line; one cell pins that order.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { describe, expect, it } from 'vitest';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  declareReleaseLine,
  type RunRecord,
  type RunStore,
  type WorkflowDefinition,
  type WorkflowRegistrar,
} from '@sensigo/realm';
import { inspectRun } from './inspect.js';
import {
  snap,
  doubleClock,
  noSettle,
  neverPurges,
  scanning,
} from '../test-support/snapshot-double.js';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const REMEMBER = { as: 'customer', key: { id: 'run.params.id' }, keep_days: 30 };
const writer = () => ({
  description: 'W.',
  execution: 'auto',
  handler: 'h',
  depends_on: [],
  remember: REMEMBER,
});
const gated = () => ({
  description: 'G.',
  execution: 'agent',
  trust: 'human_confirmed',
  depends_on: [],
  remember: REMEMBER,
});
const DEF = {
  id: 'g3u1bii-inspect',
  name: 'g3u1bii-inspect',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    w_item: writer(),
    w_nothing: writer(),
    w_unreadable: writer(),
    w_unrecorded: writer(),
    w_retried: writer(),
    g_item: gated(),
    g_nothing: gated(),
    g_unreadable: gated(),
    g_expired: gated(),
  },
} as unknown as WorkflowDefinition;

const ITEM = { as: 'customer', key: { id: 'C-1' }, expires_at: '2026-01-31T00:00:01.000Z' };
const NOTHING = { as: 'customer', not_remembered: 'key_absent', key_name: 'id' };
const entry = (step_id: string, extra: Record<string, unknown> = {}) => ({
  step_id,
  kind: 'execution',
  status: 'success',
  started_at: T0,
  completed_at: T1,
  duration_ms: 1,
  input_summary: {},
  output_summary: { ok: true },
  evidence_hash: `h-${step_id}`,
  ...extra,
});
const answer = (step_id: string, extra: Record<string, unknown> = {}) =>
  entry(step_id, {
    kind: 'gate_response',
    started_at: T1,
    completed_at: T2,
    input_summary: { choice: 'approve' },
    output_summary: { ok: true, choice: 'approve' },
    responded_by: 'ana',
    ...extra,
  });
const gatedEntries = (step_id: string, extra: Record<string, unknown> = {}) => [
  entry(step_id),
  answer(step_id, extra),
];

function runOf(evidence: unknown[]): RunRecord {
  return {
    id: 'run_g3',
    workflow_id: DEF.id,
    workflow_version: 1,
    completed_steps: [],
    in_progress_steps: [],
    failed_steps: [],
    skipped_steps: [],
    run_phase: 'completed',
    version: 1,
    params: {},
    evidence,
    created_at: T0,
    updated_at: T2,
    terminal_state: true,
  } as unknown as RunRecord;
}
function storeOf(run: RunRecord): RunStore {
  return {
    persistsClaims: true,
    clock: doubleClock,
    settleStep: noSettle,
    get: async () => snap(run),
    create: async () => ({ ...snap(run), created: true }),
    update: async () => snap(run),
    scan: scanning(() => [run]),
    ...neverPurges,
    claimStep: async () => {
      throw new Error('claimStep is not used by inspect');
    },
  };
}
const workflowStore: WorkflowRegistrar = {
  register: async () => {},
  get: async () => DEF,
  list: async () => [DEF],
};
// The definition reaches inspect only from a store of this realm's release line.
declareReleaseLine(workflowStore);
/** The lines of `stepId`'s block, its heading to the next step's. */
function blockOf(out: string, stepId: string): string[] {
  const lines = out.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^  \\d+\\. ${stepId}\\b`).test(l));
  const end = lines.findIndex((l, i) => i > start && /^ {2}\d+\. /.test(l));
  return start === -1 ? [] : lines.slice(start, end === -1 ? undefined : end);
}
/** The line just after the first line of `block` that starts with `prefix`. */
const after = (block: string[], prefix: string): string | undefined =>
  block[block.findIndex((l) => l.startsWith(prefix)) + 1];
/**
 * The first Remembered line after the first line of `block` that starts with `prefix`. The step's
 * other lines between them (#828 unit 3a-i's `Code:` line, the Output source and Warn lines) are
 * passed over: 1b-ii puts the line after them, not right after `Output:` (#1345, correction 2).
 */
const rememberedAfter = (block: string[], prefix: string): string | undefined => {
  const from = block.findIndex((l) => l.startsWith(prefix));
  return from === -1
    ? undefined
    : block.slice(from + 1).find((l) => l.startsWith('     Remembered'));
};
const inspect = (evidence: unknown[]) =>
  inspectRun('run_g3', storeOf(runOf(evidence)), workflowStore);

describe('gap 3 (1b-ii), check 7 — realm run inspect shows what a step remembered, or why not', () => {
  it('cases 1–4 on an ungated writer (after its Output lines) and on a gated writer (after its Answer line)', async () => {
    const out = await inspect([
      entry('w_item', { remembered: ITEM }),
      entry('w_nothing', { remembered: NOTHING }),
      entry('w_unreadable', { remembered: 'x' }),
      entry('w_unrecorded'),
      ...gatedEntries('g_item', { remembered: { ...ITEM, choice: 'approve' } }),
      ...gatedEntries('g_nothing', { remembered: NOTHING }),
      ...gatedEntries('g_unreadable', { remembered: {} }),
      ...gatedEntries('g_expired', { responded_by: 'timeout', resolution: 'expired_default' }),
    ]);
    const lines = {
      w_item: rememberedAfter(blockOf(out, 'w_item'), '     Output:'),
      w_nothing: rememberedAfter(blockOf(out, 'w_nothing'), '     Output:'),
      w_unreadable: rememberedAfter(blockOf(out, 'w_unreadable'), '     Output:'),
      w_unrecorded: rememberedAfter(blockOf(out, 'w_unrecorded'), '     Output:'),
      g_item: rememberedAfter(blockOf(out, 'g_item'), '     Answer:'),
      g_nothing: rememberedAfter(blockOf(out, 'g_nothing'), '     Answer:'),
      g_unreadable: rememberedAfter(blockOf(out, 'g_unreadable'), '     Answer:'),
      g_expired: rememberedAfter(blockOf(out, 'g_expired'), '     Answer:'),
      gated_attempts: ['g_item', 'g_nothing', 'g_unreadable', 'g_expired'].map(
        (s) => blockOf(out, s).filter((l) => l.includes('Remembered')).length,
      ),
    };
    // (a) red when a line is missing or misplaced (not after Output, not after Answer), a gated
    //     step's attempt gets a line too, or the words differ; (b) prints each line.
    expect(lines).toEqual({
      w_item: `     Remembered: 'customer' for id "C-1", kept until 2026-01-31T00:00:01.000Z`,
      w_nothing: "     Remembered nothing in 'customer': its key 'id' was not there.",
      w_unreadable: '     Remembered: its record could not be read.',
      w_unrecorded: "     Remembered nothing in 'customer': this entry has no record of it.",
      g_item: `     Remembered: 'customer' for id "C-1", kept until 2026-01-31T00:00:01.000Z`,
      g_nothing: "     Remembered nothing in 'customer': its key 'id' was not there.",
      g_unreadable: '     Remembered: its record could not be read.',
      g_expired: "     Remembered nothing in 'customer': its question expired.",
      gated_attempts: [1, 1, 1, 1],
    });
  });

  it("the multi-attempt branch: the line after the last attempt's Output", async () => {
    const out = await inspect([
      entry('w_retried', { status: 'failed', error: 'boom', output_summary: {} }),
      entry('w_retried', { remembered: NOTHING }),
    ]);
    const block = blockOf(out, 'w_retried');
    // (a) red when the line is placed only in the single-entry branch; (b) prints the block.
    expect({
      line: after(block, '     Output:'),
      count: block.filter((l) => l.includes('Remembered')).length,
    }).toEqual({
      line: "     Remembered nothing in 'customer': its key 'id' was not there.",
      count: 1,
    });
  });

  it('a 200-character key text is cut as formatSummary cuts; an `as` and a key name with a control character are escaped', async () => {
    const long = 'k'.repeat(200);
    const out = await inspect([
      entry('w_item', { remembered: { ...ITEM, key: { id: long } } }),
      entry('w_nothing', {
        remembered: { as: 'cus\u0007tomer', not_remembered: 'key_null', key_name: 'i\u001bd' },
      }),
    ]);
    const cut = rememberedAfter(blockOf(out, 'w_item'), '     Output:')!;
    // (a) red when the key text is printed whole or unescaped, or a stored word reaches the
    //     terminal raw; (b) prints both lines.
    expect({
      cut: cut.startsWith(`     Remembered: 'customer' for id "${'k'.repeat(40)}`),
      whole: cut.includes(long),
      tail: cut.endsWith(', kept until 2026-01-31T00:00:01.000Z'),
      length: cut.length,
      escaped: rememberedAfter(blockOf(out, 'w_nothing'), '     Output:'),
    }).toEqual({
      cut: true,
      whole: false,
      tail: true,
      length: 193,
      escaped: "     Remembered nothing in 'cus\\u0007tomer': its key 'i\\u001bd' was null.",
    });
  });

  it("check 2's inspect half: a reason this version does not know is said in words, never thrown", async () => {
    const out = await inspect([
      entry('w_nothing', { remembered: { as: 'customer', not_remembered: 'a_later_reason' } }),
    ]);
    // (a) red when inspect's words throw on an unknown reason (the old table); (b) prints the line.
    expect(rememberedAfter(blockOf(out, 'w_nothing'), '     Output:')).toBe(
      "     Remembered nothing in 'customer': for a reason this version does not know ('a_later_reason').",
    );
  });

  it("#828 unit 3a-i's Code line, then the Remembered line, both after Output (#1345, correction 2)", async () => {
    // The entry is a hand-made handler step's with no record of its code, read at the run's
    // workflow version, so 3a-i's true line for it is `Code: not recorded — …`.
    const block = blockOf(await inspect([entry('w_item', { remembered: ITEM })]), 'w_item');
    const output = block.findIndex((l) => l.startsWith('     Output:'));
    // (a) red when the Remembered line comes before the Code line, either line is missing, or
    //     either comes before `Output:`; (b) prints both lines in the order printed.
    expect({
      output_found: output > 0,
      after_output: block
        .slice(output + 1)
        .filter((l) => l.startsWith('     Code:') || l.startsWith('     Remembered')),
    }).toEqual({
      output_found: true,
      after_output: [
        '     Code: not recorded — this entry was written before Realm recorded it, or by a store that did not keep it',
        `     Remembered: 'customer' for id "C-1", kept until 2026-01-31T00:00:01.000Z`,
      ],
    });
  });
});
