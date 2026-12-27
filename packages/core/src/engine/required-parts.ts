// required-parts.ts — issue #719: the admission table's `required_parts` row. What each engine entry
// needs from the parts its host hands it — present, and of the right type — in ONE entry-keyed
// table (the `ENTRY_CALLERS` precedent), checked before anything is read or written. Content is
// tier 2's (a string is never checked for emptiness here); this row checks presence and type only.
import { WorkflowError } from '../types/workflow-error.js';
import {
  CLAIMABLE_ERROR_CLASSES,
  OUTPUT_SOURCES,
  PRINCIPAL_ABSENCES,
  STOP_REASONS,
} from '../types/run-record.js';
import { capText } from '../utils/redaction.js';
import type { SealDoor } from '../types/run-record.js';
import type { abandonRun } from './abandon-run.js';
import {
  runRecordFieldProblems,
  runRecordProblemClause,
  type RunRecordFieldProblem,
} from '../types/run-record-shape.js';
import { callsHostDispatcher } from './output-source.js';
import { PARTIES } from './ways.js';
import { principalOf } from './answer-facts.js';
import type { StepDefinition } from '../types/workflow-definition.js';
import type { EngineEntry as Entry } from '../admission.js';
import type {
  ExecuteStepOptions,
  ExecuteChainOptions,
  ExecuteEngineStepOptions,
  AdvanceRunOptions,
  SubmitGateOptions,
} from './execution-loop.js';
import type { ReclaimStepOptions, TakeBackStepOptions } from './reclaim-step.js';
import type { ClaimStepForDriveOptions, ReleaseDriveClaimOptions } from './drive-claim.js';
import type { getWorkflowForRun } from '../workflow/registrar.js';
import type { ExtensionRegistry } from '../extensions/registry.js';

/** What a part must be. Each kind has one test and one phrase. */
type PartKind =
  | 'object'
  | 'string'
  | 'function'
  | 'boolean'
  | 'array'
  | 'given'
  | 'run'
  | 'output_source'
  | 'registry'
  | 'party'
  // #627 W (correction 1, C1): a principal the total reader reads, and a route that names one.
  | 'principal'
  | 'route'
  // #922: the literal `true` (`reclaimStep`'s `force`).
  | 'true'
  // #625 PR-2b, the actor unit: the doors `abandonRun` itself ends a run through.
  | 'abandon_door'
  // gap 2, unit (ii-a): `executeChain`'s `modelFailure` members.
  | 'model_failure_kind'
  | 'stop_reason'
  | 'positive_whole'
  | 'claimable_class'
  | 'status';

/**
 * #625 PR-2b, the actor unit: the doors `abandonRun` ends a run through (`actor.door`). The list
 * and `abandonRun`'s own door union are one set, checked both ways (#1280's correction): the
 * `satisfies` keeps every member inside the union (and inside `SealDoor`), and the check below fails
 * `tsc` when the union gains a door the list does not name. The union stays written out in
 * `abandonRun`, so its published signature reads as the doors themselves.
 */
const ABANDON_DOORS = ['realm_run_abandon', 'abandon_run'] as const satisfies readonly (SealDoor &
  NonNullable<AbandonActor['door']>)[];
const _abandonDoorsExhaustive: [
  Exclude<NonNullable<AbandonActor['door']>, (typeof ABANDON_DOORS)[number]>,
] extends [never]
  ? true
  : never = true;
void _abandonDoorsExhaustive;

/**
 * Gap 2, unit (ii-a): the kinds of failure that take a step's failure path, and the stop reasons each
 * admits (`ExecuteChainOptions.modelFailure`): a transient failure Realm's retry gave up on, did not
 * retry, or never retried (no `retry`); a permanent failure, which is never retried.
 */
const MODEL_FAILURE_PAIRS: Readonly<Record<'transient' | 'permanent', readonly string[]>> = {
  transient: ['attempts', 'total_timeout', 'non_retryable', 'no_retry_policy'],
  permanent: ['non_retryable'],
};
const MODEL_FAILURE_PATH_KINDS = Object.keys(MODEL_FAILURE_PAIRS) as ('transient' | 'permanent')[];

const isWhole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);

