// listen-models.ts — the models of the workflows `realm listen` is about to mount, judged by core's one
// rule before anything is registered: what every `realm agent` it starts would refuse is said here.
import {
  capText,
  namesAModel,
  readModelValue,
  stepModels,
  type StepModelRefusal,
  type WorkflowDefinition,
} from '@sensigo/realm';
import {
  EMPTY_MODEL,
  checkProvider,
  hasText,
  listenModelRefusal,
  type ProviderKeys,
  type ProviderName,
} from '../agent/providers/llm-provider.js';
import { agentStepsOf } from './steps-to-come.js';

/** What `realm listen` was started with, as far as models go. */
export interface ListenModelFlags {
  provider?: ProviderName | undefined;
  /** `--model` as given: empty is not absent. */
  model?: string | undefined;
  /** The API keys of listen's own environment; a workflow's folder can bring another. */
  env: ProviderKeys;
}

const placeOf = (refusal: StepModelRefusal): string =>
  refusal.step === undefined ? `'defaults.model'` : `step '${capText(refusal.step)}'`;

/** Every reason listen must not start, and what it warns of: a key set here that a workflow can't use. */
export function judgeListenModels(
  workflows: readonly WorkflowDefinition[],
  { provider, model, env }: ListenModelFlags,
): { refusals: string[]; warnings: string[] } {
  const refusals: string[] = [];
  const warnings: string[] = [];
  const isAnyNamed = workflows.some(namesAModel);
  let unnamed: { step: string; workflow: string } | undefined;
  for (const definition of workflows) {
    const id = capText(definition.id);
    const judged = (vendor: ProviderName): StepModelRefusal[] => {
      const got = stepModels({ definition, vendor, ...(hasText(model) ? { model } : {}) });
      return 'refusals' in got ? got.refusals : [];
    };
    const messagesOf = (of: readonly StepModelRefusal[]): string[] =>
      of.flatMap((refusal) => ('message' in refusal ? [refusal.message] : []));
    const inAnyCase = judged(provider ?? 'openai');
    const without = inAnyCase.find(({ code }) => code === 'no_model')?.step;
    if (without !== undefined) unnamed ??= { step: capText(without), workflow: id };
    if (provider !== undefined) {
      refusals.push(...messagesOf(inAnyCase).map((why) => `workflow '${id}': ${why}`));
      continue;
    }
    // Which vendor a run gets depends on the key its own folder has: only what no key helps is refused.
    const unread = messagesOf(inAnyCase.filter(({ code }) => code === 'unknown_name'));
    refusals.push(...unread.map((why) => `workflow '${id}': ${why}`));
    const notHere = (vendor: ProviderName): StepModelRefusal | undefined =>
      judged(vendor).find(({ code }) => code === 'vendor_not_allowed');
    const [asksAnthropic, asksOpenAI] = [notHere('openai'), notHere('anthropic')];
    if (asksAnthropic !== undefined && asksOpenAI !== undefined) {
      refusals.push(
        `workflow '${id}': ${placeOf(asksAnthropic)} asks for Anthropic and ${placeOf(asksOpenAI)} for ` +
          `OpenAI, and a run sends data to one of them only. Give them models of one vendor.`,
      );
      continue;
    }
    const byKey = checkProvider({ provider, baseUrl: undefined, env });
    const withThatKey = byKey.ok ? messagesOf(judged(byKey.provider)) : [];
    if (withThatKey.length > 0) {
      warnings.push(
        `listen: with the API key set here, each run of '${id}' will be refused: ${withThatKey.join(' ')}`,
      );
    }
  }
  if (unnamed !== undefined) {
    refusals.push(listenModelRefusal(provider, isAnyNamed ? unnamed : undefined));
  } else if (model !== undefined && !hasText(model)) {
    refusals.push(EMPTY_MODEL);
  }
  return { refusals, warnings };
}

/** The models that the OpenAI agents of these workflows can use, each once. */
export function openAiModelsOf(
  workflows: readonly WorkflowDefinition[],
  model: string | undefined,
): string[] {
  const ids = workflows.flatMap((definition) =>
    agentStepsOf(definition).flatMap((name) => {
      const wrote =
        definition.steps[name]!.model ??
        (model === undefined ? definition.defaults?.model : undefined);
      if (wrote === undefined) return model === undefined ? [] : [model];
      const read = readModelValue(wrote);
      return 'id' in read && read.vendor !== 'anthropic' ? [read.id] : [];
    }),
  );
  return [...new Set(ids)];
}
