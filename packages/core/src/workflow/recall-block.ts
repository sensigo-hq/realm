// recall-block.ts — gap 3, unit 3b: the `recall:` block's schema and its words.
//
// Built as `remember:`'s is (`remember-block.ts`): one code-declared JSON Schema, compiled once in
// strict mode. The loader refuses a breach with the words below; the lookup (`engine/recall.ts`)
// checks a block again with the same compiled schema, so a definition built without the loader never
// asks a store for more than it may.
import { Ajv } from 'ajv';
import type { ErrorObject } from 'ajv';
import type { RecallConfig, StepDefinition } from '../types/workflow-definition.js';
import {
  FIELD_NAME_RULE,
  KEY_PARTS_JSON_SCHEMA,
  keyPartsRule,
  NAME_PATTERN,
  printed,
} from './remember-block.js';

/** The longest `within_days`: `keep_days`'s own maximum, past which no entry is kept. */
const RECALL_WITHIN_DAYS_MAX = 3650;

/** The most entries one `recall` step may return, and how many it returns when it does not say. */
const RECALL_LIMIT_MAX = 500;
export const RECALL_LIMIT_DEFAULT = 20;

/** JSON Schema (draft-07) for a step's `recall:` block. */
export const RECALL_JSON_SCHEMA = {
  type: 'object',
  required: ['memory', 'key', 'within_days'],
  additionalProperties: false,
  properties: {
    memory: { type: 'string', pattern: NAME_PATTERN },
    key: KEY_PARTS_JSON_SCHEMA,
    within_days: { type: 'integer', minimum: 1, maximum: RECALL_WITHIN_DAYS_MAX },
    limit: { type: 'integer', minimum: 1, maximum: RECALL_LIMIT_MAX },
    on_missing_key: { type: 'string', enum: ['fail', 'empty'] },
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

/** One schema breach in its words, after `Step '<step>': `; `undefined` for the inner `pattern`
 *  error Ajv adds at `/key` beside a key name's own `propertyNames` error. */
function wordsOf(err: ErrorObject, block: unknown): string | undefined {
  const params = (err.params ?? {}) as Record<string, unknown>;
  const at = err.instancePath;
  if (at === '/key' && err.keyword === 'pattern') return undefined;
  if (at === '') {
    if (err.keyword === 'required') {
      const missing = String(params['missingProperty']);
      return missing === 'within_days'
        ? `'recall' needs 'within_days': how many days to look back, a whole number from 1 to ${RECALL_WITHIN_DAYS_MAX}.`
        : `'recall' needs '${missing}'.`;
    }
    if (err.keyword === 'additionalProperties') {
      return `'recall' has no '${String(params['additionalProperty'])}'. It takes memory, key, within_days, limit and on_missing_key.`;
    }
    return "'recall' must be a map of memory, key, within_days, limit and on_missing_key.";
  }
  const field = at.split('/')[1]!;
  if (field === 'memory') return `'recall.memory' ${FIELD_NAME_RULE}`;
  if (field === 'key') {
    return err.keyword === 'propertyNames'
      ? `'recall.key.${String(params['propertyName'])}' ${FIELD_NAME_RULE}`
      : keyPartsRule('recall');
  }
  const written = printed((block as Record<string, unknown>)[field]);
  if (field === 'on_missing_key') {
    return `'recall.on_missing_key' is ${written}; it must be fail or empty.`;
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
