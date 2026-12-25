// recall-block.ts — gap 3, unit 3b: the `recall:` block's schema and its words.
//
// Built as `remember:`'s is (`remember-block.ts`): one code-declared JSON Schema, compiled once in
// strict mode. The loader refuses a breach with the words below; the lookup (`engine/recall.ts`)
// checks a block again with the same compiled schema, so a definition built without the loader never
// asks a store for more than it may.
import { Ajv } from 'ajv';
import type { ErrorObject } from 'ajv';
import {
  isGateTrust,
  type RecallConfig,
  type StepDefinition,
} from '../types/workflow-definition.js';
import { capText } from '../utils/redaction.js';
import {
  FIELD_NAME_RULE,
  KEY_PARTS_JSON_SCHEMA,
  keyPartsRule,
  NAME_PATTERN,
  printed,
  type RememberWriter,
} from './remember-block.js';

/** The longest `within_days`: `keep_days`'s own maximum, past which no entry is kept. */
const RECALL_WITHIN_DAYS_MAX = 3650;

/** The most entries one `recall` step may return, and how many it returns when it does not say. */
const RECALL_LIMIT_MAX = 500;
export const RECALL_LIMIT_DEFAULT = 20;

/** How many entries `newest_per` goes through: as many as one step may ever return. */
export const NEWEST_PER_REACH = RECALL_LIMIT_MAX;

/** How many keys a list of them holds. */
const RECALL_KEYS_MIN = 2;
const RECALL_KEYS_MAX = 5;

/** The longest one run may hold a memory's key. */
const RESERVE_FOR_DAYS_MAX = 30;

/** JSON Schema (draft-07) for a step's `recall:` block. */
export const RECALL_JSON_SCHEMA = {
  type: 'object',
  required: ['memory', 'key', 'within_days'],
  additionalProperties: false,
  properties: {
    memory: { type: 'string', pattern: NAME_PATTERN },
    // One key, or a list of them.
    key: {
      if: { type: 'array' },
      then: {
        type: 'array',
        minItems: RECALL_KEYS_MIN,
        maxItems: RECALL_KEYS_MAX,
        items: KEY_PARTS_JSON_SCHEMA,
      },
      else: KEY_PARTS_JSON_SCHEMA,
    },
    within_days: { type: 'integer', minimum: 1, maximum: RECALL_WITHIN_DAYS_MAX },
    // A saved field's name, whatever it is, but never a path into one.
    newest_per: { type: 'string', pattern: '^[^.]*[^.\\s][^.]*$' },
    limit: { type: 'integer', minimum: 1, maximum: RECALL_LIMIT_MAX },
    on_missing_key: { type: 'string', enum: ['fail', 'empty'] },
    reserve: {
      type: 'object',
      required: ['for_days'],
      additionalProperties: false,
      properties: { for_days: { type: 'integer', minimum: 1, maximum: RESERVE_FOR_DAYS_MAX } },
    },
  },
  // What is reserved is a key, so there must be one, and one only.
  if: { properties: { reserve: true }, required: ['reserve'] },
  then: {
    properties: { on_missing_key: { not: { const: 'empty' } }, key: { type: 'object' } },
  },
} as const;

const validateBlock = new Ajv({ allErrors: true, strict: true }).compile(RECALL_JSON_SCHEMA);

/** Whether `block` fits the schema (the lookup's check; the loader's is {@link recallBlockProblems}). */
export function isRecallBlock(block: unknown): block is RecallConfig {
  return validateBlock(block) === true;
}

/**
 * Whether Realm's own memory lookup runs a step: an `auto` step with `recall` and no handler or
 * service (the loader refuses the two together; a definition built without it runs its handler or
 * service). The one predicate every place that treats a step without a handler specially reads.
 * @internal
 */
export function isRecallStep(
  step: StepDefinition | undefined,
): step is StepDefinition & { recall: RecallConfig } {
  return (
    step?.execution === 'auto' &&
    step.recall !== undefined &&
    step.handler === undefined &&
    step.uses_service === undefined
  );
}

/** A breach inside `recall.reserve`, in its words. */
function reserveWordsOf(err: ErrorObject, block: unknown): string {
  const range = `a whole number from 1 to ${RESERVE_FOR_DAYS_MAX}`;
  const needs = `needs 'for_days': how many days one run may hold the key, ${range}.`;
  if (err.keyword === 'additionalProperties') {
    return `'recall.reserve' has no '${String(err.params['additionalProperty'])}'. It takes only for_days.`;
  }
  if (err.instancePath === '/reserve') return `'recall.reserve' ${needs}`;
  const written = (block as { reserve: { for_days: unknown } }).reserve.for_days;
  return `'recall.reserve.for_days' is ${printed(written)}; it must be ${range}.`;
}

const SETTINGS = 'memory, key, within_days, newest_per, limit, on_missing_key and reserve';

