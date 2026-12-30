// step-models.ts — how a model is written in a workflow file, and which model each agent step of a run
// gets. Pure, no I/O: the caller says what the run was started with, and all of a run's refusals come
// back together.
import type { ModelChoice, ModelEffort } from '../types/run-record.js';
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
  /** It says that it uses the effort it is given (`stepEffort: true` there). */
  usesStepEffort: boolean;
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

/** The words for how hard a model is asked to think. Append-only. */
export const EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly ModelEffort['asked'][];
export type Effort = (typeof EFFORTS)[number];

export const isEffort = (value: unknown): value is Effort => EFFORTS.some((word) => word === value);

/** `low, medium and high`. */
const listOf = (words: readonly string[]): string =>
  [words.slice(0, -1).join(', '), ...words.slice(-1)].filter(Boolean).join(' and ');

/** The refusal of a value {@link isEffort} turns down; `where` is what the file calls it. */
export const effortRefusal = (where: string, value: unknown): string =>
  `${where} must be low, medium, high, xhigh or max (got ${capText(JSON.stringify(value) ?? String(value))}).`;

/** Whether OpenAI's model `id` is of a family that never thinks, so that OpenAI refuses an effort. */
export const takesNoEffort = (id: string): boolean => /^(ft:)?(gpt-3\.5|gpt-4|chatgpt-)/i.test(id);

/** What a name in `realm.yaml` stands for. With an `address`, `provider` only says how it is spoken to. */
export interface NamedModel {
  provider: ModelVendor;
  /** Always an id. */
  model: string;
  address?: string;
  /** One `${secret:NAME}`, never a value. */
  key?: string;
  /** How hard it is asked to think, on a step that doesn't say it of this model itself. */
  effort?: Effort;
}

/** What `runner` in `realm.yaml` says about models. */
export interface RunnerModels {
  /** By name: what it stands for. By id: the model value that takes its place. */
  models?: Readonly<Record<string, string | NamedModel>>;
  /** The only vendors that may receive data. */
  vendors?: readonly ModelVendor[];
  /** By workflow, then by step: the model value it is sent to, whatever it asks for. */
  steps?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** What `realm agent` was given for one run; absent for a program that has no such options. */
  forRun?: {
    /** `--bind`: a model value that is asked for, and the one that takes its place. */
    bind?: Readonly<Record<string, string>> | undefined;
    /** `--force-model`: the model value of every step. */
    force?: string | undefined;
    /** `--allow-vendor`: may receive this run's data too, whatever `vendors` says. */
    allow?: readonly ModelVendor[] | undefined;
    /** The option that `--allow-vendor` needs beside it, or a bare id could be either vendor's. */
    allowWith?: string | undefined;
  };
}

/**
 * What decided a step's model, and the name it is sent to, if any. `line` is the key under
 * `runner.models`, or, by `from`: `<workflow>.<step>` under `runner.steps`, the left side of `--bind`,
 * or what `--force-model` was given.
 */
