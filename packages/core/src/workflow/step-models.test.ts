// step-models.test.ts — which model each agent step of a run gets. The owner's case: most steps of a
// refund workflow run on Sonnet 5.5, the one that sorts the e-mail on Haiku, one on Sonnet 4.6.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { describe, expect, it } from 'vitest';
import { stepModels, type StepModelRefusal } from './step-models.js';
import { loadWorkflowFromString } from './yaml-loader.js';

/** A refund workflow of agent steps, each with its `model` or none. */
const refund = (steps: Record<string, string | undefined>, byDefault?: string) =>
  loadWorkflowFromString(
    [
      'id: refund\nname: refund\nversion: 1',
      ...(byDefault === undefined ? [] : [`defaults:\n  model: '${byDefault}'`]),
      'steps:',
      '  pay:\n    description: Pay.\n    execution: auto\n    handler: pay',
      ...Object.entries(steps).map(
        ([name, model]) =>
          `  ${name}:\n    description: ${name}.\n    execution: agent\n    prompt: Do it.` +
          (model === undefined ? '' : `\n    model: '${model}'`),
      ),
    ].join('\n'),
  );
const vendor = 'anthropic';
/** What the model of the one step `s` is read as, for a run of Anthropic. */
const read = (value: string, model?: string): unknown => {
  const definition = refund({ s: model === undefined ? value : undefined });
  const got = stepModels({ definition, vendor: 'openai', ...(model !== undefined && { model }) });
  return 'models' in got ? got.models['s']!.model : got.refusals.map((r) => r.code);
};

describe('the model of each agent step', () => {
  const OWN = { sort: 'claude-haiku-5-5', check: 'claude-sonnet-4-6', write: undefined };
  const definition = refund(OWN, 'claude-sonnet-5-5');
  const own = {
    sort: { model: 'claude-haiku-5-5', vendor, source: 'step', wrote: 'claude-haiku-5-5' },
    check: { model: 'claude-sonnet-4-6', vendor, source: 'step', wrote: 'claude-sonnet-4-6' },
  };

  it('check 1: a step runs on its own model, the others on the default; `--model` changes only the others', () => {
    // (1) red when the default is ignored; (2) prints each step's model.
    expect(stepModels({ definition, vendor })).toEqual({
      models: {
        ...own,
        write: { model: 'claude-sonnet-5-5', vendor, source: 'workflow_default' },
      },
      via: {},
      efforts: {},
    });
    // (1) red when `--model` wins over a step's own model; (2) prints each step's model.
    expect(stepModels({ definition, vendor, model: 'claude-opus-5-5' })).toEqual({
      models: { ...own, write: { model: 'claude-opus-5-5', vendor, source: 'run' } },
      via: {},
      efforts: {},
    });
  });

  it('check 2: only `openai:` and `anthropic:` name a vendor; a word of letters is a name on a step, and an id as `--model`', () => {
    // (1) red when the word before any first colon is taken for a vendor; (2) prints each id.
    expect(['openai:gpt-6.2', 'llama3.2:3b', 'ft:gpt-4.1:org::x'].map((v) => read(v))).toEqual([
      'gpt-6.2',
      'llama3.2:3b',
      'ft:gpt-4.1:org::x',
    ]);
    // (1) red when a step's word of letters is sent as an id; (2) prints what came of it.
    expect([read('mistral'), read('', 'mistral')]).toEqual([['unknown_name'], 'mistral']);
  });

  it('check 3: the problems of two steps come back together, and none of a step that was not asked for', () => {
    const wrong = refund({ sort: 'mistral', check: 'openai:gpt-6.2', write: 'claude-opus-5-5' });
    const refusals = (run: Parameters<typeof stepModels>[0]): StepModelRefusal[] => {
      const got = stepModels(run);
      return 'refusals' in got ? got.refusals : [];
    };
    const [name, elsewhere] = [
      {
        code: 'unknown_name',
        step: 'sort',
        value: 'mistral',
        message:
          "Step 'sort': 'mistral' is not read as a model id, because a value of only letters and underscores is a name, and no such name is defined. Write the full id, for example 'mistral:latest' for a model on Ollama.",
      },
      {
        code: 'vendor_not_allowed',
        step: 'check',
        value: 'openai:gpt-6.2',
        vendor: 'openai',
        message:
          "Step 'check' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends data only to Anthropic. Start the run with --provider openai, or give the step a model of Anthropic.",
      },
    ];
    // (1) red when only the first comes back; (2) prints the refusals.
    expect(refusals({ definition: wrong, vendor })).toEqual([name, elsewhere]);
    // (1) red when every step is looked at; (2) prints the refusals.
    expect(refusals({ definition: wrong, vendor, steps: ['check', 'write'] })).toEqual([elsewhere]);
    const byDefault = refund({ sort: undefined, write: undefined }, 'openai:gpt-6.2');
    // (1) red when the default's problem is said for each step; (2) prints the refusals.
    expect(refusals({ definition: byDefault, vendor })).toEqual([
      {
        code: 'vendor_not_allowed',
        value: 'openai:gpt-6.2',
        vendor: 'openai',
        message:
          "'defaults.model' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends data only to Anthropic. Start the run with --provider openai, or change the default.",
      },
    ]);
  });

  it('check 5: a workflow that names no model gives every step the `--model`, and without one says once that there is none', () => {
    const today = refund({ sort: undefined, write: undefined });
    const byRun = { model: 'claude-opus-5-5', vendor, source: 'run' };
    // (1) red when a step without the key gets something else; (2) prints each step's model.
    expect(stepModels({ definition: today, vendor, model: 'claude-opus-5-5' })).toEqual({
      models: { sort: byRun, write: byRun },
      via: {},
      efforts: {},
    });
    // (1) red when it is said for each step, or a model is made up; (2) prints the refusals.
    expect(stepModels({ definition: today, vendor })).toEqual({
      refusals: [{ code: 'no_model', step: 'sort' }],
    });
  });
});
