// CP-3a-i: the published JSON Schema of workflow.yaml, `docs/reference/workflow/workflow.schema.json`,
// built from the lists the loader checks files against: the key tables, the consumption registry
// (`prohibitedKeysFor`), the word lists and the three block schemas the loader holds. Beside the key
// tables sits one value shape per authorable key; each shapes table `satisfies` its key list, so a
// known key without a shape fails `tsc`. A shape is never stricter than the loader's own check for
// its key: where the loader checks only presence the shape is the type's primitive, and a refusal
// the loader makes (a positive integer, a non-empty list) is mirrored, never exceeded.
// `scripts/generate-workflow-schema.mjs` writes the file from the BUILT module; no entry re-exports it.
import {
  KNOWN_GATE_KEYS,
  KNOWN_RETRY_KEYS,
  KNOWN_STEP_KEYS,
  KNOWN_WORKFLOW_KEYS,
  TRIGGER_RULES,
  TRUST_LEVELS,
  type ExecutionMode,
  type GateConfig,
  type RetryConfig,
  type StepDefinition,
} from '../types/workflow-definition.js';
import { EXTENSION_KEY_PREFIX, RESERVED_EXTENSION_PREFIX } from './diagnostics.js';
import { REMEMBER_JSON_SCHEMA } from './remember-block.js';
import { prohibitedKeysFor } from './step-key-registry.js';
import { TRIGGER_JSON_SCHEMA } from './trigger-schema.js';
import {
  CONTEXT_WRAPPER_FORMATS,
  EXECUTION_KINDS,
  FINALIZER_TRIGGERS,
  SERVICE_METHODS,
} from './word-lists.js';
import {
  EXTENSIONS_JSON_SCHEMA,
  KNOWN_VALIDATION_EXHAUSTION_KEYS,
  SERVICE_ENTRY_JSON_SCHEMA,
} from './yaml-loader.js';

type Schema = Record<string, unknown>;
type ExhaustionConfig = NonNullable<StepDefinition['validation_exhaustion']>;

/** A word list that holds every word of the union `U` and nothing else, checked by `tsc`. */
const wordsOf =
  <U extends string>() =>
  <const L extends readonly U[]>(
    list: L &
      ([Exclude<U, L[number]>] extends [never] ? unknown : ['missing', Exclude<U, L[number]>]),
  ): L =>
    list;

const GROWTH =
  "The words this release accepts. A later release may add words; that release's schema carries them.";
/** The word families: one `$defs` entry each, holding the list and the growth sentence. */
const WORD_FAMILIES = {
  execution: EXECUTION_KINDS,
  trigger_rule: TRIGGER_RULES,
  on_outcome: FINALIZER_TRIGGERS,
  service_method: SERVICE_METHODS,
  trust: TRUST_LEVELS,
  context_wrapper: CONTEXT_WRAPPER_FORMATS,
  trace_validation_mode: wordsOf<NonNullable<StepDefinition['trace_validation_mode']>>()([
    'warn',
    'enforce',
  ]),
  on_model_failure: wordsOf<NonNullable<StepDefinition['on_model_failure']>>()(['fail', 'default']),
  structured_output: wordsOf<NonNullable<StepDefinition['structured_output']>>()(['strict']),
  backoff: wordsOf<NonNullable<RetryConfig['backoff']>>()(['fixed', 'linear', 'exponential']),
  on_expiry: wordsOf<NonNullable<GateConfig['on_expiry']>>()(['settle_default', 'abort']),
  validation_exhaustion_mode: wordsOf<NonNullable<ExhaustionConfig['mode']>>()(['fail', 'default']),
};

const text = { type: 'string' };
const texts = { type: 'array', items: text };
const map = { type: 'object' };
const flag = { type: 'boolean' };
const wholeAbove0 = { type: 'integer', minimum: 1 };
const above0 = { type: 'number', exclusiveMinimum: 0 };
const atLeast0 = { type: 'number', minimum: 0 };
const conditions = { anyOf: [text, texts] };
const textMap = { type: 'object', additionalProperties: text };
const words = (family: keyof typeof WORD_FAMILIES): Schema => ({ $ref: `#/$defs/${family}` });
const jsonSchema = { $ref: '#/$defs/json_schema' };
const object = (properties: Record<string, unknown>, rest: Schema = {}): Schema => ({
  type: 'object',
  ...rest,
  properties,
});