const EXPECTED: Record<PartKind, string> = {
  object: 'an object',
  string: 'a string',
  function: 'a function',
  boolean: 'a boolean',
  array: 'an array',
  given: 'present and not null',
  run: 'a run record',
  output_source: `one of ${OUTPUT_SOURCES.join(', ')}`,
  registry: 'an extension registry',
  // issue #729 (the Q3 unit): the party a door hands in with its call (`ExecuteStepOptions.party`).
  party: `one of ${PARTIES.join(', ')}`,
  // Correction 2 (3.6): the absences by name, from the record's own closed list.
  principal: `a principal: { kind: 'api_key', id: <a non-empty string> }, { kind: 'shared_token' } or { absent: <one of: ${PRINCIPAL_ABSENCES.join(', ')}> }`,
  route: 'a non-empty string',
  true: 'true',
  abandon_door: `one of ${ABANDON_DOORS.join(', ')}`,
  model_failure_kind: `one of ${MODEL_FAILURE_PATH_KINDS.join(', ')}`,
  stop_reason: `one of ${STOP_REASONS.join(', ')}`,
  positive_whole: 'a whole number above 0',
  claimable_class: `one of ${CLAIMABLE_ERROR_CLASSES.join(', ')}`,
  status: 'a whole number or null',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * issue #719 (C4): a value's time when it is a `Date` — read through `Date`'s own method, so it is
 * a brand check (a `Date` from another realm is one; `Object.create(Date.prototype)` is not) and
 * never throws.
 */
function timeOf(value: unknown): number | undefined {
  try {
    return Date.prototype.getTime.call(value as Date);
  } catch {
    return undefined;
  }
}

/** issue #719 (C4, F3): the methods the engine calls on a host's registry — `getHandler` (a
 *  handler step, a finalizer), `getAdapter` and `getOrCreateRateLimiter` (a service step), `has`
 *  (a capability requirement, the owed view). Derived from the engine's calls; each is a member of
 *  `ExtensionRegistry`. */
const REGISTRY_METHODS = [
  'getHandler',
  'getAdapter',
  'getOrCreateRateLimiter',
  'has',
] as const satisfies readonly (keyof ExtensionRegistry)[];

/** issue #719 (C4, F3): an extension registry is an object on which each method the engine calls
 *  ({@link REGISTRY_METHODS}) is a function. */
function isExtensionRegistry(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  try {
    return REGISTRY_METHODS.every((m) => typeof value[m] === 'function');
  } catch {
    return false;
  }
}

function holds(kind: PartKind, value: unknown): boolean {
  switch (kind) {
    case 'object':
      return isPlainObject(value);
    case 'string':
      return typeof value === 'string';
    case 'function':
      return typeof value === 'function';
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'given':
      return value !== undefined && value !== null;
    case 'run':
      return isPlainObject(value) && runRecordFieldProblems(value).length === 0;
    case 'output_source':
      return (OUTPUT_SOURCES as readonly unknown[]).includes(value);
    case 'registry':
      return isExtensionRegistry(value);
    case 'party':
      return (PARTIES as readonly unknown[]).includes(value);
    case 'principal':
      return principalOf({ principal: value } as never) !== undefined;
    case 'route':
      return typeof value === 'string' && value.length > 0;
    case 'true':
      return value === true;
    case 'abandon_door':
      return (ABANDON_DOORS as readonly unknown[]).includes(value);
    case 'model_failure_kind':
      return (MODEL_FAILURE_PATH_KINDS as readonly unknown[]).includes(value);
    case 'stop_reason':
      return (STOP_REASONS as readonly unknown[]).includes(value);
    case 'positive_whole':
      return isWhole(value) && value > 0;
    case 'claimable_class':
      return (CLAIMABLE_ERROR_CLASSES as readonly unknown[]).includes(value);
    case 'status':
      return value === null || (isWhole(value) && value >= 0);
  }
}

/** A value's type as a word — never the value itself (an option can be a secret). */
export function givenTypeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const time = timeOf(value);
  if (time !== undefined) return Number.isFinite(time) ? 'Date' : 'Date (invalid)';
  return typeof value;
}

interface PartRule {
  /** The parameter, then the member path inside it (`['options', 'runId']`). */
  readonly path: readonly string[];
  readonly kind: PartKind;
  /** `false`: checked only when present (`undefined` is absent; `null` is present, and refused).
   *  A function: required exactly when it holds (the dispatcher's step-kind condition), and
   *  checked whenever present. */
  readonly required: boolean | ((parts: Record<string, unknown>) => boolean);
}

