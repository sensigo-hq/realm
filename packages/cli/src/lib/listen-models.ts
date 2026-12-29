// listen-models.ts — the models of the workflows `realm listen` mounts, judged by core's one rule and by
// each workflow's own `realm.yaml`, before anything is registered: what every `realm agent` it starts
// would refuse is said here. And what the vendors say of those models. Both at the start and once a day.
import {
  capText,
  namesAModel,
  stepModels,
  type ModelChoice,
  type RunnerLine,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { lookAtModels, notAsked, vendorName, type ModelLook } from '../agent/model-look.js';
import {
  EMPTY_MODEL,
  checkProvider,
  hasText,
  listenModelRefusal,
  type ProviderKeys,
  type ProviderName,
} from '../agent/providers/llm-provider.js';
import { modelsText, replacedLines } from '../agent/step-providers.js';
import {
  askOf,
  goneReasons,
  messageOf,
  notAskedAtOwn,
  placesOfSteps,
  questionsOf,
  readProjectRunner,
  refusedInAnyCase,
  sentModels,
  stepLinesNotUsed,
  vendorOfRun,
  workflowLinesNotUsed,
  type Place,
  type ProjectRunner,
  type SentModel,
} from './runner-models.js';
import { agentStepsOf } from './steps-to-come.js';

/** What `realm listen` was started with, as far as models go. */
export interface ListenModelFlags {
  provider?: ProviderName | undefined;
  /** `--model` as given: empty is not absent. */
  model?: string | undefined;
  /** The API keys of listen's own environment; a workflow's folder can bring another. */
  env: ProviderKeys;
}

export const eachRunRefused = (workflow: string, why: string): string =>
  `listen: with the API key set here, each run of '${workflow}' will be refused: ${why}`;

/** The same of a reason that no API key changes. */
export const eachRunRefusedAnyway = (workflow: string, why: string): string =>
  `listen: each run of '${workflow}' will be refused: ${why.replace(/\n\s*/g, ' ')}`;

/** One workflow, by its project's `realm.yaml` as it is now. */
interface ListenWorkflow {
  id: string;
  project: ProjectRunner;
  /** Each agent step's model, with the keys that are set here. */
  sent: Map<string, SentModel>;
  models: Record<string, ModelChoice>;
  via: Record<string, RunnerLine>;
  /** Where a step goes, and those whose key isn't here. */
  places: Record<string, Place>;
  keyless: Record<string, Place>;
}

export interface ListenJudgement {
  /** Why listen must not start; `workflow` is absent from what is no workflow's own. */
  refusals: { workflow?: string; why: string }[];
  /** What another key can mend. */
  warnings: string[];
  /** The projects whose `realm.yaml` can't be read: at the start their loader says so. */
  broken: { workflow: string; why: string }[];
  workflows: ListenWorkflow[];
}

/** Reads each workflow's `realm.yaml`, and judges its models by it. */
export function judgeListenModels(
  workflows: readonly WorkflowDefinition[],
  { provider, model: given, env }: ListenModelFlags,
): ListenJudgement {
  const found: ListenJudgement = { refusals: [], warnings: [], broken: [], workflows: [] };
  const { refusals, warnings } = found;
  const model = hasText(given) ? given : undefined;
  const flags = { provider, baseUrl: undefined, env };
  let unnamed: { step: string; workflow: string } | undefined;
  for (const definition of workflows) {
    const id = capText(definition.id);
    const project = readProjectRunner(definition.trust_root!);
    if (project.broken !== undefined) {
      found.broken.push({ workflow: id, why: project.broken });
      continue;
    }
    const { runner, isUsed } = project;
    const judged = { definition, runner, ...(model !== undefined ? { model } : {}) };
    const steps = agentStepsOf(definition);
    const inAnyCase = refusedInAnyCase(definition, project, { provider, env, model });
    refusals.push(...inAnyCase.map((why) => ({ workflow: id, why })));

    // From here, as a run with the keys that are set here has it.
    const checked = isUsed ? vendorOfRun(flags, runner, definition.id) : checkProvider(flags);
    const vendor = checked.ok ? checked.provider : provider;
    const sent = sentModels(steps, { ...judged, vendor });
    const without = steps.find((step) => !sent.has(step));
    if (without !== undefined) unnamed ??= { step: capText(without), workflow: id };
    const [models, via]: [ListenWorkflow['models'], ListenWorkflow['via']] = [{}, {}];
    for (const [step, one] of sent) {
      if (one.choice !== undefined) models[step] = one.choice;
      if (one.via !== undefined) via[step] = one.via;
    }
    const { places, keyless, refusals: withoutKey } = placesOfSteps(models, via, project, flags);
    found.workflows.push({ id, project, sent, models, via, places, keyless });
    if (inAnyCase.length > 0) continue;
    if (hasText(env.ANTHROPIC_API_KEY) || hasText(env.OPENAI_API_KEY)) {
      const got = provider === undefined ? stepModels({ ...judged, vendor }) : { models };
      const here = 'refusals' in got ? got.refusals.flatMap(messageOf) : [];
      if (here.length === 0 && isUsed) {
        here.push(...withoutKey.flatMap(({ isVendors, why }) => (isVendors ? [why] : [])));
      }
      if (here.length > 0) warnings.push(eachRunRefused(id, here.join(' ')));
    }
    for (const { isVendors, inEnv, why } of withoutKey) {
      if (isVendors) continue;
      warnings.push(
        inEnv === undefined
          ? eachRunRefusedAnyway(id, why)
          : `listen: a run of '${id}' will be refused unless the .env in its folder sets ${inEnv}: ${why}`,
      );
    }
  }
  if (unnamed !== undefined) {
    const of = workflows.some(namesAModel) ? unnamed : undefined;
    refusals.push({ why: listenModelRefusal(provider, of) });
  } else if (given !== undefined && model === undefined) {
    refusals.push({ why: EMPTY_MODEL });
  }
  return found;
}

/** For each workflow whose `realm.yaml` decides a model: where its steps go, and what was replaced. */
export function modelsSaid({
  workflows,
}: ListenJudgement): { workflow: string; models: string; replaced?: string }[] {
  return workflows.flatMap(({ id, sent, models, via, places, keyless }) => {
    if (Object.keys(via).length === 0) return [];
    const groups = new Map<string, { model: string; at?: string; steps: string[] }>();
    for (const [step, { model }] of sent) {
      const place = places[step] ?? keyless[step];
      const by = place?.id ?? model;
      const at = place === undefined ? {} : { at: place.at };
      const { steps } = groups.get(by) ?? groups.set(by, { model, ...at, steps: [] }).get(by)!;
      steps.push(step);
    }
    const replaced = replacedLines([...sent.keys()], models).join('; ');
    return [
      {
        workflow: id,
        models: modelsText([...groups.values()]),
        ...(replaced === '' ? {} : { replaced }),
      },
    ];
  });
}

/** The lines under `runner.steps` of these projects that none of their workflows here has a use for. */
export async function listenLinesNotUsed(
  { workflows }: ListenJudgement,
  definitions: readonly WorkflowDefinition[],
  registered: { get(id: string): Promise<unknown> },
): Promise<string[]> {
  const found: string[] = [];
  for (const { id, project } of workflows) {
    const definition = definitions.find((of) => capText(of.id) === id)!;
    found.push(...stepLinesNotUsed(definition, project.runner));
    found.push(...(await workflowLinesNotUsed(definition.id, project.runner, registered)));
  }
  return [...new Set(found)];
}

/** What the agents of these workflows are asked to cache for: the models, each at its place. */
export interface CachedModels {
  openai: string[];
  /** Absent when no `realm.yaml` speaks of models: then `--provider` alone says which vendors are used. */
  realmYaml?: { isAnthropicUsed: boolean; own: Map<string, SentModel> };
}

export function cachedModels(
  { workflows }: ListenJudgement,
  definitions: readonly WorkflowDefinition[],
  { provider, model }: ListenModelFlags,
): CachedModels {
  const openai = new Set<string>();
  const own = new Map<string, SentModel>();
  let isAnthropicUsed = false;
  for (const { id, project, sent: here, places, keyless } of workflows) {
    const definition = definitions.find((of) => capText(of.id) === id)!;
    // Where realm.yaml says nothing, a folder's own key can make a bare id the other vendor's.
    const run = { definition, vendor: provider, ...(hasText(model) ? { model } : {}) };
    const sent = project.isUsed ? here : sentModels(agentStepsOf(definition), run);
    for (const [step, one] of sent) {
      const name = project.isUsed ? (places[step] ?? keyless[step])?.ownAddress : undefined;
      if (name !== undefined) own.set(name, one);
      if (name === undefined && one.vendor !== 'anthropic') openai.add(one.model);
      if (name === undefined && one.vendor !== 'openai') isAnthropicUsed = true;
    }
  }
  const isUsed = workflows.some(({ project }) => project.isUsed);
  return { openai: [...openai], ...(isUsed ? { realmYaml: { isAnthropicUsed, own } } : {}) };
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
  { workflows }: ListenJudgement,
  signal?: AbortSignal,
): Promise<ListenLook> {
  const found: ListenLook = { gone: [], warnings: [], notChecked: [] };
  const notChecked = new Set<string>();
  if (workflows.some(({ sent }) => [...sent.values()].some((one) => one.vendor === undefined))) {
    notChecked.add('listen: models not checked: no API key here');
  }
  for (const place of workflows.flatMap(({ keyless }) => Object.values(keyless))) {
    if (place.ownAddress !== undefined) continue;
    notChecked.add(
      `listen: models of ${vendorName(place.vendor)} not checked: no API key for it here`,
    );
  }
  const users = workflows.flatMap(({ id, places }) =>
    Object.entries(places).map(([step, place]) => [`${capText(step)} of '${id}'`, place] as const),
  );
  const looks = new Map<string, ModelLook>();
  await Promise.all(
    [...questionsOf(users)].map(async ([by, { place, uses }]) => {
      const { vendor, own } = place;
      const seen = await lookAtModels(vendor, uses, { own, ...(signal ? { signal } : {}) });
      looks.set(by, seen);
      found.warnings.push(...[...seen.ending, ...seen.unanswered].map((line) => `listen: ${line}`));
      if (seen.isElsewhere) notChecked.add(`listen: ${notAsked(vendor)}`);
    }),
  );
  const own = new Set(users.flatMap(([, { ownAddress }]) => ownAddress ?? []));
  if (own.size > 0) notChecked.add(`listen: ${notAskedAtOwn([...own])}`);
  for (const { id, places, ...its } of workflows) {
    for (const { place, uses } of questionsOf(Object.entries(places)).values()) {
      for (const [model, steps] of uses) {
        const why = looks.get(askOf(place))!.gone.get(model);
        if (why === undefined) continue;
        const reasons = goneReasons(steps, model, why, its);
        found.gone.push(...reasons.map((one) => ({ workflow: id, why: one })));
      }
    }
  }
  found.notChecked.push(...notChecked);
  return found;
}
