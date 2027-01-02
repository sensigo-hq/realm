// runner-models.ts — what `runner` in the project's `realm.yaml` says about models, for a program that
// sends steps to them: whose a bare id is, where each step's model goes, and with which key.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isO1Model,
  askedOf,
  bindsNotAsked,
  capText,
  changeLine,
  closestKey,
  collectManifestSecretRefs,
  MODEL_VENDORS,
  parseDeploymentManifest,
  judgeEfforts,
  stepModels,
  takesNoEffort,
  vendorsOfLines,
  type DeploymentManifest,
  type ModelChoice,
  type ModelVendor,
  type NamedModel,
  type Effort,
  type RunnerLine,
  type RunnerModels,
  type StepEffort,
  type StepModelRefusal,
  type WorkflowDefinition,
} from '@sensigo/realm';
import type { OwnPlace } from '../agent/providers/own-place.js';
import {
  BASE_URL_IS_OPENAIS,
  checkProvider,
  hasText,
  type ProviderFlags,
} from '../agent/providers/llm-provider.js';
import { placesOf, vendorName } from '../agent/model-look.js';
import { putBy } from '../agent/step-providers.js';
import type { Environment } from './settings-start.js';
import { agentStepsOf } from './steps-to-come.js';
import {
  manifestError,
  ManifestSecretsError,
  resolveManifestSecrets,
} from '../extensions/manifest-secrets.js';

type RunFlags = Omit<ProviderFlags, 'model'>;

/** The project's `realm.yaml`, as far as it speaks of models. */
export interface ProjectRunner {
  runner: RunnerModels;
  /** It says something about them, or can't be read, so that nobody knows. */
  isUsed: boolean;
  /** Why it can't be read, as the project's loader says it. */
  broken?: string | undefined;
  /** `OPENAI_BASE_URL` sends OpenAI's own steps to another address. */
  isOpenaiElsewhere: boolean;
  /** A name's key, or why it has none; `where` begins the sentence. */
  keyOf(name: string, where: string): { key?: string } | KeyRefusal;
}

/** Why a step's key is missing. */
export interface KeyRefusal {
  refusal: string;
}

/**
 * Reads `<root>/realm.yaml`, for a process that has `env`. Runs no code of the project, and says nothing.
 */
export function readProjectRunner(root: string, env: Environment = process.env): ProjectRunner {
  let document: DeploymentManifest | undefined;
  let broken: string | undefined;
  const path = join(root, 'realm.yaml');
  try {
    const parsed = parseDeploymentManifest(readFileSync(path, 'utf8'));
    if ('document' in parsed) document = parsed.document;
    else broken = manifestError(path, parsed.error).message;
  } catch {
    // No such file, or one that can't be read: as the loader has it, there is none.
  }
  const { models, vendors, steps } = document?.runner ?? {};
  const runner = {
    ...(models ? { models } : {}),
    ...(vendors ? { vendors } : {}),
    ...(steps ? { steps } : {}),
  };
  return {
    runner,
    isUsed:
      broken !== undefined ||
      vendors !== undefined ||
      [models, steps].some((lines) => Object.keys(lines ?? {}).length > 0),
    broken,
    isOpenaiElsewhere: hasText(env['OPENAI_BASE_URL']),
    keyOf(name, where) {
      const refs = collectManifestSecretRefs({ version: 1, runner });
      const its = refs.filter(({ path }) => path === `runner.models.${name}.key`);
      if (its[0] === undefined) return {};
      try {
        const { values, searched } = resolveManifestSecrets(
          its,
          document?.secrets,
          root,
          'real',
          env,
        );
        const key = values[its[0].name];
        if (hasText(key)) return { key };
        const sources = document?.secrets?.sources ?? ['dotenv'];
        const declare = sources.includes('env') ? '' : ` declare 'env' in secrets.sources and`;
        const add = `Add it to your dotenv file, or${declare} export it`;
        const refusal =
          `${where} uses '${name}' of realm.yaml, and its key \${secret:${its[0].name}} is not set. ` +
          `Searched sources (in precedence order): ${searched.join(', ')}. ` +
          `${sources.includes('dotenv') ? add : 'Export it'}.`;
        return { refusal };
      } catch (err) {
        if (err instanceof ManifestSecretsError) return { refusal: err.message };
        throw err;
      }
    },
  };
}

