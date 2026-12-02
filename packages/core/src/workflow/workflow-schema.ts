// CP-3a-i: the published JSON Schema of workflow.yaml, `docs/reference/workflow/workflow.schema.json`,
// built from the lists the loader checks files against: the key tables, the consumption registry
// (`prohibitedKeysFor`), the word lists and the four block schemas the loader holds. Beside the key
// tables sits one value shape per authorable key; each shapes table `satisfies` its key list, so a
// known key without a shape fails `tsc`. A shape's keys and words are never stricter than the
// loader's: a refusal the loader makes (a positive integer, a non-empty list) is mirrored, never
// exceeded. Its type is the field's documented type, which the loader does not check for every key
// (#651; `id: 5` loads in Realm and fails here). Each key's `description` is its row in the docs'
// field tables, word for word (`ROWS`; a test holds them equal).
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

/** The docs' field-table rows, word for word: each key's prose cell, grouped by where the key sits
 *  in the file. The test that holds them equal names the page, heading and column of each group. */
const ROWS = {
  top: {
    id: 'The name runs are started by.',
    name: 'The name shown to people.',
    description: 'What the workflow is for.',
    version: 'A number you choose.',
    params_schema: "The shape of a run's parameters.",
    protocol: 'Instructions given to an assistant.',
    services: 'The services that `auto` steps call.',
    mcp_servers: 'Tool servers for agent steps.',
    templates: 'Groups of steps to reuse.',
    steps: 'The steps.',
    profiles_dir: 'The folder that holds agent profiles.',
    extensions: 'Your own code to load.',
    workflow_context: 'Files whose text any prompt can include.',
    context_wrapper: 'How that text is marked off in a prompt.',
    trigger: 'The webhook that starts runs.',
  },
  protocol: {
    quick_start: 'Replaces the opening instruction. An empty string is ignored.',
    rules:
      "Replaces the six standard rules, after the line `Rules from the workflow's author:`. Realm's own rules are always added after yours: the rule for an `awaiting` entry, a line for the server's gate-answers value (none under `permitted`), and two rules about concurrent attempts.",
  },
  service: {
    adapter:
      'The name of the adapter that does the call: a built-in one, one from `realm.yaml`, or one from your own code.',
    trust: 'A label passed to the adapter with each call. Realm itself does not act on it.',
    rate_limit: 'Limits how often the service is called.',
  },
  rate_limit: {
    requests_per_second: 'How many calls a second are let through. Later calls wait.',
    burst:
      'How many calls may go at once before waiting starts. Without it, the same as `requests_per_second`.',
    fallback_retry_seconds:
      'How long to wait when the service answers "too many requests" and does not say how long.',
    min_retry_seconds:
      'The shortest wait after such an answer, even if the service names a shorter one.',
    max_retry_seconds:
      'The longest wait accepted. If the service asks for more, the step fails without waiting.',
  },
  mcp_server: {
    id: 'The name steps use for the server, as in `tools: [notes:read_text_file]`.',
    transport: '`stdio`, the only value.',
    command: 'The program to start.',
    args: 'Its arguments.',
    env: "Environment variables for it. `'${NAME}'` is replaced by the value from the shell that runs `realm agent`.",
  },
  template: {
    params: 'The blanks. Each has `required: true`, or a `default`, or neither.',
    steps:
      "Ordinary steps. In any text value, `{{ name }}` is a blank and `{{ prefix }}` is the caller's prefix.",
  },
  // `use_template` takes its step row (`STEP`), not this table's.
  reference: {
    prefix: "Put before each step's name, with an underscore.",
    params: 'Values for the blanks.',
  },
  workflow_context: { description: 'What the file contains. For readers of the workflow.' },
  source: { path: 'The file, relative to the workflow file.' },
  retry: {
    max_attempts: 'How many times the step is tried, counting the first.',
    backoff: 'How the wait between attempts grows.',
    base_delay_ms: 'The wait the growth starts from, in milliseconds.',
    max_delay_ms: 'The longest any one wait may be.',
    on_timeout:
      'Whether a timed-out attempt is tried again. On an agent step, a timed-out try is sent again unless this is `false`; `true` does not load there.',
    total_timeout_seconds: 'The longest all attempts together may take.',
  },
  gate: {
    choices: 'The answers a person can give.',
    message: 'What the person is asked.',
    owner: 'Who is expected to answer.',
    answerers: 'Who else may answer in Slack.',
    resolution_messages: 'What the Slack thread is told after each choice.',
    timeout_seconds: 'How long the gate waits.',
    on_expiry: 'What happens when the time is up.',
    default_choice: 'The answer given by `on_expiry: settle_default`.',
    reminder_seconds: 'How often a reminder is sent.',
    reminder_max: 'How many reminders are sent.',
  },
  validation_exhaustion: {
    threshold: 'The number of refused answers that ends the step.',
    mode: '`fail` fails the step. `default` completes it with `default_output`.',
    default_output:
      'The answer recorded for the step in `default` mode, and with `on_model_failure: default` when its model request fails.',
  },
  remember: {
    as: "The memory's name.",
    key: 'One or more named parts, each a path in this run. A part is kept as text, a number as its digits.',
    value: "What to keep, in `input_map`'s form. Without it, the step's output is kept.",
    keep_days: 'How many days to keep each entry, from 1 to 3650.',
  },
  trigger: {
    type: 'The only kind of trigger.',
    path: 'The address the workflow answers on.',
    auth: 'How a request proves it is genuine.',
    filter: 'Which requests start a run.',
    dedup: 'How a repeated delivery is recognised.',
    params_map: "Which parts of the request become the run's parameters.",
    result_map:
      'What a caller can read of a finished run. Only with `auth.mode: shared_secret`. Added after version 0.49.0.',
  },
  filter: {
    path: 'The value found at a path such as `body.type`.',
    header: 'The value of a request header, named in lower case.',
  },
  dedup: {
    id_from: "Where the event's own ID is in the request.",
    ttl_minutes:
      'How long the duplicate check remembers an ID. 10080 minutes is seven days. The run store recognises the ID for as long as its run exists (below).',
    on_missing_id:
      'What to do when the ID is not in the request: carry on without the check, or refuse.',
  },
  step: {
    description: 'What the step is for. Shown to assistants and in the record.',
    execution: 'The kind of step. See [Step kinds](../../concepts/step-kinds.md).',
    use_template:
      'Replaces this entry with the steps of a template. The entry then takes `prefix` and `params` and no other field. See [Services, profiles and context](services-profiles-and-context.md).',
    depends_on: 'Steps that must be settled before this one can run.',
    trigger_rule: 'Which results of the `depends_on` steps let this step run.',
    when: 'The step runs only if every condition is true; otherwise it is skipped.',
    preconditions:
      'Checked when the step is called. If one is false, the step is blocked and can be called again later.',
    uses_service: 'The name of a service from the top-level `services` block to call.',
    service_method: 'Which method of the adapter is called.',
    operation: 'The operation name passed to the adapter.',
    input_map: 'Builds the step input from run parameters and earlier outputs.',
    handler: 'The name of a handler to run.',
    config: 'Fixed settings passed to the handler, or merged into the adapter settings.',
    timeout_seconds: 'The longest one attempt may take, in seconds.',
    retry:
      'Tries the step again after an error marked as retryable; on an agent step under realm agent or realm listen, a model request that failed for a reason another try can fix.',
    idempotent:
      'States that the step is safe to run again. Needed for `retry.on_timeout` and for `realm run reclaim --all`.',
    prompt: 'The task, sent with the step when it becomes the next action.',
    instructions: 'Standing instructions for the step, returned by `get_workflow_protocol`.',
    agent_profile: 'The name of a profile file whose text is given to the agent.',
    input_schema:
      "On an agent step, the shape the answer must have. On an auto step, the shape the step's input must have.",
    output_schema:
      'Also checks the answer. If both schemas are declared, the answer must fit both, and the loader advises keeping one.',
    structured_output:
      'Asks the model provider to hold answers to the schema, under `realm agent`.',
    validation_exhaustion: 'How many refused answers end the step, and what happens then.',
    llm_timeout_seconds: 'The longest one model request may take, under `realm agent`.',
    on_model_failure:
      'What happens to the step when its model request fails, under `realm agent`: see [Agent-step controls](agent-step-controls.md#on_model_failure).',
    remember: 'What the step keeps for later runs of its workflow.',
    tools: 'The tools the model may call, under `realm agent`.',
    max_tool_calls: 'The most tool calls in one run of the step.',
    max_fan_out: 'The most `start_run` and `start_run_batch` tool calls.',
    tool_timeout: 'The longest one tool call may take, in seconds. Requires `tools`.',
    trace_schema: 'The shape of the trace entries an assistant records for the step.',
    trace_validation_mode: 'Whether a trace that does not fit is reported or refused.',
    trust: '`human_confirmed` and `human_reviewed` make the step stop for a person.',
    gate: 'The choices, message, time limit and reminders of the gate.',
    display:
      "How the step's output is shown: `realm agent`'s result line, and the gate's preview on every surface that shows one.",
    abort_unless: 'The run is aborted if any condition is false.',
    abort_message: 'The message recorded when the guard aborts the run.',
    on_outcome: 'The endings after which the step runs.',
  },
};