const need = (kind: PartKind, ...path: string[]): PartRule => ({ path, kind, required: true });
const typed = (kind: PartKind, ...path: string[]): PartRule => ({ path, kind, required: false });

/**
 * issue #719 (R1): the dispatcher is required exactly when `command` names a step Realm calls the
 * host's dispatcher for — judged only when the definition's steps are an object, `command` is a
 * string and the definition has that step; otherwise it is unjudged and today's unknown-step reply
 * answers.
 */
function needsDispatcher(parts: Record<string, unknown>): boolean {
  const definition = parts['definition'];
  const options = parts['options'];
  if (!isPlainObject(definition) || !isPlainObject(options)) return false;
  const steps = definition['steps'];
  const command = options['command'];
  if (!isPlainObject(steps) || typeof command !== 'string') return false;
  if (!Object.hasOwn(steps, command)) return false;
  return callsHostDispatcher(steps[command] as StepDefinition);
}

/** issue #719 (C4): a rule required when `required(parts)` holds, and type-checked whenever
 *  present. */
const needWhen = (
  required: (parts: Record<string, unknown>) => boolean,
  kind: PartKind,
  ...path: string[]
): PartRule => ({ path, kind, required });

/** #922: a `reclaimStep` call passing `definition` or `claimed_at`, which only the judge reads. */
function passesJudgedMember(parts: Record<string, unknown>): boolean {
  const options = parts['options'];
  return (
    isPlainObject(options) &&
    (options['definition'] !== undefined || options['claimed_at'] !== undefined)
  );
}

const DEFINITION: readonly PartRule[] = [
  need('object', 'definition'),
  need('object', 'definition', 'steps'),
];

/** `executeStep` and `executeChain` share these; `outputSource` is `executeStep`'s alone. */
const STEP_PARTS: readonly PartRule[] = [
  ...DEFINITION,
  need('object', 'options'),
  need('string', 'options', 'runId'),
  need('string', 'options', 'command'),
  need('given', 'options', 'input'),
  needWhen(needsDispatcher, 'function', 'options', 'dispatcher'),
  typed('registry', 'options', 'registry'),
  typed('object', 'options', 'stepMeta'),
  typed('array', 'options', 'trace'),
  typed('object', 'options', 'traceBufferStore'),
  typed('string', 'options', 'writerNonce'),
  // issue #729 (the Q3 unit): the door's party, checked when present — a closed vocabulary.
  typed('party', 'options', 'party'),
  // #729 PR-4: the host's disclosure set, which a gate this call opens mints its question with.
  typed('object', 'options', 'disclosure'),
];

/**
 * issue #719 — each entry's parts: what is required, and what is typed when present (R3, C4,
 * derived from each entry's options type: every typed optional member except `driver` and
 * `caller`, which earlier rows of the table check — `registry`'s earlier row refuses only a
 * registry of another realm release, so its type is checked here). Order is the order the defects
 * are named in; a member that is not an option of the entry follows them ({@link OPTION_MEMBERS}).
 */
