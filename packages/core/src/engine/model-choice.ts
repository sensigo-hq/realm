// model-choice.ts — which model a step's try was sent to, and why that one (`model_choice` on a history
// entry and on a failed drive's): closed when it is written, and read by one reader.
import type { EvidenceSnapshot, ModelChoice, ModelEffort } from '../types/run-record.js';
import {
  EFFORT_NOT_SENT,
  EFFORT_SOURCES,
  isEffort,
  MODEL_VENDORS,
  STEP_MODEL_SOURCES,
} from '../workflow/step-models.js';

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** What can put another model in the place of the one that was asked for. Append-only. */
export const REPLACED_BY = ['realm_yaml', 'bind'] as const;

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

/** The effort to write: its members only, or nothing when one of them doesn't fit. */
function closeEffort(value: unknown): ModelEffort | undefined {
  const { asked, source, sent, why } = (value ?? {}) as Record<string, unknown>;
  const by = EFFORT_SOURCES.find((word) => word === source);
  if (!isEffort(asked) || by === undefined || !(sent === null || isEffort(sent))) return undefined;
  const because = asked === sent ? undefined : EFFORT_NOT_SENT.find((word) => word === why);
  return { asked, source: by, sent, ...(because !== undefined ? { why: because } : {}) };
}

/**
 * The `model_choice` to write of a value a program passed in `StepMeta.modelChoice`: its members
 * only. `undefined` when its model, vendor or source does not fit; a `wrote` or `replaced` that is not
 * text is left out by itself, and so is a `replaced_by` that isn't one of its words or stands alone, and
 * an `effort` that isn't in its one form.
 */
export function closeModelChoice(value: unknown): ModelChoice | undefined {
  const given = withItsMembers(value);
  const vendor = given?.['vendor'];
  const source = STEP_MODEL_SOURCES.find((word) => word === given?.['source']);
  if (given === undefined || !isVendor(vendor) || source === undefined) return undefined;
  const { wrote, replaced } = given;
  const replaced_by = REPLACED_BY.find((word) => word === given['replaced_by']);
  const model = given['model'] as string;
  const effort = closeEffort(given['effort']);
  return {
    model,
    vendor,
    source,
    ...(isText(wrote) ? { wrote } : {}),
    ...(isText(replaced) ? { replaced, ...(replaced_by ? { replaced_by } : {}) } : {}),
    ...(effort !== undefined ? { effort } : {}),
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
const OPTIONAL = ['wrote', 'replaced', 'replaced_by'];
export type ModelChoiceView = { choice: ModelChoice } | { absent_cause: ModelChoiceAbsentCause };

/**
 * The model choice an entry holds, or why it gives none. The members this Realm knows, as stored: a
 * vendor, a source or a `replaced_by` that a newer Realm added is passed on, and a member it added is passed over.
 */
export function modelChoiceOf(entry: Pick<EvidenceSnapshot, 'model_choice'>): ModelChoiceView {
  if (entry.model_choice === undefined) return { absent_cause: 'not_recorded' };
  const stored = withItsMembers(entry.model_choice);
  const isTextOrAbsent = (member: unknown): boolean =>
    member === undefined || typeof member === 'string';
  if (stored === undefined || !OPTIONAL.every((member) => isTextOrAbsent(stored[member])))
    return { absent_cause: 'unreadable' };
  const { model, vendor, source, wrote, replaced, replaced_by, effort } =
    stored as unknown as ModelChoice;
  const { asked, source: by, sent, why } = effort ?? {};
  const isWhole = isText(asked) && isText(by) && (sent === null || isText(sent));
  if (effort !== undefined && !(isWhole && isTextOrAbsent(why)))
    return { absent_cause: 'unreadable' };
  return {
    choice: {
      model,
      vendor,
      source,
      ...(wrote !== undefined ? { wrote } : {}),
      ...(replaced !== undefined ? { replaced } : {}),
      ...(replaced_by !== undefined ? { replaced_by } : {}),
      ...(isWhole ? { effort: { asked, source: by, sent, ...(why ? { why } : {}) } } : {}),
    },
  };
}
