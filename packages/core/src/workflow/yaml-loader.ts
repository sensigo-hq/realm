// Workflow YAML loader — parses workflow.yaml files into typed WorkflowDefinition objects.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { load } from 'js-yaml';
import { Ajv } from 'ajv';
import type {
  WorkflowDefinition,
  StepDefinition,
  TemplateDefinition,
  TriggerRule,
  JsonSchema,
} from '../types/workflow-definition.js';
import {
  KNOWN_STEP_KEYS,
  KNOWN_WORKFLOW_KEYS,
  KNOWN_DEFAULTS_KEYS,
  SCHEMA_TYPED_STEP_KEYS,
  SCHEMA_TYPED_WORKFLOW_KEYS,
  KNOWN_RETRY_KEYS,
  KNOWN_GATE_KEYS,
  SERVICE_TRUST_LEVELS,
  TRIGGER_RULES,
  isGateTrust,
  classifyStepTrust,
  buildTrustRefusal,
  renderTrustValue,
} from '../types/workflow-definition.js';
import { WorkflowError } from '../types/workflow-error.js';
import {
  DEFAULT_EFFORT_ALONE,
  DEFAULTS_WITHOUT_MODEL,
  findUnknownKeys,
  renderLoaderWarning,
  resolveSeverity,
  closestKey,
  isExtensionKey,
  EXTENSION_KEY_PREFIX,
  RESERVED_EXTENSION_PREFIX,
  type LoaderWarning,
} from './diagnostics.js';
import { createSourcePositionCollector, type SourcePositionMap } from './source-positions.js';
import { resolveTemplates, usedTemplateProblems } from './template-resolver.js';
import { checkInputTexts } from '../engine/workflow-context-loader.js';
import { checkInputMapPaths, type LoaderNote, type NotCheckedPath } from './input-map-paths.js';
import type { WhenLeaf } from './when-paths.js';
import { checkProvidedNames, type DeclaredNames } from './name-check.js';
import { checkTemplates } from './template-check.js';
import { checkStepFieldTypes, checkWorkflowFieldTypes, kindOf } from './field-types.js';
import { effortRefusal, isEffort, isModelValue, modelValueRefusal } from './step-models.js';
import { checkWorkflowId } from './workflow-id.js';
import { templateLeaves } from './template-paths.js';
import type { ExtensionRegistry } from '../extensions/registry.js';
import { normalizeTriggerFilter, validateTriggerStructure } from './trigger-schema.js';
import {
  CONTEXT_WRAPPER_FORMATS,
  EXECUTION_KINDS,
  FINALIZER_TRIGGERS,
  SERVICE_METHODS,
} from './word-lists.js';
import { checkParamsMap } from './params-map-check.js';
import { capText, isCredentialName } from '../utils/redaction.js';
import { splitComparison, isPathShaped } from '../engine/comparison-expr.js';
import { DEFAULT_EXECUTION_TIMEOUT_SECONDS } from '../engine/claim-liveness.js';
import { VERSION_WORDS } from '../engine/programs.js';
import { holdsFailureMessages } from '../engine/render-template.js';
import {
  isRememberBlock,
  keyNamesProblems,
  rememberBlockProblems,
  rememberReadPaths,
  type RememberWriter,
} from './remember-block.js';
import { judgeLookups } from './lookup-checks.js';
import {
  besideRecallProblems,
  isRecallBlock,
  recallBlockProblems,
  recallNamesProblems,
  reserveProblems,
} from './recall-block.js';
import type { MemoryBlockAt } from './remember-paths.js';
import {
  compileCapturing,
  validateOutputSchema,
  isStrictModeRefusal,
  describeSchemaFailure,
  composeSchemaFailure,
  renderAuthoredValue,
  knownSchemaKeywords,
  isAsyncSchemaRefusal,
  asyncSchemaValidity,
} from '../validation/input-schema.js';
import {
  describeValidationProblems,
  renderProblemsSentence,
  validationFactsOfError,
} from '../validation/validation-problems.js';
import {
  assessStructuredOutputEligibility,
  renderIneligibleMessage,
} from './structured-output-eligibility.js';
import {
  STEP_KEY_REGISTRY,
  CONSUMED_HOME,
  prohibitedKeysFor,
  consumedKindsFor,
  homeText,
  type StepKeyCell,
} from './step-key-registry.js';
import type { ExecutionMode } from '../types/workflow-definition.js';
import { quotedCommand } from '../utils/shell-word.js';
import { VERSION } from '../version.js';
import { answerToolNamedIn, authorTextNote } from './author-text.js';

type ConditionSurface = 'when' | 'abort_unless' | 'preconditions';

/** #517 (the drive-flip): render ONE minted kind-prohibition from registry data. message_data
 *  cells render their recorded bespoke text verbatim (byte-identical to the pre-flip checks —
 *  golden-proven at the flip). Generic cells render the per-cell FRONT clause (the two-shape
 *  truth: 'not_valid' keeps the old loop grammar against THIS kind; 'only_valid' keeps the old
 *  twin grammar against the DERIVED consumed-kind set) and append the rung-2 consequence clause
 *  from CONSUMED_HOME — witness-backed message truth (its claims are conformance-tested data). */
function renderRegistryProhibition(
  key: string,
  kind: ExecutionMode,
  cell: Extract<StepKeyCell, { c: 'prohibited' }>,
): string {
  if (cell.message_data !== undefined) return cell.message_data;
  const home = CONSUMED_HOME[key as keyof typeof CONSUMED_HOME];
  /* istanbul ignore next -- conformance guarantees totality over generic minted keys */
  if (home === undefined) return `'${key}' is not valid on execution: ${kind} steps`;
  const front =
    cell.front === 'only_valid'
      ? `'${key}' is only valid on execution: ${consumedKindsFor(key as never).join('/')} steps`
      : `'${key}' is not valid on execution: ${kind} steps`;
  return `${front} — ${homeText(home.mechanism, kind)} ${homeText(home.remedy, kind)}`;
}

/** The run's input under a condition: `run.params` itself or a path below it. The one test for
 *  it, shared by `when`'s reference check and the precondition/guard root check (issue #933). */
function isRunParamsPath(path: string): boolean {
  return path === 'run.params' || path.startsWith('run.params.');
}

/**
 * Issue #933 — the surfaces that read ONLY the evidence the workflow's steps recorded: a
 * precondition resolves its path against the steps' evidence (precondition.ts) and a guard's
 * `abort_unless` against `buildEvidenceByStep(run)` alone (settlement.ts). A path whose first
 * segment is no step of the workflow can never be found there.
 */
type StepsReadSurface = 'preconditions' | 'abort_unless';

/** Issue #933 — the read set, one phrase for every refusal below (R3: one const per vocabulary). */
const STEPS_READ_SET = "reads only what the workflow's steps recorded";

/**
 * Issue #933 — each surface's own words, passed into the one mint per text below. The
 * consequences are each surface's runtime truth: a missing left side is false for every operator
 * in a precondition (precondition.ts), an unresolvable path fails the run in a guard
 * (settlement.ts), and under `when` a missing value `== null` is TRUE (eligibility.ts), so
 * "never true" would be false there.
 */
const STEPS_READ_WORDS: {
  readonly [S in StepsReadSurface]: {
    readonly opening: (stepName: string, leaf: string, path: string) => string;
    readonly reader: string;
    readonly consequence: string;
  };
} & {
  readonly when: {
    readonly opening: (stepName: string, path: string) => string;
    readonly consequence: string;
  };
} = {
  preconditions: {
    opening: (stepName, leaf, path) => `Step '${stepName}': precondition '${leaf}' reads '${path}'`,
    reader: 'A precondition',
    consequence: 'so it could never be true and the step could never run.',
  },
  abort_unless: {
    opening: (stepName, leaf, path) => `Step '${stepName}': abort_unless '${leaf}' reads '${path}'`,
    reader: 'A guard',
    consequence: 'so whenever the guard runs, this check fails the run.',
  },
  when: {
    opening: (stepName, path) => `Step '${stepName}': 'when' reads '${path}'`,
    consequence: 'so the path always reads as missing, whatever that step outputs.',
  },
};

/** Issue #933, the `params_schema` remedy: it refuses, at start, a run whose input does not fit. */
const REFUSE_UNFIT_RUN = 'refuse a run whose input does not fit, declare it in params_schema';

/**
 * Issue #933, arm A's remedy per surface: the fields that do read the input. A precondition's
 * names `when` only on a step that depends on another: the engine records a `when` skip once the
 * step's dependencies have settled, so on a step with no `depends_on` a false `when` leaves the run
 * with nothing ready, never skipped (the architect's ruling on #933, from the build's verify-first
 * probe). A guard's names only `params_schema`, wherever the guard stands: a guard refuses an unfit
 * run, which `params_schema` does at start; and a guard on the run's input is usually a workflow's
 * first step, so once it is removed the steps after it have no `depends_on` left, and a false
 * `when` there would leave the run with nothing ready (the review of PR #942, F1).
 */
function runInputRemedy(surface: StepsReadSurface, stepHasDependency: boolean): string {
  return surface !== 'abort_unless' && stepHasDependency
    ? `To skip the step when the input says so, put the condition under 'when'; to ${REFUSE_UNFIT_RUN}.`
    : `To ${REFUSE_UNFIT_RUN}.`;
}

/** Issue #933, arm A: the path is the run's input (`run.params`, `run.params.…`). */
function runInputRefusal(
  surface: StepsReadSurface,
  opening: string,
  stepHasDependency: boolean,
): string {
  const words = STEPS_READ_WORDS[surface];
  return (
    `${opening}, the run's input. ${words.reader} ${STEPS_READ_SET}, never the run's input, ` +
    `${words.consequence} ${runInputRemedy(surface, stepHasDependency)} Then register the ` +
    `workflow again.`
  );
}

/** Issue #933, arm B: any other path on the run (`run`, `run.id`, `run.paramsX.y`). */
function otherRunRefusal(surface: StepsReadSurface, opening: string): string {
  const words = STEPS_READ_WORDS[surface];
  return (
    `${opening}, which no condition can read: of the run, only 'run.params.*' is readable, and ` +
    `only under 'when'. ${words.reader} ${STEPS_READ_SET}, ${words.consequence} Read a step's ` +
    `output instead, then register the workflow again.`
  );
}

/**
 * Issue #933, arm C: the `input_map` and template form (`context.…`). A condition names a step's
 * output as `<step>.<field>`. The fix drops the `context.resources.` prefix when at least one
 * segment follows the step (`context.resources.fetch.ok` → `fetch.ok`); otherwise it is the
 * literal `<step>.<field>`. An empty segment (two dots in a row, a trailing dot) is no segment.
 */
function contextFormRefusal(consequence: string, opening: string, path: string): string {
  const parts = path.split('.');
  const fix =
    parts[0] === 'context' &&
    parts[1] === 'resources' &&
    parts.length >= 4 &&
    parts.slice(2).every((part) => part !== '')
      ? parts.slice(2).join('.')
      : '<step>.<field>';
  return (
    `${opening}, the form input_map uses. A condition names a step's output as ` +
    `'<step>.<field>', ${consequence} Write it as '${fix}', then register the workflow again.`
  );
}

/** Issue #933, arm D: the first segment is no step of the workflow (a typo; a dotless `true`). */
function notAStepRefusal(
  surface: StepsReadSurface,
  opening: string,
  root: string,
  closest: string | undefined,
): string {
  const words = STEPS_READ_WORDS[surface];
  const guess = closest === undefined ? '' : ` Did you mean '${closest}'?`;
  return (
    `${opening}, but '${root}' is not a step of this workflow. ${words.reader} ` +
    `${STEPS_READ_SET}, ${words.consequence}${guess} Name a step of this workflow, then ` +
    `register the workflow again.`
  );
}

/**
 * Issue #933 — the root check for a precondition or a guard: the path's first segment must be a
 * step of the workflow (any step: the step itself, one declared later, any other). Four arms,
 * tried in order, each leaf reaching at most one: A `run.params…`; B any other `run` path; C a
 * `context` root; D a root that is no step. The loader refuses `run`, `context` and `$settlement`
 * as step names, so a root that is a step is never one of them. A `$settlement` leaf returns
 * from its own branch before this is reached.
 */
function validateStepsReadRoot(
  surface: StepsReadSurface,
  path: string,
  leaf: string,
  stepName: string,
  /** The step's own `depends_on`: arm A's precondition remedy forks on it being non-empty. */
  dependsOn: readonly string[],
  stepNames: readonly string[],
  errors: string[],
  withLine: (stepName: string, message: string) => string,
): void {
  const root = path.split('.')[0]!;
  const opening = STEPS_READ_WORDS[surface].opening(stepName, leaf, path);
  let message: string | undefined;
  if (root === 'run') {
    message = isRunParamsPath(path)
      ? runInputRefusal(surface, opening, dependsOn.length > 0)
      : otherRunRefusal(surface, opening);
  } else if (root === 'context') {
    message = contextFormRefusal(STEPS_READ_WORDS[surface].consequence, opening, path);
  } else if (!stepNames.includes(root)) {
    message = notAStepRefusal(surface, opening, root, closestKey(root, stepNames));
  }
  if (message !== undefined) errors.push(withLine(stepName, message));
}

/**
 * R1.1 — the loader's rules for `trigger.result_map`, beside the schema (which refuses a name or a
 * value that is not non-empty text). A caller reads a run with a code worked out from the shared
 * secret, so the key is allowed only with `auth.mode: shared_secret`; a name that
 * `isCredentialName(name, '')` (the disclosure walk's own test) flags is refused: the walk hides a
 * value by the field it sits under in the run's output, never by the name given here, so such a name
 * would look protected and not be; each value must be `context.resources.<step>…` with `<step>` a
 * step of this workflow (`$settlement` is not one). No check walks a step's output.
 */
function validateResultMap(
  triggerRaw: unknown,
  stepNames: readonly string[],
  errors: string[],
  withTopLevelLine: (path: readonly string[], message: string) => string,
): void {
  if (typeof triggerRaw !== 'object' || triggerRaw === null || Array.isArray(triggerRaw)) return;
  const trigger = triggerRaw as Record<string, unknown>;
  const map = trigger['result_map'];
  if (typeof map !== 'object' || map === null || Array.isArray(map)) return;
  const auth = trigger['auth'];
  const mode =
    typeof auth === 'object' && auth !== null
      ? (auth as Record<string, unknown>)['mode']
      : undefined;
  if (typeof mode === 'string' && mode !== 'shared_secret') {
    errors.push(
      withTopLevelLine(
        ['trigger', 'result_map'],
        `trigger.result_map is allowed only with auth.mode 'shared_secret'; this trigger uses '${mode}'. ` +
          'A caller reads a run with a code worked out from the shared secret, and only a request that ' +
          'carries the secret in a header is handed it: with a signed body the code would go to anyone ' +
          "who replays a captured signed request, and 'none' has no secret. Remove result_map, or use " +
          'shared_secret.',
      ),
    );
  }
  for (const [name, path] of Object.entries(map as Record<string, unknown>)) {
    const at = ['trigger', 'result_map', name];
    if (name !== '' && isCredentialName(name, '')) {
      errors.push(
        withTopLevelLine(
          at,
          `trigger.result_map: '${name}' reads as a credential's name. Realm hides a value because of the field it sits under in the run's output, not because of the name given here, so this name would look protected and not be. Rename it.`,
        ),
      );
    }
    if (typeof path !== 'string' || path === '') continue;
    const parts = path.split('.');
    const step = parts[2];
    if (parts[0] !== 'context' || parts[1] !== 'resources' || step === undefined || step === '') {
      errors.push(
        withTopLevelLine(
          at,
          `trigger.result_map.${name}: '${path}' must start with 'context.resources.' and a step of this workflow, as in context.resources.review.approved.`,
        ),
      );
    } else if (!stepNames.includes(step)) {
      const closest = closestKey(step, stepNames);
      errors.push(
        withTopLevelLine(
          at,
          `trigger.result_map.${name}: '${step}' is not a step of this workflow.` +
            (closest === undefined ? '' : ` Did you mean '${closest}'?`) +
            ' Name a step of this workflow.',
        ),
      );
    }
  }
}

/**
 * Issue #933 — whether a precondition's or a guard's root is checked on this step. `preconditions`
 * only where the registry's cell consumes it (today auto and agent), derived from the cell as
 * `dependsOnLegal` is: on a guard it is prohibited, and its kind refusal stays the one message;
 * on a finalizer it is inert, accepted and never evaluated (#509); a missing or malformed kind is
 * already refused. `abort_unless` is validated on guards only, by its caller.
 */
function checksStepsReadRoot(surface: StepsReadSurface, kind: ExecutionMode | undefined): boolean {
  if (surface === 'abort_unless') return true;
  return kind !== undefined && STEP_KEY_REGISTRY.preconditions[kind].c === 'consumed';
}

/**
 * Validate one condition leaf at load time using the shared quote-aware splitter (the SAME split
 * used at runtime). Rejects compound `and`/`or`, multiple operators, and non-path LHS. For `when`,
 * also enforces the direct-`depends_on` reference check (Change 2); for a precondition or a guard,
 * the root check (issue #933). Pushes actionable errors.
 */
function validateConditionLeaf(
  surface: ConditionSurface,
  leaf: string,
  stepName: string,
  dependsOn: string[],
  /**
   * The workflow's step names in declared order (issue #933): a precondition's or a guard's path
   * must start with one of them. From the `steps` map every caller already holds.
   */
  stepNames: readonly string[],
  /**
   * The step's declared `execution` kind (undefined when missing/malformed — those steps are
   * already refused by the invalid-execution error, and the remedy below keeps its generic
   * form). Threaded through so `validateWhenReference` can fork its remedy tail on the
   * registry's own `depends_on` cell — a kind where `depends_on` is prohibited must never be
   * told to add one (the wrong-remedy composition class this correction fixes).
   */
  kind: ExecutionMode | undefined,
  errors: string[],
  /**
   * Appends the step's source line to a message (issue #392). REQUIRED rather than optional so
   * the compiler names every call site if this ever gains another one — an omitted resolver
   * would silently drop positions, which is exactly the kind of quiet gap this repo keeps
   * finding the hard way.
   */
  withLine: (stepName: string, message: string) => string,
): void {
  const split = splitComparison(leaf);

  if (split.kind === 'invalid') {
    if (split.reason === 'compound_and' || split.reason === 'compound_or') {
      const kw = split.reason === 'compound_and' ? 'and' : 'or';
      const listForm = (split.parts ?? [leaf]).map((p) => `    - "${p}"`).join('\n');
      errors.push(
        withLine(
          stepName,
          `Step '${stepName}': '${surface}' uses unsupported '${kw}' — write it as a list:\n` +
            `  ${surface}:\n${listForm}`,
        ),
      );
    } else if (split.reason === 'multiple_operators') {
      errors.push(
        withLine(
          stepName,
          `Step '${stepName}': '${surface}' leaf '${leaf}' has multiple comparison operators — each leaf must be a single comparison.`,
        ),
      );
    } else {
      errors.push(withLine(stepName, `Step '${stepName}': '${surface}' leaf must not be empty.`));
    }
    return;
  }

  if (split.kind === 'path') {
    // A precondition is always a comparison; a bare path is not a valid precondition. This check
    // stays FIRST (before the `$settlement` branch below) — a bare `$settlement.<dep>.<field>` on
    // `preconditions` is refused HERE, for the pre-existing "must be a comparison" reason, not the
    // $settlement one-hop reason (issue #220 §4c pin kk: the precondition witness for a
    // $settlement leaf must use the comparison spelling).
    if (surface === 'preconditions') {
      errors.push(
        withLine(
          stepName,
          `Step '${stepName}': precondition '${leaf}' must be a comparison (e.g. "step.field >= 1").`,
        ),
      );
      return;
    }
    // issue #220 §4c (PR-3): `$settlement.<dep>.<field>` handling lives HERE, in
    // validateConditionLeaf, branching on the LHS first segment — NOT in isPathShaped (a
    // documented generic zero-dependency splitter; embedding `$settlement` there would widen its
    // contract for every caller) and NOT as an arm on validateWhenReference (invoked only under
    // `surface === 'when'` — an arm there would never fire for abort_unless/preconditions). This
    // fires on ALL THREE surfaces since it runs BEFORE the generic isPathShaped check below.
    if (split.path.split('.')[0] === '$settlement') {
      validateSettlementReference(split.path, surface, leaf, stepName, dependsOn, errors, withLine);
      return;
    }
    if (!isPathShaped(split.path)) {
      errors.push(
        withLine(
          stepName,
          `Step '${stepName}': '${surface}' leaf '${leaf}' is not a valid path or comparison.`,
        ),
      );
      return;
    }
    if (surface === 'when')
      validateWhenReference(split.path, stepName, dependsOn, kind, errors, withLine);
    else if (surface === 'abort_unless')
      validateStepsReadRoot(
        surface,
        split.path,
        leaf,
        stepName,
        dependsOn,
        stepNames,
        errors,
        withLine,
      );
    return;
  }

  // comparison
  if (split.lhsPath.split('.')[0] === '$settlement') {
    validateSettlementReference(
      split.lhsPath,
      surface,
      leaf,
      stepName,
      dependsOn,
      errors,
      withLine,
    );
    return;
  }
  if (!isPathShaped(split.lhsPath)) {
    errors.push(
      withLine(
        stepName,
        `Step '${stepName}': '${surface}' leaf '${leaf}' must have a path on the left-hand side (got '${split.lhsPath}').`,
      ),
    );
    return;
  }
  if (surface === 'when')
    validateWhenReference(split.lhsPath, stepName, dependsOn, kind, errors, withLine);
  else if (checksStepsReadRoot(surface, kind))
    validateStepsReadRoot(
      surface,
      split.lhsPath,
      leaf,
      stepName,
      dependsOn,
      stepNames,
      errors,
      withLine,
    );
}

/**
 * issue #220 §4c (PR-3): validates a `$settlement.<dep>.<field>` reference reached from ANY of
 * the three condition surfaces (when/abort_unless/preconditions) — unlike the legacy
 * depends_on/run.params check ({@link validateWhenReference}, `when`-only), this fires on all
 * three because it is invoked directly from {@link validateConditionLeaf}, before the
 * `surface === 'when'` gate. The caller must NOT fall through to the generic `isPathShaped` check
 * afterward (which rejects `$` outright) — this function's callers always `return` immediately.
 */
function validateSettlementReference(
  path: string,
  surface: ConditionSurface,
  leaf: string,
  stepName: string,
  dependsOn: string[],
  errors: string[],
  /**
   * Appends the step's source line to a message (issue #392). REQUIRED rather than optional so
   * the compiler names every call site if this ever gains another one — an omitted resolver
   * would silently drop positions, which is exactly the kind of quiet gap this repo keeps
   * finding the hard way.
   */
  withLine: (stepName: string, message: string) => string,
): void {
  // Path-shape: a NARROWING for this ONE prefix only (never a general `$` allowance) — the
  // remainder after `$settlement` must itself be path-shaped. Rejects `$foo`, a bare `$`, and
  // garbage remainders like `$settlement.a b`.
  //
  // issue #220 PR-3 ReDoS correction (CodeQL HIGH, CWE-1333): the inner character class must NOT
  // include `.` — `[A-Za-z0-9_.-]` let a `.` be consumed either by the inner `*` or by the next
  // outer-group iteration's leading `\.`, an ambiguous nested quantifier causing catastrophic
  // backtracking on inputs like `$settlement.a.a.a…!`. With `.` removed from the inner class
  // (`[A-Za-z0-9_-]`), each `.` can ONLY start a new group — the parse is unambiguous, linear-time,
  // no backtracking. Accepts every valid `$settlement.<dep>.<field>` path identically; stricter
  // only on pathological consecutive dots (`$settlement.dep..field`), which is more correct.
  if (!/^\$settlement(\.[A-Za-z_][A-Za-z0-9_-]*)*$/.test(path)) {
    errors.push(
      withLine(
        stepName,
        `Step '${stepName}': '${surface}' leaf '${leaf}' has an invalid '$settlement' reference ` +
          `'${path}' — expected '$settlement.<dep>.<field>'.`,
      ),
    );
    return;
  }
  // One-hop (§4c-S4): the SECOND segment must be a DIRECT dependency of this step.
  const dep = path.split('.')[1];
  if (dep === undefined) {
    errors.push(
      withLine(
        stepName,
        `Step '${stepName}': '${surface}' leaf '${leaf}' references '$settlement' with no ` +
          `dependency segment — expected '$settlement.<dep>.<field>' where '<dep>' is a direct dependency.`,
      ),
    );
    return;
  }
  if (!dependsOn.includes(dep)) {
    errors.push(
      withLine(
        stepName,
        `Step '${stepName}': '${surface}' references '$settlement.${dep}' — '${dep}' is not in ` +
          `its depends_on [${dependsOn.join(', ')}]. '$settlement' paths must reference a direct ` +
          `dependency (one-hop rule).`,
      ),
    );
  }
}

