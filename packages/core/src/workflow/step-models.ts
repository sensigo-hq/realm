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
 * Why a run must not start. `step` is absent when the reason is the whole workflow's: `no_model`, and a
 * problem of `defaults.model`. Append-only.
 */
export type StepModelRefusal =
  | { code: 'no_model' }
  | { code: 'unknown_name'; step?: string; value: string; message: string }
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
  /** The steps to look at: all of them when absent. */
  steps?: readonly string[];
}): { models: Record<string, StepModel> } | { refusals: StepModelRefusal[] } {
  const { definition, model: runModel, vendor: ours, steps } = run;
  const models: Record<string, StepModel> = {};
  const refusals: StepModelRefusal[] = [];
  /** A value of the file, as the run's vendor takes it; what refuses it is kept, once for each place. */
  const take = (value: string, step?: string): Omit<StepModel, 'source'> | undefined => {
    const read = readModelValue(value);
    const vendor = 'name' in read ? undefined : (read.vendor ?? ours);
    if ('id' in read && vendor === ours) return { model: read.id, vendor };
    const at = step === undefined ? {} : { step };
    const where = step === undefined ? `'defaults.model'` : `Step '${capText(step)}'`;
    const shown = capText(value);
    if (vendor === undefined) {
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
      refusals.push({ code: 'no_model' });
    }
  }
  return refusals.length > 0 ? { refusals } : { models };
}
