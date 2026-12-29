// model-choice.ts — which model a step's try was sent to, and why that one (`model_choice` on a history
// entry and on a failed drive's): closed when it is written, and read by one reader.
import type { EvidenceSnapshot, ModelChoice } from '../types/run-record.js';
import { MODEL_VENDORS, STEP_MODEL_SOURCES } from '../workflow/step-models.js';

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** `value` with the members every form of the field has, or `undefined` when it lacks one. */
function withItsMembers(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const choice = value as Record<string, unknown>;
  return isText(choice['model']) && isText(choice['vendor']) && isText(choice['source'])
    ? choice
    : undefined;
}

/**
 * Whose service a program may say: a vendor's word, a provider module's, `module:<file>`, or a name's own
 * address in `realm.yaml`, `name:<name>`.
 */
const isVendor = (value: unknown): value is string =>
  MODEL_VENDORS.some((word) => word === value) ||
  (typeof value === 'string' && /^(module:[^/]+|name:[A-Za-z_]+)$/.test(value));

/**
 * The `model_choice` to write of a value a program passed in `StepMeta.modelChoice`: its five members
 * only. `undefined` when its model, vendor or source does not fit; a `wrote` or `replaced` that is not
 * text is left out by itself.
 */
export function closeModelChoice(value: unknown): ModelChoice | undefined {
  const given = withItsMembers(value);
  const vendor = given?.['vendor'];
  const source = STEP_MODEL_SOURCES.find((word) => word === given?.['source']);
  if (given === undefined || !isVendor(vendor) || source === undefined) return undefined;
  const { wrote, replaced } = given;
  const model = given['model'] as string;
  return {
    model,
    vendor,
    source,
    ...(isText(wrote) ? { wrote } : {}),
    ...(isText(replaced) ? { replaced } : {}),
  };
}

/**
 * Why an agent step's try gives no model choice. `not_recorded`: its entry has none, which says nothing
 * about why (an older Realm, an assistant over MCP, a provider module that doesn't say it uses the step's
 * model, or another program wrote it).
 * `unreadable`: it is there, but not in a form this Realm reads.
 */
export const MODEL_CHOICE_ABSENT_CAUSES = ['not_recorded', 'unreadable'] as const;
export type ModelChoiceAbsentCause = (typeof MODEL_CHOICE_ABSENT_CAUSES)[number];
export type ModelChoiceView = { choice: ModelChoice } | { absent_cause: ModelChoiceAbsentCause };

/**
 * The model choice an entry holds, or why it gives none. The five members this Realm knows, as stored:
 * a vendor or a source that a newer Realm added is passed on, and a member it added is passed over.
 */
export function modelChoiceOf(entry: Pick<EvidenceSnapshot, 'model_choice'>): ModelChoiceView {
  if (entry.model_choice === undefined) return { absent_cause: 'not_recorded' };
  const stored = withItsMembers(entry.model_choice);
  const isTextOrAbsent = (member: unknown): boolean =>
    member === undefined || typeof member === 'string';
  if (!isTextOrAbsent(stored?.['wrote']) || !isTextOrAbsent(stored?.['replaced']))
    return { absent_cause: 'unreadable' };
  if (stored === undefined) return { absent_cause: 'unreadable' };
  const { model, vendor, source, wrote, replaced } = stored as unknown as ModelChoice;
  return {
    choice: {
      model,
      vendor,
      source,
      ...(wrote !== undefined ? { wrote } : {}),
      ...(replaced !== undefined ? { replaced } : {}),
    },
  };
}