/**
 * Whose a bare id is, in a run whose `realm.yaml` speaks of models. A key no longer has to be there:
 * the steps say which they need. `provider` is absent when nothing says it. `workflow` is the run's:
 * without it, the lines under `runner.steps` for every workflow count.
 */
export function vendorOfRun(
  { provider, baseUrl, env }: RunFlags,
  runner: RunnerModels,
  workflow?: string,
): { ok: true; provider?: ModelVendor } | { ok: false; message: string } {
  const { vendors, forRun: { allow = [] } = {} } = runner;
  const listed = vendors && [...new Set([...vendors, ...allow])];
  if (provider !== undefined && listed?.includes(provider) === false) {
    const message =
      `--provider ${provider} was given, and runner.vendors in realm.yaml lists only ` +
      `${listed.join(', ')}. Add ${provider} to it, or start with --provider ${listed[0]}.`;
    return { ok: false, message };
  }
  const said = provider ?? (listed?.length === 1 ? listed[0] : undefined);
  if (baseUrl !== undefined) {
    return said === 'anthropic'
      ? { ok: false, message: BASE_URL_IS_OPENAIS }
      : { ok: true, provider: 'openai' };
  }
  if (said !== undefined) return { ok: true, provider: said };
  const [first, second] = MODEL_VENDORS.filter((vendor) => hasText(env[KEYS[vendor]]));
  if (second === undefined) return { ok: true, ...(first ? { provider: first } : {}) };
  // With both keys set, a key says nothing any more once realm.yaml uses more than one place.
  const isManyPlaces =
    listed !== undefined || allow.length > 0 || vendorsOfLines(runner, workflow).length > 0;
  return { ok: true, ...(isManyPlaces ? {} : { provider: 'openai' }) };
}

export const KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' } as const;

/** Why the bare id `id` can't be sent: with both keys set it could be either vendor's, or no key is. */
export function noVendorMessage(id: string, flags: RunFlags, runner: RunnerModels): string {
  const checked = checkProvider(flags);
  if (!checked.ok) return checked.message;
  const shown = capText(id);
  const isByOption = Object.values(runner.forRun ?? {}).some((given) => given !== undefined);
  return (
    'Both ANTHROPIC_API_KEY and OPENAI_API_KEY are set, and ' +
    `${isByOption ? 'realm.yaml or an option' : 'realm.yaml'} sends models to more than one ` +
    `place, so Realm can't tell whose model '${shown}' is. Start with --provider, or write it as ` +
    `'anthropic:${shown}' or 'openai:${shown}'.`
  );
}

export const notAskedAtOwn = (names: readonly string[]): string =>
  names.length === 1
    ? `Models not checked: ${names[0]} goes to its own address.`
    : `Models not checked: ${names.slice(0, -1).join(', ')} and ${names.at(-1)} go to their own addresses.`;

/**
 * Whose a run can be, as far as anyone knows before it starts. A key set here is set for the runs
 * too, and another can come with the workflow's folder; without `env` nothing is known of the keys.
 */
function vendorsToJudge(project: ProjectRunner, flags: Partial<RunFlags>, workflow: string) {
  const { provider, env } = flags;
  if (provider !== undefined) return [provider];
  if (project.isUsed && env !== undefined && MODEL_VENDORS.some((of) => hasText(env[KEYS[of]]))) {
    const all = { ANTHROPIC_API_KEY: 'set', OPENAI_API_KEY: 'set' };
    const run = (keys: RunFlags['env']): ModelVendor | undefined => {
      const got = vendorOfRun(
        { provider, baseUrl: undefined, env: keys },
        project.runner,
        workflow,
      );
      return got.ok ? got.provider : undefined;
    };
    return [run(env), run(all)];
  }
  return project.runner.vendors ?? MODEL_VENDORS;
}

/**
 * Why `realm agent` refuses each run of `definition`, whatever key it is given: a step that is
 * refused for every vendor the run can be of, though not always for the same reason. A step without a
 * model is not among them.
 */
