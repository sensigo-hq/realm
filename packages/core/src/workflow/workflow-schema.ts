// CP-3a-i: the published JSON Schema of workflow.yaml, `docs/reference/workflow/workflow.schema.json`,
// built from the lists the loader checks files against: the key tables, the consumption registry
// (`prohibitedKeysFor`), the word lists and the four block schemas the loader holds. Beside the key
// tables sits one value shape per authorable key; each shapes table `satisfies` its key list, so a
// known key without a shape fails `tsc`. A shape's keys and words are never stricter than the
// loader's: a refusal the loader makes (a positive integer, a non-empty list) is mirrored, never
// exceeded. Its type is the field's documented type: the loader refuses the same for most fields
// (#651, `field-types.ts`; `id: 5` is refused by both) and still loads a few, such as a
// `gate.choices` that is not a list. Each key's `description` is its row in the docs' field tables,
// word for word (`ROWS`; a test holds them equal). The loader's rules that tie one key to another sit
// beside the shapes (`RULES`), each mirroring one check of the loader and never stricter; a step's
// `execution` picks its variant, so a wrong key or word is named at its place.
// `scripts/generate-workflow-schema.mjs` writes the file from the BUILT module, as `workflowSchemaText`
// serializes it; CP-3a-ii: the internal entry exports both, for `realm workflow schema` and the MCP
// tool `get_workflow_schema`.
import {
  GATE_TRUST_LEVELS,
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
  type WorkflowDefinition,
} from '../types/workflow-definition.js';
import { EXTENSION_KEY_PREFIX, RESERVED_EXTENSION_PREFIX } from './diagnostics.js';
import { REMEMBER_JSON_SCHEMA } from './remember-block.js';
import { NEVER_BESIDE_RECALL, RECALL_JSON_SCHEMA } from './recall-block.js';
import { VERSION_WORDS } from '../engine/programs.js';
import { prohibitedKeysFor } from './step-key-registry.js';
import { EFFORTS } from './step-models.js';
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
  open_runs: wordsOf<NonNullable<WorkflowDefinition['open_runs']>>()(['stay', 'follow']),
  trace_validation_mode: wordsOf<NonNullable<StepDefinition['trace_validation_mode']>>()([
    'warn',
    'enforce',
  ]),
  effort: EFFORTS,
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
/** Looser than the loader, which also refuses a vendor alone and `{{`. */
const modelValue = { type: 'string', pattern: '\\S' };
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
/** These keys present; Ajv's strict mode wants a `properties` stub beside `required` here. */
const needs = (...keys: string[]): Schema => ({
  properties: Object.fromEntries(keys.map((key) => [key, true])),
  required: keys,
});
/** `key` holding `value` (present, and that value) asks for `then`. */
const whenIs = (key: string, value: unknown, then: Schema): Schema => ({
  if: { properties: { [key]: { const: value } }, required: [key] },
  then,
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
    workflow_context:
      'Files whose text any prompt can include. `input_map` can hand a step the text or the place of one.',
    context_wrapper: 'How that text is marked off in a prompt.',
    open_runs: 'Whether open runs stay on their version when you register the workflow again.',
    defaults:
      'What agent steps get that name nothing themselves: the model, and how hard it thinks.',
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
  source: {
    path: 'The file, relative to the workflow file.',
    program: 'In place of a file, a program of the machine: its name, or its full path.',
    version:
      'With `program`, the word that it answers with its version: `--version`, `-version`, `version`, `-V` or `-v`. Without it, Realm never starts the program.',
  },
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
    key: 'One or more named parts, each a path in this run. A part is kept as text, a number as its digits; with a part over 1 KB (1,024 bytes in UTF-8) the step remembers nothing.',
    value: "What to keep, in `input_map`'s form. Without it, the step's output is kept.",
    keep_days: 'How many days to keep each entry, from 1 to 3650.',
  },
  recall: {
    memory:
      "The memory's name: the saving step's `remember.as`. A step in this workflow must save it.",
    key: "The saving step's key names, each with a path in this run. A part is read as text, as `remember` keeps it. Or a list of 2 to 5 such keys: what is saved under any of them comes back as one list, and a key that is missing is left out.",
    within_days: 'How many days to look back, from 1 to 3650.',
    newest_per:
      'The name of one saved field. Of the entries with the same value in it, only the newest comes back. Goes through the newest 500 entries, before `limit`.',
    limit: 'The most entries returned, from 1 to 500. 20 unless set.',
    on_missing_key:
      'What happens when a key part is not there, null or blank; with a list, when every key is missing. `fail`, unless set, stops the step. `empty` returns no entries.',
    reserve:
      'Goes with one key, not a list. Makes this run the only one that may save under it, until it is done with it or `for_days` have passed. The output then says which run may.',
  },
  reserve: {
    for_days: 'How many days one run may hold the key, from 1 to 30.',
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
    input_map:
      'Builds the step input from run parameters, earlier outputs and the files of `workflow_context`.',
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
    model: 'The model that answers this step, under `realm agent`.',
    effort: 'How hard that model is asked to think: `low`, `medium`, `high`, `xhigh` or `max`.',
    on_model_failure:
      'What happens to the step when its model request fails, under `realm agent`: see [Agent-step controls](agent-step-controls.md#on_model_failure).',
    remember: 'What the step keeps for later runs of its workflow.',
    recall: 'What the step looks up of what earlier runs of its workflow saved.',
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
  // The loader's rule: `mode: default` needs `default_output`.
  validation_exhaustion: object(
    described(EXHAUSTION_SHAPES, ROWS.validation_exhaustion),
    whenIs('mode', 'default', needs('default_output')),
  ),
  llm_timeout_seconds: wholeAbove0,
  model: modelValue,
  effort: words('effort'),
  on_model_failure: words('on_model_failure'),
  // The loader's own block schema, its keywords as they are; only descriptions added.
  remember: {
    ...REMEMBER_JSON_SCHEMA,
    properties: described(REMEMBER_JSON_SCHEMA.properties, ROWS.remember),
  },
  recall: {
    ...RECALL_JSON_SCHEMA,
    properties: {
      ...described(RECALL_JSON_SCHEMA.properties, ROWS.recall),
      reserve: {
        description: ROWS.recall.reserve,
        ...RECALL_JSON_SCHEMA.properties.reserve,
        properties: described(RECALL_JSON_SCHEMA.properties.reserve.properties, ROWS.reserve),
      },
    },
  },
  tools: texts,
  max_tool_calls: wholeAbove0,
  max_fan_out: wholeAbove0,
  tool_timeout: wholeAbove0,
  trace_schema: jsonSchema,
  trace_validation_mode: words('trace_validation_mode'),
  trust: words('trust'),
  // The loader's rule: `on_expiry: settle_default` needs `default_choice`.
  gate: object(
    described(GATE_SHAPES, ROWS.gate),
    whenIs('on_expiry', 'settle_default', needs('default_choice')),
  ),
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
          // The loader's rule: `burst` needs `requests_per_second`.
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
            { dependentRequired: { burst: ['requests_per_second'] } },
          ),
        },
        ROWS.service,
      ),
    },
  },
  // The loader's two rules for an entry (#651): it has a `command`, and a `transport` it writes is
  // `stdio`. The entry stays open, and its other keys, `id` among them, are not required.
  mcp_servers: {
    type: 'array',
    items: object(
      described(
        { id: text, transport: { const: 'stdio' }, command: text, args: texts, env: textMap },
        ROWS.mcp_server,
      ),
      { required: ['command'] },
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
          source: object(
            described(
              {
                path: text,
                program: { type: 'string', pattern: '^(/.*|[^/]+)$' },
                version: { enum: VERSION_WORDS },
              },
              ROWS.source,
            ),
            {
              oneOf: [needs('path'), needs('program')],
              dependentRequired: { version: ['program'] },
            },
          ),
          description: text,
        },
        ROWS.workflow_context,
      ),
      { required: ['source'] },
    ),
  },
  context_wrapper: words('context_wrapper'),
  open_runs: words('open_runs'),
  defaults: object(
    { model: modelValue, effort: words('effort') },
    { required: ['model'], additionalProperties: false },
  ),
  trigger: triggerSchema(),
} satisfies Record<(typeof KNOWN_WORKFLOW_KEYS)[number], Schema>;

