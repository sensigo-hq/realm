// step-models.ts — how a model is written in a workflow file, and which model each agent step of a run
// gets. Pure, no I/O: the caller says what the run was started with, and all of a run's refusals come
// back together.
import type { ModelChoice } from '../types/run-record.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { capText } from '../utils/redaction.js';

/** The vendors a model value can name, as the word before its first colon. */
export const MODEL_VENDORS = ['anthropic', 'openai'] as const;
export type ModelVendor = (typeof MODEL_VENDORS)[number];
const VENDOR_NAMES = { anthropic: 'Anthropic', openai: 'OpenAI' } satisfies Record<
  ModelVendor,
  string
>;

/** The company's own provider module, which a run sends everything to in place of a vendor. */
export interface ProviderModule {
  /** The module's file name. */
  module: string;
  /** It says that it uses the model it is given (`stepModel: true` in its `capabilities()`). */
  usesStepModel: boolean;
}

/** What a provider module is called where a vendor's word stands on the record. */
export const moduleVendor = (file: string): `module:${string}` => `module:${file}`;

/** A model value, read: a model's id, at the vendor it names or the run's own; or a name. */
export type ModelValue = { id: string; vendor?: ModelVendor | undefined } | { name: string };

/**
 * Reads a step's `model` or `defaults.model`. Only a vendor's own word before the first colon is a
 * vendor: `llama3.2:3b` and `ft:gpt-4.1:org::x` are ids.
 */
export function readModelValue(value: string): ModelValue {
  const vendor = MODEL_VENDORS.find((v) => value.startsWith(`${v}:`));
  if (vendor !== undefined) return { id: value.slice(vendor.length + 1), vendor };
  return /^[A-Za-z_]+$/.test(value) ? { name: value } : { id: value };
}

/**
 * Whether OpenAI's model `id` is of the o1 family (o1, o1-mini, o1-preview): Realm sends it through an
 * adapter of its own, which can't call tools and always talks to OpenAI's own address.
 */
export const isO1Model = (id: string): boolean => /^o1(-|$)/i.test(id);

/** What a name in `realm.yaml` stands for. With an `address`, `provider` only says how it is spoken to. */
export interface NamedModel {
  provider: ModelVendor;
  /** Always an id. */
  model: string;
  address?: string;
  /** One `${secret:NAME}`, never a value. */
  key?: string;
}

/** What `runner` in `realm.yaml` says about models. */
export interface RunnerModels {
  /** By name: what it stands for. By id: the model value that takes its place. */
  models?: Readonly<Record<string, string | NamedModel>>;
  /** The only vendors that may receive data. */
  vendors?: readonly ModelVendor[];
}

/** The line under `runner.models` that decided a step's model, and the name it is sent to, if any. */
export interface RunnerLine {
  line: string;
  name?: string;
}

const lineAt = (runner: RunnerModels | undefined, key: string): string | NamedModel | undefined =>
  runner?.models !== undefined && Object.hasOwn(runner.models, key)
    ? runner.models[key]
    : undefined;

/**
 * The vendor that a line under `runner.models` sends to; `undefined` for a name (its own line says it),
 * a name's own address, and an id in place of a bare one, which goes to the run's own vendor.
 */
export function vendorOfLine(key: string, to: string | NamedModel): ModelVendor | undefined {
  if (typeof to !== 'string') return to.address === undefined ? to.provider : undefined;
  const [target, from] = [readModelValue(to), readModelValue(key)];
  if ('name' in target) return undefined;
  return target.vendor ?? ('id' in from ? from.vendor : undefined);
}

/** The vendors that lines under `runner.models` send to: whoever wrote such a line let its vendor in. */
export const vendorsOfLines = ({ models = {} }: RunnerModels): ModelVendor[] => [
  ...new Set(Object.entries(models).flatMap(([key, to]) => vendorOfLine(key, to) ?? [])),
];

/** The way out of a model that a line of `realm.yaml` brought. */
export const changeLine = ({ line, name }: RunnerLine): string =>
  `realm.yaml sends it there: change '${capText(name ?? line)}' under runner.models.`;

/** Why a line sends nowhere: `runner.vendors` is written, and leaves its vendor out. */
export const lineLeftOut = (key: string, to: ModelVendor, listed: readonly ModelVendor[]): string =>
  `runner.models.${capText(key)} sends to ${to}, and runner.vendors lists only ` +
  `${listed.join(', ')}. Add ${to} to the list, or remove the line.`;