export const REQUIRED_PARTS: Readonly<Record<Entry, readonly PartRule[]>> = {
  executeStep: [...STEP_PARTS, typed('output_source', 'options', 'outputSource')],
  // #729 CW-2b: `heldClaim`, when given, an object whose `hold` has an `id` string and a `close`
  // function (each member checked only when its container is an object).
  executeChain: [
    ...STEP_PARTS,
    typed('object', 'options', 'heldClaim'),
    need('object', 'options', 'heldClaim', 'hold'),
    need('string', 'options', 'heldClaim', 'hold', 'id'),
    need('function', 'options', 'heldClaim', 'hold', 'close'),
    // #625 A1a: the loop's callbacks, as `advanceRun` takes them.
    typed('function', 'options', 'onStep'),
    typed('function', 'options', 'onTaken'),
    typed('function', 'options', 'onNotRecorded'),
    typed('function', 'options', 'onGuard'),
    // gap 2, unit (ii-a): `modelFailure`, when given, an object of these members; the checks across
    // its members and the step follow the table (`modelFailureDefects`).
    typed('object', 'options', 'modelFailure'),
    need('model_failure_kind', 'options', 'modelFailure', 'kind'),
    need('stop_reason', 'options', 'modelFailure', 'stop_reason'),
    need('string', 'options', 'modelFailure', 'message'),
    need('positive_whole', 'options', 'modelFailure', 'attempt'),
    need('claimable_class', 'options', 'modelFailure', 'error_class'),
    need('status', 'options', 'modelFailure', 'status'),
    typed('positive_whole', 'options', 'modelFailure', 'attempts_sdk'),
  ],
  executeEngineStep: [
    ...DEFINITION,
    need('object', 'options'),
    need('string', 'options', 'runId'),
    need('string', 'options', 'step'),
    need('run', 'options', 'run'),
    typed('registry', 'options', 'registry'),
    typed('object', 'options', 'traceBufferStore'),
    typed('object', 'options', 'disclosure'),
  ],
  advanceRun: [
    ...DEFINITION,
    need('object', 'options'),
    need('string', 'options', 'runId'),
    typed('registry', 'options', 'registry'),
    typed('object', 'options', 'traceBufferStore'),
    typed('string', 'options', 'command'),
    typed('function', 'options', 'onStep'),
    typed('function', 'options', 'onTaken'),
    typed('function', 'options', 'onNotRecorded'),
    typed('function', 'options', 'onGuard'),
    typed('function', 'options', 'onExpiry'),
    typed('object', 'options', 'disclosure'),
  ],
  submitHumanResponse: [
    ...DEFINITION,
    need('object', 'options'),
    need('string', 'options', 'runId'),
    need('string', 'options', 'gateId'),
    need('string', 'options', 'choice'),
    typed('registry', 'options', 'registry'),
    typed('string', 'options', 'respondedBy'),
    typed('string', 'options', 'claimToken'),
    // #627 W (§5.8): the door's route, the form's evidence, the principal, the fallback's prompt.
    typed('route', 'options', 'route'),
    typed('object', 'options', 'shown'),
    typed('principal', 'options', 'principal'),
    typed('boolean', 'options', 'clientPromptRequested'),
    // The filter-mask fix (Amendment 1): the door's set, for the reply's ways.
    typed('object', 'options', 'disclosure'),
    // #603 A3a: the account the door says sent the answer, and the project's answerers.
    typed('object', 'options', 'channelEvidence'),
    need('string', 'options', 'channelEvidence', 'user'),
    typed('array', 'options', 'channelEvidence', 'forms'),
    typed('string', 'options', 'channelEvidence', 'team'),
    typed('string', 'options', 'channelEvidence', 'ts'),
    typed('string', 'options', 'channelEvidence', 'thread_ts'),
    typed('array', 'options', 'projectAnswerers'),
    // #625 PR-2b A2a: the carry-on's trace buffer store, and the call's time.
    typed('object', 'options', 'traceBufferStore'),
    typed('object', 'options', 'budget'),
    need('function', 'options', 'budget', 'remainingMs'),
  ],
  // #625 PR-2b, the actor unit: `actor.by` is the `driver_shape` row's too (handed as `driver`); its
  // door is abandon's own, and it has no other member (OPTION_MEMBERS).
  abandonRun: [
    need('string', 'runId'),
    typed('string', 'reason'),
    typed('object', 'actor'),
    need('object', 'actor', 'by'),
    typed('abandon_door', 'actor', 'door'),
  ],
  drainFinalizers: [...DEFINITION, typed('registry', 'registry'), need('string', 'runId')],
  getWorkflowForRun: [
    need('run', 'run'),
    need('object', 'opts'),
    need('string', 'opts', 'retryVerb'),
    need('string', 'opts', 'verb'),
    typed('boolean', 'opts', 'terminalOk'),
  ],
  reclaimStep: [
    need('string', 'runId'),
    need('string', 'stepName'),
    typed('object', 'options'),
    typed('object', 'options', 'traceBufferStore'),
    // #922: the judged call's members (`@beta`). `force` is required when `definition` or
    // `claimed_at` is passed, and is `true` whenever present; a definition carries its steps.
    typed('object', 'options', 'definition'),
    need('object', 'options', 'definition', 'steps'),
    needWhen(passesJudgedMember, 'true', 'options', 'force'),
    typed('string', 'options', 'claimed_at'),
  ],
  // #729, the claim window (CW-2a): `driver` is the `driver_shape` row's, as for every entry.
  claimStepForDrive: [
    need('string', 'runId'),
    need('string', 'stepName'),
    need('object', 'options'),
    need('object', 'options', 'definition'),
    need('object', 'options', 'definition', 'steps'),
    need('registry', 'options', 'registry'),
  ],
  releaseDriveClaim: [
    need('string', 'runId'),
    need('string', 'stepName'),
    need('object', 'options'),
    need('object', 'options', 'definition'),
    need('object', 'options', 'definition', 'steps'),
    need('object', 'options', 'hold'),
    need('string', 'options', 'hold', 'id'),
    need('function', 'options', 'hold', 'close'),
    typed('array', 'options', 'evidence'),
  ],
  // #729, the claim window (CW-3b): `drivenBy` is the `driver_shape` row's too (handed as `driver`).
  takeBackStep: [
    need('string', 'runId'),
    need('string', 'stepName'),
    need('object', 'options'),
    need('string', 'options', 'expectToken'),
    need('object', 'options', 'drivenBy'),
    typed('object', 'options', 'traceBufferStore'),
  ],
};

