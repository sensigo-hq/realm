// step-providers.ts — the models of a run's agent steps: which adapter each step is sent through, one
// for each model, and what the drive says of them when it starts.
import { capText, type ModelChoice, type WorkflowDefinition } from '@sensigo/realm';
import { promptCacheStartLine } from './prompt-cache.js';
import type { LlmProvider } from './providers/llm-provider.js';
import type { AgentDeps } from './run-agent.js';

/** One model of a run whose workflow names models, with the steps still to come that run on it. */
export interface StepsOfModel {
  /** Absent for the steps that name none, with a provider module: the module chooses. */
  readonly model: string | undefined;
  readonly steps: readonly string[];
  readonly provider: LlmProvider;
  /** Where it is sent, said when that is not one place for the whole run. */
  readonly at?: string;
}

/** `steps` by the model each is sent to, with that model's adapter; `placeOf` tells two places apart. */
export async function stepsByModel(
  steps: readonly string[],
  models: Readonly<Record<string, ModelChoice>>,
  adapterFor: (step: string) => Promise<LlmProvider>,
  placeOf: (step: string) => { id: string; at?: string } | undefined = () => undefined,
): Promise<StepsOfModel[]> {
  const byModel: StepsOfModel[] = [];
  const idOf = (step: string): string | undefined => placeOf(step)?.id ?? models[step]?.model;
  for (const id of new Set(steps.map(idOf))) {
    const its = steps.filter((step) => idOf(step) === id);
    const at = placeOf(its[0]!)?.at;
    byModel.push({
      model: models[its[0]!]?.model,
      steps: its,
      provider: await adapterFor(its[0]!),
      ...(at !== undefined ? { at } : {}),
    });
  }
  return byModel;
}

/** What `realm.yaml`, or an option of the run, decided about these steps' models, one line for each. */
export function replacedLines(
  steps: readonly string[],
  choices: Readonly<Record<string, ModelChoice>>,
): string[] {
  const by = new Map<string, string[]>();
  for (const step of steps) {
    const choice = choices[step];
    if (choice === undefined) continue;
    const { replaced, source, wrote } = choice;
    const model = capText(choice.model);
    if (replaced !== undefined) {
      const who = choice.replaced_by === 'bind' ? '--bind' : 'realm.yaml';
      const line = `${who} replaces ${capText(replaced)} with ${model}`;
      by.set(line, [...(by.get(line) ?? []), step]);
    } else if (source === 'force_model') {
      by.set(`--force-model sends every step to ${model}`, []);
    } else if (source === 'runner_step') {
      const isSame = wrote === undefined || [model, `${choice.vendor}:${model}`].includes(wrote);
      const own = isSame ? '' : ` (its own: ${capText(wrote)})`;
      by.set(`realm.yaml sends ${step} to ${model}${own}`, []);
    }
  }
  return [...by].map(([line, its]) => (its.length === 0 ? line : `${line} (${its.join(', ')})`));
}

type ShownModel = Pick<StepsOfModel, 'model' | 'steps' | 'at'>;

const shown = ({ model, at }: Omit<ShownModel, 'steps'>): string =>
  (model === undefined ? "the module's own" : capText(model)) +
  (at === undefined ? '' : ` at ${at}`);

/** Each model with its place and its steps, as a person reads it. */
export const modelsText = (models: readonly ShownModel[]): string =>
  models.map((of) => `${shown(of)} (${of.steps.join(', ')})`).join(', ');

/** `definition`'s steps, only those named. */
export const onlySteps = (
  definition: Pick<WorkflowDefinition, 'steps'>,
  names: readonly string[],
): Pick<WorkflowDefinition, 'steps'> => ({
  steps: Object.fromEntries(Object.entries(definition.steps).filter(([n]) => names.includes(n))),
});

/**
 * What a drive says before its first step: the model of each step still to come, when the workflow
 * names one somewhere, and what its provider is asked to cache, once when that is the same for every
 * model. Nothing when no step still to come needs a model.
 */
export function modelLines(
  deps: Pick<AgentDeps, 'provider' | 'stepModels' | 'modelChoices' | 'promptCache' | 'providerId'>,
  definition: Pick<WorkflowDefinition, 'steps'>,
): string[] {
  const { stepModels, promptCache, providerId: moduleProviderId } = deps;
  const caching = (provider: LlmProvider, of: Pick<WorkflowDefinition, 'steps'>): string =>
    promptCacheStartLine({
      caps: provider.capabilities(),
      promptCache,
      moduleProviderId,
      definition: of,
    });
  if (stepModels === undefined)
    return deps.provider === undefined ? [] : [caching(deps.provider, definition)];
  if (stepModels.length === 0) return [];
  const lines = stepModels.map((of) => caching(of.provider, onlySteps(definition, of.steps)));
  return [
    `Models: ${modelsText(stepModels)}`,
    ...replacedLines(
      stepModels.flatMap((of) => of.steps),
      deps.modelChoices ?? {},
    ),
    ...(new Set(lines).size === 1
      ? lines.slice(0, 1)
      : lines.map(
          (line, i) => `Caching (${shown(stepModels[i]!)}):${line.slice('Caching:'.length)}`,
        )),
  ];
}