/**
 * Change 2 (when-only): a `when` leaf's `step.field` reference must resolve to `run.params.*` or to a
 * step in this step's DIRECT `depends_on` (one-hop membership — no graph traversal). Field names are
 * checked later, once every step is known, against what the workflow declares (`when-paths.ts`,
 * fix 1, piece 2a).
 */
function validateWhenReference(
  path: string,
  stepName: string,
  dependsOn: string[],
  /** @see validateConditionLeaf — forks the remedy tail on the registry's `depends_on` cell. */
  kind: ExecutionMode | undefined,
  errors: string[],
  /**
   * Appends the step's source line to a message (issue #392). REQUIRED rather than optional so
   * the compiler names every call site if this ever gains another one — an omitted resolver
   * would silently drop positions, which is exactly the kind of quiet gap this repo keeps
   * finding the hard way.
   */
  withLine: (stepName: string, message: string) => string,
): void {
  const first = path.split('.')[0]!;
  if (first === 'run') {
    if (!isRunParamsPath(path)) {
      errors.push(
        withLine(
          stepName,
          `Step '${stepName}': 'when' references '${path}' — only 'run.params.*' is available from 'run'.`,
        ),
      );
    }
    return;
  }
  // Issue #933, arm C: the `input_map` form (`context.…`). `context` can never be a step (the
  // loader refuses the name), so "add it to depends_on" below would be a dead end; say how to
  // write the path instead. Only where `when` is consumed (auto, agent, guard): on a finalizer it
  // is prohibited and never evaluated, so today's text stays there.
  if (first === 'context' && kind !== undefined && STEP_KEY_REGISTRY.when[kind].c === 'consumed') {
    errors.push(
      withLine(
        stepName,
        contextFormRefusal(
          STEPS_READ_WORDS.when.consequence,
          STEPS_READ_WORDS.when.opening(stepName, path),
          path,
        ),
      ),
    );
    return;
  }
  if (!dependsOn.includes(first)) {
    // The remedy's first arm is forked on the registry's own depends_on cell: on a kind where
    // depends_on is prohibited (today exactly finalizer), 'Add it to depends_on' is a dead
    // pointer — following it mints a second refusal (probe-executed; the wrong-remedy
    // composition class this correction fixes). Derived from the cell so the fork can never
    // drift from the mint.
    const dependsOnLegal =
      kind === undefined || STEP_KEY_REGISTRY.depends_on[kind].c === 'consumed';
    const remedyTail = dependsOnLegal
      ? `Add it to depends_on or use 'run.params.*'.`
      : `Use 'run.params.*' — 'depends_on' is not valid on this step's kind.`;
    errors.push(
      withLine(
        stepName,
        `Step '${stepName}': 'when' references step '${first}' which is not in its depends_on [${dependsOn.join(', ')}]. ${remedyTail}`,
      ),
    );
  }
}

/** Bumped on every breaking change to WorkflowDefinition's serialized format. */

/**
 * issue #729 PR-0 (D4 T-10, PR0-CONTRACT Amendment 1): the choices a gate step takes when it declares
 * none — the engine's ONE default, read by the gate's mint, this loader's check of `default_choice`
 * and the MCP protocol's `possible_gate.choices`.
 */
export const DEFAULT_GATE_CHOICES: readonly string[] = ['approve', 'reject'];

/**
 * The choices a gate step takes: its declared `gate.choices`, else its input schema's `choice` enum,
 * else {@link DEFAULT_GATE_CHOICES}.
 */
export function gateChoicesOf(step: Pick<StepDefinition, 'gate' | 'input_schema'>): string[] {
  const declared = step.gate?.choices ?? step.input_schema?.properties?.['choice']?.enum;
  return Array.isArray(declared) ? (declared as string[]) : [...DEFAULT_GATE_CHOICES];
}

export const CURRENT_WORKFLOW_SCHEMA_VERSION = 1;

/**
 * Ajv-strict schema for one `services:` entry — CLOSED key set (`adapter`, `trust`,
 * `rate_limit`). `auth`/`token_from` get a targeted migration rejection BEFORE this schema
 * runs (removed in v0.14.0 — credentials bind in the deployment manifest). rate_limit's
 * field-level numeric rules keep their existing dedicated checks below. Exported for the published
 * schema of the workflow file (`workflow-schema.ts`, CP-3a-i), which embeds it.
 */
export const SERVICE_ENTRY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['adapter'],
  properties: {
    adapter: { type: 'string', minLength: 1 },
    trust: { enum: [...SERVICE_TRUST_LEVELS] },
    rate_limit: { type: 'object' },
  },
};

const VALID_EXECUTIONS = new Set<string>(EXECUTION_KINDS);
// issue #517 (the drive-flip): the two kind-prohibition sets are DERIVED from the consumption
// registry — every key whose cell on the kind is prohibited WITHOUT an except arm. Their meaning
// upgraded with #517 from "the loop's array" to "the prohibited set": they now also carry the
// keys whose refusals used to live in per-key only-valid-on checks (guard 12→20 members,
// finalizer 13→19), and their declared type widened from a literal tuple to a computed readonly
// array — both disclosed in the changelog. The prohibition loops that consumed the old literal
// arrays are deleted; the registry-driven mint below is the single enforcement mechanism.
export const FINALIZER_PROHIBITED_STEP_KEYS: readonly string[] = prohibitedKeysFor('finalizer');
export const GUARD_PROHIBITED_STEP_KEYS: readonly string[] = prohibitedKeysFor('guard');
// The words of these four sets and of the trigger rules live once each in `word-lists.ts` and
// `TRIGGER_RULES` (CP-3a-i), in the order their messages print them.
const VALID_FINALIZER_TRIGGERS = new Set<string>(FINALIZER_TRIGGERS);
// issue #220 (PR-2): the full set of recognized validation_exhaustion sub-keys. Exported for the
// published schema of the workflow file (CP-3a-i).
export const KNOWN_VALIDATION_EXHAUSTION_KEYS = ['threshold', 'mode', 'default_output'];
const VALID_SERVICE_METHODS = new Set<string>(SERVICE_METHODS);
const VALID_TRIGGER_RULES = new Set<TriggerRule>(TRIGGER_RULES);

/**
 * JSON Schema (Ajv strict) for the top-level `extensions` key: a non-empty module path or a
 * non-empty array of them. Relative-path enforcement is a separate explicit check (isAbsolute)
 * so the error message can be actionable. Exported for the published schema of the workflow file
 * (CP-3a-i), which embeds it.
 */