/** Whether the workflow names a model anywhere: on a step, or for every step that names none. */
export const namesAModel = (definition: Pick<WorkflowDefinition, 'steps' | 'defaults'>): boolean =>
  definition.defaults?.model !== undefined ||
  Object.values(definition.steps).some((step) => step.model !== undefined);

/** Whether the loader takes `value` for a model: text that says which one, with nothing left to fill in. */
export function isModelValue(value: unknown): value is string {
  if (typeof value !== 'string' || value.includes('{{')) return false;
  const read = readModelValue(value);
  return 'name' in read || read.id.trim() !== '';
}

/** The loader's refusal of a value {@link isModelValue} turns down; `where` is what the file calls it. */
export const modelValueRefusal = (where: string, value: unknown): string =>
  `${where} must be a model id such as 'claude-haiku-5-5' or 'openai:gpt-6.2', written out ` +
  `(got ${capText(JSON.stringify(value) ?? String(value))}).`;

/** Where a step's model came from. Append-only. */
export const STEP_MODEL_SOURCES = [
  'step',
  'run',
  'workflow_default',
] as const satisfies readonly ModelChoice['source'][];

/**
 * Why a run must not start. `no_model` is said once, of the first step that has none; `step` is absent
 * from a problem of `defaults.model`. Append-only.
 */
export type StepModelRefusal =
  | { code: 'no_model'; step: string }
  | { code: 'unknown_name'; step?: string; value: string; message: string }
  | { code: 'other_address'; step?: string; value: string; message: string }
  | { code: 'no_tool_calls'; step: string; model: string; message: string }
  | {
      code: 'vendor_not_allowed';
      step?: string;
      value: string;
      vendor: ModelVendor;
      message: string;
    }
  | { code: 'models_not_used'; step?: undefined; message: string }
  /** An id that names no vendor, in a run that has none of its own; `value` is the id. */
  | { code: 'no_vendor'; step?: string; value: string }
  /** `realm.yaml` would send it to another model, but a provider module gets everything. */
  | { code: 'replaced_for_module'; step?: string; value: string; message: string };

/**
 * The model of each agent step of a run, or every reason it must not start. A step's own `model` wins
 * over the run's `--model`, which wins over `defaults.model`; then `realm.yaml` can put another in its
 * place, once. A provider module may have a model of its own, so a step that names none is no refusal
 * there: it has no entry. `via` has the steps whose model a line of `realm.yaml` decided.
 */