export function refusedInAnyCase(
  definition: WorkflowDefinition,
  project: ProjectRunner,
  flags: Partial<RunFlags> & { model?: string | undefined; effort?: Effort | undefined } = {},
): string[] {
  const { provider, env, model, effort } = flags;
  // At another address the vendor's families say nothing.
  const takenBy = (_step: string, { model: id, vendor }: ModelChoice): [] | undefined =>
    vendor === 'openai' && !project.isOpenaiElsewhere && takesNoEffort(id) ? [] : undefined;
  const refusedAs = (vendor: Parameters<typeof stepModels>[0]['vendor']): StepModelRefusal[] => {
    const run = { definition, vendor, runner: project.runner, effort, ...(model ? { model } : {}) };
    const got = stepModels(run);
    const { refusals } = 'refusals' in got ? got : judgeEfforts(got, takenBy);
    return refusals.filter(({ code }) => code !== 'no_model');
  };
  const run = { provider, baseUrl: undefined, env: env ?? NO_KEYS };
  const ofRun = vendorOfRun(run, project.runner, definition.id);
  if (!ofRun.ok) return [ofRun.message];
  // Without keys to go by, it can also be started with a provider module, which takes other models.
  const module = { module: '', usesStepModel: true, usesStepEffort: true };
  const byModule = env === undefined && provider === undefined ? refusedAs(module) : undefined;
  if (byModule?.length === 0) return [];
  const [first = [], ...others] = vendorsToJudge(project, flags, definition.id).map(refusedAs);
  const isSame = (one: StepModelRefusal) => (other: StepModelRefusal) =>
    one.code === other.code && one.step === other.step;
  // The steps that name no model are one place.
  const placeOf = ({ step }: StepModelRefusal): string | undefined =>
    step !== undefined && definition.steps[step]?.model !== undefined ? step : undefined;
  const inAll = first.flatMap((one) => {
    if (others.every((of) => of.some(isSame(one)))) return [one];
    const each = [first, ...others, ...(byModule ? [byModule] : [])].map((of) =>
      of.filter((two) => placeOf(two) === placeOf(one)),
    );
    // Of its reasons, the one that holds at the vendor it asks for.
    return each.every((of) => of.length > 0)
      ? each
          .flat()
          .filter(({ code }) => code !== 'vendor_not_allowed' && code !== 'no_vendor')
          .slice(0, 1)
      : [];
  });
  if (inAll.length > 0) {
    return inAll.flatMap((one) =>
      one.code === 'no_vendor' ? noVendorMessage(one.value, run, project.runner) : messageOf(one),
    );
  }
  const asksFor = (vendor: ModelVendor): string | undefined => {
    const one = [first, ...others]
      .flat()
      .find((of) => of.code === 'vendor_not_allowed' && of.vendor === vendor);
    if (one === undefined) return undefined;
    return one.step === undefined ? `'defaults.model'` : `step '${capText(one.step)}'`;
  };
  const [anthropic, openai] = [asksFor('anthropic'), asksFor('openai')];
  if (anthropic === undefined || openai === undefined) return [];
  return [
    `${anthropic} asks for Anthropic and ${openai} for OpenAI, and a run sends data to one of them ` +
      `only. Give them models of one vendor. Or, to allow both, write 'vendors: ` +
      `[${MODEL_VENDORS.join(', ')}]' under 'runner' in realm.yaml.`,
  ];
}

/** The same by the project's own `realm.yaml`, for a check of the file; nothing where its folder isn't known. */
export function refusedRunsOf(definition: WorkflowDefinition): string[] {
  if (definition.trust_root === undefined) return [];
  return refusedInAnyCase(definition, readProjectRunner(definition.trust_root));
}

export const refusedRunLine = (why: string): string =>
  `⚠ realm agent will refuse every run in this project: ${why}`;

const NO_KEYS = { ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: undefined };

export const messageOf = (of: StepModelRefusal): string[] => ('message' in of ? [of.message] : []);

/** What `realm agent` was given for one run's models. */
export interface RunOptions {
  bind?: Readonly<Record<string, string>> | undefined;
  forceModel?: string | undefined;
  allowVendor?: readonly ModelVendor[] | undefined;
}