/**
 * `true` exactly when the list `L` holds every key of `T` (with `satisfies`, which keeps every
 * member of `L` inside `keyof T`, the list equals `keyof T`): a member added to an options type
 * fails `tsc` here until its entry's list names it.
 */
type ListsEveryKey<T, L extends readonly PropertyKey[]> = [Exclude<keyof T, L[number]>] extends [
  never,
]
  ? true
  : never;

const EXECUTE_STEP_MEMBERS = [
  'runId',
  'command',
  'input',
  'dispatcher',
  'registry',
  'stepMeta',
  'trace',
  'traceBufferStore',
  'writerNonce',
  'driver',
  'outputSource',
  'caller',
  'party',
  'disclosure',
] as const satisfies readonly (keyof ExecuteStepOptions)[];
const EXECUTE_CHAIN_MEMBERS = [
  'runId',
  'command',
  'input',
  'dispatcher',
  'registry',
  'stepMeta',
  'trace',
  'traceBufferStore',
  'writerNonce',
  'driver',
  'caller',
  'party',
  'disclosure',
  'heldClaim',
  'onStep',
  'onTaken',
  'onNotRecorded',
  'onGuard',
  'modelFailure',
] as const satisfies readonly (keyof ExecuteChainOptions)[];
const EXECUTE_ENGINE_STEP_MEMBERS = [
  'runId',
  'step',
  'run',
  'registry',
  'traceBufferStore',
  'driver',
  'caller',
  'disclosure',
] as const satisfies readonly (keyof ExecuteEngineStepOptions)[];
const ADVANCE_RUN_MEMBERS = [
  'runId',
  'registry',
  'traceBufferStore',
  'driver',
  'onStep',
  'onTaken',
  'onNotRecorded',
  'onGuard',
  'caller',
  'command',
  'onExpiry',
  'disclosure',
] as const satisfies readonly (keyof AdvanceRunOptions)[];
/**
 * #627 W (§5.8): `route`, `shown`, `principal`, `clientPromptRequested` are W's. Skew: an embedder
 * bundle that passes one of them to a core older than W is refused with `VALIDATION_OPTION_INVALID`
 * (an unknown member) before anything is read — upgrade core with the door that passes them.
 */
const SUBMIT_HUMAN_RESPONSE_MEMBERS = [
  'runId',
  'gateId',
  'choice',
  'registry',
  'respondedBy',
  'claimToken',
  'driver',
  'caller',
  'route',
  'shown',
  'principal',
  'clientPromptRequested',
  'disclosure',
  'channelEvidence',
  'projectAnswerers',
  'traceBufferStore',
  'budget',
] as const satisfies readonly (keyof SubmitGateOptions)[];
const GET_WORKFLOW_FOR_RUN_MEMBERS = [
  'retryVerb',
  'verb',
  'terminalOk',
] as const satisfies readonly (keyof Parameters<typeof getWorkflowForRun>[2])[];
const RECLAIM_STEP_MEMBERS = [
  'traceBufferStore',
  'definition',
  'force',
  'claimed_at',
] as const satisfies readonly (keyof ReclaimStepOptions)[];
const CLAIM_STEP_FOR_DRIVE_MEMBERS = [
  'definition',
  'registry',
  'driver',
] as const satisfies readonly (keyof ClaimStepForDriveOptions)[];
const RELEASE_DRIVE_CLAIM_MEMBERS = [
  'definition',
  'hold',
  'evidence',
] as const satisfies readonly (keyof ReleaseDriveClaimOptions)[];

