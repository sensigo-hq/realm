// remembered-view-g3u1bii.test.ts — gap 3, unit 1b-ii: checks 1 to 5, the step view's `remembered`
// and `remembered_absent` (core's one reader of an entry's stamp), the total words (Words 1) and the
// drivers' line (Words 3) as core composes it.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints.
import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../types/run-record.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { notRememberedWarning } from './remember-stamp.js';
import { rememberedNothingWords } from './remember-words.js';
import { composeStepViews, rememberedNothingLineOf } from './step-view.js';

const REMEMBER = { as: 'customer', key: { id: 'run.params.id' }, keep_days: 30 };
const DEF = {
  id: 'g3u1bii',
  name: 'g3u1bii',
  version: 1,
  steps: {
    writer: {
      description: 'W.',
      execution: 'auto',
      handler: 'h',
      depends_on: [],
      remember: REMEMBER,
    },
    gated_writer: {
      description: 'G.',
      execution: 'agent',
      trust: 'human_confirmed',
      depends_on: [],
      remember: REMEMBER,
    },
    plain: { description: 'P.', execution: 'agent', depends_on: [] },
  },
} as unknown as WorkflowDefinition;

const ITEM = {
  as: 'customer',
  key: { id: 'C-1' },
  value: { name: 'Ana' },
  expires_at: '2026-01-31T00:00:01.000Z',
};
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';

const attempt = (step_id: string, status: string, extra: Record<string, unknown> = {}) => ({
  step_id,
  kind: 'execution',
  status,
  started_at: T0,
  completed_at: T1,
  duration_ms: 1,
  input_summary: {},
  output_summary: {},
  evidence_hash: `h-${step_id}`,
  ...extra,
});
const answer = (step_id: string, extra: Record<string, unknown> = {}) => ({
  ...attempt(step_id, 'success'),
  kind: 'gate_response',
  input_summary: { choice: 'approve' },
  output_summary: { choice: 'approve' },
  ...extra,
});
const run = (evidence: unknown[]): RunRecord =>
  ({
    id: 'r',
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
    updated_at: T1,
    terminal_state: true,
  }) as unknown as RunRecord;
/** The facts of the step's last attempt and last answer, as the view gives them (`'none'`: read with
 *  no definition). */
const factsOf = (
  evidence: unknown[],
  step: string,
  definition: WorkflowDefinition | 'none' = DEF,
) => {
  const view = composeStepViews(run(evidence), definition !== 'none' ? { definition } : {})[step];
  const pick = (v: Record<string, unknown> | undefined) =>
    v === undefined
      ? undefined
      : {
          ...(v['remembered'] !== undefined ? { remembered: v['remembered'] } : {}),
          ...(v['remembered_absent'] !== undefined
            ? { remembered_absent: v['remembered_absent'] }
            : {}),
        };
  return {
    attempt: pick(view?.attempts.at(-1) as Record<string, unknown> | undefined),
    answer: pick(view?.answers?.at(-1) as Record<string, unknown> | undefined),
  };
};

describe('gap 3 (1b-ii), check 1 — case 1: a remembered item, its value left out', () => {
  it("a handler writer's successful attempt and a gated writer's answer show the stamp without its value", () => {
    const evidence = [
      attempt('writer', 'success', { remembered: ITEM }),
      attempt('gated_writer', 'success'),
      answer('gated_writer', { remembered: { ...ITEM, choice: 'approve' } }),
    ];
    // (a) red when the view copies the stamp whole (its `value`, and the answer's `choice`);
    // (b) prints both facts.
    expect({
      writer: factsOf(evidence, 'writer').attempt,
      gated: factsOf(evidence, 'gated_writer'),
    }).toEqual({
      writer: {
        remembered: { as: 'customer', key: { id: 'C-1' }, expires_at: '2026-01-31T00:00:01.000Z' },
      },
      gated: {
        attempt: {},
        answer: {
          remembered: {
            as: 'customer',
            key: { id: 'C-1' },
            expires_at: '2026-01-31T00:00:01.000Z',
          },
        },
      },
    });
  });
});