/** A breach inside `recall.key`, in its words. */
function keyWordsOf(err: ErrorObject, block: unknown): string {
  const { key } = block as { key: unknown };
  if (err.keyword === 'propertyNames') {
    return `'recall.key.${String(err.params['propertyName'])}' ${FIELD_NAME_RULE}`;
  }
  if (!Array.isArray(key)) return keyPartsRule('recall');
  if (err.instancePath !== '/key') {
    return "each key in 'recall.key' must name at least one part, each a path such as context.resources.<step>.<field>.";
  }
  if (err.keyword === 'type') {
    return "'reserve' holds one key, and this step has a list of keys. Give it the key the memory is saved under, and look up the others in a second step without 'reserve'.";
  }
  return `'recall.key' is a list of ${key.length}; it must be one key, or a list of ${RECALL_KEYS_MIN} to ${RECALL_KEYS_MAX}.`;
}

/** One schema breach in its words, after `Step '<step>': `; `undefined` for the inner `pattern`
 *  error Ajv adds at the key beside a key name's own `propertyNames` error. */
function wordsOf(err: ErrorObject, block: unknown): string | undefined {
  const params = (err.params ?? {}) as Record<string, unknown>;
  const at = err.instancePath;
  if (err.keyword === 'if' || (err.keyword === 'pattern' && 'propertyName' in err))
    return undefined;
  if (at === '') {
    if (err.keyword === 'required') {
      const missing = String(params['missingProperty']);
      return missing === 'within_days'
        ? `'recall' needs 'within_days': how many days to look back, a whole number from 1 to ${RECALL_WITHIN_DAYS_MAX}.`
        : `'recall' needs '${missing}'.`;
    }
    if (err.keyword === 'additionalProperties') {
      return `'recall' has no '${String(params['additionalProperty'])}'. It takes ${SETTINGS}.`;
    }
    return `'recall' must be a map of ${SETTINGS}.`;
  }
  const field = at.split('/')[1]!;
  if (field === 'memory') return `'recall.memory' ${FIELD_NAME_RULE}`;
  if (field === 'key') return keyWordsOf(err, block);
  if (field === 'reserve') return reserveWordsOf(err, block);
  if (err.keyword === 'not') {
    return "'reserve' needs a key, so it doesn't go with 'on_missing_key: empty'. Remove one of them.";
  }
  const written = printed((block as Record<string, unknown>)[field]);
  if (field === 'on_missing_key') {
    return `'recall.on_missing_key' is ${written}; it must be fail or empty.`;
  }
  if (field === 'newest_per') {
    return `'recall.newest_per' is ${written}; it must be the name of one saved field, without a dot.`;
  }
  const max = field === 'limit' ? RECALL_LIMIT_MAX : RECALL_WITHIN_DAYS_MAX;
  return `'recall.${field}' is ${written}; it must be a whole number from 1 to ${max}.`;
}

/**
 * The refusals for a step's `recall:` block that breaks the schema, each `Step '<step>': …`; empty
 * when it fits. Never throws.
 */
export function recallBlockProblems(stepName: string, block: unknown): string[] {
  if (validateBlock(block) === true) return [];
  const words = (validateBlock.errors ?? [])
    .map((err) => wordsOf(err, block))
    .filter((tail): tail is string => tail !== undefined);
  return [...new Set(words)].map((tail) => `Step '${stepName}': ${tail}`);
}

/** Unit 3c: what each setting is for, and where it goes, for one a `recall` step has no use for. */
const NOT_BESIDE_RECALL: Readonly<Record<string, readonly [why: string, instead: string]>> = {
  input_map: [
    "does nothing beside 'recall', which reads only its own 'key'",
    "move it to a step with 'handler' or 'uses_service'",
  ],
  config: [
    "does nothing beside 'recall': it is handed to a handler or a service, and this step calls neither",
    "move it to a step with 'handler' or 'uses_service'",
  ],
  service_method: [
    "does nothing beside 'recall': it says how to call a service, and this step calls none",
    "move it to a step with 'uses_service'",
  ],
  operation: [
    "does nothing beside 'recall': it says what to ask of a service, and this step calls none",
    "move it to a step with 'uses_service'",
  ],
  prompt: [
    "is what an AI step sends its model, and Realm runs 'recall' itself",
    'move it to the agent step it is for',
  ],
  max_tool_calls: [
    "does nothing beside 'recall': it limits an AI step's tool calls, and this step makes none",
    'move it to the agent step it is for',
  ],
  max_fan_out: [
    "does nothing beside 'recall': it limits an AI step's tool calls, and this step makes none",
    'move it to the agent step it is for',
  ],
  input_schema: [
    "checks an input that 'recall' doesn't read, so it could only stop the lookup",
    'move it to the step whose input it describes',
  ],
  // Used on a step that asks a person: the question's reply carries it to the assistant.
  instructions: [
    'tells an assistant how to put a question to a person, and this step asks no one',
    "add 'trust: human_confirmed' if someone should confirm the lookup",
  ],
};

/** The settings a `recall` step never takes; `instructions` only when it asks a person. */
export const NEVER_BESIDE_RECALL: readonly string[] = Object.keys(NOT_BESIDE_RECALL).filter(
  (key) => key !== 'instructions',
);