type AbandonActor = NonNullable<Parameters<typeof abandonRun>[3]>;
const ABANDON_ACTOR_MEMBERS = ['by', 'door'] as const satisfies readonly (keyof AbandonActor)[];

const TAKE_BACK_STEP_MEMBERS = [
  'expectToken',
  'drivenBy',
  'definition',
  'traceBufferStore',
] as const satisfies readonly (keyof TakeBackStepOptions)[];

const _membersExhaustive: [
  ListsEveryKey<ExecuteStepOptions, typeof EXECUTE_STEP_MEMBERS>,
  ListsEveryKey<ExecuteChainOptions, typeof EXECUTE_CHAIN_MEMBERS>,
  ListsEveryKey<ExecuteEngineStepOptions, typeof EXECUTE_ENGINE_STEP_MEMBERS>,
  ListsEveryKey<AdvanceRunOptions, typeof ADVANCE_RUN_MEMBERS>,
  ListsEveryKey<SubmitGateOptions, typeof SUBMIT_HUMAN_RESPONSE_MEMBERS>,
  ListsEveryKey<Parameters<typeof getWorkflowForRun>[2], typeof GET_WORKFLOW_FOR_RUN_MEMBERS>,
  ListsEveryKey<ReclaimStepOptions, typeof RECLAIM_STEP_MEMBERS>,
  ListsEveryKey<ClaimStepForDriveOptions, typeof CLAIM_STEP_FOR_DRIVE_MEMBERS>,
  ListsEveryKey<ReleaseDriveClaimOptions, typeof RELEASE_DRIVE_CLAIM_MEMBERS>,
  ListsEveryKey<TakeBackStepOptions, typeof TAKE_BACK_STEP_MEMBERS>,
  ListsEveryKey<AbandonActor, typeof ABANDON_ACTOR_MEMBERS>,
] = [true, true, true, true, true, true, true, true, true, true, true];
void _membersExhaustive;

/**
 * issue #719 (C4, R18 — no shim): the members each entry's options object may carry, derived from
 * its options type (one list per entry, each checked against `keyof` that type above). Any other
 * own enumerable key is refused as "not an option of <entry>" — so an options object written for
 * another release (0.46.0's `advanceRun({ dispatcher, input, … })`) is refused, not silently
 * ignored. The entries that take no options object have no list.
 */
export const OPTION_MEMBERS: Readonly<
  Partial<Record<Entry, { readonly container: string; readonly members: readonly string[] }>>
> = {
  executeStep: { container: 'options', members: EXECUTE_STEP_MEMBERS },
  executeChain: { container: 'options', members: EXECUTE_CHAIN_MEMBERS },
  executeEngineStep: { container: 'options', members: EXECUTE_ENGINE_STEP_MEMBERS },
  advanceRun: { container: 'options', members: ADVANCE_RUN_MEMBERS },
  submitHumanResponse: { container: 'options', members: SUBMIT_HUMAN_RESPONSE_MEMBERS },
  getWorkflowForRun: { container: 'opts', members: GET_WORKFLOW_FOR_RUN_MEMBERS },
  reclaimStep: { container: 'options', members: RECLAIM_STEP_MEMBERS },
  claimStepForDrive: { container: 'options', members: CLAIM_STEP_FOR_DRIVE_MEMBERS },
  releaseDriveClaim: { container: 'options', members: RELEASE_DRIVE_CLAIM_MEMBERS },
  takeBackStep: { container: 'options', members: TAKE_BACK_STEP_MEMBERS },
  abandonRun: { container: 'actor', members: ABANDON_ACTOR_MEMBERS },
};

/** One defect, as the error's details name it: names and type words only. */
export interface InvalidPart {
  option: string;
  expected: string;
  given_type: string;
  fields?: RunRecordFieldProblem[];
  /** Gap 2, unit (ii-a): what the sentence says in place of `(got <type>)`, when the type is not why. */
  because?: string;
}