describe('gap 3 (1b-ii), check 2 — case 2: why it remembered nothing, the reason as stored', () => {
  const stamps = {
    named: { as: 'customer', not_remembered: 'key_absent', key_name: 'id' },
    unnamed: { as: 'customer', not_remembered: 'key_absent' },
    unknown: { as: 'customer', not_remembered: 'a_later_reason', key_name: 'id' },
  };

  it('the view keeps each reason as stored, a reason this version does not know included', () => {
    const views = Object.fromEntries(
      Object.entries(stamps).map(([label, stamp]) => [
        label,
        factsOf([attempt('writer', 'success', { remembered: stamp })], 'writer').attempt,
      ]),
    );
    // (a) red when the reader checks the reason against the list (or drops `key_name`);
    // (b) prints the three facts.
    expect(views).toEqual({
      named: { remembered: stamps.named },
      unnamed: { remembered: stamps.unnamed },
      unknown: { remembered: stamps.unknown },
    });
  });

  it('the words: a key reason with or without its name, and a reason this version does not know', () => {
    // (a) red when the words throw on a reason they do not know (the old table), or keep the name's
    // quotes with no name; (b) prints the three sentences.
    expect(Object.values(stamps).map((s) => rememberedNothingWords(s))).toEqual([
      "its key 'id' was not there",
      'its key was not there',
      "for a reason this version does not know ('a_later_reason')",
    ]);
  });

  it("the reply's warning goes through the same words, and keeps 1a's words for a known reason", () => {
    // (a) red when the warning uses the old throwing table; (b) prints both warnings.
    expect([
      notRememberedWarning('writer', {
        as: 'customer',
        not_remembered: 'key_null',
        key_name: 'id',
      }),
      notRememberedWarning('writer', stamps.unknown as never),
    ]).toEqual([
      "Step 'writer' remembered nothing in 'customer': its key 'id' was null.",
      "Step 'writer' remembered nothing in 'customer': for a reason this version does not know ('a_later_reason').",
    ]);
  });

  it('every known reason keeps its 1a words (the key reasons with the name)', () => {
    const words = [
      'settled_by_default',
      'paths_unreadable',
      'key_absent',
      'key_null',
      'key_empty',
      'key_not_text',
      'key_masked',
      'value_too_large',
    ].map((reason) => rememberedNothingWords({ not_remembered: reason, key_name: 'id' }));
    // (a) red when a known reason's words change; (b) prints them.
    expect(words).toEqual([
      'it took its default answer',
      'its paths could not be read',
      "its key 'id' was not there",
      "its key 'id' was null",
      "its key 'id' was empty",
      "its key 'id' was not text or a number",
      "its key 'id' was a masked value",
      'what it would remember was over 32 KB',
    ]);
  });
});

describe('gap 3 (1b-ii), check 3 — case 3: a stamp this Realm cannot read', () => {
  it('not an object, neither kind, both kinds, a field of the wrong type and an empty key are unreadable', () => {
    const forms = {
      text: 'x',
      empty: {},
      both: { ...ITEM, not_remembered: 'key_absent' },
      key_not_a_map: { as: 'customer', key: 'C-1', expires_at: ITEM.expires_at },
      key_part_not_text: { as: 'customer', key: { id: 7 }, expires_at: ITEM.expires_at },
      no_key_part: { as: 'customer', key: {}, expires_at: ITEM.expires_at },
      reason_not_text: { as: 'customer', not_remembered: 3 },
      as_missing: { not_remembered: 'key_absent' },
      null: null,
    };
    const views = Object.fromEntries(
      Object.entries(forms).map(([label, stamp]) => [
        label,
        factsOf([attempt('writer', 'success', { remembered: stamp })], 'writer', 'none').attempt,
      ]),
    );
    // (a) red when the reader reads `as` off any object (both kinds read as an item) or skips a
    // field's type; (b) prints each form's fact.
    expect(views).toEqual(
      Object.fromEntries(Object.keys(forms).map((l) => [l, { remembered_absent: 'unreadable' }])),
    );
  });
});