// The loader's rules that tie one key to another, by step kind (each mirrors one check of yaml-loader.ts).
// Each is as strict as the loader's check and never stricter. A rule whose companion a kind does not
// admit cannot be met there, as the loader refuses it there (`tool_timeout` off agent steps,
// `retry.on_timeout: true` off auto steps); the rule stays, the variant's keys stay.
/** `retry.on_timeout: true` needs `idempotent: true` (both strictly `true`). */
const ON_TIMEOUT = {
  if: {
    properties: {
      retry: {
        type: 'object',
        properties: { on_timeout: { const: true } },
        required: ['on_timeout'],
      },
    },
    required: ['retry'],
  },
  then: { properties: { idempotent: { const: true } }, required: ['idempotent'] },
};
/** `tool_timeout` needs `tools`, a non-empty list. */
const TOOL_TIMEOUT = { properties: { tools: { type: 'array', minItems: 1 } }, required: ['tools'] };
/** A `gate` needs a `trust` that gates (the loader's `gateWithoutTrust`). */
const GATE = { properties: { trust: { enum: [...GATE_TRUST_LEVELS] } }, required: ['trust'] };
const RULES: Record<ExecutionMode, { required?: string[]; trust?: Schema; rules: Schema }> = {
  auto: {
    rules: {
      dependentSchemas: {
        gate: GATE,
        tool_timeout: TOOL_TIMEOUT,
        // `remember` needs `handler` or `uses_service`.
        remember: { anyOf: [needs('handler'), needs('uses_service')] },
        // `recall` only without what else would run and what it has no use for; `instructions` only
        // when the step asks a person.
        recall: {
          properties: Object.fromEntries(
            ['handler', 'uses_service', 'remember', ...NEVER_BESIDE_RECALL].map((k) => [k, false]),
          ),
          anyOf: [{ properties: { instructions: false } }, GATE],
        },
      },
      allOf: [ON_TIMEOUT],
    },
  },
  agent: {
    rules: {
      // `tools` needs `input_schema`.
      dependentRequired: { tools: ['input_schema'] },
      dependentSchemas: {
        gate: GATE,
        tool_timeout: TOOL_TIMEOUT,
        // `tools` only without `handler`.
        tools: { properties: { handler: false } },
      },
      allOf: [
        ON_TIMEOUT,
        // `on_model_failure: default` needs `validation_exhaustion.default_output`.
        whenIs('on_model_failure', 'default', {
          properties: { validation_exhaustion: { type: 'object', ...needs('default_output') } },
          required: ['validation_exhaustion'],
        }),
        // `structured_output: strict` needs `output_schema` or `input_schema` (the eligibility
        // check's `no_schema`).
        whenIs('structured_output', 'strict', {
          anyOf: [needs('output_schema'), needs('input_schema')],
        }),
        // A `default_output` taken by `on_model_failure: default` or
        // `validation_exhaustion.mode: default` needs `output_schema`.
        {
          if: {
            anyOf: [
              {
                properties: { on_model_failure: { const: 'default' } },
                required: ['on_model_failure'],
              },
              {
                properties: {
                  validation_exhaustion: {
                    type: 'object',
                    properties: { mode: { const: 'default' } },
                    required: ['mode'],
                  },
                },
                required: ['validation_exhaustion'],
              },
            ],
            properties: { validation_exhaustion: { type: 'object', ...needs('default_output') } },
            required: ['validation_exhaustion'],
          },
          then: needs('output_schema'),
        },
      ],
    },
  },
  // A guard needs `abort_unless`.
  guard: {
    required: ['abort_unless'],
    rules: { dependentSchemas: { tool_timeout: TOOL_TIMEOUT }, allOf: [ON_TIMEOUT] },
  },
  // A finalizer needs `handler` and `on_outcome`, and its `trust` is `auto`.
  finalizer: {
    required: ['handler', 'on_outcome'],
    trust: { const: 'auto' },
    rules: { dependentSchemas: { tool_timeout: TOOL_TIMEOUT } },
  },
};