/** Each shape with its docs row as `description`, ahead of its own keywords; a key with no row is
 *  left as it is. */
function described<K extends string>(
  shapes: Record<K, unknown>,
  rows: Partial<Record<K, string>>,
): Record<K, Schema> {
  const out = {} as Record<K, Schema>;
  for (const key of Object.keys(shapes) as K[]) {
    const row = rows[key];
    out[key] =
      row === undefined
        ? (shapes[key] as Schema)
        : { description: row, ...(shapes[key] as Schema) };
  }
  return out;
}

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
  retry: object(described(RETRY_SHAPES, ROWS.retry)),
  idempotent: flag,
  prompt: text,
  instructions: text,
  agent_profile: text,
  input_schema: jsonSchema,
  output_schema: jsonSchema,
  structured_output: words('structured_output'),
  validation_exhaustion: object(described(EXHAUSTION_SHAPES, ROWS.validation_exhaustion)),
  llm_timeout_seconds: wholeAbove0,
  on_model_failure: words('on_model_failure'),
  // The loader's own block schema, its keywords as they are; only descriptions added.
  remember: {
    ...REMEMBER_JSON_SCHEMA,
    properties: described(REMEMBER_JSON_SCHEMA.properties, ROWS.remember),
  },
  tools: texts,
  max_tool_calls: wholeAbove0,
  max_fan_out: wholeAbove0,
  tool_timeout: wholeAbove0,
  trace_schema: jsonSchema,
  trace_validation_mode: words('trace_validation_mode'),
  trust: words('trust'),
  gate: object(described(GATE_SHAPES, ROWS.gate)),
  display: text,
  abort_unless: conditions,
  abort_message: text,
  on_outcome: {
    anyOf: [words('on_outcome'), { type: 'array', minItems: 1, items: words('on_outcome') }],
  },
} satisfies Record<(typeof KNOWN_STEP_KEYS)[number], Schema>;
const STEP = described(STEP_SHAPES, ROWS.step);

