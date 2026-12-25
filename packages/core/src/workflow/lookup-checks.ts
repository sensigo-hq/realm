// lookup-checks.ts — memory unit 5: what a `recall:` step returns, and what the steps that save its
// memory say they save, as the path judge reads them (`path-resolver.ts`); and what the loader says
// about a lookup's own settings held against those steps.
//
// The judge walks the lookup's output as it walks any declared answer. Only `items.<n>.value.<field>` is
// judged by another rule: a field no step saves is a warning and never a refusal, since an entry an
// older version of the workflow saved may still have it.
import { classifyStepTrust, type RecallConfig } from '../types/workflow-definition.js';
import { capText } from '../utils/redaction.js';
import { closestKey } from './diagnostics.js';
import type { LoaderNote, NotCheckedPath } from './input-map-paths.js';
import { isClosedLevel } from './path-resolver.js';
import { isRememberBlock } from './remember-block.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The fields a memory's entries have, by the memory's name: every field at least one saving step saves,
 * in the file's order; `undefined` when a saving step doesn't say what it saves.
 */
export type SavedFields = ReadonlyMap<string, readonly string[] | undefined>;

/** What each memory of a workflow holds, as its steps (raw) say. */
export function savedFieldsOf(steps: Readonly<Record<string, unknown>>): SavedFields {
  const saved = new Map<string, readonly string[] | undefined>();
  for (const step of Object.values(steps)) {
    const block = isObj(step) ? step['remember'] : undefined;
    if (!isObj(block) || typeof block['as'] !== 'string') continue;
    const memory = block['as'];
    const fields = savedBy(step as Obj, block['value']);
    const known = saved.has(memory) ? saved.get(memory) : [];
    saved.set(
      memory,
      fields === undefined || known === undefined ? undefined : [...new Set([...known, ...fields])],
    );
  }
  return saved;
}

/**
 * The fields one step saves (`remember-stamp.ts`): its `value` map's names; without one, its whole
 * answer, known when a schema the answer must fit takes no other fields. A step that asks a person
 * saves on the answer's entry, which holds `choice` too.
 */
function savedBy(step: Obj, value: unknown): string[] | undefined {
  if (value !== undefined) return isObj(value) ? Object.keys(value) : undefined;
  if (step['execution'] !== 'agent') return undefined;
  const closed = [step['input_schema'], step['output_schema']].filter(
    (schema): schema is Obj => isObj(schema) && isClosedLevel(schema),
  );
  const [first, ...others] = closed.map((schema) =>
    isObj(schema['properties']) ? Object.keys(schema['properties']) : [],
  );
  if (first === undefined) return undefined;
  const fields = first.filter((field) => others.every((names) => names.includes(field)));
  const gated = classifyStepTrust('agent', step['trust']) === 'gates';
  return gated && !fields.includes('choice') ? [...fields, 'choice'] : fields;
}

const TEXT = { type: 'string' };
const NUMBER = { type: 'number' };
const YES_NO = { type: 'boolean' };
/** A map with these fields and no others; the ones in `sometimes` may be missing. */
const map = (properties: Obj, sometimes: readonly string[] = []): Obj => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties).filter((name) => !sometimes.includes(name)),
  properties,
});

/** What `recalledEntries` (`engine/recall.ts`) returns for `block`, as a schema. */
export function lookupSchemaOf(block: RecallConfig): Obj {
  const { key, reserve } = block;
  const names = Object.keys(Array.isArray(key) ? Object.assign({}, ...key) : key);
  const parts = Object.fromEntries(names.map((name) => [name, TEXT]));
  const item = map(
    {
      run_id: TEXT,
      workflow_version: NUMBER,
      step: TEXT,
      at: TEXT,
      choice: TEXT,
      supplied_by: TEXT,
      value: { type: 'object' },
    },
    ['choice', 'supplied_by'],
  );
  return map(
    {
      memory: TEXT,
      // Of a list of keys only those that were there come back, each whole.
      key: Array.isArray(key)
        ? { type: 'array', items: map(parts) }
        : map(parts, block.on_missing_key === 'empty' ? names : []),
      read_at: TEXT,
      items: { type: 'array', items: item },
      truncated: YES_NO,
      ...(reserve !== undefined
        ? {
            reserved: YES_NO,
            state: TEXT,
            holder: map({ run_id: TEXT, since: TEXT, until: TEXT }),
          }
        : {}),
    },
    ['holder'],
  );
}

/** When a field of a lookup's output that isn't always there is there; a part of its key otherwise. */
export function lookupHas(field: string): string {
  switch (field) {
    case 'choice':
      return 'only on an entry a person was asked about';
    case 'supplied_by':
      return 'only on an entry an AI step saved';
    case 'holder':
      return 'only while another run holds the key';
    default:
      return 'only when this run has that part of the key';
  }
}

/** The fields only a lookup with `reserve` has. */
export const RESERVE_FIELDS: readonly string[] = ['reserved', 'state', 'holder'];

export const quotedNames = (names: readonly string[]): string =>
  names.length === 0 ? 'nothing' : names.map((name) => `'${capText(name)}'`).join(', ');

/** What the loader says about its accepted lookups' own settings. */
export interface LookupFindings {
  /** `newest_per` names a field no step saves. */
  refused: { step: string; message: string }[];
  /** `newest_per` where a saving step doesn't say what it saves. */
  notChecked: NotCheckedPath[];
  /** A lookup that looks back further than anything is kept. */
  notes: LoaderNote[];
}

/** Holds each accepted lookup's `newest_per` and `within_days` against the steps that save its memory. */
export function judgeLookups(
  recalls: readonly { step: string; block: RecallConfig }[],
  steps: Readonly<Record<string, unknown>>,
): LookupFindings {
  const findings: LookupFindings = { refused: [], notChecked: [], notes: [] };
  if (recalls.length === 0) return findings;
  const saved = savedFieldsOf(steps);
  const longest = new Map<string, number>();
  for (const step of Object.values(steps)) {
    const block = isObj(step) ? step['remember'] : undefined;
    if (!isRememberBlock(block)) continue;
    longest.set(block.as, Math.max(block.keep_days, longest.get(block.as) ?? 0));
  }
  for (const { step, block } of recalls) {
    const { memory, newest_per, within_days } = block;
    if (!saved.has(memory)) continue; // no step saves it: refused already
    const fields = saved.get(memory);
    if (newest_per !== undefined && fields === undefined) {
      findings.notChecked.push({
        surface: 'recall',
        step,
        key: 'newest_per',
        path: newest_per,
        why: 'producer_declares_no_shape',
      });
    } else if (newest_per !== undefined && !fields!.includes(newest_per)) {
      const near = closestKey(newest_per, fields!);
      findings.refused.push({
        step,
        message:
          `Step '${step}': 'recall.newest_per' is '${capText(newest_per)}', and no step saves that ` +
          `in '${memory}'. Saved here: ${quotedNames(fields!)}.` +
          (near !== undefined ? ` Did you mean '${capText(near)}'?` : ''),
      });
    }
    const kept = longest.get(memory);
    if (kept !== undefined && within_days > kept) {
      findings.notes.push({
        step,
        placement: 'recall',
        reads: memory,
        message:
          `Step '${step}' looks back ${within_days} days, but '${memory}' is kept ${kept}. Set ` +
          `'within_days' to ${kept}, or keep it longer with 'keep_days' on the step that saves it.`,
      });
    }
  }
  return findings;
}