/** The project's own words with those of one run. */
export function forOneRun(
  project: ProjectRunner,
  { bind, forceModel: force, allowVendor: allow }: RunOptions,
): ProjectRunner {
  const isGiven = [bind, force, allow].some((given) => given !== undefined);
  const runner = { ...project.runner, forRun: { bind, force, allow } };
  return { ...project, runner, isUsed: project.isUsed || isGiven };
}

/** Whose a bare id is in a run of this workflow, and what `realm.yaml` and the run's options say for it. */
export function forWorkflow(
  { runner, isUsed }: ProjectRunner,
  flags: RunFlags,
  workflow: string | undefined,
): { vendor: ModelVendor | undefined; runner: RunnerModels } {
  const whose = isUsed ? vendorOfRun(flags, runner, workflow) : checkProvider(flags);
  const vendor = whose.ok ? whose.provider : undefined;
  // With both keys set, a second vendor takes away whose a bare id was: its option says it.
  const areBoth = MODEL_VENDORS.every((of) => hasText(flags.env[KEYS[of]]));
  const isByKey = flags.provider === undefined && flags.baseUrl === undefined && areBoth;
  const isLost = isByKey && runner.forRun?.force === undefined && vendor !== undefined;
  const allowWith = isLost ? `--provider ${vendor}` : undefined;
  return { vendor, runner: { ...runner, forRun: { ...runner.forRun, allowWith } } };
}

/** Why each `--bind` that no agent step asks for can't be used. */
export function unusedBinds(...[run, vendor]: Parameters<typeof bindsNotAsked>): string[] {
  const unused = bindsNotAsked(run, vendor);
  if (unused.length === 0) return [];
  const byValue = new Map<string, string[]>();
  for (const { step, value, source } of askedOf(run)) {
    if (value === undefined) continue;
    const by = source === 'runner_step' ? ", by realm.yaml's line" : '';
    byValue.set(value, [...(byValue.get(value) ?? []), capText(step) + by]);
  }
  const asked = [...byValue].map(([value, steps]) => `${capText(value)} (${steps.join(', ')})`);
  const ask =
    asked.length === 0 ? 'No step names a model.' : `The steps ask for ${asked.join(', ')}.`;
  return unused.map((key) => {
    const shown = capText(key);
    return `--bind ${shown}=…: no step asks for '${shown}'. ${ask}`;
  });
}

/**
 * Why the run's `--effort` would change nothing; `undefined` when a step of the workflow uses it, or
 * can't have its model, which is said elsewhere.
 */
export function effortNotUsed(
  run: Omit<Parameters<typeof stepModels>[0], 'steps'> & { definition: WorkflowDefinition },
): string | undefined {
  if (run.effort === undefined) return undefined;
  const steps = agentStepsOf(run.definition);
  const isOwn = (step: string): boolean => run.definition.steps[step]!.model !== undefined;
  const lost: string[] = [];
  for (const step of steps) {
    const got = stepModels({ ...run, steps: [step] });
    if ('refusals' in got || got.efforts[step]?.from === 'run') return undefined;
    const { model, replaced, effort, ...by } = got.models[step]!;
    if (effort?.source === 'run') {
      const of = replaced ?? `step '${step}'`;
      lost.push(
        `${putBy({ model, ...by, replaced } as ModelChoice)} sends ${capText(of)} to ${capText(model)}`,
      );
    }
  }
  const why =
    lost.length > 0 && lost.length === steps.length
      ? `${lost[0]}, and an effort belongs to the model it was written with. Give a name in realm.yaml an effort.`
      : steps.length > 0 && steps.every(isOwn)
        ? 'every agent step names its own model. Write the effort on the step.'
        : "no agent step uses it. It is for the steps that name neither a model nor an effort, on the run's own model.";
  return `--effort ${run.effort} changes nothing: ${why}`;
}

const meant = (key: string, keys: readonly string[]): string => {
  const near = closestKey(key, keys);
  return near === undefined ? '' : ` Did you mean '${capText(near)}'?`;
};

/**
 * The lines under `runner.steps` that a workflow has no use for: a step it doesn't have, or one that
 * asks no model. `whose` is what has the steps, as a person reads it.
 */
