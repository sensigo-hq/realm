// remembered.ts — gap 3, unit 3c: a test file's `remembered` list, what earlier runs saved.
//
// The loader checks the list's form (`rememberedListOf`): a file it refuses stops the folder, as a file
// with no name does. The runner holds each entry against the workflow (`rememberedRunsOf`): one that no
// step could have saved fails its own test before its run starts, so a test never passes on a memory
// no real run could leave.
import { randomUUID } from 'node:crypto';
import {
  isGateTrust,
  type MemoryReserveRequest,
  type RunRecord,
  type StepDefinition,
  type WorkflowDefinition,
} from '@sensigo/realm';
import {
  closestKey,
  gateChoicesOf,
  keyPartOf,
  REMEMBER_VALUE_MAX_BYTES,
  rememberedNothingWords,
  reserveRequestOf,
  reservingRecallOf,
} from '@sensigo/realm/internal';
import type { EarlierRun } from '../store/in-memory-store.js';

/**
 * One entry of a fixture's `remembered` list: what an earlier run of the workflow saved, or, with
 * `waiting`, what another run has reserved and not saved yet.
 */
export interface RememberedEntry {
  /** The memory's name: the saving step's `remember.as`. */
  memory: string;
  /** The key it was saved under: the saving step's key names, each with its value. */
  key: Record<string, unknown>;
  /** What was saved. Every entry without `waiting` has it. */
  value?: Record<string, unknown>;
  /** The answer a person chose, for a step that asks one. */
  choice?: string;
  /** How many days before the test began it was saved, 0 to 3650. Every entry without `waiting` has it. */
  days_ago?: number;
  /** Another run has reserved the memory under the key and isn't finished. */
  waiting?: true;
}

const LIST = 'remembered';
/** Names someone may write for the list that are too far from it for `closestKey`. */
const MISSPELLED = ['memory', 'memories', 'recall', 'recalled'];
const DAYS_AGO_MAX = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;

const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const names = (list: Iterable<string>): string => [...list].map((n) => `'${n}'`).join(', ');

/** Each field an entry takes: whether it must be there, and what it must be. */
const FIELDS: Record<
  keyof RememberedEntry,
  [required: boolean | 'unless waiting', is: string, ok: (v: unknown) => boolean]
