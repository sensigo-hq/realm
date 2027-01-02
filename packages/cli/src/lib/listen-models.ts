// listen-models.ts — the models of the workflows `realm listen` mounts, judged by core's one rule and by
// each workflow's own `realm.yaml`, before anything is registered: what every `realm agent` it starts
// would refuse is said here. And what the vendors say of those models. Both at the start and once a day.
import {
  capText,
  judgeEfforts,
  namesAModel,
  stepModels,
  type Effort,
  MODEL_VENDORS,
  type ModelChoice,
  type ModelVendor,
  type RunnerLine,
  type StepEffort,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { lookAtModels, notAsked, vendorName, type ModelLook } from '../agent/model-look.js';
import {
  EMPTY_MODEL,
  checkProvider,
  hasText,
  listenModelRefusal,
  readProviderKeys,
  type ProviderName,
} from '../agent/providers/llm-provider.js';
import { effortLines, effortsSent, modelsText, replacedLines } from '../agent/step-providers.js';
import { listensEnvironment, vendorSettings, type AgentEnvironment } from './agent-environment.js';
import {
  askOf,
  effortNotUsed,
  goneReasons,
  KEYS,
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
import { addressLines, addressRefusals, inert, type Found } from './settings-file.js';
import { pathOf, trustCommand, withPaths } from './settings-in.js';
import { agentStepsOf } from './steps-to-come.js';

/** What `realm listen` was started with, as far as models go. */
export interface ListenModelFlags {
  provider?: ProviderName | undefined;
  /** `--model` as given: empty is not absent. */
  model?: string | undefined;
  effort?: Effort | undefined;
}

/** One workflow that listen mounts, with the environment its agents will have. */
export interface ListenInput extends AgentEnvironment {
  definition: WorkflowDefinition;
}

export const eachRunRefused = (workflow: string, why: string): string =>
  `listen: with the API key set here, each run of '${workflow}' will be refused: ${why}`;

/** The same, by the environment the agents have. */
export const eachRunRefusedAnyway = (workflow: string, why: string): string =>
  `listen: each run of '${workflow}' will be refused: ${why.replace(/\n\s*/g, ' ')}`;

/** One workflow, by its project's `realm.yaml` as it is now. */
interface ListenWorkflow {
  id: string;
  project: ProjectRunner;
  /** Each agent step's model, with the keys its agents have. */
  sent: Map<string, SentModel>;
  models: Record<string, ModelChoice>;
  via: Record<string, RunnerLine>;
  efforts: Record<string, StepEffort>;
  /** Where a step goes, and those whose key its agents don't have. */
  places: Record<string, Place>;
  keyless: Record<string, Place>;
  /** The same by the keys listen has itself: only these are asked about. */
  here: { places: Record<string, Place>; keyless: Record<string, Place> };
}

export interface ListenJudgement {
  /**
   * Why listen must not start; `workflow` is absent from what is no workflow's own. `onceRunning` is said
   * in its place by a listen that runs.
   */
  refusals: { workflow?: string; why: string; onceRunning?: string }[];
  /** What stops no run. */
  warnings: string[];
  /** The projects whose `realm.yaml` can't be read: at the start their loader says so. */
  broken: { workflow: string; why: string }[];
  workflows: ListenWorkflow[];
}

/** The refusal of a workflow whose agents find no key: `lacking` are the vendors whose key would do. */
function noKey(lacking: readonly ModelVendor[], isEither: boolean, file: string, inFile?: Found) {
  const keys = lacking.map((vendor) => KEYS[vendor]);
  const isOne = keys.length === 1;
  const what = isEither ? 'no API key' : `no ${keys.join(' and no ')}`;
  const all = keys.join(isEither ? ' or ' : ' and ');
  if (inFile !== undefined) {
    const name = keys.filter((key) => inFile.values[key]).join(' and ');
    const command = trustCommand('', [inFile]);
    const way =
      `${name} is in ${pathOf(inFile)}. Realm may use that file from here once you say yes to it ` +
      `in a terminal${command === '' ? '' : ` (${command})`}.`;
    return {
      why: `${what}, so each of its runs would be refused. ${way}`,
      onceRunning: `${what}. ${way}`,
    };
  }
  return {
    why:
      `${what}, so each of its runs would be refused. ` +
      `Set ${isOne ? 'it' : all} here, or in ${inert(file)}.`,
    onceRunning: `${what}. Set ${isOne ? 'it' : all} in ${inert(file)}.`,
  };
}

/** Reads each workflow's `realm.yaml`, and judges its models by it, as its agents will. */
export function judgeListenModels(
  workflows: readonly ListenInput[],
  { provider, model: given, effort }: ListenModelFlags,
): ListenJudgement {
  const found: ListenJudgement = { refusals: [], warnings: [], broken: [], workflows: [] };
  const { refusals, warnings } = found;
  const model = hasText(given) ? given : undefined;
  let unnamed: { step: string; workflow: string } | undefined;
  /** For each workflow why `--effort` changes nothing there, or that it does. */
  const notUsed: (string | undefined)[] = [];
  for (const { definition, env, file, settings: its } of workflows) {
    const id = capText(definition.id);
    const root = definition.trust_root!;
    const project = readProjectRunner(root, env);
    const flags = { provider, baseUrl: undefined, env: readProviderKeys(env) };
    if (project.broken !== undefined) {
      found.broken.push({ workflow: id, why: project.broken });
      continue;
    }
    const { runner, isUsed } = project;
    const judged = { definition, runner, effort, ...(model !== undefined ? { model } : {}) };
    const steps = agentStepsOf(definition);
    const inAnyCase = refusedInAnyCase(definition, project, { ...flags, model, effort });
    refusals.push(...inAnyCase.map((why) => ({ workflow: id, why })));

    const checked = isUsed ? vendorOfRun(flags, runner, definition.id) : checkProvider(flags);
    const vendor = checked.ok ? checked.provider : provider;
    const sent = sentModels(steps, { ...judged, vendor });
    notUsed.push(effortNotUsed({ ...judged, vendor }));
    const without = steps.find((step) => !sent.has(step));
    if (without !== undefined) unnamed ??= { step: capText(without), workflow: id };
    const [models, via]: [ListenWorkflow['models'], ListenWorkflow['via']] = [{}, {}];
    const efforts: ListenWorkflow['efforts'] = {};
    for (const [step, one] of sent) {
      if (one.choice !== undefined) models[step] = one.choice;
      if (one.via !== undefined) via[step] = one.via;
      if (one.effort !== undefined) efforts[step] = one.effort;
    }
    const { places, keyless, refusals: withoutKey } = placesOfSteps(models, via, project, flags);
    const listens = listensEnvironment(definition);
    const flagsHere = { provider, baseUrl: undefined, env: readProviderKeys(listens) };
    const settings = listens && vendorSettings(listens);
    const here = placesOfSteps(models, via, readProjectRunner(root, listens), flagsHere, settings);
    const goesTo = Object.values(places);
    const wrong = addressRefusals(goesTo, its, env);
    refusals.push(...wrong.map((why) => ({ workflow: id, why: withPaths(why, its) })));
    warnings.push(...addressLines(id, goesTo, its, env).map((line) => withPaths(line, its)));
    found.workflows.push({ id, project, sent, models, via, efforts, places, keyless, here });
    if (inAnyCase.length > 0) continue;
    const lacking = withoutKey.flatMap((of) => of.vendor ?? []);
    const hasNone = MODEL_VENDORS.every((of) => !hasText(flags.env[KEYS[of]]));
    // Without any key nobody says whose a bare id is: either would do.
    const isEither = lacking.length === 0 && [...sent.values()].some((one) => !one.vendor);
    let whys: string[] = [];
    if (hasNone ? isEither || lacking.length > 0 : lacking.join() === provider) {
      const vendors = isEither ? MODEL_VENDORS : lacking;
      const inFile = its?.waiting.find(({ values }) => vendors.some((of) => values[KEYS[of]]));
      refusals.push({ workflow: id, ...noKey(vendors, isEither, file, inFile) });
    } else {
      const got = provider === undefined ? stepModels({ ...judged, vendor }) : { models };
      if ('refusals' in got) whys = got.refusals.flatMap(messageOf);
      if (whys.length === 0) whys = withoutKey.flatMap((of) => (of.vendor ? [of.why] : []));
    }
    whys.push(...withoutKey.flatMap((of) => (of.vendor ? [] : [of.why])));
    refusals.push(...whys.map((why) => ({ workflow: id, why: why.replace(/\n\s*/g, ' ') })));
  }
  if (unnamed !== undefined) {
    const of = workflows.some(({ definition }) => namesAModel(definition)) ? unnamed : undefined;
    refusals.push({ why: listenModelRefusal(provider, of) });
  } else if (given !== undefined && model === undefined) {
    refusals.push({ why: EMPTY_MODEL });
  }
  if (notUsed[0] !== undefined && notUsed.every((why) => why !== undefined)) {
    warnings.push(`listen: '${found.workflows[0]!.id}': ${notUsed[0]}`);
  }
  return found;
}

/** For each workflow whose `realm.yaml` decides a model, or that asks for an effort: where its steps go. */
export function modelsSaid({
  workflows,
}: ListenJudgement): { workflow: string; models: string; replaced?: string; effort?: string }[] {
  return workflows.flatMap(({ id, sent, models, via, places, keyless }) => {
    const efforts = effortsSent(models);
    const notSent = effortLines([...sent.keys()], models).join(' ');
    const isAny = [via, efforts].some((of) => Object.keys(of).length > 0);
    if (!isAny && notSent === '') return [];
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
        models: modelsText([...groups.values()], efforts),
        ...(replaced === '' ? {} : { replaced }),
        ...(notSent === '' ? {} : { effort: notSent }),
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

/**
 * Asks each vendor listen has a key for about the models of these workflows' agent steps, and takes the
 * effort from those that don't take it.
 */
export async function lookAtListenModels(
  { workflows, refusals }: ListenJudgement,
  signal?: AbortSignal,
): Promise<ListenLook> {
  const found: ListenLook = { gone: [], warnings: [], notChecked: [] };
  const notChecked = new Set<string>();
  for (const place of workflows.flatMap(({ here }) => Object.values(here.keyless))) {
    if (place.ownAddress !== undefined) continue;
    notChecked.add(
      `listen: models of ${vendorName(place.vendor)} not checked: no API key for it here`,
    );
  }
  const users = workflows.flatMap(({ id, here }) =>
    Object.entries(here.places).map(
      ([step, place]) => [`${capText(step)} of '${id}'`, place] as const,
    ),
  );
  const looks = new Map<string, ModelLook>();
  await Promise.all(
    [...questionsOf(users)].map(async ([by, { place, uses }]) => {
      const { vendor, own, settings: env } = place;
      const seen = await lookAtModels(vendor, uses, { own, env, ...(signal ? { signal } : {}) });
      looks.set(by, seen);
      found.warnings.push(...[...seen.ending, ...seen.unanswered].map((line) => `listen: ${line}`));
      if (seen.isElsewhere) notChecked.add(`listen: ${notAsked(vendor)}`);
    }),
  );
  const own = new Set(users.flatMap(([, { ownAddress }]) => ownAddress ?? []));
  if (own.size > 0) notChecked.add(`listen: ${notAskedAtOwn([...own])}`);
  for (const workflow of workflows) {
    const { id, here, ...its } = workflow;
    const judged = judgeEfforts(its, (step, { model }) => {
      const place = here.places[step];
      return place === undefined ? undefined : looks.get(askOf(place))?.takes.get(model);
    });
    // Beside a refusal, none is said to go without its effort: no run starts.
    if (judged.refusals.length === 0) workflow.models = judged.models;
    for (const why of judged.refusals.flatMap(messageOf)) {
      if (!refusals.some((of) => of.why === why)) found.gone.push({ workflow: id, why });
    }
    for (const { place, uses } of questionsOf(Object.entries(here.places)).values()) {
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