describe('gap 3 (1b-ii), check 4 — case 4: a stamp that is due and absent, by cause', () => {
  const evidence = [
    attempt('writer', 'success'),
    attempt('gated_writer', 'success'),
    answer('gated_writer', { responded_by: 'timeout', resolution: 'expired_default' }),
  ];

  it("with the definition: the expiry's default answer is settled_by_expiry, an unstamped success not_recorded", () => {
    // (a) red when the expiry's answer is not told apart, or the success gets no cause; (b) prints
    // the facts.
    expect({
      writer: factsOf(evidence, 'writer').attempt,
      gated: factsOf(evidence, 'gated_writer').answer,
      answered: factsOf([answer('gated_writer', { responded_by: 'ana' })], 'gated_writer').answer,
    }).toEqual({
      writer: { remembered_absent: 'not_recorded' },
      gated: { remembered_absent: 'settled_by_expiry' },
      answered: { remembered_absent: 'not_recorded' },
    });
  });

  it('the same run viewed without a definition gives neither', () => {
    // (a) red when the cause is derived without checking the definition; (b) prints the facts.
    expect({
      writer: factsOf(evidence, 'writer', 'none').attempt,
      gated: factsOf(evidence, 'gated_writer', 'none').answer,
    }).toEqual({ writer: {}, gated: {} });
  });
});

describe('gap 3 (1b-ii), check 5 — case 5: nothing where no stamp is due', () => {
  it("a gated writer's successful attempt, a failed attempt, a step without remember: and the abort expiry carry nothing", () => {
    const evidence = [
      attempt('gated_writer', 'success'),
      attempt('writer', 'failed', { error: 'boom' }),
      attempt('plain', 'success'),
      answer('plain'),
    ];
    const views = composeStepViews(
      run([
        ...evidence,
        // The entry an `on_expiry: abort` expiry writes is no answer: no view at all.
        answer('gated_writer', { resolution: 'expired_abort', responded_by: 'timeout' }),
      ]),
      { definition: DEF },
    );
    // (a) red when case 4 skips the gate exemption, or every attempt gets an absence; (b) prints the
    // views' facts.
    expect({
      gated: factsOf(evidence, 'gated_writer').attempt,
      failed: factsOf(evidence, 'writer').attempt,
      plain: factsOf(evidence, 'plain'),
      abort_answers: views['gated_writer']!.answers,
    }).toEqual({
      gated: {},
      failed: {},
      plain: { attempt: {}, answer: {} },
      abort_answers: undefined,
    });
  });
});

describe("gap 3 (1b-ii), the drivers' line as core composes it (Words 3)", () => {
  it('cases 2 and 4 of a step that declares remember: get the line; cases 1 and 3 and other steps none', () => {
    const lineOf = (entry: unknown) => rememberedNothingLineOf(entry, DEF);
    // (a) red when a line is given on success or an unreadable stamp, or for a step without
    // `remember:`; (b) prints the lines.
    expect([
      lineOf(attempt('writer', 'success', { remembered: ITEM })),
      lineOf(attempt('writer', 'success', { remembered: 'x' })),
      lineOf(
        attempt('writer', 'success', {
          remembered: { as: 'customer', not_remembered: 'key_empty', key_name: 'id' },
        }),
      ),
      lineOf(attempt('writer', 'success')),
      lineOf(answer('gated_writer', { resolution: 'expired_default', responded_by: 'timeout' })),
      lineOf(
        attempt('plain', 'success', {
          remembered: { as: 'customer', not_remembered: 'key_empty', key_name: 'id' },
        }),
      ),
    ]).toEqual([
      undefined,
      undefined,
      "Step 'writer' remembered nothing in 'customer': its key 'id' was empty.",
      "Step 'writer' remembered nothing in 'customer': this entry has no record of it.",
      "Step 'gated_writer' remembered nothing in 'customer': its question expired.",
      undefined,
    ]);
  });
});
