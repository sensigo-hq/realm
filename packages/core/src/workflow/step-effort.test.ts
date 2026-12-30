// step-effort.test.ts — how hard each agent step's model is asked to think. The owner's case: sorting
// Maria's e-mail needs no long thinking, deciding on her money does.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { describe, expect, it } from 'vitest';
import { closeModelChoice, modelChoiceOf } from '../engine/model-choice.js';
import type { ModelChoice } from '../types/run-record.js';
import { judgeEfforts, stepModels, type Effort, type RunnerModels } from './step-models.js';
import { loadWorkflowFromStringWithDiagnostics } from './yaml-loader.js';

const load = (steps: string, defaults = '') =>
  loadWorkflowFromStringWithDiagnostics(
    `id: refund\nname: refund\nversion: 1\n${defaults}steps:\n${steps}`,
  ).definition;
const step = (lines = '', kind = 'agent\n    prompt: Do it.'): string =>
  `  sort:\n    description: Sort.\n    execution: ${kind}\n${lines}`;
const HAIKU = "    model: 'claude-haiku-5-5'\n";
const LOW = '    effort: low\n';
const DEFAULTS = 'defaults:\n  model: claude-sonnet-5-5\n  effort: high\n';

type Run = Omit<Parameters<typeof stepModels>[0], 'definition'>;
/** The model of the one step, and its effort as the record keeps it. */
const sent = (definition: ReturnType<typeof load>, run: Run = {}, none: readonly string[] = []) => {
  const got = stepModels({ definition, vendor: 'anthropic', ...run });
  if ('refusals' in got) return got.refusals;
  const judged = judgeEfforts(got, (_step, { model }) => (none.includes(model) ? [] : undefined));
  if (judged.refusals.length > 0) return judged.refusals;
  const { model, effort } = judged.models['sort']!;
  return [model, effort];
};
/** `realm.yaml` sends Haiku elsewhere. */
const replacedBy = (to: string): RunnerModels => ({
  models: {
    'claude-haiku-5-5': to,
    deep: { provider: 'anthropic', model: 'claude-opus-5-5', effort: 'medium' },
  },
});
const refusedAs = (yaml: () => unknown): string[] => {
  try {
    yaml();
    return [];
  } catch (err) {
    return (err as { errors: string[] }).errors;
  }
};