/** One closed variant per execution kind: the step keys minus those the registry prohibits on the
 *  kind, and the kind's rules; `use_template` lives on the template reference only. */
function stepVariant(kind: ExecutionMode): Schema {
  const prohibited = new Set<string>(prohibitedKeysFor(kind));
  const { required = [], trust, rules } = RULES[kind];
  const properties: Record<string, Schema> = {};
  for (const key of KNOWN_STEP_KEYS) {
    if (prohibited.has(key) || key === 'use_template') continue;
    properties[key] =
      key === 'execution'
        ? { ...STEP.execution, const: kind }
        : key === 'trust' && trust !== undefined
          ? { ...STEP.trust, ...trust }
          : STEP[key]!;
  }
  return {
    type: 'object',
    properties,
    required: ['description', 'execution', ...required],
    additionalProperties: false,
    ...rules,
  };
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

/**
 * The whole file: the schema of `workflow.yaml`, as `npm run docs:schema` writes it.
 * @internal
 */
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
  // A step carrying `use_template` is the template reference whatever else it carries (the
  // expander drops the rest); otherwise its `execution` picks its variant, so an error names the
  // wrong key or word at its own place instead of every variant it did not match.
  const steps = {
    type: 'object',
    if: needs('use_template'),
    then: TEMPLATE_REFERENCE,
    else: {
      properties: { execution: words('execution') },
      required: ['execution'],
      allOf: EXECUTION_KINDS.map((kind) => whenIs('execution', kind, stepVariant(kind))),
    },
  };
  const rules = [
    // The loader's rule: a step (not a template reference) with a non-empty `tools` list needs
    // `mcp_servers` at the top of the file.
    {
      if: {
        properties: {
          steps: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              anyOf: [
                needs('use_template'),
                {
                  not: {
                    properties: { tools: { type: 'array', minItems: 1 } },
                    required: ['tools'],
                  },
                },
              ],
            },
          },
        },
      },
      else: needs('mcp_servers'),
    },
    // The loader's rule: `trigger.result_map` only with `auth.mode: shared_secret`; beside the
    // loader's trigger schema, which it leaves as it is.
    {
      if: {
        properties: {
          trigger: {
            type: 'object',
            properties: { result_map: { type: 'object' } },
            required: ['result_map'],
          },
        },
        required: ['trigger'],
      },
      then: {
        properties: {
          trigger: {
            type: 'object',
            properties: {
              auth: { type: 'object', properties: { mode: { const: 'shared_secret' } } },
            },
          },
        },
      },
    },
  ];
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
    allOf: rules,
    $defs,
  };
}

/**
 * CP-3a-ii: the file's text — {@link workflowSchemaFile} at two-space indent with a final newline, the
 * one serialization `scripts/generate-workflow-schema.mjs` writes and `realm workflow schema` prints,
 * so the command's output and the committed file are the same bytes at the same commit.
 * @internal
 */
export function workflowSchemaText(): string {
  return `${JSON.stringify(workflowSchemaFile(), null, 2)}\n`;
}