> = {
  memory: [true, 'text', (v) => typeof v === 'string'],
  key: [true, 'a map of names to values', isMap],
  value: ['unless waiting', 'a map of names to values', isMap],
  choice: [false, 'text', (v) => typeof v === 'string'],
  days_ago: [
    'unless waiting',
    `a whole number from 0 to ${DAYS_AGO_MAX}`,
    (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= DAYS_AGO_MAX,
  ],
  waiting: [false, 'true', (v) => v === true],
};

function entryProblem(entry: unknown): string | undefined {
  if (!isMap(entry)) return `must be a map of ${Object.keys(FIELDS).join(', ')}.`;
  const unknown = Object.keys(entry).find((k) => !Object.hasOwn(FIELDS, k));
  if (unknown !== undefined) {
    return `has no field '${unknown}'. It takes ${Object.keys(FIELDS).join(', ')}.`;
  }
  for (const [field, [required, is, ok]] of Object.entries(FIELDS)) {
    const needed = required === true || (required !== false && entry['waiting'] === undefined);
    if (entry[field] === undefined && needed) return `needs '${field}': ${is}.`;
    if (entry[field] !== undefined && !ok(entry[field])) return `'${field}' must be ${is}.`;
  }
  return undefined;
}

/**
 * A test file's `remembered` list (none written: `undefined`).
 * @throws Error when the list or one of its entries is not of the form it takes, or when the file has a
 *   list under a name that looks like a misspelling of it (every other unknown name is ignored).
 */
export function rememberedListOf(
  test: string,
  file: Record<string, unknown>,
  known: readonly string[],
): RememberedEntry[] | undefined {
  const misspelled = Object.keys(file).find(
    (k) =>
      k !== LIST &&
      !known.includes(k) &&
      (MISSPELLED.includes(k) || closestKey(k, [LIST]) !== undefined),
  );
  if (misspelled !== undefined) {
    throw new Error(`Test '${test}': unknown list '${misspelled}'. Did you mean '${LIST}'?`);
  }
  const list = file[LIST];
  if (list === undefined || list === null) return undefined;
  if (!Array.isArray(list)) throw new Error(`Test '${test}': '${LIST}' must be a list of entries.`);
  list.forEach((entry, i) => {
    const problem = entryProblem(entry);
    if (problem !== undefined) {
      throw new Error(`Test '${test}': '${LIST}' entry ${i + 1} ${problem}`);
    }
  });
  return list as RememberedEntry[];
}

/** Why `step` could not have saved `entry`, or `undefined` when it could. */
function whyNotSavedBy(
  name: string,
  step: StepDefinition,
  entry: RememberedEntry,
): string | undefined {
  const declared = step.remember?.value;
  const extra =
    declared === undefined
      ? undefined
      : Object.keys(entry.value!).find((k) => !Object.hasOwn(declared, k));
  if (extra !== undefined) {
    return `step '${name}' saves no '${extra}'; it saves ${names(Object.keys(declared!))}.`;
  }
  if (!isGateTrust(step.trust)) {
    return entry.choice === undefined
      ? undefined
      : `step '${name}' asks no person, so what it saves has no 'choice'.`;
  }
  const choices = gateChoicesOf(step);
  if (entry.choice === undefined) {
    return `step '${name}' saves when a person has answered, so the entry needs the 'choice': ${names(choices)}.`;
  }
  return choices.includes(entry.choice)
    ? undefined
    : `step '${name}' offers no choice '${entry.choice}'; it offers ${names(choices)}.`;
}

/** Why no other run could be holding `entry`'s memory, or `undefined` when one could. */
function whyNotWaiting(definition: WorkflowDefinition, entry: RememberedEntry): string | undefined {
  const beside = (['value', 'choice', 'days_ago'] as const).filter((f) => entry[f] !== undefined);
  if (beside.length > 0) {
    return `'waiting' says that another run hasn't saved '${entry.memory}' yet, so the entry takes no ${names(beside)}.`;
  }
  return reservingRecallOf(definition, entry.memory) !== undefined
    ? undefined
    : `no step in this workflow reserves '${entry.memory}', so no run can be waiting. Add 'reserve' to the step that looks it up, or take the entry out.`;
}

/** The step that saved `entry`, the first in the file that could have; that it waits; or why neither. */
function savedBy(
  definition: WorkflowDefinition,
  entry: RememberedEntry,
): { step: string } | { waiting: true } | string {
  const { memory } = entry;
  const saving = Object.entries(definition.steps).filter(([, s]) => s.remember !== undefined);
  const writers = saving.filter(([, s]) => s.remember!.as === memory);
  if (writers.length === 0) {
    const saved = new Set(saving.map(([, s]) => s.remember!.as));
    return (
      `no step in this workflow saves a memory called '${memory}'.` +
      (saved.size > 0 ? ` Saved here: ${names(saved)}.` : '')
    );
  }
  // The loader refuses a workflow whose writers of one memory use different key names.
  const wanted = Object.keys(writers[0]![1].remember!.key);
  const given = Object.keys(entry.key);
  if (JSON.stringify([...given].sort()) !== JSON.stringify([...wanted].sort())) {
    return `its key uses ${names(given)}, but '${memory}' is saved under ${names(wanted)}.`;
  }
  for (const [name, value] of Object.entries(entry.key)) {
    const part = keyPartOf(value);
    if ('reason' in part) {
      return `${rememberedNothingWords({ not_remembered: part.reason, key_name: name })}.`;
    }
  }
  if (entry.waiting === true) return whyNotWaiting(definition, entry) ?? { waiting: true };
  if (Buffer.byteLength(JSON.stringify(entry.value), 'utf8') > REMEMBER_VALUE_MAX_BYTES) {
    return 'its value is over 32 KB, the most a step can save.';
  }
  const reasons: string[] = [];
  for (const [name, step] of writers) {
    const why = whyNotSavedBy(name, step, entry);
    if (why === undefined) return { step: name };
    reasons.push(why);
  }
  return reasons.join(' ');
}

/** An entry's key as the lookup reads it. */
const keyTextOf = (entry: RememberedEntry): Record<string, string> =>
  Object.fromEntries(
    Object.entries(entry.key).map(([name, v]) => [name, (keyPartOf(v) as { text: string }).text]),
  );

/**
 * The runs a fixture's entries stand for, one run each: `at` gives the earlier ones that saved, as
 * `InMemoryStore.seedMemory` takes them, their times once the test's run has its own; `waiting`, what
 * each run that hasn't saved yet asked the store for, once it is there. Or the words of the first
 * entry that no run could have left.
 */
export function rememberedRunsOf(
  definition: WorkflowDefinition,
  entries: readonly RememberedEntry[],
):
  | { problem: string }
  | {
      at: (now: Date) => EarlierRun[];
      waiting: ((run: RunRecord, at: Date) => MemoryReserveRequest)[];
    } {
  const saved: { entry: RememberedEntry; step_id: string }[] = [];
  const waiting: ((run: RunRecord, at: Date) => MemoryReserveRequest)[] = [];
  for (const [i, entry] of entries.entries()) {
    const found = savedBy(definition, entry);
    if (typeof found === 'string') return { problem: `'${LIST}' entry ${i + 1}: ${found}` };
    if ('step' in found) saved.push({ entry, step_id: found.step });
    else {
      const block = reservingRecallOf(definition, entry.memory)!;
      waiting.push((run, at) => reserveRequestOf(definition, block, keyTextOf(entry), { run, at }));
    }
  }
  return {
    waiting,
    at: (now) =>
      saved.map(({ entry, step_id }) => {
        const step = definition.steps[step_id]!;
        // One millisecond more than `days_ago` days: an entry exactly as old as the window or the keep
        // time is then always past it, however soon after `now` the lookup runs.
        const savedAt = now.getTime() - entry.days_ago! * DAY_MS - 1;
        const own = {
          step_id,
          completed_at: new Date(savedAt).toISOString(),
          ...(step.execution === 'agent' ? { supplied_by: 'agent' } : {}),
        };
        const remembered = {
          as: entry.memory,
          key: keyTextOf(entry),
          value: entry.value,
          ...(entry.choice !== undefined ? { choice: entry.choice } : {}),
          expires_at: new Date(savedAt + step.remember!.keep_days * DAY_MS).toISOString(),
        };
        return {
          id: randomUUID(),
          workflow_id: definition.id,
          workflow_version: definition.version,
          // A gated step saves on its answer's entry, which names no supplier: core reads it off the
          // entry the question opened on.
          evidence:
            entry.choice !== undefined
              ? [
                  own,
                  { step_id, completed_at: own.completed_at, kind: 'gate_response', remembered },
                ]
              : [{ ...own, remembered }],
        };
      }),
  };
}