describe('how hard the model of a step is asked to think', () => {
  it('goes with the model it was written for', () => {
    const own = load(step(HAIKU + LOW));
    const bare = load(step(), DEFAULTS);
    const asked = { asked: 'low', source: 'step' };
    const run = { model: 'claude-opus-5-5', effort: 'medium' } as const;
    // (1) each row red when its own rule is left out; (2) prints the model and the effort of each.
    expect({
      'its own': sent(own),
      'its own, on the shared model': sent(load(step(LOW), DEFAULTS)),
      'the default': sent(bare),
      'the option': sent(bare, { effort: 'medium' }),
      'the option, for a step with its own model': sent(load(step(HAIKU)), run),
      'another --model than the default': sent(bare, { model: 'claude-opus-5-5' }),
      'the same --model as the default': sent(bare, { model: 'claude-sonnet-5-5' }),
      'another model in its place': sent(own, { runner: replacedBy('claude-opus-5-5') }),
      'a name with an effort in its place': sent(own, { runner: replacedBy('deep') }),
      'every step forced': sent(own, {
        runner: { forRun: { force: 'claude-opus-5-5' } },
        ...{ effort: 'high' },
      }),
    }).toEqual({
      'its own': ['claude-haiku-5-5', { ...asked, sent: 'low' }],
      'its own, on the shared model': ['claude-sonnet-5-5', { ...asked, sent: 'low' }],
      'the default': [
        'claude-sonnet-5-5',
        { asked: 'high', source: 'workflow_default', sent: 'high' },
      ],
      'the option': ['claude-sonnet-5-5', { asked: 'medium', source: 'run', sent: 'medium' }],
      'the option, for a step with its own model': ['claude-haiku-5-5', undefined],
      'another --model than the default': [
        'claude-opus-5-5',
        { asked: 'high', source: 'workflow_default', sent: null, why: 'model_replaced' },
      ],
      'the same --model as the default': [
        'claude-sonnet-5-5',
        { asked: 'high', source: 'workflow_default', sent: 'high' },
      ],
      'another model in its place': [
        'claude-opus-5-5',
        { ...asked, sent: null, why: 'model_replaced' },
      ],
      'a name with an effort in its place': [
        'claude-opus-5-5',
        { ...asked, sent: 'medium', why: 'model_replaced' },
      ],
      'every step forced': ['claude-opus-5-5', { ...asked, sent: 'high', why: 'model_replaced' }],
    });
  });

  it('isn’t sent to a model that takes none, and is refused where one place names both', () => {
    const none = ['claude-haiku-5-5', 'claude-sonnet-5-5'];
    const message = (who: string, effort: string, model: string): unknown => [
      {
        code: 'takes_no_effort',
        step: 'sort',
        message: `${who} asks for effort '${effort}', and its model ${model} takes none. Remove the effort, or name another model.`,
      },
    ];
    // (1) red when two places are taken for one, or one for two; (2) prints what came of each.
    expect({
      'the step names both': sent(load(step(HAIKU + LOW)), {}, none),
      'the defaults name both': sent(load(step(), DEFAULTS), {}, none),
      'the step and the defaults': sent(load(step(LOW), DEFAULTS), {}, none),
    }).toEqual({
      'the step names both': message("Step 'sort'", 'low', 'claude-haiku-5-5'),
      'the defaults name both': message("'defaults'", 'high', 'claude-sonnet-5-5'),
      'the step and the defaults': [
        'claude-sonnet-5-5',
        { asked: 'low', source: 'step', sent: null, why: 'model_takes_none' },
      ],
    });
  });

  it('isn’t sent to a model that takes others, and the highest below it goes in its place', () => {
    const asked = (effort: string, taken: readonly Effort[]) => {
      const run = { definition: load(step(`    effort: ${effort}\n`)), model: 'claude-x' };
      const got = stepModels({ vendor: 'anthropic', ...run });
      return 'refusals' in got
        ? got.refusals
        : judgeEfforts(got, () => taken).models['sort']!.effort;
    };
    const source = 'step';
    const why = 'level_not_taken';
    // (1) red when the nearest word above is taken, or `max` for the lowest; when a word that it takes is
    // changed; (2) prints what is kept of each.
    expect([
      asked('xhigh', ['low', 'high', 'max']),
      asked('max', ['low', 'medium']),
      asked('low', ['medium', 'high']),
      asked('max', ['high', 'max']),
    ]).toEqual([
      { asked: 'xhigh', source, sent: 'high', why },
      { asked: 'max', source, sent: 'medium', why },
      { asked: 'low', source, sent: null, why },
      { asked: 'max', source, sent: 'max' },
    ]);
  });

  it('is one of the five words, on an agent step or beside `defaults.model`', () => {
    // (1) red when a wrong word, place or kind loads; (2) prints the refusals.
    expect([
      refusedAs(() => load(step(HAIKU + '    effort: extreme\n'))),
      refusedAs(() => load(step(HAIKU), 'defaults:\n  effort: low\n')),
      refusedAs(() => load(step(LOW, 'auto\n    handler: pay'))),
    ]).toEqual([
      [
        expect.stringContaining(
          `Step 'sort': 'effort' must be low, medium, high, xhigh or max (got "extreme").`,
        ),
      ],
      [expect.stringContaining("'defaults.effort' would never be used without 'defaults.model'")],
      [expect.stringContaining("'effort' is only valid on execution: agent steps")],
    ]);
  });

  it('stays on the record as it was written', () => {
    const effort = { asked: 'low', source: 'step', sent: null, why: 'model_takes_none' } as const;
    const choice: ModelChoice = {
      model: 'claude-haiku-4-5',
      vendor: 'anthropic',
      source: 'step',
      effort,
    };
    // (1) red when the writer or the reader drops it; (2) prints what is read back.
    expect(modelChoiceOf({ model_choice: closeModelChoice(choice)! })).toEqual({ choice });
  });
});