/** The loader's trigger schema, its own keys, a filter condition's and dedup's described (only
 *  descriptions added), with
 *  `filter` widened to the one condition written without `all` that `normalizeTriggerFilter` wraps
 *  before the check. */
function triggerSchema(): Schema {
  const copy = JSON.parse(JSON.stringify(TRIGGER_JSON_SCHEMA)) as {
    properties: Record<string, Schema>;
  };
  const filter = copy.properties['filter'] as {
    properties: { all: { items: { properties: Record<string, Schema> } } };
  };
  const condition = filter.properties.all.items;
  condition.properties = described(condition.properties, ROWS.filter);
  copy.properties['filter'] = { anyOf: [filter, condition] };
  const dedup = copy.properties['dedup'] as {
    oneOf: [Schema, { properties: Record<string, Schema> }];
  };
  dedup.oneOf[1].properties = described(dedup.oneOf[1].properties, ROWS.dedup);
  copy.properties = described(copy.properties, ROWS.trigger);
  return copy;
}

/** The top of the file's keys; `steps` gets its five variants in `workflowSchemaFile`. */
const WORKFLOW_SHAPES = {
  id: text,
  name: text,
  description: text,
  version: { type: 'number' },
  params_schema: jsonSchema,
  protocol: object(described({ quick_start: text, rules: texts }, ROWS.protocol)),
  // The loader's services entry, its `rate_limit` (open there) holding the five numbers the loader
  // checks by hand (the services loop of yaml-loader.ts).
  services: {
    type: 'object',
    additionalProperties: {
      ...SERVICE_ENTRY_JSON_SCHEMA,
      properties: described(
        {
          ...SERVICE_ENTRY_JSON_SCHEMA.properties,
          rate_limit: object(
            described(
              {
                requests_per_second: wholeAbove0,
                burst: wholeAbove0,
                fallback_retry_seconds: above0,
                min_retry_seconds: above0,
                max_retry_seconds: wholeAbove0,
              },
              ROWS.rate_limit,
            ),
          ),
        },
        ROWS.service,
      ),
    },
  },
  // The loader checks only that two servers do not share an id: the entry stays open, its keys the
  // type's primitives, none required.
  mcp_servers: {
    type: 'array',
    items: object(
      described(
        { id: text, transport: text, command: text, args: texts, env: textMap },
        ROWS.mcp_server,
      ),
    ),
  },
  // A template is read only when an entry uses it (#648): its steps are open objects, and `steps`
  // is not required.
  templates: {
    type: 'object',
    additionalProperties: object(
      described(
        {
          params: {
            type: 'object',
            additionalProperties: object({ required: flag, default: text }),
          },
          steps: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              description:
                'A step of the template, written as an ordinary step: see docs/reference/workflow/services-profiles-and-context.md. Realm checks it only when an entry that uses the template is expanded.',
            },
          },
        },
        ROWS.template,
      ),
    ),
  },
  steps: map,
  profiles_dir: text,
  extensions: EXTENSIONS_JSON_SCHEMA,
  workflow_context: {
    type: 'object',
    additionalProperties: object(
      described(
        {
          source: object(described({ path: text }, ROWS.source), { required: ['path'] }),
          description: text,
        },
        ROWS.workflow_context,
      ),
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
    properties[key] = key === 'execution' ? { ...STEP.execution, const: kind } : STEP[key]!;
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
    use_template: STEP.use_template,
    ...described({ prefix: { type: 'string', minLength: 1 }, params: map }, ROWS.reference),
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
  const top = described(WORKFLOW_SHAPES, ROWS.top);
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: "Realm's workflow.yaml",
    description:
      "Realm's workflow file, workflow.yaml: every field, every word list and which keys a step of each kind may carry, built from the lists Realm's loader checks files against. A later release may add fields and words; that release's schema carries them.",
    type: 'object',
    required: ['id', 'name', 'version', 'steps'],
    properties: { ...top, steps: { ...top.steps, additionalProperties: steps } },
    patternProperties: { [extensionKeyPattern()]: {} },
    additionalProperties: false,
    $defs,
  };
}