const RETRY_SHAPES = {
  max_attempts: wholeAbove0,
  backoff: words('backoff'),
  base_delay_ms: atLeast0,
  max_delay_ms: atLeast0,
  on_timeout: flag,
  total_timeout_seconds: wholeAbove0,
} satisfies Record<(typeof KNOWN_RETRY_KEYS)[number], Schema>;

const GATE_SHAPES = {
  choices: { ...texts, minItems: 1 },
  owner: text,
  answerers: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
  message: text,
  resolution_messages: textMap,
  timeout_seconds: wholeAbove0,
  on_expiry: words('on_expiry'),
  default_choice: text,
  reminder_seconds: wholeAbove0,
  reminder_max: wholeAbove0,
} satisfies Record<(typeof KNOWN_GATE_KEYS)[number], Schema>;

const EXHAUSTION_SHAPES = {
  threshold: wholeAbove0,
  mode: words('validation_exhaustion_mode'),
  default_output: {},
} satisfies Record<keyof ExhaustionConfig, Schema>;

const STEP_SHAPES: Record<string, Schema> = {
  description: text,
  execution: words('execution'),
  use_template: text,
  depends_on: texts,
  trigger_rule: words('trigger_rule'),
  when: conditions,
  preconditions: texts,
  uses_service: text,
  service_method: words('service_method'),
  operation: text,
  input_map: map,
  handler: text,
  config: map,
  timeout_seconds: wholeAbove0,
  retry: object(RETRY_SHAPES),
  idempotent: flag,
  prompt: text,
  instructions: text,
  agent_profile: text,
  input_schema: jsonSchema,
  output_schema: jsonSchema,
  structured_output: words('structured_output'),
  validation_exhaustion: object(EXHAUSTION_SHAPES),
  llm_timeout_seconds: wholeAbove0,
  on_model_failure: words('on_model_failure'),
  remember: REMEMBER_JSON_SCHEMA,
  tools: texts,
  max_tool_calls: wholeAbove0,
  max_fan_out: wholeAbove0,
  tool_timeout: wholeAbove0,
  trace_schema: jsonSchema,
  trace_validation_mode: words('trace_validation_mode'),
  trust: words('trust'),
  gate: object(GATE_SHAPES),
  display: text,
  abort_unless: conditions,
  abort_message: text,
  on_outcome: {
    anyOf: [words('on_outcome'), { type: 'array', minItems: 1, items: words('on_outcome') }],
  },
} satisfies Record<(typeof KNOWN_STEP_KEYS)[number], Schema>;

/** The loader's trigger schema, with `filter` widened to the one condition written without `all`
 *  that `normalizeTriggerFilter` wraps before the check. */
function triggerSchema(): Schema {
  const copy = JSON.parse(JSON.stringify(TRIGGER_JSON_SCHEMA)) as {
    properties: Record<string, Schema>;
  };
  const filter = copy.properties['filter'] as { properties: { all: { items: Schema } } };
  copy.properties['filter'] = { anyOf: [filter, filter.properties.all.items] };
  return copy;
}

