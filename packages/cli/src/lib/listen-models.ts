// listen-models.ts — the models of the workflows `realm listen` is about to mount, judged by core's one
// rule before anything is registered: what every `realm agent` it starts would refuse is said here. And
// what their vendors say of those models, at the start and once a day.
import {
  capText,
  namesAModel,
  readModelValue,
  stepModels,
  type ModelChoice,
  type ModelVendor,
  type StepModelRefusal,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { lookAtModels, notAsked, placesOf, vendorName } from '../agent/model-look.js';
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

export const eachRunRefused = (workflow: string, why: string): string =>
  `listen: with the API key set here, each run of '${workflow}' will be refused: ${why}`;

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
      warnings.push(eachRunRefused(id, withThatKey.join(' ')));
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

/** What a look of listen's found. `gone` are reasons not to start, for a listen that was given its vendor. */
export interface ListenLook {
  gone: { workflow: string; why: string }[];
  warnings: string[];
  /** Why some models are never asked about here: said once. */
  notChecked: string[];
}

/** Asks each vendor listen has a key for about the models of these workflows' agent steps. */
export async function lookAtListenModels(
  workflows: readonly WorkflowDefinition[],
  { provider, model, env }: ListenModelFlags,
  signal?: AbortSignal,
): Promise<ListenLook> {
  const byKey = checkProvider({ provider, baseUrl: undefined, env });
  const ours = provider ?? (byKey.ok ? byKey.provider : undefined);
  const found: ListenLook = { gone: [], warnings: [], notChecked: [] };
  const uses = { anthropic: new Map<string, string[]>(), openai: new Map<string, string[]>() };
  const choices = new Map<string, Record<string, ModelChoice>>();
  let isVendorUnknown = false;
  for (const definition of workflows) {
    const id = capText(definition.id);
    const models: Record<string, ModelChoice> = {};
    for (const step of agentStepsOf(definition)) {
      const own = definition.steps[step]!.model;
      const wrote = own ?? (hasText(model) ? undefined : definition.defaults?.model);
      const read = wrote === undefined ? { id: model! } : readModelValue(wrote);
      if ('name' in read) continue;
      const vendor = ('vendor' in read ? read.vendor : undefined) ?? ours;
      if (vendor === undefined) {
        isVendorUnknown = true;
        continue;
      }
      const source = own !== undefined ? 'step' : wrote !== undefined ? 'workflow_default' : 'run';
      models[step] = { model: read.id, vendor, source };
      const users = uses[vendor].get(read.id) ?? [];
      uses[vendor].set(read.id, [...users, `${capText(step)} of '${id}'`]);
    }
    choices.set(id, models);
  }
  if (isVendorUnknown) found.notChecked.push('listen: models not checked: no API key here');
  const look = async (vendor: ModelVendor, key: string | undefined): Promise<void> => {
    if (uses[vendor].size === 0) return;
    if (!hasText(key)) {
      const why = `listen: models of ${vendorName(vendor)} not checked: no API key for it here`;
      found.notChecked.push(why);
      return;
    }
    const seen = await lookAtModels(vendor, uses[vendor], { ...(signal ? { signal } : {}) });
    found.warnings.push(...[...seen.ending, ...seen.unanswered].map((line) => `listen: ${line}`));
    if (seen.isElsewhere) found.notChecked.push(`listen: ${notAsked(vendor)}`);
    for (const [workflow, models] of choices) {
      const its = Object.values(models).filter((one) => one.vendor === vendor);
      for (const id of new Set(its.map((one) => one.model))) {
        const why = seen.gone.get(id);
        const places = placesOf(models, id);
        if (why !== undefined)
          found.gone.push({ workflow, why: places === '' ? why : `${places}: ${why}` });
      }
    }
  };
  await Promise.all([look('anthropic', env.ANTHROPIC_API_KEY), look('openai', env.OPENAI_API_KEY)]);
  return found;
}