/**
 * The value at `path`, or `skip` when a container on the way is not an object (that container's
 * own rule names it — a missing container is reported alone, without its members).
 */
function valueAt(
  parts: Record<string, unknown>,
  path: readonly string[],
): { value: unknown } | 'skip' {
  let value: unknown = parts[path[0]!];
  for (const key of path.slice(1)) {
    if (!isPlainObject(value)) return 'skip';
    value = value[key];
  }
  return { value };
}

/** The `expected` phrase of a member that is not an option of the entry. */
const notAnOption = (entry: Entry): string => `not an option of ${entry}`;

/**
 * Every defect of `parts` against the entry's rules, in table order, then every member of its
 * options object that is not an option of the entry, in the object's key order.
 */
export function invalidParts(entry: Entry, parts: Record<string, unknown>): InvalidPart[] {
  const invalid: InvalidPart[] = [];
  for (const rule of REQUIRED_PARTS[entry]) {
    const at = valueAt(parts, rule.path);
    if (at === 'skip') continue;
    const { value } = at;
    const required = typeof rule.required === 'function' ? rule.required(parts) : rule.required;
    if (!required && value === undefined) continue;
    if (holds(rule.kind, value)) continue;
    const fields =
      rule.kind === 'run' && isPlainObject(value) ? runRecordFieldProblems(value) : undefined;
    invalid.push({
      option: rule.path.join('.'),
      expected: EXPECTED[rule.kind],
      given_type: givenTypeOf(value),
      ...(fields !== undefined ? { fields } : {}),
    });
  }
  if (entry === 'executeChain') invalid.push(...modelFailureDefects(parts));
  const options = OPTION_MEMBERS[entry];
  const container = options !== undefined ? parts[options.container] : undefined;
  if (options !== undefined && isPlainObject(container)) {
    for (const key of Object.keys(container)) {
      if (options.members.includes(key)) continue;
      invalid.push({
        option: `${options.container}.${key}`,
        expected: notAnOption(entry),
        given_type: givenTypeOf(container[key]),
      });
    }
  }
  return invalid;
}

