// step-models.ts — how a model is written in a workflow file, and which model each agent step of a run
// gets. Pure, no I/O: the caller says what the run was started with, and all of a run's refusals come
// back together.
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { capText } from '../utils/redaction.js';

/** The vendors a model value can name, as the word before its first colon. */
export const MODEL_VENDORS = ['anthropic', 'openai'] as const;
export type ModelVendor = (typeof MODEL_VENDORS)[number];
const VENDOR_NAMES = { anthropic: 'Anthropic', openai: 'OpenAI' } satisfies Record<
  ModelVendor,
  string
>;

/** A model value, read: a model's id, at the vendor it names or the run's own; or a name. */
export type ModelValue = { id: string; vendor?: ModelVendor } | { name: string };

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
export const STEP_MODEL_SOURCES = ['step', 'run', 'workflow_default'] as const;
export type StepModelSource = (typeof STEP_MODEL_SOURCES)[number];

/** The model one agent step gets. `wrote` is the step's own `model`, as it stands in the file. */
export interface StepModel {
  model: string;
  vendor: ModelVendor;
  source: StepModelSource;
  wrote?: string;
}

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
    };

/**
 * The model of each agent step of a run, or every reason it must not start. A step's own `model` wins
 * over the run's `--model`, which wins over `defaults.model`.
 */
export function stepModels(run: {
  definition: Pick<WorkflowDefinition, 'steps' | 'defaults'>;
  /** The run's `--model`: always an id, never read as a model value. */
  model?: string;
  /** The vendor the run sends to. */
  vendor: ModelVendor;
  /** The run was given another address than the vendor's own (`--base-url`). */
  hasOtherAddress?: boolean;
  /** The steps to look at: all of them when absent. */
  steps?: readonly string[];
}): { models: Record<string, StepModel> } | { refusals: StepModelRefusal[] } {
  const { definition, model: runModel, vendor: ours, hasOtherAddress, steps } = run;
  const models: Record<string, StepModel> = {};
  const refusals: StepModelRefusal[] = [];
  /** A value of the file, as the run's vendor takes it; what refuses it is kept, once for each place. */
  const take = (value: string, step?: string): Omit<StepModel, 'source'> | undefined => {
    const read = readModelValue(value);
    const vendor = 'name' in read ? undefined : (read.vendor ?? ours);
    // A value that goes to OpenAI itself whatever address the run was given.
    const isOpenAis =
      'id' in read && ours === 'openai' && (read.vendor === 'openai' || isO1Model(read.id));
    const goesElsewhere = hasOtherAddress === true && isOpenAis;
    if ('id' in read && vendor === ours && !goesElsewhere) return { model: read.id, vendor };
    const at = step === undefined ? {} : { step };
    const where = step === undefined ? `'defaults.model'` : `Step '${capText(step)}'`;
    const shown = capText(value);
    if (vendor === ours) {
      const always = 'id' in read && read.vendor === undefined ? ' always goes to OpenAI' : '';
      const message =
        `${where} asks for OpenAI itself (model '${shown}'${always}), but --base-url sends this run ` +
        `to another service. Write the model as that service names it, or start the run without ` +
        `--base-url.`;
      refusals.push({ code: 'other_address', ...at, value, message });
    } else if (vendor === undefined) {
      const message =
        `${where}: '${shown}' is not read as a model id, because a value of only letters and ` +
        `underscores is a name, and no such name is defined. Write the full id, for example ` +
        `'${shown}:latest' for a model on Ollama.`;
      refusals.push({ code: 'unknown_name', ...at, value, message });
    } else {
      const change =
        step === undefined
          ? 'change the default'
          : `give the step a model of ${VENDOR_NAMES[ours]}`;
      const message =
        `${where} asks for ${VENDOR_NAMES[vendor]} (model '${shown}'), and this run sends data only ` +
        `to ${VENDOR_NAMES[ours]}. Start the run with --provider ${vendor}, or ${change}.`;
      refusals.push({ code: 'vendor_not_allowed', ...at, value, vendor, message });
    }
    return undefined;
  };
  const byDefault = definition.defaults?.model;
  let theDefault: ReturnType<typeof take>;
  let isDefaultRead = false;
  let hasNoModel = false;
  for (const [name, stepDef] of Object.entries(definition.steps)) {
    if (stepDef.execution !== 'agent' || steps?.includes(name) === false) continue;
    const wrote = stepDef.model;
    if (wrote !== undefined) {
      const own = take(wrote, name);
      if (own !== undefined) models[name] = { ...own, source: 'step', wrote };
    } else if (runModel !== undefined) {
      models[name] = { model: runModel, vendor: ours, source: 'run' };
    } else if (byDefault !== undefined) {
      if (!isDefaultRead) theDefault = take(byDefault);
      isDefaultRead = true;
      if (theDefault !== undefined) models[name] = { ...theDefault, source: 'workflow_default' };
    } else if (!hasNoModel) {
      hasNoModel = true;
      refusals.push({ code: 'no_model', step: name });
    }
    const got = models[name];
    const cannotCallTools = got?.vendor === 'openai' && isO1Model(got.model);
    // Of a workflow that names no model, the drive says it itself, as it always has.
    if (cannotCallTools && (stepDef.tools?.length ?? 0) > 0 && namesAModel(definition)) {
      const message =
        `Step '${capText(name)}' uses tools, and its model '${capText(got.model)}' can't call ` +
        `tools. Give the step another model.`;
      refusals.push({ code: 'no_tool_calls', step: name, model: got.model, message });
    }
  }
  return refusals.length > 0 ? { refusals } : { models };
}