export interface RunnerLine {
  line: string;
  name?: string;
  from?: 'steps' | 'bind' | 'force';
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

/** The line under `runner.steps` for a step of a workflow. */
export function lineOfStep(runner: RunnerModels | undefined, id: string | undefined, step: string) {
  const { steps = {} } = runner ?? {};
  const lines = id !== undefined && Object.hasOwn(steps, id) ? steps[id]! : {};
  return Object.hasOwn(lines, step) ? lines[step] : undefined;
}

/**
 * The vendors that the runner's own words send to: whoever wrote such a line, or gave `--bind` or
 * `--force-model`, let its vendor in. A line under `runner.steps` only for its own `workflow`; every
 * one when that isn't known. A line to a name adds nothing: the name's own block is among the lines, and
 * one with its own address lets nobody in.
 */
export function vendorsOfLines(runner: RunnerModels, workflow?: string): ModelVendor[] {
  const { models = {}, steps = {}, forRun: { bind = {}, force } = {} } = runner;
  const ofSteps = Object.entries(steps).flatMap(([id, its]) =>
    workflow === undefined || id === workflow ? Object.values(its) : [],
  );
  const lines: (readonly [asked: string, to: string | NamedModel])[] = [
    ...Object.entries(models),
    ...Object.entries(bind),
    ...[...ofSteps, ...(force === undefined ? [] : [force])].map((to) => [to, to] as const),
  ];
  return [...new Set(lines.flatMap(([key, to]) => vendorOfLine(key, to) ?? []))];
}

const hasOwnAddress = ({ models = {} }: RunnerModels): boolean =>
  Object.values(models).some((to) => typeof to === 'object' && to.address !== undefined);

/** The way out of a model that a line of `realm.yaml`, or an option, brought. */
export function changeLine({ line, name, from }: RunnerLine): string {
  if (from === 'bind' || from === 'force') {
    const option = from === 'bind' ? `--bind ${capText(line)}=…` : '--force-model';
    return `${option} sends it there: give it another model.`;
  }
  const at = from === 'steps' && name === undefined ? 'steps' : 'models';
  return `realm.yaml sends it there: change '${capText(name ?? line)}' under runner.${at}.`;
}

/** Why a line sends nowhere: `runner.vendors` is written, and leaves its vendor out. */
export const lineLeftOut = (at: string, to: ModelVendor, listed: readonly ModelVendor[]): string =>
  `${capText(at)} sends to ${to}, and runner.vendors lists only ` +
  `${listed.join(', ')}. Add ${to} to the list, or remove the line.`;

/** Whether the workflow names a model or an effort anywhere: on a step, or for all the others. */
export const namesAModel = (definition: Pick<WorkflowDefinition, 'steps' | 'defaults'>): boolean =>
  definition.defaults?.model !== undefined ||
  Object.values(definition.steps).some((step) => (step.model ?? step.effort) !== undefined);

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
  'runner_step',
  'force_model',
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
  | { code: 'replaced_for_module'; step?: string; value: string; message: string }
  | { code: 'effort_not_used'; step: string; message: string }
  /** The model and the effort were chosen together, and the model takes none, or not this one. */
  | { code: 'takes_no_effort'; step: string; message: string };

/** Who can ask for an effort, and why it isn't sent as asked. Append-only. */
export const EFFORT_SOURCES = [
  'step',
  'run',
  'workflow_default',
  'realm_yaml',
] as const satisfies readonly ModelEffort['source'][];
export const EFFORT_NOT_SENT = [
  'model_replaced',
  'model_takes_none',
  'level_not_taken',
] as const satisfies readonly ModelEffort['why'][];

/** What a step has beside its model: how hard it is asked to think. */
export interface StepEffort {
  effort: ModelEffort;
  /** Where the word that is sent was written, and whether the model's id stands in the same place. */
  from?: ModelEffort['source'];
  isWithModel: boolean;
}

/** The run's `--model` is always an id. */
const readAsked = (value: string, source: ModelChoice['source']): ModelValue =>
  source === 'run' ? { id: value } : readModelValue(value);

/** The keys a line or a `--bind` for this value can have, the one that names its vendor first. */
const keysOf = (asked: ModelValue, vendor: string | undefined): string[] =>
  'id' in asked ? [`${asked.vendor ?? vendor}:${asked.id}`, asked.id] : [asked.name];

type OfRun = Pick<Parameters<typeof stepModels>[0], 'definition' | 'runner'> & {
  model?: string | undefined;
};

/** What an agent step asks for before `--bind` or `runner.models` puts another in its place. */
export interface AskedModel {
  step: string;
  /** Absent when nothing gives it a model. */
  value?: string | undefined;
  source: ModelChoice['source'];
}

/** {@link AskedModel} of each agent step of the workflow, done ones included. */
export const askedOf = ({ definition, model, runner }: OfRun): AskedModel[] =>
  Object.entries(definition.steps).flatMap(([step, { execution, model: own }]): AskedModel[] => {
    if (execution !== 'agent') return [];
    const force = runner?.forRun?.force;
    if (force !== undefined) return [{ step, value: force, source: 'force_model' }];
    const line = lineOfStep(runner, definition.id, step);
    if (line !== undefined) return [{ step, value: line, source: 'runner_step' }];
    if (own !== undefined) return [{ step, value: own, source: 'step' }];
    if (model !== undefined) return [{ step, value: model, source: 'run' }];
    return [{ step, value: definition.defaults?.model, source: 'workflow_default' }];
  });

/** The left sides of `--bind` that no agent step asks for. `vendor`: whose a bare id is. */
export function bindsNotAsked(run: OfRun, vendor: ModelVendor | undefined): string[] {
  const asked = askedOf(run).flatMap(({ value, source }) =>
    value === undefined ? [] : keysOf(readAsked(value, source), vendor),
  );
  return Object.keys(run.runner?.forRun?.bind ?? {}).filter((key) => !asked.includes(key));
}

/**
 * The model of each agent step of a run, or every reason it must not start. What a step asks for is
 * {@link askedOf}'s; then `--bind`, or `realm.yaml` for all but its own line for the step, can put
 * another in its place, once. A provider module may have a model of its own, so a step that names none is no refusal
 * there: it has no entry. `via` has the steps whose model a line of `realm.yaml`, or an option, decided;
 * `efforts` those that somebody asked an effort for. Whether the model takes it is {@link judgeEfforts}'.
 */
export function stepModels(run: {
  definition: Pick<WorkflowDefinition, 'steps' | 'defaults'> & { id?: string };
  /** The run's `--model`: always an id, never read as a model value. */
  model?: string | undefined;
  /** The run's `--effort`. */
  effort?: Effort | undefined;
  /** Whose a bare id is, or the provider module. Absent when the run was started with nothing that says it. */
  vendor?: ModelVendor | ProviderModule | undefined;
  /** The run was given another address than the vendor's own (`--base-url`). */
  hasOtherAddress?: boolean;
  /** The steps to look at: all of them when absent. */
  steps?: readonly string[];
  /** What `realm.yaml` says. Absent for a caller that doesn't read it. */
  runner?: RunnerModels;
}):
  | {
      models: Record<string, ModelChoice>;
      via: Record<string, RunnerLine>;
      efforts: Record<string, StepEffort>;
    }
  | { refusals: StepModelRefusal[] } {
  const { definition, hasOtherAddress, steps, runner } = run;
  const module = typeof run.vendor === 'object' ? run.vendor : undefined;
  const ours = typeof run.vendor === 'object' ? moduleVendor(run.vendor.module) : run.vendor;
  const listed = module === undefined ? runner?.vendors : undefined;
  const { bind = {}, allow = [] } = runner?.forRun ?? {};
  const allowed: readonly string[] = [
    ...allow,
    ...(listed ?? [
      ...(ours !== undefined ? [ours] : []),
      ...(module === undefined ? vendorsOfLines(runner ?? {}, definition.id) : []),
    ]),
  ];
  const models: Record<string, ModelChoice> = {};
  const via: Record<string, RunnerLine> = {};
  const efforts: Record<string, StepEffort> = {};
  const refusals: StepModelRefusal[] = [];
  /**
   * What is asked for, as it is sent: to which model, whose, and what decided it. What refuses it is
   * kept, once for each place.
   */
  const take = (
    value: string,
    source: ModelChoice['source'],
    step?: string,
  ): (Omit<ModelChoice, 'source'> & { by?: RunnerLine; itsEffort?: Effort }) | undefined => {
    const isRuns = source === 'run';
    const at = step === undefined ? {} : { step };
    const option = source === 'force_model' ? '--force-model' : '--model';
    const place = source === 'workflow_default' ? `'defaults.model'` : option;
    let where = step === undefined ? place : `Step '${capText(step)}'`;
    const asked = readAsked(value, source);
    let read = asked;
    let by: RunnerLine | undefined;
    if (source === 'runner_step') by = { line: `${definition.id}.${step}`, from: 'steps' };
    if (source === 'force_model') by = { line: value, from: 'force' };
    let replaced: Pick<ModelChoice, 'replaced' | 'replaced_by'> = {};
    // At another address a bare id is that service's, so a line for a vendor's model is not for it.
    const its = hasOtherAddress === true ? undefined : ours;
    const keys = source === 'force_model' ? [] : keysOf(asked, its);
    const bound = keys.find((key) => Object.hasOwn(bind, key));
    const lines = 'id' in asked && source !== 'runner_step' ? keys : [];
    const line = bound ?? lines.find((key) => typeof lineAt(runner, key) === 'string');
    if (line !== undefined) {
      const isBind = bound !== undefined;
      const to = readModelValue(isBind ? bind[line]! : (lineAt(runner, line) as string));
      const [id, vendor] = 'id' in asked ? [asked.id, asked.vendor] : [];
      read = 'id' in to ? { vendor, ...to } : to;
      const isSame = 'id' in read && read.id === id && (read.vendor ?? its) === (vendor ?? its);
      if (!isSame) {
        by = { line, ...(isBind ? { from: 'bind' } : {}) };
        replaced = { replaced: value, replaced_by: isBind ? 'bind' : 'realm_yaml' };
        if (isBind && 'name' in read) where = `--bind ${capText(line)}`;
      }
    }
    const entry = 'name' in read ? lineAt(runner, read.name) : undefined;
    const named = typeof entry === 'object' ? entry : undefined;
    if ('name' in read && named !== undefined) by = { line: read.name, ...by, name: read.name };
    if (by !== undefined && module !== undefined) {
      const [has, or] =
        source === 'runner_step'
          ? ['has a line under runner.steps in realm.yaml', 'remove the line']
          : [
              `asks for '${capText(value)}', which realm.yaml sends to another model`,
              'name the model as the module does',
            ];
      const message =
        `${where} ${has}, but this run sends everything to the provider module ` +
        `'${capText(module.module)}'. Start it without --provider-module, or ${or}.`;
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
    const done = {
      model,
      ...replaced,
      ...(by !== undefined ? { by } : {}),
      ...(named?.effort !== undefined ? { itsEffort: named.effort } : {}),
    };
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
    const all = `'vendors: [${MODEL_VENDORS.join(', ')}]' under 'runner' in realm.yaml`;
    const { allowWith } = runner?.forRun ?? {};
    const allowIt = [
      'start it with --allow-vendor',
      refused,
      ...(allowWith ? [allowWith] : []),
    ].join(' ');
    let message: string;
    if (module !== undefined) {
      message =
        `${asks} everything to the provider module '${capText(module.module)}'. Write the model as ` +
        `the module names it, or start the run without --provider-module.`;
    } else if (runner === undefined) {
      message = `${asks} data only to ${VENDOR_NAMES[mine!]}. Start the run with --provider ${refused}, or ${instead}.`;
    } else if (by !== undefined && listed !== undefined) {
      const given = by.from === 'force' ? '--force-model' : `--bind ${capText(by.line)}`;
      const isByOption = by.from === 'force' || by.from === 'bind';
      message = isByOption
        ? `${given} sends to ${VENDOR_NAMES[refused]} (model '${capText(model)}'), and runner.vendors ` +
          `in realm.yaml lists only ${listed.join(', ')}. To allow it for this run, ${allowIt}.`
        : lineLeftOut(`runner.${by.from ?? 'models'}.${by.line}`, refused, listed);
    } else if (mine === undefined && !hasOwnAddress(runner)) {
      message =
        `${where} asks for ${VENDOR_NAMES[refused]} (model '${capText(value)}'), and no API key is ` +
        `set. Set ${refused.toUpperCase()}_API_KEY.`;
    } else if (mine === undefined) {
      const one = `write 'vendors: [${refused}]' under 'runner' in realm.yaml`;
      message =
        `${where} asks for ${VENDOR_NAMES[refused]} (model '${capText(value)}'), and realm.yaml sends ` +
        `this run's data only to its own addresses. To allow it, ` +
        (runner.forRun === undefined
          ? `${one}, or start the run with --provider ${refused}.`
          : `${allowIt}, or ${one} for every run.`);
    } else if (runner.forRun !== undefined) {
      message =
        `${asks} data only to ${VENDOR_NAMES[mine]}. To allow ${VENDOR_NAMES[refused]} too, ${allowIt}, ` +
        `or write ${all} for every run. Or ${instead}.`;
    } else {
      message =
        `${asks} data only to ${VENDOR_NAMES[mine]}. To allow both, write ${all}. Or ` +
        `${listed === undefined ? `start the run with --provider ${refused}, or ` : ''}${instead}.`;
    }
    refusals.push({ code: 'vendor_not_allowed', ...at, value, vendor: refused, message });
    return undefined;
  };
  /**
   * The effort of a step: the one asked for, by the step, or by `--effort` or `defaults` for the run's
   * default model, goes with the model it was written for. Another model in that place has its own: its
   * name's in `realm.yaml`, or `--effort` beside `--force-model`. `--model` is one in the place of
   * `defaults.model`.
   */
  const effortOf = (
    step: string,
    source: ModelChoice['source'],
    got: ReturnType<typeof take>,
  ): StepEffort | undefined => {
    const { model: own, effort: its } = definition.steps[step]!;
    const { model: default_, effort: defaultEffort } = definition.defaults ?? {};
    const isForced = source === 'force_model';
    const asked: [Effort | undefined, ModelEffort['source']] =
      its !== undefined
        ? [its, 'step']
        : own !== undefined || (isForced && run.effort !== undefined)
          ? [undefined, 'step']
          : run.effort !== undefined
            ? [run.effort, 'run']
            : [defaultEffort, 'workflow_default'];
    const isDefaults = asked[1] === 'workflow_default' && asked[0] !== undefined;
    const isRuns = own === undefined && run.model !== undefined && !isDefaults;
    const wanted = own ?? (isRuns ? run.model : default_);
    const read = wanted === undefined ? undefined : readAsked(wanted, isRuns ? 'run' : 'step');
    const isSame =
      read !== undefined &&
      ('id' in read
        ? read.id === got?.model && (read.vendor ?? ours) === got.vendor
        : read.name === got?.by?.name);
    const isPut =
      got?.replaced !== undefined ||
      (isForced && run.effort !== undefined) ||
      ((isForced || source === 'runner_step' || (isDefaults && run.model !== undefined)) &&
        !isSame);
    const brought: typeof asked =
      isForced && run.effort !== undefined ? [run.effort, 'run'] : [got?.itsEffort, 'realm_yaml'];
    const [sent, from] = isPut || asked[0] === undefined ? brought : asked;
    const [word, by] = asked[0] === undefined ? brought : asked;
    if (word === undefined) return undefined;
    const isId = got?.by?.name === undefined;
    return {
      effort: {
        asked: word,
        source: by,
        sent: sent ?? null,
        ...(sent === word ? {} : { why: 'model_replaced' }),
      },
      ...(sent === undefined ? {} : { from }),
      isWithModel:
        from === 'realm_yaml' || (isId && (from === source || (from === 'run' && isForced))),
    };
  };
  /** Keeps a step's model; `by` stays beside the record's own members. */
  const keep = (
    step: string,
    got: ReturnType<typeof take>,
    source: ModelChoice['source'],
    wrote?: string,
  ): void => {
    if (got === undefined) return;
    const { by, itsEffort: _its, replaced, replaced_by, ...sent } = got;
    models[step] = {
      ...sent,
      source,
      ...(wrote !== undefined ? { wrote } : {}),
      ...(replaced !== undefined ? { replaced, replaced_by } : {}),
      ...(efforts[step] !== undefined ? { effort: efforts[step].effort } : {}),
    } as ModelChoice;
    if (by !== undefined) via[step] = by;
  };
  /** What the steps that name no model get, or every step by `--force-model`, read once. */
  let shared: { got: ReturnType<typeof take> } | undefined;
  let hasNoModel = false;
  /** What each step asks for, as the file says it. */
  const asked: (readonly [step: string, model: string | undefined])[] = [];
  for (const { step: name, value, source } of askedOf(run)) {
    if (steps?.includes(name) === false) continue;
    const stepDef = definition.steps[name]!;
    const wrote = stepDef.model;
    asked.push([name, wrote ?? definition.defaults?.model]);
    let got: ReturnType<typeof take>;
    if (value === undefined) {
      if (!hasNoModel && module === undefined) refusals.push({ code: 'no_model', step: name });
      hasNoModel = true;
    } else if (source === 'step' || source === 'runner_step') {
      got = take(value, source, name);
    } else {
      shared ??= { got: take(value, source) };
      got = shared.got;
    }
    const effort = effortOf(name, source, got);
    if (effort !== undefined) efforts[name] = effort;
    keep(name, got, source, wrote);
    if (effort !== undefined && module?.usesStepEffort === false) {
      const message =
        `Step '${capText(name)}' asks for effort '${effort.effort.asked}', and the provider module ` +
        `'${capText(module.module)}' doesn't say that it uses it. Return 'stepEffort: true' from its ` +
        `capabilities() and use the 'effort' it is given, or start the run without --provider-module.`;
      refusals.push({ code: 'effort_not_used', step: name, message });
    }
    const cannotCallTools = got?.vendor === 'openai' && isO1Model(got.model);
    const by = via[name];
    const isJudged = namesAModel(definition) || (by ?? run.effort) !== undefined;
    // Of a workflow that names no model, the drive says it itself, as it always has.
    if (got !== undefined && cannotCallTools && (stepDef.tools?.length ?? 0) > 0 && isJudged) {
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
  return refusals.length > 0 ? { refusals } : { models, via, efforts };
}

/**
 * The models of {@link stepModels}, each with the effort that is really sent: none where the model
 * takes none, and the highest it takes below the one asked for where it doesn't take that one. Chosen
 * together with such a model, in one place, it is a mistake: a reason not to start. `takenBy`: the
 * efforts that a step's model takes; `undefined` when nobody says.
 */
export function judgeEfforts(
  { models, via, efforts }: Exclude<ReturnType<typeof stepModels>, { refusals: unknown }>,
  takenBy: (step: string, choice: ModelChoice) => readonly Effort[] | undefined,
): { models: Record<string, ModelChoice>; refusals: StepModelRefusal[] } {
  const judged = { ...models };
  const refusals = new Map<string, StepModelRefusal>();
  for (const [step, { effort, from, isWithModel }] of Object.entries(efforts)) {
    const choice = models[step];
    const { sent } = effort;
    if (choice === undefined || from === undefined || sent === null) continue;
    const taken = takenBy(step, choice);
    if (taken === undefined || taken.includes(sent)) continue;
    const isNone = taken.length === 0;
    const below = EFFORTS.slice(0, EFFORTS.indexOf(sent)).filter((word) => taken.includes(word));
    judged[step] = {
      ...choice,
      effort: {
        ...effort,
        sent: below.at(-1) ?? null,
        why: isNone ? 'model_takes_none' : (effort.why ?? 'level_not_taken'),
      },
    };
    if (!isWithModel) continue;
    const who = {
      step: `Step '${capText(step)}'`,
      run: 'This run',
      workflow_default: `'defaults'`,
      realm_yaml: `'${capText(via[step]?.name ?? '')}' in realm.yaml`,
    }[from];
    const message =
      `${who} asks for effort '${sent}', and its model ${capText(choice.model)} takes ` +
      (isNone
        ? 'none. Remove the effort, or name another model.'
        : `${listOf(taken)}. Write one of these, or name another model.`);
    if (!refusals.has(message)) refusals.set(message, { code: 'takes_no_effort', step, message });
  }
  return { models: judged, refusals: [...refusals.values()] };
}