export function stepLinesNotUsed(
  { id, steps }: Pick<WorkflowDefinition, 'id' | 'steps'>,
  { steps: lines = {} }: RunnerModels,
  whose = 'this workflow',
): string[] {
  const its = Object.hasOwn(lines, id) ? Object.keys(lines[id]!) : [];
  const ofModels = Object.keys(steps).filter((name) => steps[name]!.execution === 'agent');
  return its.flatMap((step) => {
    if (ofModels.includes(step)) return [];
    const why = Object.hasOwn(steps, step)
      ? `step '${capText(step)}' asks no model.`
      : `${whose} has no step '${capText(step)}'.` +
        meant(
          step,
          ofModels.filter((name) => !its.includes(name)),
        );
    return [`realm.yaml: runner.steps.${capText(id)}.${capText(step)} is not used: ${why}`];
  });
}

/** The same of a workflow's own name: only one that is near this one's, and that no workflow has. */
export async function workflowLinesNotUsed(
  id: string,
  { steps: lines = {} }: RunnerModels,
  registered: { get(id: string): Promise<unknown> },
): Promise<string[]> {
  const found: string[] = [];
  for (const other of Object.hasOwn(lines, id) ? [] : Object.keys(lines)) {
    const near = meant(other, [id]);
    if (near === '' || (await registered.get(other).then(Boolean, () => false))) continue;
    const at = `realm.yaml: runner.steps.${capText(other)}`;
    found.push(`${at} is not used: no workflow has that ID.${near}`);
  }
  return found;
}

/** A step's model as it is sent. */
export interface SentModel {
  model: string;
  /** Absent for a bare id in a run that nobody says the vendor of, and for a name that isn't defined. */
  vendor?: ModelVendor;
  /** Absent with `vendor`. */
  choice?: ModelChoice;
  via?: RunnerLine;
  effort?: StepEffort;
  /** What it was sent in the place of, by `realm.yaml`. */
  replaced?: string;
}

/** The model of each of `steps`, whoever may receive it; none for a step that has none. */
export function sentModels(
  steps: readonly string[],
  run: Omit<Parameters<typeof stepModels>[0], 'steps' | 'vendor'> & {
    vendor?: ModelVendor | undefined;
  },
): Map<string, SentModel> {
  const sent = new Map<string, SentModel>();
  const runner = { ...run.runner, vendors: MODEL_VENDORS };
  for (const step of steps) {
    const got = stepModels({ ...run, runner, steps: [step] });
    if ('refusals' in got) {
      const [why] = got.refusals;
      if (why?.code === 'no_tool_calls') sent.set(step, { model: why.model, vendor: 'openai' });
      if (why !== undefined && 'value' in why) {
        const wrote = askedOf(run).find((of) => of.step === step)?.value;
        const by = wrote === why.value || wrote === undefined ? {} : { replaced: wrote };
        sent.set(step, { model: why.value, ...by });
      }
      continue;
    }
    const [choice, via] = [got.models[step]!, got.via[step]];
    const vendor = vendorOfChoice(choice, via, runner);
    const by = choice.replaced === undefined ? {} : { replaced: choice.replaced };
    const effort = got.efforts[step];
    sent.set(step, {
      model: choice.model,
      vendor,
      choice,
      ...(via ? { via } : {}),
      ...(effort ? { effort } : {}),
      ...by,
    });
  }
  return sent;
}

/** Whose service a step's model is on, or how the name's own address is spoken to. */
const vendorOfChoice = (
  { vendor }: ModelChoice,
  via: RunnerLine | undefined,
  { models }: RunnerModels,
): ModelVendor =>
  via?.name === undefined ? (vendor as ModelVendor) : (models![via.name] as NamedModel).provider;

/** Where a step's model goes. */
export interface Place {
  /** Tells it apart from every other place and model of the run. */
  id: string;
  model: string;
  /** Whose service it is, or, at a name's own address, how it is spoken to. */
  vendor: ModelVendor;
  /** Where, as a person reads it. */
  at: string;
  /** The name of `realm.yaml` that has an address of its own. */
  ownAddress?: string | undefined;
  own?: OwnPlace | undefined;
  baseUrl?: string | undefined;
  /** The settings of the vendors that it is asked with, when they are not this program's own. */
  settings?: Environment | undefined;
}

