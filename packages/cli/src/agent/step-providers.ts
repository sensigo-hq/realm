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
}

/** `steps` by the model each is sent to, with that model's adapter. */
export async function stepsByModel(
  steps: readonly string[],
  models: Readonly<Record<string, ModelChoice>>,
  adapterFor: (model: string | undefined) => Promise<LlmProvider>,
): Promise<StepsOfModel[]> {
  const byModel: StepsOfModel[] = [];
  for (const model of new Set(steps.map((step) => models[step]?.model))) {
    byModel.push({
      model,
      steps: steps.filter((step) => models[step]?.model === model),
      provider: await adapterFor(model),
    });
  }
  return byModel;
}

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
  deps: Pick<AgentDeps, 'provider' | 'stepModels' | 'promptCache' | 'providerId'>,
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
  const shown = ({ model }: StepsOfModel): string =>
    model === undefined ? "the module's own" : capText(model);
  const models = stepModels.map((of) => `${shown(of)} (${of.steps.join(', ')})`);
  const lines = stepModels.map((of) => caching(of.provider, onlySteps(definition, of.steps)));
  return [
    `Models: ${models.join(', ')}`,
    ...(new Set(lines).size === 1
      ? lines.slice(0, 1)
      : lines.map(
          (line, i) => `Caching (${shown(stepModels[i]!)}):${line.slice('Caching:'.length)}`,
        )),
  ];
}