export const EXTENSIONS_JSON_SCHEMA = {
  anyOf: [
    { type: 'string', minLength: 1 },
    { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
  ],
};

/**
 * Validates the authored `extensions` value: `string | string[]`, every entry a non-empty
 * RELATIVE path. Returns actionable error strings (empty = valid).
 */
function validateExtensionsDeclaration(rawExtensions: unknown): string[] {
  const errors: string[] = [];
  const ajv = new Ajv({ strict: true });
  if (!ajv.validate(EXTENSIONS_JSON_SCHEMA, rawExtensions)) {
    errors.push(
      `'extensions' must be a non-empty module path or a non-empty array of module paths ` +
        `(e.g. extensions: ./dist/registry.js)`,
    );
    return errors;
  }
  const entries = typeof rawExtensions === 'string' ? [rawExtensions] : (rawExtensions as string[]);
  for (const entry of entries) {
    if (entry.trim() === '') {
      errors.push(`'extensions' entries must be non-empty module paths`);
    } else if (isAbsolute(entry)) {
      errors.push(
        `'extensions' entry '${entry}' is an absolute path — extension modules must be declared ` +
          `RELATIVE to the workflow directory (e.g. ../dist/registry.js)`,
      );
    }
  }
  return errors;
}

/**
 * Finds the trust root for extension resolution: the nearest ancestor of `dir` (inclusive)
 * containing `package.json` or `.git`; falls back to `dir` itself when no such ancestor exists.
 * Derived once, at registration time, from an operator-given path — never at execution time.
 * Exported so CLI paths that don't stamp a definition (e.g. `realm workflow validate` on an
 * extension-free workflow) can resolve the same trust root for the orphaned-manifest guard.
 * Pure `package.json`/`.git` walk — zero manifest knowledge.
 */
export function findTrustRoot(dir: string): string {
  let current = dir;
  for (;;) {
    if (existsSync(join(current, 'package.json')) || existsSync(join(current, '.git'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return dir;
    current = parent;
  }
}

/**
 * issue #424 — attaches the live loader warnings to an error on its way out.
 *
 * Two chokepoints call this (one in `parseWorkflowString`, one in `loadWorkflowFromFileCore`),
 * which is why it exists rather than each throw site building its own error with a `warnings`
 * option: there are eleven throw sites across this file plus four more in template-resolver.ts,
 * the warnings array is out of scope at most of them, and a chokepoint covers every future one
 * for free. The non-empty guard makes the classification automatic — a throw that happens before
 * any warning could exist attaches nothing, by construction rather than by a rule someone has to
 * remember.
 *
 * Attach-once: an inner chokepoint's attachment survives the outer one re-catching the same
 * error, so a file-based load reports the warnings from the parse that produced it rather than
 * an emptier outer set.
 */
export function attachLoaderWarnings(err: WorkflowError, warnings: readonly LoaderWarning[]): void {
  if (warnings.length === 0) return;
  if (err.warnings !== undefined) return;
  err.warnings = warnings;
}

/**
 * Resolves every `agent_profile` a definition declares against `<workflowDir>/<profiles_dir>`
 * (default `profiles/`), stamping `resolved_profiles` on the definition and refusing — one
 * `Invalid workflow:` error, one entry per missing profile (issue #425) — when any is absent.
 *
 * Exported (issue #553) because this is the ONE check a workflow's text cannot answer: it needs
 * the source tree. `loadWorkflowFromFileCore` calls it with the file's directory; `validate
 * --registered` calls it with the `source_dir` the registrar recorded, so the stored copy is
 * audited by the same rule instead of by a synthesized file path (#493's snapshot doctrine: a
 * synthesized path would audit the FILE, not the stored copy). Semantics are those of the
 * former inline loop, byte for byte — the `Searched: <path>` sentence included.
 * @throws WorkflowError (`VALIDATION_WORKFLOW_SCHEMA`) naming every missing profile.
 */
export function resolveAgentProfiles(definition: WorkflowDefinition, workflowDir: string): void {
  // #651 (651-L): a `profiles_dir` that is not text counts as not set, so the file gets its
  // FIELD_TYPE_MISMATCH finding instead of stopping on a Node error from `resolve`.
  const profilesDir =
    typeof definition.profiles_dir === 'string'
      ? resolve(workflowDir, definition.profiles_dir)
      : join(workflowDir, 'profiles');

  const resolvedProfiles: Record<string, { content: string; content_hash: string }> = {};
  const profileErrors: string[] = [];

  for (const [stepName, step] of Object.entries(definition.steps)) {
    if (step.agent_profile === undefined) continue;
    const profileName = step.agent_profile;
    if (profileName in resolvedProfiles) continue;

    const profilePath = join(profilesDir, `${profileName}.md`);
    let profileContent: string;
    try {
      profileContent = readFileSync(profilePath, 'utf8');
    } catch {
      profileErrors.push(
        `Step '${stepName}': agent_profile '${profileName}' not found. Searched: ${profilePath}`,
      );
      continue;
    }

    const contentHash = createHash('sha256').update(profileContent).digest('hex');
    resolvedProfiles[profileName] = { content: profileContent, content_hash: contentHash };
  }

  if (profileErrors.length > 0) {
    throw new WorkflowError(`Invalid workflow: ${profileErrors.join('; ')}`, {
      // issue #425: the pre-join strings, so a render can list them one per line. Two missing
      // profiles are two problems, not one long sentence.
      errors: [...profileErrors],
      code: 'VALIDATION_WORKFLOW_SCHEMA',
      category: 'VALIDATION',
      agentAction: 'report_to_user',
      retryable: false,
    });
  }

  if (Object.keys(resolvedProfiles).length > 0) {
    definition.resolved_profiles = resolvedProfiles;
  }
}

/**
 * Pure core of loadWorkflowFromFile (issue #169): parses + resolves everything a file-based load
 * needs, but never prints and never chooses between the two public presentations — it always
 * returns the definition alongside every collected LoaderWarning. `loadWorkflowFromFile` (prints
 * via renderLoaderWarning, returns just the definition) and `loadWorkflowFromFileWithDiagnostics`
 * (prints nothing, returns both) are both thin wrappers over this.
 *
 * The #169-era "byte-identical default behavior" claim was retired in issue #444 (2026-08-31):
 * renderLoaderWarning now prefixes `⚠ ` for every code, so this printer's advisory lines gained
 * the prefix they lacked. The SHAPE of the contract is unchanged — one printing wrapper, one
 * silent one — and the text after the prefix is untouched.
 * @throws WorkflowError on read failure or structural validation errors.
 */
function loadWorkflowFromFileCore(
  filePath: string,
  registry?: ExtensionRegistry,
  declared?: DeclaredNames,
): {
  definition: WorkflowDefinition;
  warnings: LoaderWarning[];
  notChecked: NotCheckedPath[];
  notes: LoaderNote[];
} {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new WorkflowError(`Failed to read workflow file: ${message}`, {
      code: 'RESOURCE_FETCH_FAILED',
      category: 'RESOURCE',
      agentAction: 'report_to_user',
      retryable: false,
    });
  }
  const parsed = parseWorkflowString(content, registry, declared, { allowExtensions: true });
  const { definition, warnings, notChecked, notes } = parsed;
  // issue #424 — CHOKEPOINT 2. Everything past the parse can throw with `warnings` already
  // populated (a missing agent_profile, a bad workflow_context source), and those warnings used
  // to unwind with the stack: `register` on a file with a typo AND a missing profile printed the
  // profile error alone, so the author fixed it, re-ran, and only then learned about the typo.
  // The parse call itself is deliberately OUTSIDE this try — chokepoint 1 inside
  // `parseWorkflowString` owns those throws and has already attached, and attach-once means its
  // richer set survives.
  try {
    // Resolve agent profiles — only possible when we have a source tree. Every check in this
    // file-only block is DELEGATED to a named exported resolver (issue #553): `validate
    // --registered` supplies the recorded source tree to the same function, so the stored copy
    // is audited by the rule register applied, not by a paraphrase. An inline `throw` here is
    // exactly what admission-context.test.ts (cli) refuses.
    const workflowDir = dirname(resolve(filePath));
    resolveAgentProfiles(definition, workflowDir);

    // Resolve workflow_context entry paths. The four context-free rules (context_wrapper enum,
    // `.raw` names, the name charset, `source.path` required) live in `parseWorkflowString`
    // Step 3c since issue #553 — every surface, file or string, refuses them identically. Only
    // the TRANSFORM needs `workflowDir`, so only the transform is here.
    if (definition.workflow_context !== undefined) {
      for (const entry of Object.values(definition.workflow_context)) {
        if (entry.source.path !== undefined)
          entry.source.path = resolve(workflowDir, entry.source.path);
      }
    }

    // Auto-register schema.json if present and not explicitly declared.
    const schemaPath = join(workflowDir, 'schema.json');
    if (existsSync(schemaPath) && definition.workflow_context?.['schema'] === undefined) {
      definition.workflow_context ??= {};
      definition.workflow_context['schema'] = {
        source: { path: schemaPath },
        description: 'Auto-registered schema.json from workflow directory',
      };
    }

    // A step that is handed the text of one of these files needs the file.
    checkInputTexts(definition);

    // Resolution metadata: stamped for EVERY file-loaded definition (v0.14) — trust_root is
    // the deployment-manifest anchor (`<trust_root>/realm.yaml`), needed by extension-free
    // workflows that consume manifest-constructed adapters by name. Core resolves/stores
    // PATHS only — it never imports modules or reads the manifest; that is the CLI's job.
    // `validate --registered` reads these two back to supply the source tree the stored copy's
    // context-dependent checks need (issue #553).
    definition.source_dir = workflowDir;
    definition.trust_root = findTrustRoot(workflowDir);
    if (definition.extensions !== undefined) {
      definition.extensions =
        typeof definition.extensions === 'string' ? [definition.extensions] : definition.extensions;
    }

    definition.origin = 'human';
  } catch (err) {
    if (err instanceof WorkflowError) attachLoaderWarnings(err, warnings);
    throw err;
  }

  return { definition, warnings, notChecked, notes };
}

/**
 * Loads a WorkflowDefinition from a YAML file on disk. UNCHANGED signature/return type — the
 * non-breaking invariant (issue #169): every existing execution caller keeps compiling and
 * printing warnings for free. Structured warnings are reachable only via
 * `loadWorkflowFromFileWithDiagnostics`.
 * @throws WorkflowError on read failure or structural validation errors.
 * @public
 */
export function loadWorkflowFromFile(
  filePath: string,
  registry?: ExtensionRegistry,
): WorkflowDefinition {
  const { definition, warnings } = loadWorkflowFromFileCore(filePath, registry);
  for (const w of warnings) console.warn(renderLoaderWarning(w));
  return definition;
}

/**
 * Same as `loadWorkflowFromFile`, but prints nothing and returns every collected `LoaderWarning`
 * alongside the definition.
 * Opt-in for callers that want to surface warnings
 * themselves (validate/register/watch/`--strict`) instead of the default console.warn behavior.
 * `notChecked` lists the `input_map` paths into data the workflow declares no shape for, which
 * `validate` reports; `notes` the placeholders and `input_map` leaves that put a step's failure
 * message into a prompt, a gated step's instructions or an `input_map`, which `validate` prints.
 * @public
 */
export function loadWorkflowFromFileWithDiagnostics(
  filePath: string,
  registry?: ExtensionRegistry,
  /** Fix 1, piece 4: the names the project's realm.yaml declares, counted as provided. */
  declared?: DeclaredNames,
): {
  definition: WorkflowDefinition;
  warnings: LoaderWarning[];
  notChecked: NotCheckedPath[];
  notes: LoaderNote[];
} {
  return loadWorkflowFromFileCore(filePath, registry, declared);
}

/**
 * Loads a WorkflowDefinition from a YAML string. UNCHANGED signature/return type — the
 * non-breaking invariant (issue #169): every existing execution caller keeps compiling and
 * printing warnings for free. Structured warnings are reachable only via
 * `loadWorkflowFromStringWithDiagnostics`.
 * Validates structure and DAG dependency references.
 * A declared `extensions` key is a hard load error — extensions require file-based loading
 * (no directory context exists to resolve relative extension module paths against).
 * @throws WorkflowError on parse failure or structural validation errors.
 * @public
 */
export function loadWorkflowFromString(
  content: string,
  registry?: ExtensionRegistry,
): WorkflowDefinition {
  const { definition, warnings } = parseWorkflowString(content, registry, undefined, {
    allowExtensions: false,
  });
  for (const w of warnings) console.warn(renderLoaderWarning(w));
  return definition;
}

/**
 * Same as `loadWorkflowFromString`, but prints nothing and returns every collected `LoaderWarning`
 * alongside the definition, and the paths not checked (`input_map`, `when`, template and
 * `remember`).
 * @public
 */
export function loadWorkflowFromStringWithDiagnostics(
  content: string,
  registry?: ExtensionRegistry,
  /** Fix 1, piece 4: the names the project's realm.yaml declares, counted as provided. */
  declared?: DeclaredNames,
): {
  definition: WorkflowDefinition;
  warnings: LoaderWarning[];
  notChecked: NotCheckedPath[];
  notes: LoaderNote[];
} {
  return parseWorkflowString(content, registry, declared, { allowExtensions: false });
}

/**
 * Detects cycles in a directed graph (issue #153), given as an adjacency map of
 * stepName -> its outgoing dependency edges (already filtered to valid DAG edges only — see
 * the call site). Depth-first search with three-state coloring (white = unvisited, gray = on the
 * current DFS path, black = fully explored) plus an explicit path stack: a back-edge to a GRAY
 * node closes a cycle, and the stack from that node's position onward IS the cycle, in order.
 *
 * Start nodes are iterated in `edges`' insertion (Map) order for deterministic output. Each
 * distinct cycle is reported once — deduped by a rotation-normalized key, since a duplicate
 * `depends_on` entry (the same dep listed twice) can otherwise cause the identical back-edge to
 * fire twice from the same DFS position.
 *
 * Pure and module-private — unit-tested directly (see yaml-loader.test.ts).
 */
function detectDependencyCycles(edges: Map<string, string[]>): string[][] {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const node of edges.keys()) color.set(node, WHITE);

  const cycles: string[][] = [];
  const seenCycleKeys = new Set<string>();
  const stack: string[] = [];

  const normalizeCycleKey = (cyclePath: string[]): string => {
    // cyclePath is e.g. ['a', 'b', 'c', 'a'] (first === last, the closing repeat). Normalize by
    // rotation over the distinct nodes so a→b→c→a and b→c→a→b dedupe to the same key.
    const nodes = cyclePath.slice(0, -1);
    let best = nodes;
    for (let i = 1; i < nodes.length; i++) {
      const rotated = [...nodes.slice(i), ...nodes.slice(0, i)];
      if (rotated.join('\0') < best.join('\0')) best = rotated;
    }
    return best.join('\0');
  };

  const dfs = (node: string): void => {
    color.set(node, GRAY);
    stack.push(node);
    for (const dep of edges.get(node) ?? []) {
      const depColor = color.get(dep);
      if (depColor === GRAY) {
        const idx = stack.indexOf(dep);
        const cyclePath = [...stack.slice(idx), dep];
        const key = normalizeCycleKey(cyclePath);
        if (!seenCycleKeys.has(key)) {
          seenCycleKeys.add(key);
          cycles.push(cyclePath);
        }
      } else if (depColor === WHITE) {
        dfs(dep);
      }
      // BLACK: already fully explored via another path — no cycle through this edge.
    }
    stack.pop();
    color.set(node, BLACK);
  };

  for (const node of edges.keys()) {
    if (color.get(node) === WHITE) dfs(node);
  }

  return cycles;
}

/**
 * Shared YAML → WorkflowDefinition parser. `allowExtensions` distinguishes file-based loading
 * (extensions permitted — a directory context exists) from string-based loading (hard error,
 * fired before any other processing).
 *
 * PURE (issue #169): never prints, never throws on a warning — every non-fatal condition is
 * collected into the returned `warnings: LoaderWarning[]` instead of console.warn'd directly.
 * Callers (loadWorkflowFromFile/loadWorkflowFromFileCore, loadWorkflowFromString) decide whether
 * to print (the default, byte-identical wrappers) or surface the structured array
 * (the `...WithDiagnostics` variants).
 * @throws WorkflowError on parse failure or structural validation errors.
 */
/**
 * Issue #586 — the per-key CONSEQUENCE clause of a schema-admission refusal: the surface that
 * would have died at run time, named exactly. One string per key, no boilerplate re-admission
 * clause (the remedy IS the re-admission). Scoped to the block's own reader — an `input_schema`
 * refusal rejects THIS step's submissions, not every step's (walk #17: "in every run" restated
 * the universality "every submission" already carries — a reader stopped to check whether it
 * added a condition; it did not).
 *
 * The VERBS are the engine's, not a paraphrase: a run start is REFUSED (no run created); an
 * execute_step / agent submission is REJECTED (`execution-loop.ts:1601-1614` counts the rejection
 * and, under an armed `validation_exhaustion`, falls through toward terminalization rather than
 * returning — either way the submission does not stand). Dropped entirely when the key is ALSO
 * prohibited on this step's kind: see `admitSchemaBlock`.
 *
 * Exported because `create_workflow` (mcp-server) mints the same `input_schema` refusal at its own
 * door: ONE home for the sentence, so the two doors cannot drift (a hand-typed second copy did —
 * walk #17's fold landed in the loader and not in the tool until the mcp cell caught it).
 */
export const SCHEMA_KEY_CONSEQUENCE = {
  params_schema: 'Every run start would be refused with that error at run time',
  input_schema:
    'Every execute_step submission to this step would be rejected with that error at run time',
  output_schema:
    'Every agent submission to this step would be rejected with that error at run time',
  trace_schema: 'Every trace submission for this step would fail with that error at run time',
} as const satisfies Record<
  (typeof SCHEMA_TYPED_WORKFLOW_KEYS)[number] | (typeof SCHEMA_TYPED_STEP_KEYS)[number],
  string
>;

/**
 * The consequence of a root `$async` on a `trace_schema` in warn mode (`trace_validation_mode`
 * missing, the engine's default, or `warn`): the check is not run, so a trace is kept unchecked —
 * never failed (`validateTraceSchema`'s warn arm). Enforce mode keeps the shared
 * `SCHEMA_KEY_CONSEQUENCE.trace_schema`; an invalid mode, refused on its own, keeps it too.
 */
const ASYNC_TRACE_WARN_CONSEQUENCE = 'Every trace for this step would go unchecked at run time';

/**
 * Ajv prefixes every strict-mode sentence with this. Issue #586 drops it from the head of a
 * REFUSAL's validity clause and re-attributes it at the tail (` (Ajv strict mode)`), because
 * `realm workflow validate` has its own `--strict` flag with a different meaning and an author
 * reading an unattributed "strict mode:" on a command they ran WITHOUT `--strict` has to work out
 * whose strictness it is (the walk read it as realm's). The advisory attributes it in prose
 * ("Ajv warns") and therefore keeps the line verbatim.
 */
const AJV_STRICT_PREFIX = 'strict mode: ';

/**
 * Walks an authored block to the JSON pointer Ajv quotes in a strict-mode line (`… at
 * "#/properties/ticket_id" (strictTypes)`) and returns the union `type` list declared there.
 * Absent (never guessed) when the line carries no pointer, the pointer does not resolve, or the
 * node's `type` is not a list of strings — the remedy then names the shape without the members.
 */
/**
 * First occurrence of `keyword` as an object key anywhere inside `block` (depth-first, declared
 * order), as a `/`-joined path relative to the block — `''` when the keyword sits at the block's
 * root, `undefined` when absent. Used only to LOCATE Ajv's strict-mode `unknown keyword` refusal
 * inside a nested schema (issue #586, walk #3); the refusal itself is the compile's, never this.
 */
function keywordPathOf(block: unknown, keyword: string, prefix = ''): string | undefined {
  if (block === null || typeof block !== 'object') return undefined;
  if (Array.isArray(block)) {
    for (let i = 0; i < block.length; i++) {
      const found = keywordPathOf(block[i], keyword, `${prefix}${prefix === '' ? '' : '/'}${i}`);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = block as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, keyword)) return prefix;
  for (const [k, v] of Object.entries(record)) {
    const found = keywordPathOf(v, keyword, `${prefix}${prefix === '' ? '' : '/'}${k}`);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A `keywordPathOf` path (`a/b/c`) as segments; `''` (the block root) is `[]`. */
function pathSegments(path: string): string[] {
  return path === '' ? [] : path.split('/');
}

/** A JSON-pointer body Ajv quotes (`/properties/a~1b`) as segments, un-escaped per RFC 6901. */
function pointerSegments(pointer: string): string[] {
  return pointer
    .split('/')
    .filter((s) => s !== '')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** The object at a JSON-pointer body inside `block`; `undefined` when the pointer does not resolve to one. */
function nodeAtPointer(block: unknown, pointer: string): Record<string, unknown> | undefined {
  let node: unknown = block;
  for (const seg of pointerSegments(pointer)) {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[seg];
  }
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return undefined;
  return node as Record<string, unknown>;
}

function unionTypesAt(block: unknown, line: string): readonly string[] | undefined {
  const at = /at "#(\/[^"]*)"/.exec(line);
  if (at === null) return undefined;
  const node = nodeAtPointer(block, at[1]!);
  if (node === undefined) return undefined;
  const declared = node['type'];
  if (!Array.isArray(declared) || declared.length === 0) return undefined;
  return declared.every((t): t is string => typeof t === 'string') ? declared : undefined;
}

/**
 * Issue #586 — realm's OWN remedy for a strict-mode advisory, per member of the class.
 *
 * Ajv's sentence is quoted as evidence, but its advice is written for whoever CONSTRUCTS the
 * validator, not for whoever wrote the schema: the union class says "use allowUnionTypes", a
 * constructor option that exists nowhere an author can reach (not a keyword, not a `realm.yaml`
 * setting, not a flag) and nowhere in realm's docs. The walk had to guess `anyOf` and test it.
 * Each arm below names a fix the author can type into the file in front of them.
 */
function strictAdvisoryRemedy(line: string, block: unknown): string {
  if (line.includes('allowUnionTypes')) {
    const types = unionTypesAt(block, line);
    const members =
      types === undefined ? '{type: …}, {type: …}' : types.map((t) => `{type: ${t}}`).join(', ');
    return `realm does not enable union types — write anyOf: [${members}] instead`;
  }
  const missing = /missing type "([^"]+)" for keyword "([^"]+)"/.exec(line);
  if (missing !== null) {
    return `add type: ${missing[1]!} beside ${missing[2]!}, or remove ${missing[2]!}`;
  }
  return 'see the Ajv strict-mode message above';
}

/** What is wrong with a `workflow_context` entry's `source` as a program of the machine, and what is right. */
function programFaultOf(source: Record<string, unknown>): string | undefined {
  const { path, program, version } = source;
  if (program === undefined)
    return version === undefined
      ? undefined
      : `.version is the word that asks a program for its version, so 'program' is needed beside it`;
  if (path !== undefined)
    return `.path and source.program are both there: an entry is a file or a program, so keep one`;
  if (typeof program !== 'string' || program.trim() === '')
    return `.program must be a program's name, such as wkhtmltopdf, or its full path`;
  if (program.includes('/') && !program.startsWith('/'))
    return `.program is '${program}', which is neither a name nor a full path. List a script of the project as a file, with 'path: ${program}'`;
  if (version !== undefined && !VERSION_WORDS.includes(version as string))
    return (
      `.version is ${typeof version === 'string' ? `'${capText(version)}'` : capText(JSON.stringify(version))}, ` +
      `and Realm asks a program for its version only with ${VERSION_WORDS.slice(0, -1).join(', ')} or ${VERSION_WORDS.at(-1)!}. ` +
      `Leave 'version' out for a program that answers to none of them: Realm still says when its file changes.`
    );
  const keys = ['program', 'version'];
  const other = Object.keys(source).find((key) => !keys.includes(key));
  if (other === undefined) return undefined;
  const closest = closestKey(other, keys);
  return (
    `: unknown key '${other}' — beside 'program' only 'version' is read.` +
    (closest === undefined ? '' : ` Did you mean '${closest}'?`)
  );
}

function parseWorkflowString(
  content: string,
  registry: ExtensionRegistry | undefined,
  declared: DeclaredNames | undefined,
  opts: { allowExtensions: boolean },
): {
  definition: WorkflowDefinition;
  warnings: LoaderWarning[];
  notChecked: NotCheckedPath[];
  notes: LoaderNote[];
} {
  // Step 1: Parse YAML
  //
  // issue #392: the position collector rides THIS parse via js-yaml's own listener — there is no
  // second parse and no parser change. If the parse throws, `finish()` is never reached and every
  // position is simply absent, which is the correct answer for a file that did not parse.
  const positions = createSourcePositionCollector();
  let raw: unknown;
  try {
    raw = load(content, { listener: positions.listener });
  } catch (err) {
    throw new WorkflowError(
      `YAML parse error: ${err instanceof Error ? err.message : String(err)}`,
      {
        code: 'RESOURCE_FORMAT_INVALID',
        category: 'RESOURCE',
        agentAction: 'report_to_user',
        retryable: false,
      },
    );
  }

  const errors: string[] = [];
  const warnings: LoaderWarning[] = [];
  // issue #424 — CHOKEPOINT 1. Every throw from here down unwinds past a populated `warnings`
  // array, and used to drop it: a workflow with a prohibited key AND a `dependson` typo reported
  // the prohibition alone. This also covers the template-resolver's own throws, which cross this
  // frame and are unreachable from any sweep of this file.
  try {
    // Finalised after the parse succeeded; resolves a semantic path to its place in the source.
    const sourceMap: SourcePositionMap = positions.finish();
    /**
     * Appends ` (step at line N)` when the step's own key can be placed, and nothing when it cannot
     * (issue #392). Used at PUSH time, never at join time — once messages are joined into one
     * string the step each came from is no longer recoverable.
     *
     * The suffix names the STEP because that is the only position this helper ever has, and saying
     * so is the point (issue #420). Across the loader the two forms are univocal:
     *
     *   `(line N)`         — the OFFENDING KEY's own line. Minted by `withKeyLine`'s first rung
     *                        below, and by the unknown-key warnings (`renderUnknownKeyMessage`),
     *                        which is key-exact-or-absent by construction: every `findUnknownKeys`
     *                        call site passes a `positionOf` that resolves the offending key's own
     *                        path, with no step fallback anywhere.
     *   `(step at line N)` — the STEP's line. This helper, and `withKeyLine`'s fallback rung.
     *
     * Before that split both rungs rendered `(line N)`, so an author could not tell a cite that
     * pointed AT the refused field from one that pointed at the declaration above it. The
     * structured channel (`line`/`column`/`endLine`/`endColumn`) is unaffected — it always carried
     * the distinction; only the prose was ambiguous.
     */
    const withStepLine = (stepName: string, message: string): string => {
      const line = sourceMap.posOf(['steps', stepName])?.line;
      return line === undefined ? message : `${message} (step at line ${line})`;
    };

    /**
     * Like `withStepLine`, but names the OFFENDING KEY's own line (issue #417).
     *
     * For a key-scoped refusal the step's line is the wrong place to send someone: a long step has
     * the key twenty lines below its own name, and the author reading `(line 40)` looks at the
     * declaration rather than at the field being refused. The position map records every pairable
     * mapping key, so the key's own line is available wherever the step's is.
     *
     * Falls back to the step's line, and then to no position at all — and the two real shapes land
     * on DIFFERENT rungs, which is why both are pinned. A step body assembled through a merge key
     * (`<<: *anchor`) leaves the KEY unpairable while the step's own name is still placeable, so it
     * falls back to the step's line. A `use_template` step, whose keys are synthesized, exists at no
     * line in the file at all and carries no position. Neither guesses — a wrong line number sends
     * an author confidently to the wrong place, which is worse than sending them nowhere.
     *
     * The two rungs render DIFFERENTLY (issue #420): rung 1 is ` (line N)`, the key's own line;
     * rung 2 is ` (step at line N)`, the step's — the same vocabulary `withStepLine` above
     * documents in full. They were previously indistinguishable, which made the fallback silently
     * claim to be a key-exact cite. The two lookups are separate rather than one `??` chain for
     * exactly that reason: a single chain cannot report WHICH rung answered.
     */
    /**
     * Issue #586 — the workflow-level sibling of `withKeyLine`. There is NO second rung here: a
     * top-level key has no enclosing step whose line could stand in for it, so the message goes
     * out UNCITED when the position cannot be resolved (the same all-or-nothing posture the
     * structured channel already takes — an absent cite and a wrong cite are different facts).
     */
    const withWorkflowKeyLine = (key: string, message: string): string => {
      const keyLine = sourceMap.posOf([key])?.line;
      return keyLine === undefined ? message : `${message} (line ${keyLine})`;
    };

    const withKeyLine = (stepName: string, key: string, message: string): string => {
      const keyLine = sourceMap.posOf(['steps', stepName, key])?.line;
      if (keyLine !== undefined) return `${message} (line ${keyLine})`;
      const stepLine = sourceMap.posOf(['steps', stepName])?.line;
      if (stepLine !== undefined) return `${message} (step at line ${stepLine})`;
      return message;
    };

    /**
     * The TOP-LEVEL sibling of `withStepLine`/`withKeyLine` (issue #553): names the line of a
     * workflow-level key such as `context_wrapper` or `workflow_context.<name>`. No step
     * fallback — there is no step — and no position at all when the key cannot be placed:
     * absent-never-wrong, the loader's standing cite doctrine.
     */
    const withTopLevelLine = (path: readonly string[], message: string): string => {
      const line = sourceMap.posOf(path)?.line;
      return line !== undefined ? `${message} (line ${line})` : message;
    };

    const notAStepObject = (stepName: string): string =>
      withStepLine(stepName, `Step '${stepName}' must be an object`);

    // Step 2: Top-level validation
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new WorkflowError('Invalid workflow: Workflow must be a non-null object', {
        code: 'VALIDATION_WORKFLOW_SCHEMA',
        category: 'VALIDATION',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }

    const doc = raw as Record<string, unknown>;

    // Mints a warning for a key that isn't authorable — checked against KNOWN_WORKFLOW_KEYS ONLY
    // (not RUNTIME_ONLY_WORKFLOW_KEYS), and BEFORE any loader-stamped field is added below.
    // Deliberately excluding runtime-only keys from "known" here means hand-authoring one (e.g.
    // `schema_version:` or `model:` in YAML) warns too — those fields are stamped by the loader
    // and any authored value is silently overwritten/ignored, which is exactly the kind of mistake
    // this check exists to surface (issue #144). Under the #170 flip UNKNOWN_WORKFLOW_KEY is
    // 'error', so the authoring boundary (validate/register/watch) REFUSES the file over it while
    // execution surfaces stay lenient.
    //
    // ONE exception (issue #559): a key in the author's extension namespace (`isExtensionKey`)
    // mints NOTHING — it is the author's own field (a YAML anchor host, a tooling note), carried
    // verbatim into the definition (the cast below adds no field pick) and never read by realm.
    // The reserved sub-namespace does NOT get that pass: a `x-realm-` key falls through to the
    // ordinary mint below and is retargeted (the `.map` after) to a message naming the reservation.
    {
      const workflowId = typeof doc['id'] === 'string' ? doc['id'] : '<unknown>';
      warnings.push(
        ...findUnknownKeys(doc, KNOWN_WORKFLOW_KEYS, {
          scope: 'workflow',
          code: 'UNKNOWN_WORKFLOW_KEY',
          id: workflowId,
          isExtension: isExtensionKey,
          positionOf: (key) => sourceMap.posOf([key]),
        }).map((w) => {
          // TWO targeted messages (issue #559): same code, same policy — sentences built by
          // interpolating the exported consts, never a quoted literal, because the D5 never-read
          // witness scans this very file for that exact quoting shape.
          //
          // Both arms are POSITIVE `if`s that return, never a guard-and-early-return — that shape
          // is load-bearing: a guard followed by an unconditional `return` makes any arm placed
          // after it unreachable (and fails to compile — TS narrows `w.key` to `undefined` past
          // the point the guard already excluded it). Ending in a bare `return w;` is what lets a
          // future third arm append cleanly.
          //
          // ORDER matters: the reserved-prefix check runs FIRST, matched case-insensitively (a
          // key that lowercases into `x-realm-…` is realm's reserved sub-namespace regardless of
          // how the author capitalized it — the alternative, checking case-only first, would
          // catch `X-Realm-Foo` under "you spelled the namespace right, just wrong case" and hand
          // it a remedy that runs the author straight into the RESERVED refusal on the very next
          // try). Because the reserved check already consumes every case-variant of its own
          // prefix, the case-only arm below only ever sees a key that is NOT in the reserved
          // sub-namespace under any capitalization.
          if (w.key === undefined) return w;
          const at = w.line === undefined ? '' : ` (line ${w.line})`;
          if (w.key.toLowerCase().startsWith(RESERVED_EXTENSION_PREFIX)) {
            return {
              ...w,
              message:
                `workflow '${workflowId}': unknown key '${w.key}'${at} — the ` +
                `'${RESERVED_EXTENSION_PREFIX}' prefix is reserved for realm's own future ` +
                `extension keys; any other '${EXTENSION_KEY_PREFIX}' name is yours to use (an ` +
                `extension key is carried verbatim and never read).`,
            };
          }
          // A CASE-ONLY miss (e.g. `X-Foo`): the likeliest authoring slip for a prefix
          // convention — the capital-`X-` habit comes from HTTP headers. Never reached by an
          // actual lowercase `x-` key (those were already skipped by `isExtension` before the
          // mint), so this arm fires only for a key that MEANT the namespace and missed the case.
          if (w.key.toLowerCase().startsWith(EXTENSION_KEY_PREFIX)) {
            return {
              ...w,
              message:
                `workflow '${workflowId}': unknown key '${w.key}'${at} — the extension ` +
                `namespace is lowercase: a key starting '${EXTENSION_KEY_PREFIX}' is the ` +
                `author's, carried verbatim and never read; '${w.key}' is not one.`,
            };
          }
          // The likeliest slip for `defaults`: the stamp of the same name says who wrote the workflow.
          if (w.key === 'model') {
            return {
              ...w,
              message:
                `${w.message.replace(/\.$/, '')} — to choose the model of the agent steps, write ` +
                `'defaults:' with 'model:' under it, or 'model' on a step.`,
            };
          }
          return w;
        }),
      );
    }

    // #651 (651-L): the top-level values and tool-server entries whose type is not the documented
    // one, minted here, before any structural refusal below, so they ride its `err.warnings`.
    warnings.push(...checkWorkflowFieldTypes(doc, sourceMap));
    // The character Realm keeps in an `id`, beside it for the same reason.
    warnings.push(...checkWorkflowId(doc['id'], sourceMap));

    // Project extensions: hard error for string-based loading (fires before any other
    // processing); shape validation (string | string[], relative-only) for file-based loading.
    if ('extensions' in doc && doc['extensions'] !== undefined) {
      if (!opts.allowExtensions) {
        throw new WorkflowError(
          `Invalid workflow: 'extensions' requires file-based loading — no directory context is ` +
            `available to resolve extension module paths. Register this workflow from its YAML ` +
            `file (realm workflow register <path>).`,
          {
            code: 'VALIDATION_WORKFLOW_SCHEMA',
            category: 'VALIDATION',
            agentAction: 'report_to_user',
            retryable: false,
          },
        );
      }
      errors.push(...validateExtensionsDeclaration(doc['extensions']));
    }

    const REQUIRED_TOP_LEVEL = ['id', 'name', 'version', 'steps'];
    for (const field of REQUIRED_TOP_LEVEL) {
      if (!(field in doc)) {
        errors.push(`Missing required field: '${field}'`);
      }
    }

    if ('version' in doc && typeof doc['version'] !== 'number') {
      errors.push(`'version' must be a number`);
    }
    if (
      'steps' in doc &&
      (typeof doc['steps'] !== 'object' || doc['steps'] === null || Array.isArray(doc['steps']))
    ) {
      errors.push(`'steps' must be a non-null object`);
    }

    if (errors.length > 0) {
      throw new WorkflowError(`Invalid workflow: ${errors.join('; ')}`, {
        // issue #425: the pre-join strings — see the profile collector above.
        errors: [...errors],
        code: 'VALIDATION_WORKFLOW_SCHEMA',
        category: 'VALIDATION',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }

    // Step 1b: Resolve template instantiations before validation.
    const rawTemplates = (doc['templates'] ?? {}) as Record<string, TemplateDefinition>;
    if (Object.keys(rawTemplates).length > 0 || hasUseTemplateInSteps(doc['steps'])) {
      const steps = doc['steps'] as Record<string, unknown>;
      // Their kinds first: filling in stops at the first fault. The steps that are no map are listed
      // with them here, or by the per-step check below when the templates have no fault.
      const templateErrors = usedTemplateProblems(steps, rawTemplates, withTopLevelLine);
      if (templateErrors.length > 0) {
        for (const [name, step] of Object.entries(steps)) {
          if (kindOf(step) !== 'a map') templateErrors.push(notAStepObject(name));
        }
        throw new WorkflowError(`Invalid workflow: ${templateErrors.join('; ')}`, {
          errors: templateErrors,
          code: 'VALIDATION_WORKFLOW_SCHEMA',
          category: 'VALIDATION',
          agentAction: 'report_to_user',
          retryable: false,
        });
      }
      doc['steps'] = resolveTemplates(steps, rawTemplates);
    }

    const stepsRaw = doc['steps'] as Record<string, unknown>;

    // Finalizer-bearing workflows write every claim `deadline: null` (issue #101), so a per-step
    // `idempotent` hint is INERT there (never cron-reclaimable). Used only to WARN below.
    const hasFinalizerStep = Object.values(stepsRaw).some(
      (s) =>
        typeof s === 'object' &&
        s !== null &&
        (s as Record<string, unknown>)['execution'] === 'finalizer',
    );

    /**
     * Issue #586 — SCHEMA ADMISSION. Every AUTHORED JSON-Schema block is compiled here through
     * `compileCapturing`, the same inner compile the run time validates through (issue #560: it
     * writes the run time's cache, so the first check reuses this compile), so a block that
     * cannot compile is refused on its own line instead of killing the surface that first touches
     * it at run time with a bare Ajv error (#556's envelope). The key set is
     * `SCHEMA_TYPED_WORKFLOW_KEYS` / `SCHEMA_TYPED_STEP_KEYS`, each `satisfies` its known-key list,
     * so a schema-typed key that is not a known key fails `tsc`.
     *
     * Returns TRUE when the block was refused — the caller skips every later check that reads the
     * block STRUCTURALLY (the structured-output eligibility walk, the B10 default_output proof),
     * so one malformed block mints ONE error, never a cascade.
     */
    const admitSchemaBlock = (
      block: unknown,
      key: string,
      stepName: string | undefined,
      consequence: string | undefined,
      // The step's `trace_validation_mode` as written (`undefined` for a workflow-level block); it
      // is read by the `$async` arm only, for a `trace_schema`.
      traceMode: unknown,
    ): boolean => {
      const where = stepName === undefined ? '' : `Step '${stepName}': `;
      const blockPath = stepName === undefined ? [key] : ['steps', stepName, key];
      // The cite is the OFFENDING KEYWORD's own line wherever the validator points at one (walk
      // #5, T1): this loader's `(line N)` convention is "the key's own line", and a refusal that
      // NAMES a keyword six levels down while citing the block head — 11 lines away in the walk —
      // taught the author to distrust the number. Rung 1 = the keyword's line (each class's own
      // locator, below); rung 2 = the block's key line (a null or non-object block, a dangling
      // $ref with no `$ref` key, or a position the source map cannot place — an alias's expansion
      // has no positions of its own); then withKeyLine's own step-line rung.
      const cite = (message: string, inner?: readonly string[]): string => {
        if (inner !== undefined) {
          const line = sourceMap.posOf([...blockPath, ...inner])?.line;
          if (line !== undefined) return `${message} (line ${line})`;
          // A keyword was named but the source map cannot place it inside the block, while the
          // block's own key resolves: the value is not written here — an anchor alias (`*name`)
          // or a merge — so the cite says so instead of sending the author to a line that does
          // not carry the keyword the message names (walk #6, YELLOW-1).
          const blockLine = sourceMap.posOf(blockPath)?.line;
          if (blockLine !== undefined) {
            return (
              `${message} (line ${blockLine}; the keyword is not written on this line — it ` +
              `sits in a value declared elsewhere, e.g. at an anchor)`
            );
          }
        }
        return stepName === undefined
          ? withWorkflowKeyLine(key, message)
          : withKeyLine(stepName, key, message);
      };
      // PRESENCE = `!== undefined`, the five runtime guards' own predicate (execution-loop's
      // input/output/trace guards and the params guards on listen/start_run_batch). Never
      // truthiness, never `!= null`: a null block IS present at run time, where it dies with a
      // bare V8 TypeError reading '$id' off null — so it is refused here, with its own clause
      // instead of that text. `true`, `false` and `{}` are LEGAL schemas (Ajv compiles all three;
      // `false` rejects every value, which is a choice, not a defect).
      // The null arm carries NO consequence clause, on every kind: the other clauses say "would
      // be rejected with THAT error", and when nothing compiled there is no "that error" to refer
      // to — a dangling referent is the #524 class. The remedy carries the whole instruction —
      // and it names the two ACTS (the review walk found the bare "fix the schema" here, the one
      // non-act remedy left among the siblings, on the commonest typo: a key typed and left empty).
      if (block === null) {
        errors.push(
          cite(
            `${where}'${key}' is null, not a schema (a JSON-Schema block is an object, or the ` +
              `boolean true/false); write a schema under '${key}', or remove it.`,
          ),
        );
        return true;
      }
      const strictLines: string[] = [];
      try {
        compileCapturing(block as JsonSchema, (line) => strictLines.push(line));
      } catch (err) {
        // A root `$async`: refused in its own four clauses, by type (never by the message the
        // arms below read) — the validity once, the key's consequence, the remedy.
        if (isAsyncSchemaRefusal(err)) {
          const validity = asyncSchemaValidity((block as Record<string, unknown>)['$async']);
          // A trace schema in warn mode is never failed at run time, only left unchecked: the
          // shared "would fail with that error" would not be true of it.
          const said =
            key === 'trace_schema' &&
            consequence !== undefined &&
            (traceMode === undefined || traceMode === 'warn')
              ? ASYNC_TRACE_WARN_CONSEQUENCE
              : consequence;
          errors.push(
            cite(
              said === undefined
                ? `${where}'${key}' declares ${validity}; remove \`$async\` from the schema.`
                : `${where}'${key}' declares ${validity}. ${said}; remove \`$async\` ` +
                    `from the schema.`,
            ),
          );
          return true;
        }
        // Ajv's own sentence, UNTOUCHED, is the input to three deterministic LOAD-ONLY transforms
        // below. Every arm keyed on it reads THIS raw string, never a transformed one — the
        // transforms rewrite exactly the tokens the arms match on.
        const raw = err instanceof Error ? err.message : String(err);
        // The `x-` arm (#559's namespace is the TOP of the workflow file only — it does not
        // extend into a JSON-Schema block, where realm's validator refuses every unknown
        // keyword). Same construction decides the refusal; only the remedy clause is tailored,
        // the #582 step-level-tail pattern.
        // The probe INTERPOLATES the prefix const — it never quotes an `x-` literal (the #559 D5
        // never-read witness scans every engine/loader source file for exactly that literal, and
        // the loader's own unknown-key arms already follow this rule).
        // CASE-INSENSITIVE on the prefix — the #582 rule one level up: `X-Note` is the same
        // author confusion as `x-note`, and Ajv echoes the keyword's own spelling.
        const extensionKeywordPrefix = `${AJV_STRICT_PREFIX}unknown keyword: ${JSON.stringify(
          EXTENSION_KEY_PREFIX,
        ).slice(0, -1)}`;
        const isUnknownKeyword = raw.toLowerCase().startsWith(extensionKeywordPrefix.toLowerCase());
        // The "move it to the top" branch FORKS on the keyword's own spelling (#586 walk #2, F1):
        // followed literally, `X-Note` and `x-realm-note` were refused AGAIN at the top of the file
        // by the #559/#582 arms — a remedy that fails when followed. Same three arms as the
        // top-level namespace itself, reserved first (case-insensitive), then the lowercase rule.
        const keywordMatch = /unknown keyword: ("(?:[^"\\]|\\.)*")/.exec(raw);
        const keyword =
          keywordMatch === null ? '' : (JSON.parse(keywordMatch[1] ?? '""') as string);
        // A key that is reserved AND capitalized (`X-Realm-Note`) has two problems; naming one
        // sent the author to the top of the file spelled `X-Note`, refused there by the case arm
        // (walk #3). Both constraints in one clause, reserved first.
        // ONE clause carries the act AND the reason (walk #16: a rule clause "lives at the top of
        // the workflow file only" followed by "move it to the top of the file" was the same fact
        // in two spellings eleven words apart): the move names the destination and why it is the
        // destination. When the key must ALSO change its name, the rename comes FIRST and acts on
        // "it", then the move (walk #17: a trailing ", under a lowercase <prefix> name" attached to
        // the destination on first read — the reader re-read to find its subject).
        const moveTo =
          `move it to the top of the workflow file, where the '${EXTENSION_KEY_PREFIX}' ` +
          `extension namespace lives`;
        const moveClause = keyword.toLowerCase().startsWith(RESERVED_EXTENSION_PREFIX)
          ? keyword.startsWith(EXTENSION_KEY_PREFIX)
            ? `rename it to an '${EXTENSION_KEY_PREFIX}' name outside the reserved ` +
              `'${RESERVED_EXTENSION_PREFIX}' prefix and ${moveTo}`
            : `rename it to a lowercase '${EXTENSION_KEY_PREFIX}' name outside the reserved ` +
              `'${RESERVED_EXTENSION_PREFIX}' prefix and ${moveTo}`
          : isExtensionKey(keyword)
            ? moveTo
            : `rename it to a lowercase '${EXTENSION_KEY_PREFIX}' name (the extension ` +
              `namespace is lowercase) and ${moveTo}`;
        // The `format` class carries its own executable remedy in the consequence clause (below);
        // a trailing generic "fix the schema" after it read as weaker advice than the advice just
        // given (walk #2) — so that arm mints no separate remedy.
        const isUnknownFormat = raw.startsWith('unknown format "');
        // The `format` remedy is composed below once the property's type is known; the slot is
        // filled after the locators run.
        // The D8 clause states the rule ONCE (walk #14: the opener already says "refused by
        // realm's validator"; "realm's validator refuses every unknown keyword" 25 words later
        // read as a second rule) and carries no tracker reference (three walkers stopped on
        // `(issue #559)` — the docs page is where provenance lives). An ORDINARY unknown keyword
        // gets its own act, never the generic "fix the schema".
        // The D8 clause states the rule ONCE and from one side (walk #15: "lives at the top only,
        // and inside a schema block … is refused" was the same fact stated twice; the validity
        // clause already says the key is not a JSON-Schema keyword) and carries no tracker cite
        // (three walkers stopped on `(issue #559)` — the docs page is where provenance lives). An
        // ORDINARY unknown keyword is handed its near-miss when the validator knows one
        // (`minlength` → `minLength`, walk #15), else told to correct its spelling — never the
        // generic "fix the schema".
        // A wrong suggestion is worse than none (the #169 helper's own doctrine) and its
        // threshold — two edits on a three-letter key — turned `foo` into "write 'not'" on the
        // built CLI. The near-miss is the MODAL typo only: a case-only mismatch (`minlength`,
        // `additionalproperties`), or a candidate sharing the first letter within two characters
        // of length (`tpye` → `type`, `enun` → `enum`); anything else is told to correct its
        // spelling, never handed a guess.
        const nearMiss = (() => {
          if (keywordMatch === null || keyword === '' || isUnknownKeyword) return undefined;
          const known = knownSchemaKeywords();
          const lower = keyword.toLowerCase();
          const caseOnly = known.find((k) => k.toLowerCase() === lower);
          if (caseOnly !== undefined) return caseOnly;
          const plausible = known.filter(
            (k) => k[0]?.toLowerCase() === lower[0] && Math.abs(k.length - keyword.length) <= 2,
          );
          return closestKey(keyword, plausible);
        })();
        let remedy: string | undefined = isUnknownKeyword
          ? `remove it, or ${moveClause}`
          : keywordMatch !== null && keyword !== ''
            ? nearMiss === undefined
              ? `remove '${keyword}', or correct its spelling`
              : `remove '${keyword}', or write '${nearMiss}' if that is what you meant`
            : isUnknownFormat
              ? undefined
              : 'fix the schema';
        // TRANSFORM 1 (#586 walk J1-b/J8-c; since walk #13 the FALLBACK only — the meta-schema
        // class composes its own sentence below) — Ajv's pointers are rooted at `data`, which is the
        // SCHEMA DOCUMENT here, not the author's key: `data/type` meant `params_schema.type` and
        // the reader had to learn the translation. Every other cite in this loader speaks the
        // author's own path, so this one does too.
        // TRANSFORM 2 (walk J8-b) — `strict mode: ` printed unattributed by a command that has
        // its OWN `--strict` with a different meaning (escalate warnings). Dropped from the head
        // and re-attributed at the tail of the validity clause, the way the advisory already
        // attributes it. Applies to the `x-` arm's validity clause too — same sentence.
        let detail = raw.replace(/\bdata\//g, `${key}/`);
        if (detail.startsWith(AJV_STRICT_PREFIX)) {
          detail = `${detail.slice(AJV_STRICT_PREFIX.length)} (Ajv strict mode)`;
        }
        // The strict-mode unknown-keyword class is the ONE class Ajv reports with no location
        // (the meta-schema class carries `data/…`, the format class `at path "#/…"`): in a big
        // block the author greps for the keyword (walk #3). Realm walks the block for the
        // keyword's own path, names it, and cites its line.
        let citeInner: string[] | undefined;
        if (keywordMatch !== null && keyword !== '') {
          // The unknown-keyword class speaks realm's OWN sentence too (walk #14 — the vendor's
          // `unknown keyword: "…" (Ajv strict mode)` was the one refusal left in the
          // validator's voice: a double-quoted token, no value echoed, a library name and its mode
          // with no act attached): the keyword, the value as written, the containing path.
          const path = keywordPathOf(block, keyword);
          const container =
            path === undefined ? undefined : nodeAtPointer(block, path === '' ? '' : `/${path}`);
          const written = container === undefined ? undefined : container[keyword];
          const here =
            written === undefined ? '' : ` ('${keyword}: ${renderAuthoredValue(written)}' here)`;
          // No path at the block root (walk #16: `at "input_schema"` eight words after
          // `'input_schema' is refused` located nothing).
          const at = path === undefined || path === '' ? '' : `, at "${key}/${path}"`;
          detail = `'${keyword}' is not a JSON-Schema keyword${here}${at}`;
          if (path !== undefined) citeInner = [...pathSegments(path), keyword];
        }
        // TRANSFORM 4 (walk #5, T4) — the `format` class's validity clause said `ignored` (Ajv's
        // verb, for a validator that would carry on) one word after realm said `Invalid`. The verb
        // goes and the pointer speaks the author's path, as TRANSFORM 1 does for the meta-schema
        // class; the cite is the `format` key's own line.
        const formatAt = isUnknownFormat ? /at path "#(\/[^"]*)?"/.exec(raw) : null;
        let formatOnString = false;
        if (formatAt !== null) {
          // The whole validity clause is realm's for this class, and its ORDER is the point:
          // Ajv's `unknown format "email"` (walk #6) and realm's own `'format' is not accepted
          // ("email" here, …)` (walk #8) both read as a value-specific refusal, and both walkers
          // executed a second format value and were refused identically. The universal fact
          // comes FIRST — the keyword itself is unsupported, every value — and the value after it,
          // framed as one of many, so the invitation is never issued; then the path; no colon.
          // …and the keyword TRAVELS WITH its value (`'format: email'`): a bare `"email"` beside a
          // property named `email` read as the property (walks #10, #11).
          const formatValue = /unknown format "([^"]*)"/.exec(raw)?.[1] ?? '';
          const formatPointer = formatAt[1] ?? '';
          detail =
            `the 'format' keyword is unsupported, whatever its value ('format: ${formatValue}' ` +
            `here)${formatPointer === '' ? '' : `, at "${key}${formatPointer}"`}`;
          citeInner = [...pointerSegments(formatAt[1] ?? ''), 'format'];
          // The `pattern` hint is offered only where it can fire — and as an ACTION, not a fact
          // (walk #9: "a 'pattern' expresses the shape you need" inside an imperative sentence
          // read as something to infer, not to do): a property declared
          // `type: string`. On any other type a `pattern` is inert and mints the strictTypes
          // advisory on the next validate (walk #8 executed `type: integer`).
          formatOnString = nodeAtPointer(block, formatAt[1] ?? '')?.['type'] === 'string';
        } else if (citeInner === undefined) {
          {
            // A dangling `$ref` (`can't resolve reference …`) takes this path too: the structured
            // check re-compiles on the failure path and names the `$ref` SITE where Ajv names
            // only the target — the meta class's last member left in the validator's voice with a
            // non-act remedy (`fix the schema`), caught by the second fidelity read.
            // The meta-schema class: realm's OWN sentence from the validator's structured first
            // error (walk #13 — the cascade `must be equal to one of the allowed values, must be
            // array, must match a schema in anyOf` was three demands for one typo, the second
            // obeyed literally at the cost of a round trip, and `fix the schema` was not an act):
            // the keyword, what it must be (the allowed values / the expected shape), the value
            // as written, the path, and a remedy that names what to type. The validator's words
            // stay only where the structured check does not reproduce the failure.
            const failure = describeSchemaFailure(block);
            if (failure !== undefined) {
              const composed = composeSchemaFailure(failure, key, block);
              detail = composed.detail;
              remedy = composed.remedy;
              citeInner = composed.segments;
            } else {
              const ptr = /\bdata\/(\S+)/.exec(raw);
              if (ptr !== null) citeInner = pointerSegments(ptr[1]!.replace(/,$/, ''));
            }
          }
        }
        // TRANSFORM 3 (walk J8-a) — the `format` class's remedy is its OWN, never the generic
        // "fix the schema" after it (walk #2: weaker advice after specific advice read as a
        // contradiction); the validity clause carries the fact about the validator (no format
        // value is accepted) on every kind.
        // The `format` arm keeps the FAMILY shape — validity, then the per-key run-time
        // consequence (dropped on a non-consuming kind like every class), then the remedy (walk
        // #12: with the remedy in the consequence slot, A read as a style objection beside B and C
        // while all three are identical hard refusals; the clause is TRUE for `format` — the
        // compile throws at run time exactly as for the other classes). Each remedy alternative is
        // a WHOLE act (walk #11: "add a 'pattern'" obeyed at its narrowest — `format` left in place
        // — returned the identical line): remove, or replace.
        if (isUnknownFormat) {
          remedy =
            `remove the 'format' keyword` +
            (formatOnString
              ? ", or replace it with a 'pattern' that expresses the string shape you need"
              : '');
        }
        const consequenceText = consequence;
        // The OPENER is true per class (walk #11): an unknown keyword or a `format` is valid JSON
        // Schema by the spec — realm's strict validator declines it — so only the meta-schema
        // class may say "not a valid JSON Schema".
        const opener = isStrictModeRefusal(raw)
          ? "is refused by realm's validator"
          : 'is not a valid JSON Schema';
        // When the key is ALSO prohibited on this step's kind the registry has ALREADY minted its
        // own refusal saying the key is never read here (#517) — a consequence clause claiming
        // this step's submissions would be rejected by it would CONTRADICT that refusal in the
        // same render (the #524 walk's boarded advisory-beside-a-refusal class). Drop the clause;
        // the validity half and the remedy are true on every kind.
        errors.push(
          cite(
            consequenceText === undefined
              ? `${where}'${key}' ${opener} — ${detail}; ${remedy ?? 'fix the schema'}.`
              : `${where}'${key}' ${opener} — ${detail}. ${consequenceText}` +
                  `${remedy === undefined ? '' : `; ${remedy}`}.`,
            citeInner,
          ),
        );
        return true;
      }
      for (const line of strictLines) {
        // The advisory cites the keyword it is about, too (walk #5, T1): the union arm's `type`,
        // the missing-type arm's keyword, otherwise the node Ajv's pointer names — and the block's
        // key line when the line carries no pointer the source map can place.
        const at = /at "#(\/[^"]*)?"/.exec(line);
        const node = at === null ? undefined : pointerSegments(at[1] ?? '');
        const missingFor = /for keyword "([^"]+)"/.exec(line);
        const inner =
          node === undefined
            ? undefined
            : line.includes('allowUnionTypes')
              ? [...node, 'type']
              : missingFor !== null
                ? [...node, missingFor[1]!]
                : node;
        const pos =
          (inner === undefined ? undefined : sourceMap.posOf([...blockPath, ...inner])) ??
          sourceMap.posOf(blockPath);
        warnings.push({
          code: 'SCHEMA_STRICT_ADVISORY',
          severity: resolveSeverity('SCHEMA_STRICT_ADVISORY'),
          scope: stepName === undefined ? 'workflow' : 'step',
          ...(stepName === undefined ? {} : { step: stepName }),
          key,
          ...(pos !== undefined
            ? { line: pos.line, column: pos.column, endLine: pos.endLine, endColumn: pos.endColumn }
            : {}),
          // `key` names the BLOCK (which schema); `line`/`column` point at the KEYWORD the line is
          // about (walk #6, YELLOW-3) — two granularities in one object, by design: a consumer that
          // wants the block reads `key`, one that wants to jump reads the position.
          // The `(line N)` tail lives in `message`, the unknown-key family's own shape:
          // `renderLoaderWarning` ECHOES `message` verbatim and never recomposes from the
          // structured fields (diagnostics.ts), so a warning whose line lives only on the
          // structured channel prints uncited on every CLI surface.
          // The remedy is REALM's, not Ajv's (#586 walk J2-a): Ajv's own advice for the union
          // class is "use allowUnionTypes", a CONSTRUCTOR option no author can set from a
          // workflow file, a `realm.yaml` or a flag, with zero occurrences in realm's docs. The
          // quoted line stays as evidence; the executable fix goes beside it.
          // The quoted line speaks the author's key in place of Ajv's `#` root (walk #9: the
          // refusal said `at "input_schema/…"` and the advisory `at "#/…"` for the same kind of
          // place a minute apart, and nothing said `#` IS the block). The remedy and the union
          // walk still read the ORIGINAL line — only the rendered text changes.
          message:
            `${where}'${key}' compiles, but Ajv warns: ${line.replace(/ at "#/, ` at "${key}`)}. Remedy: ` +
            `${strictAdvisoryRemedy(line, block)}. This advisory clears when the schema is ` +
            `fixed; nothing is printed at run time.` +
            (pos === undefined ? '' : ` (line ${pos.line})`),
        });
      }
      return false;
    };

    for (const key of SCHEMA_TYPED_WORKFLOW_KEYS) {
      if (doc[key] !== undefined) {
        admitSchemaBlock(doc[key], key, undefined, SCHEMA_KEY_CONSEQUENCE[key], undefined);
      }
    }

    // Step 3: Per-step validation
    // The workflow's step names in declared order: a precondition's or a guard's path must start
    // with one of them (issue #933).
    const stepNames = Object.keys(stepsRaw);
    // Fix 1, piece 2a: the `when` leaves every check below accepted, judged against what the
    // workflow declares at the end (`when-paths.ts`), so a leaf gets at most one finding.
    const admittedWhen: WhenLeaf[] = [];
    // Gap 3, units 1b-i and 3c: the `remember:` and `recall:` blocks of the steps they go on, their
    // paths judged at the end; each block the checks below accept, for the rules on key names; and
    // every memory name a step says it saves, its block refused or not.
    const memoryBlocks: MemoryBlockAt[] = [];
    const rememberWriters: RememberWriter[] = [];
    const savedMemories = new Set<string>();
    for (const [stepName, stepRaw] of Object.entries(stepsRaw)) {
      if (typeof stepRaw !== 'object' || stepRaw === null || Array.isArray(stepRaw)) {
        errors.push(notAStepObject(stepName));
        continue;
      }
      const step = stepRaw as Record<string, unknown>;

      // issue #220 §4c (PR-3): HOISTED out of the `when`-only block below (was block-local there) so
      // ALL THREE condition surfaces (when/abort_unless/preconditions) can thread the real
      // depends_on list into validateConditionLeaf's `$settlement` one-hop check. Previously
      // abort_unless/preconditions passed a literal `[]` (no reference validation existed for them
      // at all); the legacy when-only depends_on/run.params check (validateWhenReference) is
      // UNCHANGED — it still fires ONLY for `surface === 'when'`. This is a LIFT, not a new
      // computation — byte-identical to the previous block-local `dependsOn` for `when`'s own use.
      // The step's kind, once, for every kind-forked check below (undefined = malformed or
      // missing execution — already refused by the invalid-execution/required error).
      const stepKind = VALID_EXECUTIONS.has(step['execution'] as string)
        ? (step['execution'] as ExecutionMode)
        : undefined;
      const dependsOn = Array.isArray(step['depends_on'])
        ? (step['depends_on'] as unknown[]).filter((d): d is string => typeof d === 'string')
        : [];

      // issue #586 — SCHEMA ADMISSION for this step's authored blocks, BEFORE any check that
      // reads one structurally (the structured-output eligibility walk and the B10 default_output
      // proof, both below): a refused block is never handed to them, so one malformed schema
      // mints exactly one error.
      const refusedSchemaKeys = new Set<string>();
      for (const key of SCHEMA_TYPED_STEP_KEYS) {
        if (step[key] !== undefined) {
          // `undefined` consequence = the key is prohibited on THIS step's kind, so the registry
          // walk above already refused it and the clause would contradict that refusal.
          const kindProhibited =
            stepKind !== undefined && !consumedKindsFor(key).includes(stepKind);
          if (
            admitSchemaBlock(
              step[key],
              key,
              stepName,
              kindProhibited ? undefined : SCHEMA_KEY_CONSEQUENCE[key],
              step['trace_validation_mode'],
            )
          ) {
            refusedSchemaKeys.add(key);
          }
        }
      }

      // WARN (do not reject) on an unknown step key — runs after template resolution above, so a
      // template-expanded step's keys are checked too. Same non-breaking posture as the
      // workflow-level check (issue #144).
      //
      // NO extension namespace at step level (issue #559): step keys are the #417 consumption
      // registry, a closed set where an inert key is a load error by ratified policy. So NO
      // `isExtension` ctx is passed here, and EVERY key starting with the raw `x-` prefix —
      // `x-realm-…` included, since the reservation is a top-level-only concept — still mints
      // UNKNOWN_STEP_KEY, retargeted below to a message pointing the author at the top level.
      warnings.push(
        ...findUnknownKeys(step, KNOWN_STEP_KEYS, {
          scope: 'step',
          code: 'UNKNOWN_STEP_KEY',
          step: stepName,
          positionOf: (key) => sourceMap.posOf(['steps', stepName, key]),
        }).map((w) => {
          // TARGETED message for an `x-` step key (issue #559): the namespace is top-level only,
          // so the remedy is "move it", not "is this a typo" — did_you_mean is dropped because
          // the targeted message is complete (a suggestion across the boundary would be noise).
          //
          // The tail forks on whether the key falls in the RESERVED sub-namespace (issue #582):
          // following the plain "move it to the top" remedy for a reserved name (e.g.
          // `x-realm-foo`, `x-Realm-foo`) lands the author on the RESERVATION refusal one level
          // up — a two-round-trip. The reserved check is case-insensitive here for the same
          // reason `isExtensionKey` is: the reservation holds in every capitalization.
          if (w.key === undefined || !w.key.startsWith(EXTENSION_KEY_PREFIX)) return w;
          const at = w.line === undefined ? '' : ` (line ${w.line})`;
          const { did_you_mean: _dropped, ...rest } = w;
          const reserved = w.key.toLowerCase().startsWith(RESERVED_EXTENSION_PREFIX);
          return {
            ...rest,
            message:
              `step '${stepName}': unknown key '${w.key}'${at} — '${EXTENSION_KEY_PREFIX}' ` +
              `extension keys are accepted only at the top level of a workflow file; step keys ` +
              `are a closed set. Move it to the top of the file` +
              (reserved
                ? ` under a name outside the reserved '${RESERVED_EXTENSION_PREFIX}' prefix.`
                : `.`),
          };
        }),
      );

      // issue #220 §4c PR ordering interlock: `$settlement` is reserved NOW (PR-1) even though the
      // namespace it names is not minted until a later PR — else the inter-PR gap could register a
      // `$settlement`-named step that becomes a load-refused fossil the instant the mint ships.
      if (stepName === 'run' || stepName === 'context' || stepName === '$settlement') {
        errors.push(`Step name '${stepName}' is reserved and cannot be used as a step identifier`);
      }

      // Reject integer-like step names: JS object iteration reorders integer-like keys ahead
      // of insertion order, which would silently break the declaration-order guarantees the
      // eligibility loops and finalizer drain rely on (both iterate via Object.entries).
      if (/^\d+$/.test(stepName)) {
        errors.push(
          `Step name '${stepName}' is invalid: integer-like names reorder under JS object ` +
            `iteration and would break declaration-order execution. Use a non-numeric name.`,
        );
      }

      const REQUIRED_STEP = ['description', 'execution'];
      for (const field of REQUIRED_STEP) {
        if (!(field in step)) {
          errors.push(
            withStepLine(stepName, `Step '${stepName}': missing required field '${field}'`),
          );
        }
      }

      if ('execution' in step && !VALID_EXECUTIONS.has(step['execution'] as string)) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': invalid execution value '${String(step['execution'])}'; must be 'auto', 'agent', 'guard', or 'finalizer'`,
          ),
        );
      }

      // issue #517 (the drive-flip): ONE registry-driven walk mints every kind-prohibition —
      // for each declared key × the step's kind, a `prohibited` cell WITHOUT an except arm
      // mints exactly one refusal, message text per-cell data (renderRegistryProhibition).
      // Sits at the sequence position of the EARLIEST check it replaced (the old finalizer
      // prohibited-field loop), so minted refusals still precede the structural finalizer/guard
      // requirements below. Multi-fire is dead by construction (one lookup, one refusal per
      // key×kind), and a multi-bad-key step now errors in YAML declaration order.
      //
      // Except-bearing cells are SKIPPED — their value-conditional checks stay hand-written
      // (today exactly trust×finalizer, below). Companion/value/sub-key rules are not minted at
      // all (the clang line): toolsMissing, the tools agent+handler clause, the gate block,
      // retry E1-E3, structured_output literal+eligibility, pos-int checks all stay hand-written
      // further down. (The schema-typed keys' own COMPILE is no longer hand-written per key
      // either: `admitSchemaBlock` above walks SCHEMA_TYPED_STEP_KEYS — issue #586.)
      //
      // The kind gate is deliberate: on a step whose `execution` is missing or not one of the
      // four kinds, the registry has no row to consult, so NO per-key kind refusal is minted —
      // the invalid-execution/missing-required error above is the whole verdict. (Pre-#517 the
      // per-key `!== '<kind>'` twins ALSO fired on malformed kinds; that was per-key advice
      // keyed to a kind nobody declared. The workflow is refused either way — the refusal
      // POPULATION is unchanged; disclosed in the changelog.)
      if (VALID_EXECUTIONS.has(step['execution'] as string)) {
        const kind = step['execution'] as ExecutionMode;
        for (const key of Object.keys(step)) {
          // Unknown keys are UNKNOWN_STEP_KEY's business (warned above), never a registry row.
          const row = (
            STEP_KEY_REGISTRY as Record<string, Record<ExecutionMode, StepKeyCell> | undefined>
          )[key];
          if (row === undefined || step[key] === undefined) continue;
          const cell = row[kind];
          if (cell.c !== 'prohibited' || cell.except !== undefined) continue;
          errors.push(
            withKeyLine(
              stepName,
              key,
              `Step '${stepName}': ${renderRegistryProhibition(key, kind, cell)}`,
            ),
          );
        }
      }

      // Finalizer step constraints (a workflow-level try/catch/finally). handler-only in v1.
      if (step['execution'] === 'finalizer') {
        // A finalizer must not gate — reject any human-gate trust level. Value-conditional
        // (`trust: 'auto'` is lawful), which is why this is the registry's except-bearing cell
        // and stays hand-written rather than minted (#517).
        if (step['trust'] !== undefined && step['trust'] !== 'auto') {
          // issue #508: the reason forks on whether the declared value is actually a GATE
          // literal — "a finalizer must not gate" is only true THEN. Any other value (an
          // unrecognized trust, a service-trust literal, the retired human_notified) was never
          // an attempt to gate at all, so that reason would be false for it — the #523 class,
          // caught before shipping rather than after. `isGateTrust` is the pure-value question
          // (no kind involved, since this branch already knows the kind and has already
          // excluded 'auto'); the leading `'trust:` is kept exactly as before so the registry
          // conformance runner's `namesKey` (`error.includes("'trust")`) still matches this arm
          // — `namesKey` needs the quote BEFORE `trust`, not around the value, so switching the
          // value's own rendering below does not touch it.
          //
          // issue #508 (final correction): the gate-literal arm stays a hand-written KIND
          // prohibition (the key is the offense, not the value — #517's own boundary), but now
          // shares `renderTrustValue` with every other arm — a previous ruling to "keep
          // `String()` here to satisfy `namesKey`" was wrong (verified above) and there was
          // never a real reason for two renderers, even though `isGateTrust` only ever admits
          // the two known-string gate literals here in practice. The non-gate branch (an
          // unrecognized trust, a service-trust literal, the retired human_notified) routes
          // through the SAME composer every other refusal surface uses — no second hand-built
          // arm-selector, no second value renderer. The conformance fixture (`buildFixture`)
          // exercises only the gate-literal branch (`human_confirmed`), so the composer's three
          // sub-arms are unreached by it — verified by grepping the fixture builder for this key.
          const rawFinalizerTrust = step['trust'];
          const finalizerMessage = isGateTrust(rawFinalizerTrust)
            ? `Step '${stepName}': 'trust: ${renderTrustValue(rawFinalizerTrust)}' is not valid on execution: finalizer steps (a finalizer must not gate)`
            : buildTrustRefusal({
                kind: 'finalizer',
                value: rawFinalizerTrust,
                step: stepName,
                surface: 'load',
              });
          errors.push(withStepLine(stepName, finalizerMessage));
        }
        // v1 is handler-only.
        if (step['handler'] === undefined) {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': execution: finalizer requires 'handler' (handler-only in v1)`,
            ),
          );
        }
        // on_outcome is required, non-empty, every value in the FinalizerTrigger enum.
        const rawOutcome = step['on_outcome'];
        if (rawOutcome === undefined) {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': execution: finalizer requires 'on_outcome'`,
            ),
          );
        } else {
          const outcomes = Array.isArray(rawOutcome) ? rawOutcome : [rawOutcome];
          if (outcomes.length === 0) {
            errors.push(
              withStepLine(stepName, `Step '${stepName}': 'on_outcome' must not be empty`),
            );
          }
          for (const o of outcomes) {
            if (typeof o !== 'string' || !VALID_FINALIZER_TRIGGERS.has(o)) {
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': invalid on_outcome value '${String(o)}'; must be one of ${[...VALID_FINALIZER_TRIGGERS].join(', ')}`,
                ),
              );
            }
          }
        }
      }

      // issue #508 (L1) — trust VALUE validation, auto/agent only. Before this check, an
      // unrecognized or kind-inert `trust` (a typo, a service-trust literal, the retired
      // `human_notified`) loaded clean, warned nothing, and ran with NO gate — the step's own
      // declared human-approval control was silently disabled. Presence-keyed (`'trust' in
      // step`, the same convention `trigger_rule` and `retry.backoff` already use below) so
      // `trust:`/`trust: ~` (a null value, which loads clean today) is caught too — a blank
      // declaration of a safety control is itself a false statement, not a no-op. `trust:`
      // absent entirely is lawful (nothing was declared) and never reaches this block.
      //
      // Guard's OWN trust prohibition is minted by the #517 walk above (every value refused,
      // no except arm); finalizer's is the hand-written except-cell just above (only 'auto' is
      // lawful there). This block is what closes the remaining two kinds — the ones where a
      // RECOGNIZED gate literal is meaningful, so an unrecognized one needs a VALUE verdict,
      // not a kind verdict.
      //
      // issue #508 (final correction) — this whole value-refusal composition, for every kind and
      // every surface, is now `buildTrustRefusal` (types/workflow-definition.ts, beside
      // `classifyStepTrust`). Three prior rounds each hand-composed this text independently on
      // this surface, execution-loop.ts's dispatch refusal, run-health.ts's finding, and the
      // protocol generator's briefing — and every defect those rounds found (arm divergence, a
      // String()-rendered array printing as its own first element, a grammar seam) fell out of
      // that duplication. No site chooses an arm or renders a value on its own again; see the
      // composer's own doc for the arm/mood/rendering contract in full.
      if (
        (stepKind === 'auto' || stepKind === 'agent') &&
        'trust' in step &&
        classifyStepTrust(stepKind, step['trust']) === 'refuse'
      ) {
        errors.push(
          withKeyLine(
            stepName,
            'trust',
            buildTrustRefusal({
              kind: stepKind,
              value: step['trust'],
              step: stepName,
              surface: 'load',
            }),
          ),
        );
      }

      // Guard step constraints (the guard kind-prohibitions, including `preconditions` — issue
      // #369's own bespoke message, message_data-preserved — are minted by the #517 walk above).
      if (step['execution'] === 'guard') {
        if (step['abort_unless'] === undefined) {
          errors.push(
            withStepLine(stepName, `Step '${stepName}': execution: guard requires 'abort_unless'`),
          );
        }
      }

      // llm_timeout_seconds must be a positive integer when present (the same convention as
      // retry.total_timeout_seconds and gate.timeout_seconds). Deliberately kind-BLIND, which
      // makes it the pinned DOUBLE-fire control for #517: on a wrong-kind step BOTH the minted
      // prohibition and this shape error fire — this check was never else-if-suppressed, unlike
      // structured_output/validation_exhaustion/input_map's value checks below.
      if (
        step['llm_timeout_seconds'] !== undefined &&
        (!Number.isInteger(step['llm_timeout_seconds']) ||
          (step['llm_timeout_seconds'] as number) <= 0)
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': 'llm_timeout_seconds' must be a positive integer`,
          ),
        );
      }

      // A model that could not be meant is refused on every way of loading: the step must never run on
      // another one. Only on an agent step, as `on_model_failure` below.
      if ('model' in step && step['execution'] === 'agent' && !isModelValue(step['model'])) {
        errors.push(
          withKeyLine(
            stepName,
            'model',
            modelValueRefusal(`Step '${stepName}': 'model'`, step['model']),
          ),
        );
      }

      if ('effort' in step && step['execution'] === 'agent' && !isEffort(step['effort'])) {
        const why = effortRefusal(`Step '${stepName}': 'effort'`, step['effort']);
        errors.push(withKeyLine(stepName, 'effort', why));
      }

      // Gap 2, units (ii-b2) and (iii): on_model_failure takes 'fail' or 'default'. As
      // structured_output's value check: only on an agent step (a wrong-kind step gets only the
      // minted refusal, never the value noise).
      const onModelFailure = step['on_model_failure'];
      const keyDefault = onModelFailure === 'default' && step['execution'] === 'agent';
      if (
        onModelFailure !== undefined &&
        step['execution'] === 'agent' &&
        onModelFailure !== 'fail' &&
        onModelFailure !== 'default'
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': 'on_model_failure' must be 'fail' or 'default' (got ${JSON.stringify(onModelFailure)})`,
          ),
        );
      }
      // Gap 2, unit (iii): 'default' needs the answer, with or without a validation_exhaustion block
      // (a block that is not an object gets its own refusal below, and only that one).
      const exhaustionDeclared = step['validation_exhaustion'];
      if (
        keyDefault &&
        (exhaustionDeclared === undefined ||
          (typeof exhaustionDeclared === 'object' &&
            exhaustionDeclared !== null &&
            !('default_output' in exhaustionDeclared)))
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': on_model_failure: 'default' requires 'validation_exhaustion.default_output' (the answer the step takes when its model request fails)`,
          ),
        );
      }

      // Gap 3, unit 1a: `remember:`. On a guard or a finalizer the minted refusal is the whole verdict
      // (Words 1). A bare auto step is refused (Words 2): its output depends on what drives the run.
      // On an agent step, or an auto step with a handler or a service: the block's schema (Words
      // 3–7), `value` in input_map's form, and no path that reads a step's failure message (Words 8).
      const checkRemember = (block: unknown): void => {
        const before = errors.length;
        const at = (message: string): string => withKeyLine(stepName, 'remember', message);
        errors.push(...rememberBlockProblems(stepName, block).map(at));
        const value =
          typeof block === 'object' && block !== null
            ? (block as Record<string, unknown>)['value']
            : undefined;
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          const formErrors: string[] = [];
          validateInputMapNode(value, `Step '${stepName}': remember.value`, formErrors, 0);
          errors.push(...formErrors.map(at));
        }
        for (const path of rememberReadPaths(block)) {
          if (!holdsFailureMessages(path)) continue;
          errors.push(
            at(
              `Step '${stepName}': 'remember' can't read a step's failure message ('${path}'): a memory outlives the run, and a failure's words can carry anything the failed request echoed back.`,
            ),
          );
        }
        // Gap 3, unit 1b-i: its paths are judged even when it is refused (every problem in one
        // pass); only a block nothing above refused counts toward the key-names rule.
        memoryBlocks.push({ step: stepName, kind: 'remember', block });
        if (errors.length === before && isRememberBlock(block)) {
          rememberWriters.push({ step: stepName, as: block.as, names: Object.keys(block.key) });
        }
      };
      // Gap 3, unit 3b: `recall:` on an auto step — its block's schema, and nothing beside it that
      // would run in its place or that it could not honour. On any other kind the minted refusal is
      // the whole verdict.
      const recalls = step['execution'] === 'auto' && step['recall'] !== undefined;
      if (recalls) {
        const at = (message: string): string => withKeyLine(stepName, 'recall', message);
        errors.push(...recallBlockProblems(stepName, step['recall']).map(at));
        for (const key of ['handler', 'uses_service', 'remember']) {
          if (step[key] === undefined) continue;
          errors.push(
            at(
              `Step '${stepName}': 'recall' is run by Realm itself, so the step takes no '${key}'. Remove '${key}', or move 'recall' to its own auto step.`,
            ),
          );
        }
        for (const [key, message] of besideRecallProblems(stepName, step)) {
          errors.push(withKeyLine(stepName, key, message));
        }
        memoryBlocks.push({ step: stepName, kind: 'recall', block: step['recall'] });
      }
      const savedAs = (step['remember'] as { as?: unknown } | null | undefined)?.as;
      if (typeof savedAs === 'string') savedMemories.add(savedAs);
      if (step['remember'] !== undefined && step['execution'] === 'auto' && !recalls) {
        if (step['handler'] === undefined && step['uses_service'] === undefined) {
          errors.push(
            withKeyLine(
              stepName,
              'remember',
              `Step '${stepName}': 'remember' needs a step that makes its own output: an agent step, or an auto step with 'handler' or 'uses_service'. A bare auto step's output depends on what drives the run, so its memory would too.`,
            ),
          );
        } else {
          checkRemember(step['remember']);
        }
      } else if (step['remember'] !== undefined && step['execution'] === 'agent') {
        checkRemember(step['remember']);
      }

      // WARN (do not reject): an idempotent auto step in a finalizer-bearing workflow gets
      // `deadline: null` (issue #101), so the RECLAIM function is inert — `realm run reclaim --all`
      // can never select it. The author should know it stays per-step-manual-reclaim-only.
      //
      // Issue #140 C5 (variant-aware reword): `idempotent` now has a SECOND function — gating
      // `retry.on_timeout` — and that GATE function is live in every workflow, finalizer-bearing or
      // not (shouldEnforceTimeout has no finalizer conjunct). A single unconditional message would
      // either keep a falsehood (claiming idempotent is wholly inert when on_timeout is ALSO
      // declared) or gratuitously mention a gate the author never declared (idempotent-alone case)
      // — so the message is keyed on `step.retry?.on_timeout`, pinned by both-variant loader tests.
      if (step['idempotent'] === true && step['execution'] === 'auto' && hasFinalizerStep) {
        const stepRetry =
          typeof step['retry'] === 'object' && step['retry'] !== null
            ? (step['retry'] as Record<string, unknown>)
            : undefined;
        const onTimeoutDeclared = stepRetry?.['on_timeout'] === true;
        warnings.push({
          code: 'IDEMPOTENT_INERT_IN_FINALIZER',
          severity: resolveSeverity('IDEMPOTENT_INERT_IN_FINALIZER'),
          scope: 'step',
          step: stepName,
          message:
            `Step '${stepName}': 'idempotent: true' cannot enable auto-reclaim in a finalizer-bearing ` +
            `workflow (its claim carries no deadline, so 'realm run reclaim --all' can never select ` +
            // #922 P2-2 (S-2): the dry run, which prints the command for the claim it shows.
            `it). See ${quotedCommand('realm run reclaim <run-id>')}, which prints each held step's command.` +
            (onTimeoutDeclared
              ? ` Its 'retry.on_timeout' gate role is unaffected — timeout retries remain active.`
              : ''),
        });
      }

      // issue #236 (L0 prevention layer): structured_output's only legal value is the literal
      // 'strict'. On an opted-in step, Phase A REJECTS an ineligible verdict at load time — the
      // API provably rejects some legal schemas and silently weakens others, so authoring never
      // ships a schema the gate already knows is unsafe. Caveats are NOT rejected (informational
      // only, surfaced by validate's nudge — Deliverable 7); this loader block only ever REJECTS.
      // #517 re-gate: the kind half is minted by the registry walk above; the value checks
      // below keep their old else-branch semantics via an explicit valid-kind conjunct — a
      // wrong-kind step gets ONLY the minted refusal, never the value noise.
      if (
        step['structured_output'] !== undefined &&
        step['execution'] === 'agent' &&
        // #586: a refused block never reaches a structural reader — one refusal, no cascade.
        !refusedSchemaKeys.has('input_schema') &&
        !refusedSchemaKeys.has('output_schema')
      ) {
        if (step['structured_output'] !== 'strict') {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': 'structured_output' must be the literal string 'strict' (got ${JSON.stringify(step['structured_output'])})`,
            ),
          );
        } else {
          const verdict = assessStructuredOutputEligibility({
            ...(step['output_schema'] !== undefined
              ? { output_schema: step['output_schema'] as JsonSchema }
              : {}),
            ...(step['input_schema'] !== undefined
              ? { input_schema: step['input_schema'] as JsonSchema }
              : {}),
            ...(step['tools'] !== undefined ? { tools: step['tools'] as string[] } : {}),
          });
          if (verdict.verdict === 'ineligible') {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'structured_output: strict' is not eligible for this step's ` +
                  `schema — ${renderIneligibleMessage(verdict.reasons)}`,
              ),
            );
          }
        }
      }

      // issue #220 (PR-2): validation_exhaustion is only valid on execution: agent steps — the
      // countable rejection set (VALIDATION_INPUT_SCHEMA/VALIDATION_OUTPUT_SCHEMA) is agent-only by
      // construction (execution-loop.ts's countRejection). Full rule table: `mode` value validated
      // (REFUSE on an unrecognized value — unvalidatable posture, fail-closed); `mode: 'default'`
      // requires `default_output` (REFUSE — nothing to substitute) which in turn requires the step's
      // own `output_schema` (REFUSE — B5, an unvalidatable default) against which `default_output` is
      // then AJV-proven AT LOAD TIME (REFUSE — B10, reusing the runtime validator so load-time and
      // runtime verdicts can never diverge); `default_output` present without `mode: 'default'` WARNS
      // as dead config (never rejects — it's simply inert); an unknown sub-key WARNS. Gap 2, unit
      // (iii): `on_model_failure: 'default'` reads `default_output` too, so it triggers the same checks.
      // #517 re-gate: kind half minted above; else-semantics preserved by the explicit conjunct.
      if (step['validation_exhaustion'] !== undefined && step['execution'] === 'agent') {
        if (
          typeof step['validation_exhaustion'] !== 'object' ||
          step['validation_exhaustion'] === null
        ) {
          errors.push(
            withStepLine(stepName, `Step '${stepName}': 'validation_exhaustion' must be an object`),
          );
        } else {
          const exhaustionBlock = step['validation_exhaustion'] as Record<string, unknown>;

          // WARN (do not reject) on an unknown validation_exhaustion sub-key — the retry-block-style
          // pattern (issue #140's UNKNOWN_RETRY_KEY), its OWN code (issue #220 PR-2 mints
          // UNKNOWN_VALIDATION_EXHAUSTION_KEY, replacing PR-1's UNKNOWN_STEP_KEY noun-override —
          // closes the #170-flip incoherence against the structurally identical retry-key family).
          warnings.push(
            ...findUnknownKeys(exhaustionBlock, KNOWN_VALIDATION_EXHAUSTION_KEYS, {
              scope: 'step',
              code: 'UNKNOWN_VALIDATION_EXHAUSTION_KEY',
              step: stepName,
              noun: 'validation_exhaustion',
              positionOf: (key) =>
                sourceMap.posOf(['steps', stepName, 'validation_exhaustion', key]),
            }),
          );

          if (
            'threshold' in exhaustionBlock &&
            (!Number.isInteger(exhaustionBlock['threshold']) ||
              (exhaustionBlock['threshold'] as number) < 1)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'validation_exhaustion.threshold' must be a positive integer ` +
                  `(1 is legal — it disables in-drive schema-repair, since the first rejection ` +
                  `already meets it)`,
              ),
            );
          }

          const modeValue = exhaustionBlock['mode'];
          if (modeValue !== undefined && modeValue !== 'fail' && modeValue !== 'default') {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'validation_exhaustion.mode' must be 'fail' or 'default' ` +
                  `(got: ${JSON.stringify(modeValue)})`,
              ),
            );
          }

          const hasDefaultOutput = 'default_output' in exhaustionBlock;
          // Gap 2, unit (iii): the default answer is read under either trigger, so it is checked
          // under either (a missing one is the key's refusal above when the key is set).
          if (modeValue === 'default' || keyDefault) {
            if (!hasDefaultOutput) {
              // With the key set, its refusal above is the one refusal.
              if (!keyDefault) {
                errors.push(
                  withStepLine(
                    stepName,
                    `Step '${stepName}': 'validation_exhaustion.mode: default' requires ` +
                      `'default_output' (nothing to substitute on exhaustion)`,
                  ),
                );
              }
            } else if (refusedSchemaKeys.has('output_schema')) {
              // #586: the output_schema was already refused as a schema on its own line — the
              // B10 proof below would only restate the same compile failure in a worse voice.
            } else if (step['output_schema'] === undefined) {
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': 'validation_exhaustion.default_output' requires the step to ` +
                    `declare 'output_schema' (an undeclared schema makes the default unvalidatable)`,
                ),
              );
            } else {
              // B10 — load-time AJV proof: REUSE the runtime validator so the load-time verdict can
              // never diverge from the runtime verdict for the exact same (default_output,
              // output_schema) pair. Issue #586 moved the COMPILE half upstream: `admitSchemaBlock`
              // compiles every authored `output_schema` at the top of this step's walk, and a block
              // that fails to compile is refused there and never reaches here (the `else if`
              // above). So the raw-Ajv-`Error` arm of the catch below is no longer REACHABLE for a
              // structurally malformed output_schema — it is kept as the fail-closed branch for any
              // other bare throw the compile+validate pair can still produce. The two populations
              // it discriminates: a VALIDATION_OUTPUT_SCHEMA WorkflowError (default_output fails the
              // schema — the live case) and a raw Error with NO `.details` at all (reading
              // `.details.errors` on it throws a TypeError that would escape the loader mid-walk —
              // verified empirically). Discriminate. issue #759 (Part D.4(c)): the refusal's rows
              // are its typed facts, named through the one composer in the pointer words (capped,
              // with the remainder) — never a raw JSON dump of the rows.
              try {
                validateOutputSchema(
                  exhaustionBlock['default_output'] as Record<string, unknown>,
                  step['output_schema'] as JsonSchema,
                  stepName,
                );
              } catch (err) {
                const facts =
                  err instanceof WorkflowError ? validationFactsOfError(err) : undefined;
                const problems =
                  facts !== undefined
                    ? renderProblemsSentence(
                        describeValidationProblems(facts.errors, 'pointer', facts.error_count),
                      )
                    : '';
                const detail =
                  problems !== '' ? problems : err instanceof Error ? err.message : String(err);
                errors.push(
                  withStepLine(
                    stepName,
                    `Step '${stepName}': 'validation_exhaustion.default_output' does not validate ` +
                      `against the step's own 'output_schema': ${detail}`,
                  ),
                );
              }
            }
          } else if (hasDefaultOutput) {
            // default_output present with neither trigger (mode 'fail' or absent, and no
            // on_model_failure: default) — inert, not an error: WARN as dead config rather than
            // silently ignoring it.
            warnings.push({
              code: 'DEAD_VALIDATION_EXHAUSTION_CONFIG',
              severity: resolveSeverity('DEAD_VALIDATION_EXHAUSTION_CONFIG'),
              scope: 'step',
              step: stepName,
              message:
                `Step '${stepName}': 'validation_exhaustion.default_output' is ignored without ` +
                `'mode: default' or 'on_model_failure: default' — set one of them to use it, or ` +
                `remove 'default_output'.`,
            });
          }
        }
      }

      // WARN (do not reject): an agent step declaring BOTH input_schema and output_schema has its
      // submitted output validated against BOTH (execution-loop.ts validateInputSchema AND
      // validateOutputSchema) — a divergence between the two degrades to a confusing recoverable
      // VALIDATION_*_SCHEMA error rather than a clean failure. Detection/warn only; no schema change.
      if (
        step['execution'] === 'agent' &&
        step['input_schema'] !== undefined &&
        step['output_schema'] !== undefined
      ) {
        warnings.push({
          code: 'DUAL_SCHEMA_DECLARED',
          severity: resolveSeverity('DUAL_SCHEMA_DECLARED'),
          scope: 'step',
          step: stepName,
          message:
            `Step '${stepName}': declares both input_schema and output_schema; the agent's submitted ` +
            `output is validated against both — prefer one to avoid divergence.`,
        });
      }

      // trace_validation_mode must be 'warn' or 'enforce' when provided.
      if (
        step['trace_validation_mode'] !== undefined &&
        step['trace_validation_mode'] !== 'warn' &&
        step['trace_validation_mode'] !== 'enforce'
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': invalid trace_validation_mode '${String(step['trace_validation_mode'])}'; must be 'warn' or 'enforce'`,
          ),
        );
      }

      // issue #433: the effective STATIC gate choice source, hoisted per-step BEFORE the
      // `gate:`-block-only region below. Member (b) below must fire even when there is NO `gate:`
      // key at all (the executed g433b shape: a gate-trusted step with no gate block but an
      // empty `input_schema.properties.choice.enum`), and the entire #291 region beneath this one
      // is gated on `step['gate'] !== undefined` — it cannot host a check that must fire without
      // one. Pure reads; the existing E2/membership cells (below) pin messages, not evaluation
      // order, so hoisting these three declarations ahead of them is safe.
      const gateObj =
        typeof step['gate'] === 'object' && step['gate'] !== null
          ? (step['gate'] as Record<string, unknown>)
          : undefined;
      const declaredGateChoices = gateObj?.['choices'];
      const declaredChoiceEnum = (step['input_schema'] as JsonSchema | undefined)?.properties?.[
        'choice'
      ]?.enum;

      // Fix 2 (agent-written workflows): a `gate:` block on a step that can never open a gate is
      // REFUSED at load. 0.42.0 to 0.49.0 accepted it with a DEAD_GATE_CONFIG warning, and a run
      // then asked nobody: the gate is minted only where `isGateTrust(trust)` holds (Step 5b,
      // execution-loop.ts). One refusal per block:
      //   - auto/agent: exactly where the trust verdict is `lawful_no_gate` (trust absent, or
      //     `auto`): the hand-written refusal below. A trust the loader refuses (a typo, a service
      //     literal) keeps its own refusal alone, because fixing that value decides whether the
      //     block is live.
      //   - guard/finalizer: no trust value opens a gate there, so the registry's prohibited
      //     gate×guard / gate×finalizer cells mint the refusal in the #517 walk above, whatever
      //     `trust` says (a refused trust keeps its own error beside it).
      //   - a missing or malformed `execution`: neither; the kind error is the verdict (the #517
      //     rule), and the block's own key checks run as before.
      // Correction 1: a refused block still gets every ERROR its own keys raise, in the same pass
      // (member (a) and the gate region below, as on 0.49.0), so following the refusal's advice —
      // set the trust, or move the block to an auto/agent step — never meets a mistake the
      // refusal hid. It gets no WARNING about its keys, since none stops the file loading:
      // `UNKNOWN_GATE_KEY` is hidden on every refused block (`gateBlockRefused`); the member
      // advisories stay hidden on auto/agent by their own gate-trust check (a refused auto/agent
      // block has trust absent or `auto`), and on guard/finalizer by `gateOnNonGatingKind`, which
      // a gate-trust value there (itself refused) would otherwise pass.
      // `gateObj` is the object-shaped block only: on auto/agent, `gate:` null or a scalar keeps
      // its own "'gate' must be an object" error, and gets it beside B on guard/finalizer.
      const gateWithoutTrust =
        gateObj !== undefined &&
        (stepKind === 'auto' || stepKind === 'agent') &&
        classifyStepTrust(stepKind, step['trust']) === 'lawful_no_gate';
      const gateOnNonGatingKind =
        step['gate'] !== undefined && (stepKind === 'guard' || stepKind === 'finalizer');
      const gateBlockRefused = gateWithoutTrust || gateOnNonGatingKind;

      // #651 (651-L): this step's values whose type is not the documented one, after template
      // expansion; a key the kind prohibits is left to the refusal above.
      warnings.push(
        ...checkStepFieldTypes(stepName, step, {
          kind: stepKind,
          workflowId: typeof doc['id'] === 'string' ? doc['id'] : undefined,
          sourceMap,
        }),
      );

      // Renders the OFFENDING KEY's own line via its full nested path, falling back to the
      // step's line and then to no position — the same two-rung univocal vocabulary
      // `withKeyLine` documents above (issue #420: `(line N)` for the key, `(step at line N)`
      // for the step; never conflated). `withKeyLine` itself is single-segment
      // (`['steps', stepName, key]`) and cannot express a nested path like
      // `['steps', stepName, 'gate', 'choices']`, so this is a local sibling rather than a call
      // to it — no existing `withKeyLine` call site is touched.
      const withPathLine = (path: readonly string[], message: string): string => {
        const keyLine = sourceMap.posOf(path)?.line;
        if (keyLine !== undefined) return `${message} (line ${keyLine})`;
        const stepLine = sourceMap.posOf(['steps', stepName])?.line;
        if (stepLine !== undefined) return `${message} (step at line ${stepLine})`;
        return message;
      };

      // Member (a) (issue #433): a DECLARED `gate.choices` list that is empty is never right, on
      // ANY step — gate-trusted or not (the #291 block's own posture just below: a `gate:` key
      // is validated "regardless of trust"; the #417 strict-on-known-key policy agrees). An empty
      // list on a gate-trusted step mints an unanswerable gate (every response is refused against
      // an empty expected set) with no disposal path short of an authored expiry — on an ungated
      // step it is dead weight either way, so the message is deliberately population-invariant
      // rather than false for the ungated population. Fix 2, correction 1: on a refused block too,
      // beside the refusal — following the refusal's advice would meet it next.
      if (Array.isArray(declaredGateChoices) && declaredGateChoices.length === 0) {
        errors.push(
          withPathLine(
            ['steps', stepName, 'gate', 'choices'],
            `Step '${stepName}': 'gate.choices', when declared, must be non-empty — an empty ` +
              'list is never right: on a gate-trusted step (trust: human_confirmed/human_reviewed) ' +
              'it mints a gate NO response can ever resolve (every submission is refused against ' +
              'an empty expected list, and the live run wedges with no disposal path: abandon ' +
              'refuses a pending gate; purge and drain refuse a live run; only an authored ' +
              "'gate.timeout_seconds' + 'on_expiry' expiry could ever clear it). Declare at least " +
              "one choice, or remove the key to fall back to 'input_schema.properties.choice.enum' " +
              'or the default pair (approve/reject).',
          ),
        );
      }

      // Member (b) (issue #433): for a GATE-TRUSTED step with no `gate.choices` list declared
      // (NULLISH — the mint's own `??` semantics; `gate: {choices:}` with a YAML-null value is
      // the third executed wedge shape, and presence-keying would let it escape this check), a
      // DECLARED-and-empty `input_schema.properties.choice.enum` is the effective choice source
      // and the same class of error, under its own key. `choices: null` with no `enum` at all
      // stays legal — the mint defaults to DEFAULT_GATE_CHOICES.
      if (
        isGateTrust(step['trust']) &&
        declaredGateChoices == null &&
        Array.isArray(declaredChoiceEnum) &&
        declaredChoiceEnum.length === 0
      ) {
        errors.push(
          withPathLine(
            ['steps', stepName, 'input_schema', 'properties', 'choice', 'enum'],
            `Step '${stepName}': 'input_schema.properties.choice.enum' is this gate's effective ` +
              "choice source (no 'gate.choices' list declared) and, when declared, must be " +
              'non-empty — an empty list mints a gate NO response can ever resolve (every ' +
              'submission is refused against an empty expected list, and the live run wedges ' +
              'with no disposal path: abandon refuses a pending gate; purge and drain refuse a ' +
              "live run; only an authored 'gate.timeout_seconds' + 'on_expiry' expiry could ever " +
              "clear it). Declare at least one enum value, or remove 'enum' to get the default " +
              'pair (approve/reject).',
          ),
        );
      }

      // issue #291 (authorable gate timeout — the FIRST validation the `gate:` block has ever had):
      // the E2 positive-integer checks on timeout_seconds/reminder_seconds/reminder_max, the
      // on_expiry enum, default_choice's required-iff + choice-set validation, and the dead-config
      // warn cells. The hard-error checks run regardless of `trust` (a shape/enum mistake is a
      // mistake whether or not this step can ever gate). The dead-config ADVISORIES fork on
      // `isGateTrust` (issue #524): the engine mints a gate only where trust requires human
      // confirmation (Step 5b, `execution-loop.ts`) — on any other step the WHOLE block is inert,
      // so a per-member remedy ("set a timeout") would be false: following it never makes the key
      // live, it only silences the one diagnostic that said so. Since fix 2 such a block is
      // refused just before this region; the region's hard errors still run on it (correction 1),
      // and its warnings do not (`gateBlockRefused`, `gateOnNonGatingKind`).
      // #627 W (F31, W-l1): a gated step's `instructions` reach the agent as the reply's
      // `gate.agent_hint` and as the protocol's step text, both forwarded labelled as the author's
      // (W-t1). Text there that names an answer tool is NOTED, never refused. Gate-trusted steps only
      // (the mint's own predicate, with or without a `gate:` block): the note says Realm forwards the
      // text marked as the author's, which holds only where W-t1 labels it — an ordinary step's
      // instructions are forwarded unlabelled, so the note would be false there.
      if (isGateTrust(step['trust']) && typeof step['instructions'] === 'string') {
        const tool = answerToolNamedIn(step['instructions']);
        if (tool !== undefined) {
          const pos = sourceMap.posOf(['steps', stepName, 'instructions']);
          warnings.push({
            code: 'AUTHOR_TEXT_NAMES_ANSWER_TOOL',
            severity: resolveSeverity('AUTHOR_TEXT_NAMES_ANSWER_TOOL'),
            scope: 'step',
            step: stepName,
            key: 'instructions',
            ...(pos !== undefined
              ? {
                  line: pos.line,
                  column: pos.column,
                  endLine: pos.endLine,
                  endColumn: pos.endColumn,
                }
              : {}),
            message: authorTextNote({
              step: stepName,
              field: 'instructions',
              ...(pos !== undefined ? { line: pos.line } : {}),
              tool,
            }),
          });
        }
      }

      // Fix 2: the auto/agent refusal (the predicate and its states are documented at
      // `gateWithoutTrust` above). Four clauses: refused at load; nobody would be asked; set the
      // trust or remove the block; this refusal clears as soon as either is done (the block's
      // own errors, if any, are listed beside it).
      if (gateWithoutTrust) {
        errors.push(
          withKeyLine(
            stepName,
            'gate',
            `Step '${stepName}': the 'gate:' block is refused at load — this step declares no ` +
              "gate trust ('trust: human_confirmed' or 'trust: human_reviewed'), so Realm would " +
              'never open this gate: nobody would be asked, and the run would go on exactly as ' +
              "if the block were not there. Set 'trust: human_confirmed' on this step if a " +
              "person must approve its result, or remove the 'gate:' block. This refusal clears " +
              'as soon as either is done.',
          ),
        );
      }

      // A refused block (fix 2) still gets its keys' errors here (correction 1), never their
      // warnings.
      if (step['gate'] !== undefined) {
        if (typeof step['gate'] !== 'object' || step['gate'] === null) {
          errors.push(withStepLine(stepName, `Step '${stepName}': 'gate' must be an object`));
        } else {
          const gate = step['gate'] as Record<string, unknown>;

          // #627 W (R25, W-r1): 'gate.answer_via' is REFUSED in either form (a list of route ids, an
          // object of trait names), timed or not, on any trust (a shape the binary cannot hold is a
          // mistake whether or not the step can gate). This binary cannot hold a gate to the routes
          // the key names, so a run would let an answer through ANY route settle it — fail open.
          // Every later answer requirement enters INSIDE this key (design §5.7), so refusing it here
          // is what makes every binary from W on fail closed. It is left out of the unknown-key
          // advisory below: the refusal is its one diagnostic, and a "did you mean" on it would
          // offer a sibling key as a remedy for a key that is refused, not misspelt.
          if ('answer_via' in gate) {
            errors.push(
              withPathLine(
                ['steps', stepName, 'gate', 'answer_via'],
                `Step '${stepName}': 'gate.answer_via' is not supported by this version of Realm ` +
                  `(${VERSION}) — refused at load: this workflow cannot create a run while it is ` +
                  'set, because this version cannot hold a gate to the routes it names and would ' +
                  "let an answer through any route settle it. Remove 'gate.answer_via', or load " +
                  'the workflow with a later version of Realm that documents the key. The workflow ' +
                  'loads as soon as either is done.',
              ),
            );
          }
          const gateUnrefusedKeys = Object.fromEntries(
            Object.entries(gate).filter(([key]) => key !== 'answer_via'),
          );

          // WARN (do not reject) on an unknown gate-block key — same non-breaking posture as
          // retry/validation_exhaustion (issues #140/#220). Not on a refused block (fix 2,
          // correction 1): a warning does not stop the file loading, so it is left out beside
          // the refusal.
          if (!gateBlockRefused) {
            warnings.push(
              ...findUnknownKeys(gateUnrefusedKeys, KNOWN_GATE_KEYS, {
                scope: 'step',
                code: 'UNKNOWN_GATE_KEY',
                step: stepName,
                noun: 'gate',
                positionOf: (key) => sourceMap.posOf(['steps', stepName, 'gate', key]),
              }),
            );
          }

          // E2: timeout_seconds/reminder_seconds/reminder_max must each be a positive integer
          // (yaml-loader :1164-1174 precedent — the SAME convention as retry.total_timeout_seconds).
          if (
            'timeout_seconds' in gate &&
            (!Number.isInteger(gate['timeout_seconds']) || (gate['timeout_seconds'] as number) <= 0)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'gate.timeout_seconds' must be a positive integer`,
              ),
            );
          }
          if (
            'reminder_seconds' in gate &&
            (!Number.isInteger(gate['reminder_seconds']) ||
              (gate['reminder_seconds'] as number) <= 0)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'gate.reminder_seconds' must be a positive integer`,
              ),
            );
          }
          if (
            'reminder_max' in gate &&
            (!Number.isInteger(gate['reminder_max']) || (gate['reminder_max'] as number) <= 0)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'gate.reminder_max' must be a positive integer`,
              ),
            );
          }

          // #603 A3a: `answerers` must be a non-empty list of non-empty strings — an ignored list
          // would let anyone answer, so anything else is refused, never ignored.
          if ('answerers' in gate) {
            const answerers = gate['answerers'];
            if (
              !Array.isArray(answerers) ||
              answerers.length === 0 ||
              answerers.some((name) => typeof name !== 'string' || name === '')
            ) {
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': 'gate.answerers' must be a non-empty list of non-empty strings (Slack member IDs)`,
                ),
              );
            }
          }

          // on_expiry must be 'settle_default' or 'abort' when provided.
          const onExpiry = gate['on_expiry'];
          if (onExpiry !== undefined && onExpiry !== 'settle_default' && onExpiry !== 'abort') {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'gate.on_expiry' must be 'settle_default' or 'abort' (got: ${JSON.stringify(onExpiry)})`,
              ),
            );
          }

          // default_choice: REQUIRED iff on_expiry === 'settle_default' (E2-style hard error,
          // mirroring validation_exhaustion.mode:'default' requiring default_output); validated
          // against the step's own EFFECTIVE STATIC choice set — the EXACT same three-source
          // derivation the engine mints PendingGate.choices from (execution-loop.ts's gate-open
          // site: gate.choices ?? input_schema.properties.choice.enum ?? ['approve','reject']),
          // sourced from the issue #433 hoist above (`declaredGateChoices ?? declaredChoiceEnum`
          // — one chain, so this can never drift from the mint's) — so a load-time-legal
          // default_choice can NEVER fail at enactment time.
          const hasDefaultChoice = 'default_choice' in gate;
          // issue #524: the one place this block's dead-config ADVISORIES fork. The mint only
          // ever reads `gate.*` where `isGateTrust(trust)` holds (execution-loop.ts:3302,
          // `W_GATE_MINT_TRUST`) — computed once so the three sites below can never disagree.
          // Fix 2, correction 1: a guard/finalizer with a gate-trust value (itself refused, as is
          // the block) passes `gateTrusted`, so the refused block's advisories are kept off there
          // explicitly; a refused auto/agent block never passes `gateTrusted` at all.
          const gateTrusted = isGateTrust(step['trust']);
          const memberAdvisoriesLive = gateTrusted && !gateOnNonGatingKind;
          if (onExpiry === 'settle_default') {
            if (!hasDefaultChoice) {
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': 'gate.on_expiry: settle_default' requires 'gate.default_choice' ` +
                    `(nothing to resolve the gate with on expiry)`,
                ),
              );
            } else {
              const choicesRaw = declaredGateChoices ?? declaredChoiceEnum;
              const effectiveChoices = Array.isArray(choicesRaw)
                ? (choicesRaw as string[])
                : [...DEFAULT_GATE_CHOICES];
              if (!effectiveChoices.includes(gate['default_choice'] as string)) {
                errors.push(
                  withStepLine(
                    stepName,
                    `Step '${stepName}': 'gate.default_choice' (${JSON.stringify(gate['default_choice'])}) ` +
                      `is not one of the step's effective choices: ${effectiveChoices.join(', ')}`,
                  ),
                );
              }
            }
          } else if (hasDefaultChoice && memberAdvisoriesLive) {
            // default_choice with on_expiry:'abort' or with no on_expiry at all — inert, not an
            // error: WARN as dead config (the #220 DEAD_VALIDATION_EXHAUSTION_CONFIG precedent).
            // Gate-trusted only (issue #524) — off gate trust the block is refused (fix 2), or
            // its trust is.
            warnings.push({
              code: 'DEAD_GATE_CONFIG',
              severity: resolveSeverity('DEAD_GATE_CONFIG'),
              scope: 'step',
              step: stepName,
              message:
                `Step '${stepName}': 'gate.default_choice' is ignored without ` +
                `'gate.on_expiry: settle_default' — set it, or remove 'gate.default_choice'.`,
            });
          }

          if (memberAdvisoriesLive) {
            // Dead config: on_expiry declared but no timeout_seconds — nothing will ever trigger
            // the enforce clock, so the declared disposition can never enact. Gate-trusted only
            // (issue #524): off gate trust the block is refused (fix 2), or its trust is.
            if (onExpiry !== undefined && gate['timeout_seconds'] === undefined) {
              warnings.push({
                code: 'DEAD_GATE_CONFIG',
                severity: resolveSeverity('DEAD_GATE_CONFIG'),
                scope: 'step',
                step: stepName,
                message:
                  `Step '${stepName}': 'gate.on_expiry' is ignored without 'gate.timeout_seconds' ` +
                  `— set a timeout, or remove 'gate.on_expiry'.`,
              });
            }

            // Dead notification ([F-A2-5]): reminder_seconds >= timeout_seconds means the FIRST
            // reminder occurrence would never fire before the enforce clock expires. Gate-trusted
            // only (issue #524): off gate trust the block is refused (fix 2), or its trust is.
            if (
              typeof gate['reminder_seconds'] === 'number' &&
              typeof gate['timeout_seconds'] === 'number' &&
              gate['reminder_seconds'] >= gate['timeout_seconds']
            ) {
              warnings.push({
                code: 'DEAD_GATE_CONFIG',
                severity: resolveSeverity('DEAD_GATE_CONFIG'),
                scope: 'step',
                step: stepName,
                message:
                  `Step '${stepName}': 'gate.reminder_seconds' (${String(gate['reminder_seconds'])}) ` +
                  `>= 'gate.timeout_seconds' (${String(gate['timeout_seconds'])}) — the first ` +
                  `reminder would never fire before the gate expires.`,
              });
            }
          }
          // Not gate-trusted here means a block refused above (trust absent or `auto`), a trust
          // the loader refuses, or a malformed kind: that refusal is the verdict, so no member
          // advisory is added beside it. (The #524 block advisory that used to sit in an else
          // branch here is gone: fix 2 refuses that population above.)
        }
      }

      if ('uses_service' in step && typeof step['uses_service'] === 'string') {
        const services = doc['services'];
        if (
          typeof services !== 'object' ||
          services === null ||
          !(step['uses_service'] in (services as Record<string, unknown>))
        ) {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': uses_service '${step['uses_service']}' is not defined in 'services'`,
            ),
          );
        }
      }

      // Validate retry: backoff must be a recognised value when present.
      if (step['retry'] !== undefined) {
        if (typeof step['retry'] !== 'object' || step['retry'] === null) {
          errors.push(withStepLine(stepName, `Step '${stepName}': 'retry' must be an object`));
        } else {
          const retry = step['retry'] as Record<string, unknown>;
          // The one population gate both retry advisories (W5 + RETRY_INERT_NON_AUTO) share:
          // the registry's own retry cell for this step's kind. `inert` = admitted-but-unread
          // (guard). On `consumed` (auto; agent, gap 2 unit (i-b)) neither advisory applies; on `prohibited`
          // (finalizer) the #517 refusal above is the whole story and an advisory beside it
          // would contradict it; on a malformed kind the invalid-execution error is the verdict.
          const retryCellIsInert =
            VALID_EXECUTIONS.has(step['execution'] as string) &&
            STEP_KEY_REGISTRY.retry[step['execution'] as ExecutionMode].c === 'inert';

          // WARN (do not reject) on an unknown retry-block key — same non-breaking posture as the
          // step/workflow-level checks (issue #140). Noun overridden to 'retry' (not 'step') since
          // this is a nested block, not the step itself.
          warnings.push(
            ...findUnknownKeys(retry, KNOWN_RETRY_KEYS, {
              scope: 'step',
              code: 'UNKNOWN_RETRY_KEY',
              step: stepName,
              noun: 'retry',
              positionOf: (key) => sourceMap.posOf(['steps', stepName, 'retry', key]),
            }),
          );

          if (
            'backoff' in retry &&
            retry['backoff'] !== 'fixed' &&
            retry['backoff'] !== 'linear' &&
            retry['backoff'] !== 'exponential'
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'retry.backoff' must be 'fixed', 'linear', or 'exponential'`,
              ),
            );
          }
          if (
            'max_attempts' in retry &&
            (!Number.isInteger(retry['max_attempts']) || (retry['max_attempts'] as number) < 1)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'retry.max_attempts' must be a positive integer`,
              ),
            );
          }
          if (
            'base_delay_ms' in retry &&
            (typeof retry['base_delay_ms'] !== 'number' || (retry['base_delay_ms'] as number) < 0)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'retry.base_delay_ms' must be a non-negative number`,
              ),
            );
          }
          if (
            'max_delay_ms' in retry &&
            (typeof retry['max_delay_ms'] !== 'number' || (retry['max_delay_ms'] as number) < 0)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'retry.max_delay_ms' must be a non-negative number`,
              ),
            );
          }

          // --- issue #140: on_timeout / total_timeout_seconds --------------------------------

          // E3: on_timeout must be a boolean (kills the 'on_timeout: "true"' silent-inert case).
          if ('on_timeout' in retry && typeof retry['on_timeout'] !== 'boolean') {
            errors.push(
              withStepLine(stepName, `Step '${stepName}': 'retry.on_timeout' must be a boolean`),
            );
          }

          // E2: total_timeout_seconds must be a positive integer — same convention as
          // timeout_seconds (0 is rejected here at load; a hand-built definition bypassing the
          // loader may still set 0 and have the engine's resolveCapMs honor it as a present cap).
          if (
            'total_timeout_seconds' in retry &&
            (!Number.isInteger(retry['total_timeout_seconds']) ||
              (retry['total_timeout_seconds'] as number) <= 0)
          ) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'retry.total_timeout_seconds' must be a positive integer`,
              ),
            );
          }

          // E1: on_timeout: true requires idempotent: true — declared, never inferred. Strict
          // `=== true` on both loci, provably matching the engine's own conjunct.
          if (retry['on_timeout'] === true && step['idempotent'] !== true) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'retry.on_timeout: true' requires 'idempotent: true' declared ` +
                  `on the step — a timeout-retry can run concurrently with the still-in-flight ` +
                  `original attempt, so the step must explicitly attest that any partial prior ` +
                  `application is harmless to re-apply. Declare 'idempotent: true' or remove ` +
                  `'on_timeout'.`,
              ),
            );
          }

          // W5 (CAP-ONLY advisory — the on_timeout half of this is already an E1 hard error, so
          // it never reaches here as a warning): the total-time cap only bounds `execution: 'auto'`
          // dispatch — inert on any other step type that LEGALLY declares `retry:`. The gate is
          // the registry's own retry cell: the advisory fires only where retry is admitted-but-
          // inert (agent/guard), never beside the finalizer refusal it would contradict, and
          // never on a malformed kind (already refused by the invalid-execution error).
          if (retryCellIsInert && retry['total_timeout_seconds'] !== undefined) {
            warnings.push({
              code: 'TOTAL_TIMEOUT_NON_AUTO',
              severity: resolveSeverity('TOTAL_TIMEOUT_NON_AUTO'),
              scope: 'step',
              step: stepName,
              message:
                `Step '${stepName}': 'retry.total_timeout_seconds' is inert on execution: ` +
                `'${String(step['execution'])}' steps — the cap only bounds 'execution: auto' ` +
                `dispatch; no other kind's dispatch ever consumes it.`,
            });
          }

          // issue #218 (extends the W5 family): the BARE-KEYS advisory — no explicit
          // total_timeout_seconds (that shape is W5's, above), but retry: is present on a step no
          // dispatching retry loop ever consumes it on. Complementary to W5's own `!== undefined`
          // conjunct on the SAME registry-derived inert gate, so for any admitted-but-inert retry
          // block exactly ONE of {W5, RETRY_INERT_NON_AUTO} ever fires — never both, never
          // neither. The gate EXCLUDES the prohibited kind (finalizer): errors accumulate rather
          // than halt, so the old `!== 'auto'` gate leaked this advisory beside the finalizer
          // refusal, where every clause of it was false ("never throws" — the drain throws
          // routinely; "may still consume" — no dispatcher can reach a finalizer's retry;
          // "not an invalid one" — the co-fired error says it IS invalid). Registry-derived:
          // it fires exactly where the retry cell is inert (agent/guard).
          // Gap 2, unit (i-b): the agent cell is consumed (realm agent and realm listen read it),
          // so on that gate this fires on guard steps only, with the guard's text.
          if (retryCellIsInert && retry['total_timeout_seconds'] === undefined) {
            const message =
              `Step '${stepName}': 'retry' is inert on execution: '${String(step['execution'])}' ` +
              `steps — a guard's evaluation never traverses the dispatch path (its conditions ` +
              `are evaluated inline, with no dispatcher and no retry read), so this block can ` +
              `never mint a second attempt here.`;
            warnings.push({
              code: 'RETRY_INERT_NON_AUTO',
              severity: resolveSeverity('RETRY_INERT_NON_AUTO'),
              scope: 'step',
              step: stepName,
              message,
            });
          }

          // W1: on_timeout with an effective max_attempts of 1 (explicit OR absent, since the
          // loader admits an absent max_attempts and the engine then defaults it to 1) — there is
          // no second attempt for the opt-in to retry into.
          const effectiveMaxAttempts =
            typeof retry['max_attempts'] === 'number' ? retry['max_attempts'] : 1;
          if (retry['on_timeout'] === true && effectiveMaxAttempts === 1) {
            warnings.push({
              code: 'ON_TIMEOUT_SINGLE_ATTEMPT',
              severity: resolveSeverity('ON_TIMEOUT_SINGLE_ATTEMPT'),
              scope: 'step',
              step: stepName,
              message:
                `Step '${stepName}': 'retry.on_timeout: true' has no effect with an effective ` +
                `'max_attempts' of 1 — there is no second attempt to retry into.`,
            });
          }

          // W2 (issue #524 correction): the declared cap is at or below the per-attempt timeout —
          // (a) an EXPLICIT cap below an EXPLICIT timeout_seconds, or (b) on_timeout: true with a
          // cap at-or-below the effective per-attempt timeout. This does NOT mean "no retry can
          // ever occur": `willRetry`'s first disjunct (execution-loop.ts) has no cap conjunct, so
          // a retryable failure that returns faster than the (clipped) attempt bound still retries
          // while 'max_attempts' allows another attempt — only an attempt that runs OUT its full
          // bound exhausts the cap with nothing left for a retry. Both arms require an EXPLICIT
          // total_timeout_seconds — the AMENDED default cap (the worst-case schedule) is, by
          // construction, never below a single attempt for max_attempts ≥ 2, so this never fires
          // on the bare 3600s-default population.
          const explicitCapSeconds =
            typeof retry['total_timeout_seconds'] === 'number'
              ? retry['total_timeout_seconds']
              : undefined;
          if (explicitCapSeconds !== undefined) {
            const explicitTimeoutSeconds =
              typeof step['timeout_seconds'] === 'number' ? step['timeout_seconds'] : undefined;
            const effectivePerAttemptSeconds =
              explicitTimeoutSeconds ?? DEFAULT_EXECUTION_TIMEOUT_SECONDS;
            const belowExplicitAttempt =
              explicitTimeoutSeconds !== undefined && explicitCapSeconds < explicitTimeoutSeconds;
            const capTooTightForRetry =
              retry['on_timeout'] === true && explicitCapSeconds <= effectivePerAttemptSeconds;
            if (belowExplicitAttempt || capTooTightForRetry) {
              warnings.push({
                code: 'TOTAL_TIMEOUT_BELOW_ATTEMPT',
                severity: resolveSeverity('TOTAL_TIMEOUT_BELOW_ATTEMPT'),
                scope: 'step',
                step: stepName,
                message:
                  `Step '${stepName}': 'retry.total_timeout_seconds: ${explicitCapSeconds}' is at ` +
                  `or below its per-attempt timeout (${effectivePerAttemptSeconds}s` +
                  `${explicitTimeoutSeconds === undefined ? ', the default' : ''}) — each attempt ` +
                  `is bounded by what remains of the cap, so an attempt that runs to its bound ` +
                  `exhausts the cap with no retry; a faster failure still retries while ` +
                  `'max_attempts' allows another attempt and its backoff wait fits the remaining cap.`,
              });
            }
          }
        }
      }

      if (
        'service_method' in step &&
        !VALID_SERVICE_METHODS.has(step['service_method'] as string)
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': invalid service_method '${String(step['service_method'])}'; must be 'fetch', 'create', 'update', or 'delete'`,
          ),
        );
      }

      // Validate input_map VALUES (auto only — the kind half is minted by the #517 walk; the
      // explicit conjunct preserves the old else-branch: a wrong-kind step gets only the minted
      // refusal, never the value noise).
      if (step['input_map'] !== undefined && step['execution'] === 'auto') {
        // issue #392: input_map's errors are minted deep inside a recursive walk that knows only
        // its path string, not the step's position. Collected here and suffixed on the way out,
        // so ONE step's error list never mixes positioned and bare messages — a reader seeing
        // "(step at line 12)" on three of five errors would reasonably wonder what is different about
        // the other two, and nothing is.
        const inputMapErrors: string[] = [];
        validateInputMapNode(
          step['input_map'] as Record<string, unknown>,
          `Step '${stepName}': input_map`,
          inputMapErrors,
          0,
        );
        errors.push(...inputMapErrors.map((e) => withStepLine(stepName, e)));
      }

      // Step config may hold any JSON value (scalars, arrays, nested objects). It is passed through
      // opaquely to handlers (context.config) and merged into adapter config for uses_service steps;
      // the adapter's config_schema (below) remains the real validator for uses_service config.

      // Validate step config against adapter config_schema (requires registry).
      if (step['config'] !== undefined && step['uses_service'] !== undefined) {
        const serviceName = step['uses_service'] as string;
        const services = doc['services'] as Record<string, unknown> | undefined;
        const service = services?.[serviceName] as Record<string, unknown> | undefined;
        const adapterName = service?.['adapter'] as string | undefined;
        const adapter = adapterName !== undefined ? registry?.getAdapter(adapterName) : undefined;
        if (adapter !== undefined && adapter.config_schema === undefined) {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': 'config' declared but adapter '${adapterName}' does not declare 'config_schema'`,
            ),
          );
        } else if (adapter?.config_schema !== undefined) {
          const ajv = new Ajv();
          const valid = ajv.validate(adapter.config_schema as object, step['config']);
          if (!valid) {
            const errMessages =
              ajv.errors?.map((e) => e.message ?? '').join('; ') ?? 'unknown error';
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': config validation failed against adapter config_schema: ${errMessages}`,
              ),
            );
          }
        }
      }

      // Validate uses_resources: each listed step ID must exist in the workflow.
      if (step['handler'] !== undefined && registry !== undefined) {
        const handlerName = step['handler'] as string;
        const handler = registry.getHandler(handlerName);
        if (handler !== undefined && handler.uses_resources !== undefined) {
          for (const resourceStepId of handler.uses_resources) {
            if (!(resourceStepId in stepsRaw)) {
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': handler '${handlerName}' declares uses_resources '${resourceStepId}' ` +
                    `but no step with that ID exists in this workflow`,
                ),
              );
            }
          }
        }
      }

      // Validate trigger_rule.
      if ('trigger_rule' in step) {
        if (!VALID_TRIGGER_RULES.has(step['trigger_rule'] as TriggerRule)) {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': invalid trigger_rule '${String(step['trigger_rule'])}'; must be one of ${[...VALID_TRIGGER_RULES].join(', ')}`,
            ),
          );
        }
      }

      // Validate depends_on: must be an array of existing step names.
      if ('depends_on' in step && step['depends_on'] !== undefined) {
        if (!Array.isArray(step['depends_on'])) {
          errors.push(withStepLine(stepName, `Step '${stepName}': 'depends_on' must be an array`));
        } else {
          for (const dep of step['depends_on'] as unknown[]) {
            if (typeof dep !== 'string') {
              errors.push(
                withStepLine(stepName, `Step '${stepName}': depends_on entries must be strings`),
              );
            } else if (dep === stepName) {
              errors.push(
                withStepLine(stepName, `Step '${stepName}': a step cannot depend on itself`),
              );
            } else if (!(dep in stepsRaw)) {
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': depends_on references unknown step '${dep}'`,
                ),
              );
            } else if (
              (stepsRaw[dep] as Record<string, unknown> | null)?.['execution'] === 'finalizer'
            ) {
              // A domain step depending on a held-out finalizer would deadlock: the finalizer
              // never enters the eligible set, so this step never becomes eligible and the run
              // never seals.
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': depends_on references finalizer step '${dep}' — finalizers ` +
                    `run at the terminal transition and are held out of the DAG; a step cannot depend on one.`,
                ),
              );
            }
          }
        }
      }

      // Validate when: string | string[] of single-comparison/bare-path leaves (implicit AND).
      if ('when' in step && step['when'] !== undefined) {
        const rawWhen = step['when'];
        // A leaf these checks accept, on a kind that reads `when` (auto, agent, guard), is judged
        // against what the workflow declares too (piece 2a); a finalizer's `when` is refused.
        const readsWhen =
          stepKind !== undefined && STEP_KEY_REGISTRY.when[stepKind].c === 'consumed';
        const checkWhenLeaf = (leaf: string): void => {
          const before = errors.length;
          validateConditionLeaf(
            'when',
            leaf,
            stepName,
            dependsOn,
            stepNames,
            stepKind,
            errors,
            withStepLine,
          );
          if (readsWhen && errors.length === before) admittedWhen.push({ step: stepName, leaf });
        };
        if (typeof rawWhen === 'string') {
          if (rawWhen.trim() === '') {
            errors.push(
              withStepLine(stepName, `Step '${stepName}': 'when' must be a non-empty string`),
            );
          } else {
            checkWhenLeaf(rawWhen);
          }
        } else if (Array.isArray(rawWhen)) {
          if (rawWhen.length === 0) {
            errors.push(
              withStepLine(stepName, `Step '${stepName}': 'when' array must not be empty`),
            );
          } else {
            for (const leaf of rawWhen) {
              if (typeof leaf !== 'string' || leaf.trim() === '') {
                errors.push(
                  withStepLine(
                    stepName,
                    `Step '${stepName}': 'when' array entries must be non-empty strings`,
                  ),
                );
              } else {
                checkWhenLeaf(leaf);
              }
            }
          }
        } else {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': 'when' must be a string or an array of strings`,
            ),
          );
        }
      }

      // Validate abort_unless leaf shape (guard steps only; the LEGACY depends_on/run.params
      // reference check is when-only — but issue #220 §4c's `$settlement` one-hop check fires here
      // too, via the hoisted `dependsOn`, SCOPED to `$settlement.`-prefixed paths only; and since
      // issue #933 every other path must start with a step of the workflow).
      if (step['abort_unless'] !== undefined && step['execution'] === 'guard') {
        const rawAbort = step['abort_unless'];
        if (typeof rawAbort === 'string') {
          if (rawAbort.trim() === '') {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': 'abort_unless' must be a non-empty string`,
              ),
            );
          } else {
            validateConditionLeaf(
              'abort_unless',
              rawAbort,
              stepName,
              dependsOn,
              stepNames,
              stepKind,
              errors,
              withStepLine,
            );
          }
        } else if (Array.isArray(rawAbort)) {
          if (rawAbort.length === 0) {
            errors.push(
              withStepLine(stepName, `Step '${stepName}': 'abort_unless' array must not be empty`),
            );
          } else {
            for (const leaf of rawAbort) {
              if (typeof leaf !== 'string' || leaf.trim() === '') {
                errors.push(
                  withStepLine(
                    stepName,
                    `Step '${stepName}': 'abort_unless' array entries must be non-empty strings`,
                  ),
                );
              } else {
                validateConditionLeaf(
                  'abort_unless',
                  leaf,
                  stepName,
                  dependsOn,
                  stepNames,
                  stepKind,
                  errors,
                  withStepLine,
                );
              }
            }
          }
        } else {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': 'abort_unless' must be a string or an array of strings`,
            ),
          );
        }
      }

      // Validate preconditions leaf shape (each must be a single comparison). A `$settlement` path
      // gets the one-hop check (issue #220 §4c); any other path must start with a step of the
      // workflow where the kind evaluates preconditions (issue #933) — no depends_on check.
      if (step['preconditions'] !== undefined) {
        const rawPre = step['preconditions'];
        if (!Array.isArray(rawPre)) {
          errors.push(
            withStepLine(
              stepName,
              `Step '${stepName}': 'preconditions' must be an array of strings`,
            ),
          );
        } else {
          for (const leaf of rawPre) {
            if (typeof leaf !== 'string' || leaf.trim() === '') {
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': 'preconditions' entries must be non-empty strings`,
                ),
              );
            } else {
              validateConditionLeaf(
                'preconditions',
                leaf,
                stepName,
                dependsOn,
                stepNames,
                stepKind,
                errors,
                withStepLine,
              );
            }
          }
        }
      }

      // issue #362 — REJECT A PROVABLY-DEAD FAILURE CONDITION.
      //
      // `$settlement.<dep>.failed == true` under a trigger rule that structurally excludes a failed
      // `<dep>` can never be true. The trigger gate runs BEFORE the condition gate, and both
      // `all_success` and `none_failed` carry an explicit "no dep in failed_steps" conjunct — so if
      // the rule is satisfied, `<dep>` did not fail, and the condition is false by construction.
      //
      // The author's compensation step therefore never runs. It is not silent at runtime — the run
      // record says `trigger_rule_unsatisfiable` — but it names the RULE and the blocking dep, never
      // the condition the author wrote, so the diagnosis points away from the mistake. This is an
      // authoring-time error precisely because the fix is one word and no legitimate use of the
      // shape exists.
      dead_condition: {
        const rule =
          step['execution'] === 'guard' ? 'all_success' : (step['trigger_rule'] ?? 'all_success');
        // A guard may not declare `trigger_rule` at all (it is a prohibited field), so a guard that
        // declares one must NOT be able to suppress this check by doing so.
        const ruleDeclared = step['execution'] !== 'guard' && step['trigger_rule'] !== undefined;
        if (step['execution'] !== 'guard' && !VALID_TRIGGER_RULES.has(rule as TriggerRule)) {
          break dead_condition; // an invalid rule already has its own error — adding noise helps nobody
        }
        if (rule !== 'all_success' && rule !== 'none_failed') break dead_condition;

        const asLeaves = (v: unknown): string[] =>
          Array.isArray(v)
            ? v.filter((x): x is string => typeof x === 'string')
            : typeof v === 'string'
              ? [v]
              : [];
        const surfaces: Array<{ surface: ConditionSurface; leaves: string[] }> = [
          { surface: 'when', leaves: asLeaves(step['when']) },
          // `abort_unless` is only validated (and only meaningful) on guards; on anything else the
          // loader leaves it alone and the engine never reads it.
          {
            surface: 'abort_unless',
            leaves: step['execution'] === 'guard' ? asLeaves(step['abort_unless']) : [],
          },
          // `preconditions` is collected for EVERY step kind, but it is INERT on a guard: the sole
          // `checkPreconditions` call site is `executeStep` (execution-loop.ts:1380), and a guard
          // goes through `executeGuardStep`, which evaluates only `abort_unless`. That is why the
          // guard arm's consequence below is forked — collapsing it back into one shared string
          // would make the error claim a wedge that cannot happen.
          //
          // Post-#369 a guard declaring `preconditions` is REFUSED outright — since #517, by
          // the registry mint near the top of Step 3 — so this arm now only ever fires ALONGSIDE
          // that refusal: errors accumulate rather than short-circuit, and the mint runs first, so both messages reach the author
          // with the prohibition printed above this one. The arm is kept, not deleted — it is what
          // stops the dead-condition message from claiming a wedge that a guard cannot have, and a
          // definition reaching this code by any path other than a fresh YAML load (a
          // store-registered definition, an inline object) is never re-parsed and never sees the
          // prohibition at all.
          { surface: 'preconditions', leaves: asLeaves(step['preconditions']) },
        ];

        for (const { surface, leaves } of surfaces) {
          for (const leaf of leaves) {
            const split = splitComparison(leaf);
            // Two spellings are equally dead: the explicit `== true`, and the BARE PATH, which the
            // engine coerces with `Boolean()`. `preconditions` refuses bare paths anyway.
            const lhsPath =
              split.kind === 'comparison' && split.op === '==' && split.rhsRaw.trim() === 'true'
                ? split.lhsPath
                : split.kind === 'path'
                  ? split.path
                  : undefined;
            if (lhsPath === undefined) continue;
            // EXACTLY three segments. `$settlement.x.failed.deep` is also dead, but for a different
            // reason, so the trigger-rule remedy would be wrong advice there.
            const segments = lhsPath.trim().split('.');
            if (
              segments.length !== 3 ||
              segments[0] !== '$settlement' ||
              segments[2] !== 'failed'
            ) {
              continue;
            }
            const dep = segments[1]!;
            // Without the dep actually being a dependency, the one-hop error fires on its own AND
            // the trigger gate returns true unconditionally for a step with no deps — so the leaf
            // is not dead-by-trigger here and the remedy would be false advice.
            if (!dependsOn.includes(dep)) continue;

            const ruleText = ruleDeclared ? `'${rule}'` : `the default '${rule}'`;
            const guardPrecondition = step['execution'] === 'guard' && surface === 'preconditions';
            const consequence =
              surface === 'when'
                ? `if '${dep}' fails the step is skipped as trigger_rule_unsatisfiable before the condition is evaluated; if '${dep}' succeeds the condition evaluates to false (when_false) — either way the step never runs`
                : surface === 'preconditions'
                  ? guardPrecondition
                    ? // NOT the wedge: an unevaluated condition cannot block anything.
                      `the run behaves identically whether this condition is present or absent`
                    : `the step never settles — the run WEDGES in a blocked envelope`
                  : `the guard aborts the run on every execution`;

            if (step['execution'] === 'guard') {
              // Guards cannot declare a trigger rule, so the trigger-rule remedy is wrong advice
              // here. This is a v1 SCOPE narrowing, not an architectural statement — issue #366
              // carries the design question.
              //
              // The middle clause forks with the consequence: "by the time this is evaluated" is
              // itself false for `preconditions`, which a guard never evaluates at all.
              const cause = guardPrecondition
                ? `and on an execution: guard step it is never evaluated at all: a guard evaluates ` +
                  `only 'abort_unless', so this condition is inert (${consequence})`
                : `a guard runs under ${ruleText} and 'trigger_rule' is not a valid field on ` +
                  `execution: guard steps, so '${dep}' has always succeeded by the time this is ` +
                  `evaluated (${consequence})`;
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': '${surface}' condition "${leaf}" can never be true — ${cause}. ` +
                    `Guards run only when their dependencies succeeded; for work that must happen AFTER a ` +
                    `failure, use an 'execution: finalizer' step (see issue #366 for widening guards).`,
                ),
              );
            } else {
              const remedies = ['all_done', 'one_failed'];
              if (new Set(dependsOn).size === 1) remedies.push('all_failed');
              const tail =
                new Set(dependsOn).size > 1
                  ? ` ('all_failed' fires only if EVERY dependency fails; 'one_success' only if at least one other dependency succeeds.)`
                  : '';
              errors.push(
                withStepLine(
                  stepName,
                  `Step '${stepName}': '${surface}' condition "${leaf}" can never be true — under ` +
                    `${ruleText} trigger rule, '${dep}' can never be in failed_steps when this step is ` +
                    `evaluated (${consequence}). To run this step when '${dep}' fails, set trigger_rule to ` +
                    `one of: ${remedies.join(', ')}.${tail}`,
                ),
              );
            }
          }
        }
      }

      // Validate tools × handler (the COMPOUND half of the old tools rule — #517 split it: the
      // non-agent kinds are minted from the registry above; this hand-written check keeps ONLY
      // the agent-with-handler arm, whose predicate is a companion conflict, not a kind rule).
      // Populations are disjoint by construction (this fires only on execution: 'agent'; the
      // mint only on non-agent kinds), so the old multi-fire cannot re-appear.
      if (
        step['tools'] !== undefined &&
        step['execution'] === 'agent' &&
        step['handler'] !== undefined
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': 'tools' is only valid on execution: agent steps without 'handler' defined`,
          ),
        );
      }

      // issue #413: `tool_timeout` requires `tools`. It bounds ONE tool call inside the agentic
      // loop (run-agent.ts), and a step with no tools never enters that loop — so the key sits
      // there bounding nothing while its author believes tool calls are capped.
      //
      // An EMPTY list counts as missing, and that is not pedantry: run-agent gates the tools path
      // on `tools.length > 0`, so `tools: []` is exactly as toolless at runtime as no key at all.
      // This one helper is also the shape check's complement further down, which is what makes
      // "exactly one error" true by construction rather than by coincidence.
      //
      // NOT extended to non-array `tools` spellings — that is #391, still open. Under the
      // `!toolsMissing` complement below, a non-array `tools` still lets the shape check fire, so
      // nothing is silently exempted here.
      const toolsMissing =
        step['tools'] === undefined ||
        (Array.isArray(step['tools']) && (step['tools'] as unknown[]).length === 0);
      if (step['tool_timeout'] !== undefined && toolsMissing) {
        errors.push(
          withKeyLine(
            stepName,
            'tool_timeout',
            `Step '${stepName}': 'tool_timeout' requires 'tools' (a declared, non-empty list) — ` +
              'without tool calls there is ' +
              'nothing for it to bound, so the step would carry a bound with nothing to bind. ' +
              "In realm's own drive each tool call is capped at tool_timeout seconds (default " +
              '30); declare at least one tool or remove the key.',
          ),
        );
      }

      // Validate tools: requires input_schema.
      if (step['tools'] !== undefined && step['input_schema'] === undefined) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': 'tools' requires 'input_schema' to be defined — the agentic loop needs a schema for final output extraction`,
          ),
        );
      }

      // Validate tools: entries must be in server_id:tool_name format.
      if (step['tools'] !== undefined && Array.isArray(step['tools'])) {
        for (const [i, entry] of (step['tools'] as unknown[]).entries()) {
          if (typeof entry !== 'string') {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': tools entry ${i + 1} must be a string in ` +
                  `'server_id:tool_name' format, not ${kindOf(entry)}`,
              ),
            );
          } else if (!/^[^:]+:[^:]+$/.test(entry)) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': tools entry '${entry}' must be in 'server_id:tool_name' format`,
              ),
            );
          }
        }
      }

      // issue #338: the check below only runs when an `mcp_servers` block EXISTS, so the absent-block
      // variant loaded clean — and every disclosure this loader has for tools lives inside that same
      // fork, so the corner produced no error, no warning, and a run where the declared tools were
      // simply never offered. ONE error per step, not one per entry: the entries are not individually
      // wrong, the workflow is.
      if (
        step['tools'] !== undefined &&
        Array.isArray(step['tools']) &&
        step['tools'].length > 0 &&
        !Array.isArray(doc['mcp_servers'])
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': declares tools but the workflow defines no mcp_servers — no drive ` +
              `can ever offer these tools, so the declaration can never be satisfied. Define an ` +
              `mcp_servers block, or remove 'tools'.`,
          ),
        );
      }

      // Validate tools: server_id must reference a defined mcp_server.
      if (
        step['tools'] !== undefined &&
        Array.isArray(step['tools']) &&
        Array.isArray(doc['mcp_servers'])
      ) {
        const serverIds = new Set(
          (doc['mcp_servers'] as Array<{ id: string } | null>).map((s) => s?.id),
        );
        for (const entry of step['tools'] as unknown[]) {
          if (typeof entry !== 'string') continue;
          const serverId = entry.split(':')[0] ?? '';
          if (!serverIds.has(serverId)) {
            errors.push(
              withStepLine(
                stepName,
                `Step '${stepName}': tools entry '${entry}' references unknown MCP server '${serverId}'`,
              ),
            );
          }
        }
      }

      // Validate max_tool_calls: must be a positive integer.
      if (
        step['max_tool_calls'] !== undefined &&
        (!Number.isInteger(step['max_tool_calls']) || (step['max_tool_calls'] as number) <= 0)
      ) {
        errors.push(
          withStepLine(stepName, `Step '${stepName}': 'max_tool_calls' must be a positive integer`),
        );
      }

      // Validate max_fan_out: must be a positive integer.
      if (
        step['max_fan_out'] !== undefined &&
        (!Number.isInteger(step['max_fan_out']) || (step['max_fan_out'] as number) <= 0)
      ) {
        errors.push(
          withStepLine(stepName, `Step '${stepName}': 'max_fan_out' must be a positive integer`),
        );
      }

      // Validate tool_timeout: must be a positive integer. Skipped where the key is not valid at
      // all (issue #413's requires-tools check above already reported that) — the same convention
      // as `timeout_seconds` below: an author told BOTH that the key does not belong here and that
      // its value has the wrong shape is being pointed at the shape, which is not the problem.
      // The `!toolsMissing` complement is the SAME helper the prohibition keys on, so the two are
      // exhaustive and disjoint by construction: `tools: []` with a negative value reports once.
      if (
        step['tool_timeout'] !== undefined &&
        !toolsMissing &&
        (!Number.isInteger(step['tool_timeout']) || (step['tool_timeout'] as number) <= 0)
      ) {
        errors.push(
          withStepLine(stepName, `Step '${stepName}': 'tool_timeout' must be a positive integer`),
        );
      }

      // Validate timeout_seconds: must be a positive integer (issue A3). Skipped on
      // execution: guard and agent — the #517 registry mint already flatly rejects
      // 'timeout_seconds' on both kinds; re-checking its shape here would double-report the
      // same root cause under a second, confusing message (an author told BOTH that the key is
      // invalid here and that its value has the wrong shape is being pointed at the shape,
      // which is not the problem).
      if (
        step['timeout_seconds'] !== undefined &&
        step['execution'] !== 'guard' &&
        step['execution'] !== 'agent' &&
        (!Number.isInteger(step['timeout_seconds']) || (step['timeout_seconds'] as number) <= 0)
      ) {
        errors.push(
          withStepLine(
            stepName,
            `Step '${stepName}': 'timeout_seconds' must be a positive integer`,
          ),
        );
      }
    }

    // Require at least one non-finalizer step: a workflow of only finalizers is meaningless
    // (nothing runs in the DAG, so it would seal immediately with no domain work).
    const stepEntries = Object.values(stepsRaw).filter(
      (s): s is Record<string, unknown> => typeof s === 'object' && s !== null && !Array.isArray(s),
    );
    if (stepEntries.length > 0 && stepEntries.every((s) => s['execution'] === 'finalizer')) {
      errors.push(
        `Workflow has only finalizer steps — at least one non-finalizer step is required ` +
          `(finalizers run at the terminal transition of the DAG's domain steps).`,
      );
    }

    // Reject depends_on cycles (issue #153): a transitive cycle among otherwise-valid edges is
    // loadable today (the per-step check above only validates one hop at a time), and at runtime
    // the cyclic steps are mutually ineligible forever — the run silently seals `completed` with
    // the stranded steps in NO step set and zero evidence. Build the graph over VALID edges only
    // (dep exists, isn't self, isn't a finalizer) — the self/unknown/finalizer-dep cases are
    // already reported by the per-step check above; a real cycle runs entirely through valid
    // edges, so excluding the already-errored ones here avoids double-reporting them.
    const dependencyEdges = new Map<string, string[]>();
    for (const stepName of Object.keys(stepsRaw)) {
      dependencyEdges.set(stepName, []);
    }
    for (const [stepName, stepRaw] of Object.entries(stepsRaw)) {
      if (typeof stepRaw !== 'object' || stepRaw === null || Array.isArray(stepRaw)) continue;
      const dependsOn = (stepRaw as Record<string, unknown>)['depends_on'];
      if (!Array.isArray(dependsOn)) continue;
      for (const dep of dependsOn) {
        if (
          typeof dep === 'string' &&
          dep !== stepName &&
          dep in stepsRaw &&
          (stepsRaw[dep] as Record<string, unknown> | null)?.['execution'] !== 'finalizer'
        ) {
          dependencyEdges.get(stepName)!.push(dep);
        }
      }
    }
    for (const cycle of detectDependencyCycles(dependencyEdges)) {
      errors.push(`Workflow has a dependency cycle: ${cycle.join(' → ')}`);
    }

    // Gap 3, unit 1b-i: steps that remember one memory use one set of key names (Words 4).
    errors.push(...keyNamesProblems(rememberWriters));
    // Unit 3c: and each `recall` asks for a memory a step saves, under the names it is saved under.
    const recalls = memoryBlocks.flatMap(({ step, kind, block }) =>
      kind === 'recall' && isRecallBlock(block) ? [{ step, block }] : [],
    );
    for (const { step, block } of recalls) {
      for (const problem of recallNamesProblems(step, block, savedMemories, rememberWriters)) {
        errors.push(withKeyLine(step, 'recall', problem));
      }
    }
    // Memory unit 5: and `newest_per` names a field they save, for at least as long as it looks back.
    const lookups = judgeLookups(recalls, stepsRaw);
    for (const { step, message } of lookups.refused) {
      errors.push(withKeyLine(step, 'recall', message));
    }
    // And a memory one step reserves is saved only by steps Realm can check just before they send.
    for (const { step, key, message } of reserveProblems(recalls, rememberWriters, stepsRaw)) {
      errors.push(withKeyLine(step, key, message));
    }

    // Validate mcp_servers: ids must be unique (workflow-level check).
    if (Array.isArray(doc['mcp_servers'])) {
      const seen = new Set<string>();
      for (const [i, server] of (doc['mcp_servers'] as Array<{ id: string } | null>).entries()) {
        if (server === null) {
          errors.push(
            withTopLevelLine(
              ['mcp_servers', String(i)],
              `mcp_servers entry ${i + 1} must be a map, not empty`,
            ),
          );
          continue;
        }
        if (seen.has(server.id)) {
          errors.push(`mcp_servers: duplicate server id '${server.id}'`);
        }
        seen.add(server.id);
      }
    }

    // Validate services: Ajv-strict entry schema (closed key set) + rate_limit fields.
    if (typeof doc['services'] === 'object' && doc['services'] !== null) {
      for (const [serviceName, serviceRaw] of Object.entries(
        doc['services'] as Record<string, unknown>,
      )) {
        if (typeof serviceRaw !== 'object' || serviceRaw === null) continue;
        const service = serviceRaw as Record<string, unknown>;

        // PERMANENT targeted rejection — must win over the generic unknown-key error.
        if ('auth' in service || 'token_from' in service) {
          errors.push(
            `Service '${serviceName}': 'auth.token_from' was removed in v0.14.0 — bind ` +
              `credentials in your deployment manifest (realm.yaml); see the migration note.`,
          );
        } else {
          const serviceAjv = new Ajv({ strict: true, allErrors: true });
          if (!serviceAjv.validate(SERVICE_ENTRY_JSON_SCHEMA, service)) {
            for (const err of serviceAjv.errors ?? []) {
              const detail =
                err.keyword === 'additionalProperties'
                  ? `unknown key '${String((err.params as { additionalProperty?: string }).additionalProperty)}'`
                  : `${err.instancePath.replace(/^\//, '').replace(/\//g, '.') || 'entry'} ${err.message ?? 'invalid'}`;
              errors.push(`Service '${serviceName}': ${detail}`);
            }
          }
        }

        const rateLimit = service['rate_limit'];
        if (rateLimit === undefined) continue;
        if (typeof rateLimit !== 'object' || rateLimit === null) {
          errors.push(`Service '${serviceName}': 'rate_limit' must be an object`);
          continue;
        }
        const rl = rateLimit as Record<string, unknown>;

        if (
          'requests_per_second' in rl &&
          (!Number.isInteger(rl['requests_per_second']) ||
            (rl['requests_per_second'] as number) < 1)
        ) {
          errors.push(
            `Service '${serviceName}': 'rate_limit.requests_per_second' must be a positive integer (≥ 1)`,
          );
        }
        if ('burst' in rl) {
          if (!Number.isInteger(rl['burst']) || (rl['burst'] as number) < 1) {
            errors.push(
              `Service '${serviceName}': 'rate_limit.burst' must be a positive integer (≥ 1)`,
            );
          }
          if (!('requests_per_second' in rl)) {
            errors.push(
              `Service '${serviceName}': 'rate_limit.burst' requires 'rate_limit.requests_per_second' to be set`,
            );
          }
        }
        if (
          'fallback_retry_seconds' in rl &&
          (typeof rl['fallback_retry_seconds'] !== 'number' ||
            (rl['fallback_retry_seconds'] as number) <= 0)
        ) {
          errors.push(
            `Service '${serviceName}': 'rate_limit.fallback_retry_seconds' must be a positive number (> 0)`,
          );
        }
        if (
          'min_retry_seconds' in rl &&
          (typeof rl['min_retry_seconds'] !== 'number' || (rl['min_retry_seconds'] as number) <= 0)
        ) {
          errors.push(
            `Service '${serviceName}': 'rate_limit.min_retry_seconds' must be a positive number (> 0)`,
          );
        }
        if (
          'max_retry_seconds' in rl &&
          (!Number.isInteger(rl['max_retry_seconds']) || (rl['max_retry_seconds'] as number) < 1)
        ) {
          errors.push(
            `Service '${serviceName}': 'rate_limit.max_retry_seconds' must be a positive integer (≥ 1)`,
          );
        }
      }
    }

    // Step 3b: Trigger block validation (schema-driven — see trigger-schema.ts)
    const triggerRaw = doc['trigger'];
    if (triggerRaw !== undefined) {
      normalizeTriggerFilter(triggerRaw); // canonicalise shorthand BEFORE validation
      errors.push(...validateTriggerStructure(triggerRaw));
      validateResultMap(triggerRaw, stepNames, errors, withTopLevelLine);
      // Fix 1, piece 2b: `params_map` against `params_schema`. After the trigger's own checks, and
      // whatever they found, so every problem is reported in one pass (#424).
      warnings.push(
        ...checkParamsMap(triggerRaw, doc['params_schema'], (segments) =>
          sourceMap.posOf(segments),
        ),
      );
    }

    // Step 3c: workflow-level context blocks (issue #553). These four rules need nothing but the
    // text, so they belong to every surface — file, string, `validate --registered`, the public
    // `loadWorkflowFromString`. They lived in the file loader until #553 and were therefore
    // invisible to `validate` (which parsed extension-free workflows from string) and to
    // `--registered`; the public string loader silently accepted all four shapes. Pushed, never
    // thrown: the accumulator mints `Invalid workflow:` once and the #425 per-line grammar composes.
    const contextWrapperRaw = doc['context_wrapper'];
    if (contextWrapperRaw !== undefined) {
      const VALID_WRAPPER_FORMATS = new Set<string>(CONTEXT_WRAPPER_FORMATS);
      if (!VALID_WRAPPER_FORMATS.has(contextWrapperRaw as string)) {
        errors.push(
          withTopLevelLine(
            ['context_wrapper'],
            `'context_wrapper' must be 'xml', 'brackets', or 'none' (found: '${String(contextWrapperRaw)}')`,
          ),
        );
      }
    }
    const openRunsRaw = doc['open_runs'];
    if (openRunsRaw !== undefined && openRunsRaw !== 'stay' && openRunsRaw !== 'follow') {
      errors.push(
        withTopLevelLine(
          ['open_runs'],
          `'open_runs' must be 'stay' or 'follow' (found: '${String(openRunsRaw)}')`,
        ),
      );
    }
    if ('defaults' in doc) {
      const defaultsRaw = doc['defaults'];
      const isMap = kindOf(defaultsRaw) === 'a map';
      const defaults = (isMap ? defaultsRaw : {}) as Record<string, unknown>;
      const inDefaults = Object.entries(defaults).map(
        ([key, v]) => [`defaults.${key}`, v] as const,
      );
      warnings.push(
        ...findUnknownKeys(
          Object.fromEntries(inDefaults),
          KNOWN_DEFAULTS_KEYS.map((key) => `defaults.${key}`),
          {
            scope: 'workflow',
            code: 'UNKNOWN_WORKFLOW_KEY',
            id: typeof doc['id'] === 'string' ? doc['id'] : '<unknown>',
            positionOf: (key) => sourceMap.posOf(['defaults', key.slice('defaults.'.length)]),
          },
        ),
      );
      const refuse = (path: readonly string[], message: string): void => {
        errors.push(withTopLevelLine(path, message));
      };
      if ('effort' in defaults && !isEffort(defaults['effort'])) {
        refuse(['defaults', 'effort'], effortRefusal(`'defaults.effort'`, defaults['effort']));
      }
      if (!('model' in defaults)) {
        const isEffortAlone = 'effort' in defaults;
        refuse(['defaults'], isEffortAlone ? DEFAULT_EFFORT_ALONE : DEFAULTS_WITHOUT_MODEL);
      } else if (!isModelValue(defaults['model'])) {
        refuse(['defaults', 'model'], modelValueRefusal(`'defaults.model'`, defaults['model']));
      } else if (
        !Object.values(stepsRaw).some(
          (s) => (s as Record<string, unknown> | null)?.['execution'] === 'agent',
        )
      ) {
        refuse(
          ['defaults', 'model'],
          `'defaults.model' would choose nothing: this workflow has no agent step, and only an agent ` +
            `step asks a model. Add the agent step it is for, or remove it.`,
        );
      }
    }
    const workflowContextRaw = doc['workflow_context'];
    if (workflowContextRaw === null) {
      errors.push(
        withTopLevelLine(['workflow_context'], `'workflow_context' must be a map, not empty`),
      );
    } else if (workflowContextRaw !== undefined) {
      for (const [name, entry] of Object.entries(workflowContextRaw as Record<string, unknown>)) {
        if (name.endsWith('.raw')) {
          errors.push(
            withTopLevelLine(
              ['workflow_context', name],
              `workflow_context entry '${name}' must not end with '.raw'`,
            ),
          );
        }
        if (!/^[\w.]+$/.test(name)) {
          errors.push(
            withTopLevelLine(
              ['workflow_context', name],
              `workflow_context entry '${name}' must match [\\w.]+ (underscores and dots only — no hyphens)`,
            ),
          );
        }
        const rawEntry = entry as Record<string, unknown> | null;
        const rawSource = (rawEntry?.['source'] ?? undefined) as
          Record<string, unknown> | undefined;
        const listed = `workflow_context.${name}.source`;
        const programFault = rawSource && programFaultOf(rawSource);
        if (programFault) {
          errors.push(withTopLevelLine(['workflow_context', name], `${listed}${programFault}`));
        } else if (
          rawSource === undefined ||
          (rawSource['program'] === undefined && typeof rawSource['path'] !== 'string')
        ) {
          // The ENTRY's line: the missing key has no line, and a cite must never name an absent
          // key.
          errors.push(withTopLevelLine(['workflow_context', name], `${listed}.path is required`));
        }
      }
    }

    // #627 W (F31, W-l1): the workflow's `protocol.rules` reach the agent in the protocol, after
    // W-t1's "Rules from the workflow's author:" and before Realm's own rules. One note for the
    // field (the first rule that names an answer tool), never a refusal.
    const protocolRaw = doc['protocol'];
    const authorRules =
      typeof protocolRaw === 'object' && protocolRaw !== null
        ? (protocolRaw as Record<string, unknown>)['rules']
        : undefined;
    if (Array.isArray(authorRules)) {
      let tool: ReturnType<typeof answerToolNamedIn>;
      for (const rule of authorRules) {
        if (typeof rule !== 'string') continue;
        tool = answerToolNamedIn(rule);
        if (tool !== undefined) break;
      }
      if (tool !== undefined) {
        const pos = sourceMap.posOf(['protocol', 'rules']);
        warnings.push({
          code: 'AUTHOR_TEXT_NAMES_ANSWER_TOOL',
          severity: resolveSeverity('AUTHOR_TEXT_NAMES_ANSWER_TOOL'),
          scope: 'workflow',
          key: 'protocol',
          ...(pos !== undefined
            ? {
                line: pos.line,
                column: pos.column,
                endLine: pos.endLine,
                endColumn: pos.endColumn,
              }
            : {}),
          message: authorTextNote({
            field: 'protocol.rules',
            ...(pos !== undefined ? { line: pos.line } : {}),
            tool,
          }),
        });
      }
    }

    // Fix 1, unit 1: every `input_map` path a step consumes, judged against what the workflow
    // declares (`input-map-paths.ts`); piece 2a: and every `when` leaf the checks above accepted,
    // over the same index. Last, once every step is known, and before the throw below, so its
    // findings ride a refusal for another reason too (#424) — every problem in one pass.
    // Piece 3a-ii-a: and every path in an approval question and in `display`, over the same index.
    const inputMapPaths = checkInputMapPaths(
      {
        steps: stepsRaw,
        params_schema: doc['params_schema'],
        workflow_context: doc['workflow_context'],
      },
      (segments) => sourceMap.posOf(segments),
      {
        leaves: admittedWhen,
        choicesOf: (name) =>
          gateChoicesOf(stepsRaw[name] as Pick<StepDefinition, 'gate' | 'input_schema'>),
      },
      templateLeaves(stepsRaw),
      memoryBlocks,
    );
    warnings.push(...inputMapPaths.warnings);

    // Fix 1, piece 3a-i: a template's filters and arguments, and a templated field's type, on every
    // load; their codes' policy is 'error', so validate, register and watch refuse them.
    warnings.push(...checkTemplates(stepsRaw, (segments) => sourceMap.posOf(segments)));

    // Fix 1, piece 4: a handler or adapter a step needs that the project does not provide, warned
    // only when the loader has the project's registry (validate, register and watch pass it).
    if (registry !== undefined) {
      warnings.push(
        ...checkProvidedNames(stepsRaw, doc['services'], registry, declared, (segments) =>
          sourceMap.posOf(segments),
        ),
      );
    }

    if (errors.length > 0) {
      throw new WorkflowError(`Invalid workflow: ${errors.join('; ')}`, {
        // issue #425: the pre-join strings — see the profile collector above.
        errors: [...errors],
        code: 'VALIDATION_WORKFLOW_SCHEMA',
        category: 'VALIDATION',
        agentAction: 'report_to_user',
        retryable: false,
      });
    }
    // Step 4: Stamp schema version and return typed result
    const definition = doc as unknown as WorkflowDefinition;
    // `tools:` left empty means no tools. Last, so that the checks above judge the file's own value.
    for (const step of Object.values(stepsRaw) as Record<string, unknown>[]) {
      if (step['tools'] === null) step['tools'] = [];
    }
    definition.schema_version = CURRENT_WORKFLOW_SCHEMA_VERSION;
    return {
      definition,
      warnings,
      notChecked: [...inputMapPaths.notChecked, ...lookups.notChecked],
      notes: [...inputMapPaths.notes, ...lookups.notes],
    };
  } catch (err) {
    if (err instanceof WorkflowError) attachLoaderWarnings(err, warnings);
    throw err;
  }
}