/** Why a step can't be sent: no key. `vendor`: it is this vendor's own key. */
export interface Keyless {
  why: string;
  vendor?: ModelVendor;
}

/** The place of each step in `models`; `keyless` has those that can't be sent there for want of a key. */
export function placesOfSteps(
  models: Readonly<Record<string, ModelChoice>>,
  via: Readonly<Record<string, RunnerLine>>,
  project: ProjectRunner,
  flags: RunFlags,
  settings?: Environment,
): { places: Record<string, Place>; keyless: Record<string, Place>; refusals: Keyless[] } {
  const places: Record<string, Place> = {};
  const keyless: Record<string, Place> = {};
  /** Said once for each key. */
  const refusals = new Map<string, Keyless>();
  for (const [step, choice] of Object.entries(models)) {
    const { model } = choice;
    const where = `Step '${capText(step)}'`;
    const name = via[step]?.name;
    const named = name === undefined ? undefined : (project.runner.models![name] as NamedModel);
    const vendor = vendorOfChoice(choice, via[step], project.runner);
    const key = name === undefined ? {} : project.keyOf(name, where);
    const address = named?.address;
    const itsKey = 'refusal' in key ? {} : key;
    const own =
      address === undefined && itsKey.key === undefined ? undefined : { address, ...itsKey };
    // OpenAI's o1 models never go to `--base-url`.
    const takesFlag = named === undefined && vendor === 'openai' && !isO1Model(model);
    const baseUrl = takesFlag ? flags.baseUrl : undefined;
    const itsVendors = baseUrl === undefined ? vendorName(vendor) : 'the --base-url address';
    let refusal: [of: string, why: Keyless] | undefined;
    if ('refusal' in key) {
      refusal = [`name:${name}`, { why: key.refusal }];
    } else if (own === undefined && !hasText(flags.env[KEYS[vendor]])) {
      const goes =
        baseUrl === undefined
          ? `sends to ${vendorName(vendor)} (model '${capText(model)}'), and ${KEYS[vendor]}`
          : `goes to the --base-url address with ${KEYS[vendor]}, which`;
      const why = `${where} ${goes} is not set or is empty. Set ${KEYS[vendor]}.`;
      refusal = [vendor, { why, vendor }];
    }
    if (refusal !== undefined && !refusals.has(refusal[0])) refusals.set(...refusal);
    (refusal === undefined ? places : keyless)[step] = {
      id: JSON.stringify([vendor, own === undefined ? '' : name, model]),
      model,
      vendor,
      at: address === undefined ? itsVendors : name!,
      ownAddress: address === undefined ? undefined : name,
      own,
      baseUrl,
      settings,
    };
  }
  return { places, keyless, refusals: [...refusals.values()] };
}

/** Which question a place's model is asked with: one for each vendor and key. */
export const askOf = ({ vendor, own, settings }: Place): string =>
  JSON.stringify([vendor, own, settings]);

/** The questions to ask about these models, each with who uses it; a name's own address isn't asked. */
export function questionsOf(users: Iterable<readonly [user: string, place: Place]>) {
  const asks = new Map<string, { place: Place; uses: Map<string, string[]> }>();
  for (const [user, place] of users) {
    if (place.ownAddress !== undefined) continue;
    const by = askOf(place);
    const { uses } = asks.get(by) ?? asks.set(by, { place, uses: new Map() }).get(by)!;
    uses.set(place.model, [...(uses.get(place.model) ?? []), user]);
  }
  return asks;
}

/** That the model `id` of `steps` is gone, once for each way out: the line that brought it, or `wayOn`. */
export function goneReasons(
  steps: readonly string[],
  id: string,
  why: string,
  { models, via }: { models: Record<string, ModelChoice>; via: Record<string, RunnerLine> },
  wayOn = '',
): string[] {
  const byEnd = new Map<string, Record<string, ModelChoice>>();
  for (const step of steps) {
    const by = via[step];
    const end = by === undefined ? '' : ` ${changeLine(by)}`;
    byEnd.set(end, { ...byEnd.get(end), [step]: models[step]! });
  }
  return [...byEnd].map(([end, its]) => {
    const named = placesOf(its, id);
    return named === '' ? why + end : `${named}: ${why}${end || wayOn}`;
  });
}