/**
 * The refusals for the settings of a `recall` step that it has no use for, each the setting's key and
 * its words, `Step '<step>': …`.
 */
export function besideRecallProblems(
  stepName: string,
  step: Readonly<Record<string, unknown>>,
): [key: string, message: string][] {
  return Object.entries(NOT_BESIDE_RECALL)
    .filter(
      ([key]) => step[key] !== undefined && (key !== 'instructions' || !isGateTrust(step['trust'])),
    )
    .map(([key, [why, instead]]) => [
      key,
      `Step '${stepName}': '${key}' ${why}. Remove it, or ${instead}.`,
    ]);
}

const quoted = (names: Iterable<string>): string =>
  [...names].map((name) => `'${capText(name)}'`).join(', ');

/**
 * What is wrong with what a `recall` step asks for, held against the steps that save: no step saves
 * the memory, or they save it under other key names (order ignored), said once for each key of a list.
 *
 * @param saved Every memory name a step's `remember.as` gives, a refused block's included: its own
 *   refusal is the error to fix, not a second one here.
 * @param writers The accepted `remember:` blocks. Key names are judged only when the memory's
 *   writers agree with each other; when they don't, that is already refused.
 */
export function recallNamesProblems(
  stepName: string,
  block: RecallConfig,
  saved: ReadonlySet<string>,
  writers: readonly RememberWriter[],
): string[] {
  const { memory, key } = block;
  if (!saved.has(memory)) {
    return [
      `Step '${stepName}': no step in this workflow saves a memory called '${memory}'. ` +
        (saved.size === 0
          ? "Add 'remember' to the step that should save it."
          : `Saved here: ${quoted(saved)}. Correct 'recall.memory', or add 'remember' to the step that should save it.`),
    ];
  }
  const setOf = (names: readonly string[]): string => JSON.stringify([...names].sort());
  const [first, ...others] = writers.filter((w) => w.as === memory);
  if (first === undefined || others.some((w) => setOf(w.names) !== setOf(first.names))) return [];
  const list = Array.isArray(key);
  return (list ? key : [key]).flatMap((one, i) => {
    const asked = Object.keys(one);
    if (setOf(asked) === setOf(first.names)) return [];
    return (
      `Step '${stepName}': ${list ? `key ${i + 1} of 'recall.key'` : "'recall.key'"} uses ` +
      `${quoted(asked)}, but '${memory}' is saved under ${quoted(first.names)}. Use the same ` +
      `names, or ${list ? 'that key' : 'the lookup'} never finds anything.`
    );
  });
}

/** A step as the loader read it, for {@link reserveProblems}: its `remember:` block an accepted one. */
type StepAsRead = {
  execution?: unknown;
  trust?: unknown;
  remember?: { key: Record<string, string> };
};

/**
 * What stops the steps that save a reserved memory from being checked just before they send, each with
 * the step and the setting it is about: a step that asks a person, or an AI, saves it; or it is saved
 * under another path than it is reserved under. And a memory that two steps reserve.
 *
 * @param recalls The accepted `recall:` blocks, in the file's order.
 * @param writers The accepted `remember:` blocks: a refused one has its own refusal.
 */
export function reserveProblems(
  recalls: readonly { step: string; block: RecallConfig }[],
  writers: readonly RememberWriter[],
  steps: Readonly<Record<string, unknown>>,
): { step: string; key: 'recall' | 'remember'; message: string }[] {
  const problems: ReturnType<typeof reserveProblems> = [];
  const reservedBy = new Map<string, string>();
  for (const { step, block } of recalls) {
    if (block.reserve === undefined) continue;
    const { memory } = block;
    const first = reservedBy.get(memory);
    if (first !== undefined) {
      const message = `Steps '${first}' and '${step}' both reserve '${memory}'. Let one reserve it, and remove 'reserve' from the other.`;
      problems.push({ step, key: 'recall', message });
      continue;
    }
    reservedBy.set(memory, step);
    for (const { step: saver, as } of writers) {
      if (as !== memory) continue;
      const { execution, trust, remember } = steps[saver] as StepAsRead;
      const refuse = (why: string): void => {
        problems.push({ step: saver, key: 'remember', message: `Step '${saver}': ${why}` });
      };
      if (isGateTrust(trust)) {
        refuse(
          `it asks a person and also saves '${memory}', which '${step}' reserves. A "no" would then be saved as if it were a yes. Move 'remember' to the step that acts on the answer.`,
        );
      }
      if (execution === 'agent') {
        refuse(
          `an AI step can't save '${memory}', which '${step}' reserves: it could act before Realm checks that this run still has it. Move 'remember' to an auto step with 'handler' or 'uses_service' that does the work.`,
        );
      }
      for (const [name, path] of Object.entries(remember!.key)) {
        const reserved = (block.key as Record<string, string>)[name]; // never a list beside `reserve`
        if (reserved === undefined || reserved === path) continue;
        refuse(
          `it saves '${memory}' under ${name} from '${path}', but '${step}' reserves it from '${reserved}'. Two spellings of one address would count as two keys. Use the same path in both.`,
        );
      }
    }
  }
  return problems;
}