/** Returns true if any step in the raw steps map declares use_template. */
function hasUseTemplateInSteps(steps: unknown): boolean {
  if (typeof steps !== 'object' || steps === null) return false;
  return Object.values(steps as Record<string, unknown>).some(
    (s) => typeof s === 'object' && s !== null && 'use_template' in (s as object),
  );
}

/**
 * Recursively validates an input_map node tree.
 * Every object node must have at least one key.
 * Every leaf must be a non-empty string.
 * Maximum depth is 10.
 */
/**
 * Issue #287: the CLOSED set of input_map directives. The whole `$` prefix is reserved — a key
 * starting with `$` that is not in this set is a load error, which is what keeps the namespace
 * open for a future escape (e.g. key-doubling) without breaking anyone.
 */
const SUPPORTED_INPUT_MAP_DIRECTIVES = ['$literal'] as const;

function validateInputMapNode(
  node: unknown,
  pathDesc: string,
  errors: string[],
  depth: number,
): void {
  if (depth > 10) {
    errors.push(`${pathDesc}: exceeded maximum nesting depth of 10`);
    return;
  }
  if (typeof node === 'string') {
    if (node.trim() === '') {
      errors.push(`${pathDesc}: source path must be a non-empty string`);
    }
    return;
  }
  if (typeof node === 'object' && node !== null && !Array.isArray(node)) {
    const obj = node as Record<string, unknown>;

    // Literal sentinel node.
    if ('$literal' in obj) {
      if (Object.keys(obj).length !== 1) {
        errors.push(
          `${pathDesc}: $literal node must have exactly one key ($literal); found sibling keys`,
        );
        return;
      }
      // The $literal value is passed through verbatim by the runtime — it may be any JSON value
      // (string, number, boolean, null, array, or object). Do NOT recurse into it: an object value
      // is a literal subtree, not a nested template. Return without further validation.
      return;
    }

    // issue #287 — the DIRECTIVE GATE. A `$`-prefixed key is unambiguous author intent: nobody
    // writes a nested-map key starting with `$` by accident. Before this gate, an unknown one was
    // accepted here, then resolved at runtime as a context PATH, yielding `undefined` — a param
    // that looked set and was not. That produced a five-week production incident in which an
    // Airtable query ran UNFILTERED and corrupted 907 records while every step reported success.
    //
    // The whole `$` prefix is reserved, not just the known names: erroring on `$$…` today is what
    // keeps a future key-doubling ESCAPE backward-compatible, so this must stay a prefix check
    // with no special cases. The wording says "supported directives:" rather than "the only
    // escape", for the same reason.
    //
    // Placed AFTER the `$literal` block so `{$literal, $unknown}` still reports the sibling error
    // first (that message names the more specific mistake), and BEFORE the nested-object
    // recursion so the key is judged here rather than descended into.
    for (const key of Object.keys(obj)) {
      if (!key.startsWith('$')) continue;
      const suggestion = closestKey(key, SUPPORTED_INPUT_MAP_DIRECTIVES);
      errors.push(
        `${pathDesc}: unknown directive '${key}' — supported directives: $literal.` +
          (suggestion !== undefined ? ` Did you mean '${suggestion}'?` : '') +
          ` To pass literal data containing $-keys, wrap the subtree in $literal.` +
          ` input_map values are context paths, nested maps, or $literal — templated strings are` +
          ` not supported.`,
      );
      return;
    }

    // Nested object — recurse.
    const entries = Object.entries(obj);
    if (entries.length === 0) {
      errors.push(`${pathDesc}: object nodes must have at least one key`);
      return;
    }
    for (const [key, child] of entries) {
      validateInputMapNode(child, `${pathDesc} path "${key}"`, errors, depth + 1);
    }
    return;
  }
  // null, number, boolean, array
  errors.push(
    `${pathDesc}: expected a string or object, got ${Array.isArray(node) ? 'array' : typeof node}`,
  );
}