/** The top of the file's keys; `steps` gets its five variants in `workflowSchemaFile`. */
const WORKFLOW_SHAPES = {
  id: text,
  name: text,
  description: text,
  version: { type: 'number' },
  params_schema: jsonSchema,
  protocol: object({ quick_start: text, rules: texts }),
  // The loader's services entry, its `rate_limit` (open there) holding the five numbers the loader
  // checks by hand (the services loop of yaml-loader.ts).
  services: {
    type: 'object',
    additionalProperties: {
      ...SERVICE_ENTRY_JSON_SCHEMA,
      properties: {
        ...SERVICE_ENTRY_JSON_SCHEMA.properties,
        rate_limit: object({
          requests_per_second: wholeAbove0,
          burst: wholeAbove0,
          fallback_retry_seconds: above0,
          min_retry_seconds: above0,
          max_retry_seconds: wholeAbove0,
        }),
      },
    },
  },
  // The loader checks only that two servers do not share an id: the entry stays open, its keys the
  // type's primitives, none required.
  mcp_servers: {
    type: 'array',
    items: object({ id: text, transport: text, command: text, args: texts, env: textMap }),
  },
  // A template is read only when an entry uses it (#648): its steps are open objects, and `steps`
  // is not required.
  templates: {
    type: 'object',
    additionalProperties: object({
      params: { type: 'object', additionalProperties: object({ required: flag, default: text }) },
      steps: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          description:
            'A step of the template, written as an ordinary step: see docs/reference/workflow/services-profiles-and-context.md. Realm checks it only when an entry that uses the template is expanded.',
        },
      },
    }),
  },
  steps: map,
  profiles_dir: text,
  extensions: EXTENSIONS_JSON_SCHEMA,
  workflow_context: {
    type: 'object',
    additionalProperties: object(
      { source: object({ path: text }, { required: ['path'] }), description: text },
      { required: ['source'] },
    ),
  },
  context_wrapper: words('context_wrapper'),
  trigger: triggerSchema(),
} satisfies Record<(typeof KNOWN_WORKFLOW_KEYS)[number], Schema>;

/** One closed variant per execution kind: the step keys minus those the registry prohibits on the
 *  kind; `use_template` lives on the template reference only. */
function stepVariant(kind: ExecutionMode): Schema {
  const prohibited = new Set<string>(prohibitedKeysFor(kind));
  const properties: Record<string, Schema> = {};
  for (const key of KNOWN_STEP_KEYS) {
    if (prohibited.has(key) || key === 'use_template') continue;
    properties[key] =
      key === 'execution' ? { ...STEP_SHAPES.execution, const: kind } : STEP_SHAPES[key]!;
  }
  return object(properties, {
    required: ['description', 'execution'],
    additionalProperties: false,
  });
}

/** The entry that uses a template: replaced by the template's steps before any step is checked, so
 *  it is open (the expander reads these three keys and drops the rest, #651). */
const TEMPLATE_REFERENCE = object(
  {
    use_template: STEP_SHAPES['use_template'],
    prefix: { type: 'string', minLength: 1 },
    params: map,
  },
  { required: ['use_template', 'prefix'] },
);

/** `^x-` not followed by the reserved `realm-` part, whose letters the loader compares in any case. */
function extensionKeyPattern(): string {
  const reserved = [...RESERVED_EXTENSION_PREFIX.slice(EXTENSION_KEY_PREFIX.length)];
  const anyCase = reserved.map((c) =>
    /[a-z]/i.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c,
  );
  return `^${EXTENSION_KEY_PREFIX}(?!${anyCase.join('')})`;
}

/** The whole file: the schema of `workflow.yaml`, as `npm run docs:schema` writes it. */
export function workflowSchemaFile(): Schema {
  // `tsc` holds the four typed key lists to their shapes; this, the loader's own untyped list.
  const exhaustion = Object.keys(EXHAUSTION_SHAPES);
  if (KNOWN_VALIDATION_EXHAUSTION_KEYS.join() !== exhaustion.join()) {
    throw new Error(`the validation_exhaustion shapes are not the loader's list: ${exhaustion}`);
  }
  const $defs: Record<string, Schema> = {};
  for (const [family, list] of Object.entries(WORD_FAMILIES)) {
    $defs[family] = { description: GROWTH, enum: [...list] };
  }
  $defs['json_schema'] = {
    description:
      'A JSON Schema, written as an object or as true or false. docs/reference/workflow/json-schema-blocks.md says which keywords Realm accepts in it.',
    anyOf: [map, flag],
  };
  const steps = { oneOf: [...EXECUTION_KINDS.map(stepVariant), TEMPLATE_REFERENCE] };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: "Realm's workflow.yaml",
    description:
      "Realm's workflow file, workflow.yaml: every field, every word list and which keys a step of each kind may carry, built from the lists Realm's loader checks files against. A later release may add fields and words; that release's schema carries them.",
    type: 'object',
    required: ['id', 'name', 'version', 'steps'],
    properties: { ...WORKFLOW_SHAPES, steps: { ...map, additionalProperties: steps } },
    patternProperties: { [extensionKeyPattern()]: {} },
    additionalProperties: false,
    $defs,
  };
}