export function stepModels(run: {
  definition: Pick<WorkflowDefinition, 'steps' | 'defaults'>;
  /** The run's `--model`: always an id, never read as a model value. */
  model?: string;
  /** Whose a bare id is, or the provider module. Absent when the run was started with nothing that says it. */
  vendor?: ModelVendor | ProviderModule | undefined;
  /** The run was given another address than the vendor's own (`--base-url`). */
  hasOtherAddress?: boolean;
  /** The steps to look at: all of them when absent. */
  steps?: readonly string[];
  /** What `realm.yaml` says. Absent for a caller that doesn't read it. */
  runner?: RunnerModels;
}):
  | { models: Record<string, ModelChoice>; via: Record<string, RunnerLine> }
  | { refusals: StepModelRefusal[] } {
  const { definition, model: runModel, hasOtherAddress, steps, runner } = run;
  const module = typeof run.vendor === 'object' ? run.vendor : undefined;
  const ours = typeof run.vendor === 'object' ? moduleVendor(run.vendor.module) : run.vendor;
  const listed = module === undefined ? runner?.vendors : undefined;
  const allowed: readonly string[] = listed ?? [
    ...(ours !== undefined ? [ours] : []),
    ...(module === undefined ? vendorsOfLines(runner ?? {}) : []),
  ];
  const models: Record<string, ModelChoice> = {};
  const via: Record<string, RunnerLine> = {};
  const refusals: StepModelRefusal[] = [];
  /**
   * A value of the file, or the run's own id, as it is sent: to which model, whose, and by which line
   * of `realm.yaml`. What refuses it is kept, once for each place.
   */
  const take = (
    value: string,
    step?: string,
    isRuns = false,
  ): (Omit<ModelChoice, 'source'> & { by?: RunnerLine }) | undefined => {
    const at = step === undefined ? {} : { step };
    const place = isRuns ? '--model' : `'defaults.model'`;
    const where = step === undefined ? place : `Step '${capText(step)}'`;
    const asked: ModelValue = isRuns ? { id: value } : readModelValue(value);
    let read = asked;
    let by: RunnerLine | undefined;
    if ('id' in asked) {
      // At another address a bare id is that service's, so a line for a vendor's model is not for it.
      const vendor = asked.vendor ?? (hasOtherAddress === true ? undefined : ours);
      const line = [`${vendor}:${asked.id}`, asked.id].find(
        (key) => typeof lineAt(runner, key) === 'string',
      );
      const to = line === undefined ? asked : readModelValue(lineAt(runner, line) as string);
      read = 'id' in to ? { vendor: asked.vendor, ...to } : to;
      const isSame = 'id' in read && read.id === asked.id && (read.vendor ?? vendor) === vendor;
      if (line !== undefined && !isSame) by = { line };
    }
    const replaced = by === undefined ? {} : { replaced: value };
    const entry = 'name' in read ? lineAt(runner, read.name) : undefined;
    const named = typeof entry === 'object' ? entry : undefined;
    if ('name' in read && named !== undefined) by = { line: read.name, ...by, name: read.name };
    if (by !== undefined && module !== undefined) {
      const message =
        `${where} asks for '${capText(value)}', which realm.yaml sends to another model, but this run ` +
        `sends everything to the provider module '${capText(module.module)}'. Start it without ` +
        `--provider-module, or name the model as the module does.`;
      refusals.push({ code: 'replaced_for_module', ...at, value, message });
      return undefined;
    }
    if ('name' in read && named === undefined) {
      const shown = capText(read.name);
      const names = Object.entries(runner?.models ?? {}).flatMap(([name, to]) =>
        typeof to === 'object' ? [capText(name)] : [],
      );
      const message =
        `${where}: '${shown}' is not read as a model id, because a value of only letters and ` +
        `underscores is a name, and no such name is defined. Write the full id, for example ` +
        `'${shown}:latest' for a model on Ollama.` +
        (names.length > 0 ? ` realm.yaml defines: ${names.join(', ')}.` : '');
      refusals.push({ code: 'unknown_name', ...at, value, message });
      return undefined;
    }
    const model = named?.model ?? (read as { id: string }).id;
    const done = { model, ...replaced, ...(by !== undefined ? { by } : {}) };
    if (named?.address !== undefined) return { ...done, vendor: `name:${by!.name!}` };
    const itsOwn = named?.provider ?? (read as { vendor?: ModelVendor }).vendor;
    const vendor = itsOwn ?? ours;
    if (vendor === undefined) {
      refusals.push({ code: 'no_vendor', ...at, value: model });
      return undefined;
    }
    // The run's own `--model` goes where the run goes.
    if (isRuns && by === undefined) return { ...done, vendor };
    // A value that goes to OpenAI itself whatever address the run was given.
    const isO1 = vendor === 'openai' && isO1Model(model);
    if (hasOtherAddress === true && (itsOwn === 'openai' || isO1) && named?.key === undefined) {
      const always = isO1 ? ' always goes to OpenAI' : '';
      const other = isO1 ? 'Name another model' : 'Write the model as that service names it';
      const message =
        `${where} asks for OpenAI itself (model '${capText(by === undefined ? value : model)}'${always}), ` +
        `but --base-url sends this run to another service. ` +
        (by !== undefined ? changeLine(by) : `${other}, or start the run without --base-url.`);
      refusals.push({ code: 'other_address', ...at, value, message });
      return undefined;
    }
    if (allowed.includes(vendor)) return { ...done, vendor };
    const refused = vendor as ModelVendor;
    const asks = `${where} asks for ${VENDOR_NAMES[refused]} (model '${capText(value)}'), and this run sends`;
    const mine = MODEL_VENDORS.find((one) => allowed.includes(one));
    const other = isRuns ? 'name another model' : 'change the default';
    const instead = step === undefined ? other : `give the step a model of ${VENDOR_NAMES[mine!]}`;
    let message: string;
    if (module !== undefined) {
      message =
        `${asks} everything to the provider module '${capText(module.module)}'. Write the model as ` +
        `the module names it, or start the run without --provider-module.`;
    } else if (runner === undefined) {
      message = `${asks} data only to ${VENDOR_NAMES[mine!]}. Start the run with --provider ${refused}, or ${instead}.`;
    } else if (by !== undefined && listed !== undefined) {
      message = lineLeftOut(by.line, refused, listed);
    } else if (mine === undefined) {
      message =
        `${where} asks for ${VENDOR_NAMES[refused]} (model '${capText(value)}'), and realm.yaml sends ` +
        `this run's data only to its own addresses. To allow it, write 'vendors: [${refused}]' under ` +
        `'runner' in realm.yaml, or start the run with --provider ${refused}.`;
    } else {
      message =
        `${asks} data only to ${VENDOR_NAMES[mine]}. To allow both, write 'vendors: ` +
        `[${MODEL_VENDORS.join(', ')}]' under 'runner' in realm.yaml. Or ` +
        `${listed === undefined ? `start the run with --provider ${refused}, or ` : ''}${instead}.`;
    }
    refusals.push({ code: 'vendor_not_allowed', ...at, value, vendor: refused, message });
    return undefined;
  };
  /** Keeps a step's model; `by` stays beside the record's own members. */
  const keep = (
    step: string,
    got: ReturnType<typeof take>,
    source: ModelChoice['source'],
    wrote?: string,
  ): void => {
    if (got === undefined) return;
    const { by, replaced, ...sent } = got;
    models[step] = {
      ...sent,
      source,
      ...(wrote !== undefined ? { wrote } : {}),
      ...(replaced !== undefined ? { replaced } : {}),
    };
    if (by !== undefined) via[step] = by;
  };
  const byDefault = definition.defaults?.model;
  /** What the steps that name no model get, read once. */
  let shared: { got: ReturnType<typeof take> } | undefined;
  let hasNoModel = false;
  /** What each step asks for, as the file says it. */
  const asked: (readonly [step: string, model: string | undefined])[] = [];
  for (const [name, stepDef] of Object.entries(definition.steps)) {
    if (stepDef.execution !== 'agent' || steps?.includes(name) === false) continue;
    const wrote = stepDef.model;
    asked.push([name, wrote ?? byDefault]);
    if (wrote !== undefined) {
      keep(name, take(wrote, name), 'step', wrote);
    } else if (runModel !== undefined) {
      shared ??= { got: take(runModel, undefined, true) };
      keep(name, shared.got, 'run');
    } else if (byDefault !== undefined) {
      shared ??= { got: take(byDefault) };
      keep(name, shared.got, 'workflow_default');
    } else if (!hasNoModel && module === undefined) {
      hasNoModel = true;
      refusals.push({ code: 'no_model', step: name });
    }
    const got = models[name];
    const cannotCallTools = got?.vendor === 'openai' && isO1Model(got.model);
    const by = via[name];
    const isJudged = namesAModel(definition) || by !== undefined;
    // Of a workflow that names no model, the drive says it itself, as it always has.
    if (cannotCallTools && (stepDef.tools?.length ?? 0) > 0 && isJudged) {
      const message =
        `Step '${capText(name)}' uses tools, and its model '${capText(got.model)}' can't call ` +
        `tools. ${by !== undefined ? changeLine(by) : 'Give the step another model.'}`;
      refusals.push({ code: 'no_tool_calls', step: name, model: got.model, message });
    }
  }
  const different = new Map(asked.map(([step, model]) => [model, step] as const).reverse());
  if (module?.usesStepModel === false && different.size > 1) {
    // One step for each model first, so that the cut never hides the difference.
    const first = asked.filter(([step, model]) => different.get(model) === step);
    const others = asked.filter(([step, model]) => different.get(model) !== step);
    const shown = [...first, ...others]
      .slice(0, 3)
      .map(
        ([step, model]) => `${capText(step)}: ${model === undefined ? 'no model' : capText(model)}`,
      );
    const more = asked.length > shown.length ? ` and ${asked.length - shown.length} more` : '';
    const message =
      `The steps ask for different models (${shown.join(', ')}${more}), and the provider module ` +
      `'${capText(module.module)}' doesn't say that it uses them. Return 'stepModel: true' from its ` +
      `capabilities() and use the 'model' it is given, or start the run without --provider-module.`;
    refusals.push({ code: 'models_not_used', message });
  }
  return refusals.length > 0 ? { refusals } : { models, via };
}