/** `a` or `an`, as the word that follows it needs. */
const article = (word: string): string => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`);

/**
 * Gap 2, unit (ii-a): `executeChain`'s `modelFailure` checks that read more than one member, after
 * the table's: the pair of `kind` and `stop_reason` (judged once both hold their types), the step
 * the call names (judged as `needsDispatcher` judges it: only when the definition has that step), and
 * an empty `input` (a failed model request has no answer).
 */
function modelFailureDefects(parts: Record<string, unknown>): InvalidPart[] {
  const options = parts['options'];
  if (!isPlainObject(options)) return [];
  const failure = options['modelFailure'];
  if (!isPlainObject(failure)) return [];
  const invalid: InvalidPart[] = [];
  const kind = failure['kind'];
  const stopReason = failure['stop_reason'];
  if (
    holds('model_failure_kind', kind) &&
    holds('stop_reason', stopReason) &&
    !MODEL_FAILURE_PAIRS[kind as 'transient' | 'permanent'].includes(stopReason as string)
  ) {
    invalid.push({
      option: 'options.modelFailure.stop_reason',
      expected:
        'attempts, total_timeout, non_retryable or no_retry_policy when kind is transient, and ' +
        'non_retryable when kind is permanent',
      given_type: givenTypeOf(stopReason),
    });
  }
  const definition = parts['definition'];
  const steps = isPlainObject(definition) ? definition['steps'] : undefined;
  const command = options['command'];
  if (isPlainObject(steps) && typeof command === 'string' && Object.hasOwn(steps, command)) {
    const step = steps[command];
    const execution = isPlainObject(step) ? step['execution'] : undefined;
    if (execution !== 'agent') {
      invalid.push({
        option: 'options.modelFailure',
        expected: 'given only for an agent step',
        given_type: givenTypeOf(failure),
        because:
          typeof execution === 'string' && ['auto', 'guard', 'finalizer'].includes(execution)
            ? `'${capText(command)}' is ${article(execution)} step`
            : `'${capText(command)}' is not an agent step`,
      });
    } else {
      // Gap 2, unit (ii-b2), rule 10: the member only for a step that opted in, and a stop reason
      // the step's `retry` does not contradict (judged only on a pair the check above admits).
      const name = capText(command);
      const declared = isPlainObject(step) ? step : {};
      const onModelFailure = declared['on_model_failure'];
      if (onModelFailure !== 'fail' && onModelFailure !== 'default') {
        invalid.push({
          option: 'options.modelFailure',
          expected: 'given only for a step that declares on_model_failure: fail or default',
          given_type: givenTypeOf(failure),
          because: `'${name}' does not`,
        });
      }
      // Gap 2, unit (iii): a `default` step completes with its default answer, which a library
      // caller that skipped the loader may not have declared.
      const exhaustion = declared['validation_exhaustion'];
      if (
        onModelFailure === 'default' &&
        (!isPlainObject(exhaustion) ||
          exhaustion['default_output'] === undefined ||
          exhaustion['default_output'] === null)
      ) {
        invalid.push({
          option: 'options.modelFailure',
          expected:
            'given for a step with on_model_failure: default only when it declares ' +
            'validation_exhaustion.default_output',
          given_type: givenTypeOf(failure),
          because: `'${name}' declares none`,
        });
      }
      const pairAdmitted =
        holds('model_failure_kind', kind) &&
        holds('stop_reason', stopReason) &&
        MODEL_FAILURE_PAIRS[kind as 'transient' | 'permanent'].includes(stopReason as string);
      const declaresRetry = declared['retry'] !== undefined && declared['retry'] !== null;
      if (
        pairAdmitted &&
        !declaresRetry &&
        (stopReason === 'attempts' || stopReason === 'total_timeout')
      ) {
        invalid.push({
          option: 'options.modelFailure.stop_reason',
          expected: 'non_retryable or no_retry_policy for a step that declares no retry',
          given_type: givenTypeOf(stopReason),
          because: `'${name}' declares none; '${stopReason}' says its retry used up its tries or its time`,
        });
      }
      if (pairAdmitted && declaresRetry && stopReason === 'no_retry_policy') {
        invalid.push({
          option: 'options.modelFailure.stop_reason',
          expected: 'attempts, total_timeout or non_retryable for a step that declares retry',
          given_type: givenTypeOf(stopReason),
          because: `'${name}' declares one; 'no_retry_policy' says it has none`,
        });
      }
    }
  }
  const input = options['input'];
  // A missing or null `input` is the table's own refusal.
  if (
    input !== undefined &&
    input !== null &&
    !(isPlainObject(input) && Object.keys(input).length === 0)
  ) {
    invalid.push({
      option: 'options.input',
      expected:
        'an empty object when options.modelFailure is given: a failed model request has no answer',
      given_type: givenTypeOf(input),
    });
  }
  return invalid;
}

function clause(p: InvalidPart): string {
  if (p.because !== undefined) return `${p.option} must be ${p.expected} (${p.because})`;
  if (p.expected.startsWith('not an option of ')) {
    return `${p.option} is ${p.expected} (got ${p.given_type})`;
  }
  const base = `${p.option} must be ${p.expected} (got ${p.given_type})`;
  return p.fields === undefined
    ? base
    : `${base} (${p.fields.map(runRecordProblemClause).join('; ')})`;
}

/**
 * The `required_parts` row's check (issue #719): every defect of the parts at once, as one
 * `VALIDATION_OPTION_INVALID` thrown before anything is read or written. `parts` absent: nothing to
 * check (an `admitEntry` call that hands none still admits).
 */
export function checkRequiredParts(entry: Entry, parts: Record<string, unknown> | undefined): void {
  if (parts === undefined) return;
  const invalid = invalidParts(entry, parts);
  if (invalid.length === 0) return;
  throw optionInvalidError(entry, invalid);
}

/**
 * issue #719: the ONE `VALIDATION_OPTION_INVALID` builder — the `required_parts` row's, and the
 * store row's for a store that is absent (`undefined` or `null`, C4).
 */
export function optionInvalidError(entry: Entry, invalid: readonly InvalidPart[]): WorkflowError {
  return new WorkflowError(
    `${entry} was called with ${invalid.length} invalid option(s): ${invalid.map(clause).join('; ')}. Nothing was read or written.`,
    {
      code: 'VALIDATION_OPTION_INVALID',
      category: 'VALIDATION',
      agentAction: 'report_to_user',
      retryable: false,
      details: { entry, invalid: [...invalid] },
    },
  );
}
