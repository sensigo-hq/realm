// Typed representation of a parsed workflow YAML definition.
import type { McpServerConfig } from './mcp-types.js';
// issue #508 (final correction): a `types/ -> workflow/` edge, added for `buildTrustRefusal`
// below — audit-verified to create no cycle (`diagnostics.ts` imports only from its own
// directory's `source-positions.ts`, which imports only `js-yaml`'s types; neither imports
// anything from this file).
import { closestKey } from '../workflow/diagnostics.js';

/**
 * The kinds of step a workflow declares in `execution`: `auto`, `agent`, `guard` and `finalizer`
 * (`StepDefinition.execution`).
 * @public
 */
export type ExecutionMode = 'auto' | 'agent' | 'guard' | 'finalizer';

/**
 * Terminal outcome(s) a finalizer step matches. `execution: finalizer` steps run at the
 * run's terminal transition (a workflow-level try/catch/finally): `complete` = success,
 * `fail`/`abort` = catch, `always` = finally, `completed_with_failed_steps` = a `complete`
 * seal that still carries `failed_steps` (issue #302 — author-opt-in; fires IN ADDITION to
 * `complete`/`always` on that specific seal shape; never fires on a clean complete or on a pure
 * fail/abort seal — see `docs/reference/yaml-schema.md`'s `execution: finalizer` trigger table).
 * OR-membership when given as an array.
 * @public
 */
export type FinalizerTrigger =
  'complete' | 'fail' | 'abort' | 'always' | 'completed_with_failed_steps';

/**
 * A workflow's own words for the agent protocol: a quick-start paragraph that replaces the
 * generated one, and rules added as they are written (`WorkflowDefinition.protocol`).
 * @public
 */
export interface ProtocolConfig {
  /** Override for the generated quick-start paragraph. */
  quick_start?: string;
  /** Behavioral rules injected verbatim into the agent protocol. */
  rules?: string[];
}

// issue #508: `human_notified` retired — nothing ever informed anyone under it (zero consumers;
// see `docs/reference/yaml-schema.md`'s trust-levels table, which now drops the row entirely
// rather than describing a behavior that never existed). `human_reviewed` stays, but only as a
// RESERVATION of the value — no challenge mechanism exists, so today it is an exact alias of
// `human_confirmed` (see the behavioural-equivalence pin in `execution-loop.test.ts`); issue #531
// owns the implement-or-permanently-alias decision.
/**
 * The words a step's `trust` takes: `auto`, or `human_confirmed` and `human_reviewed`, which open
 * a gate a person answers (`StepDefinition.trust`).
 * @public
 */
export type TrustLevel = 'auto' | 'human_confirmed' | 'human_reviewed';

/**
 * The words a workflow's `services: <name>: trust:` takes (`ServiceDefinition.trust`).
 * @public
 */
export type ServiceTrust = 'engine_delivered' | 'engine_managed' | 'agent_provided';

/**
 * Every value `TrustLevel` declares — the step-level vocabulary. Single-sourced (issue #508):
 * before this, the two-literal gate test (`=== 'human_confirmed' || === 'human_reviewed'`) was
 * copied by hand at FOUR call sites (the engine's gate mint, the protocol generator ×2, the
 * loader's gate-choices check), and NO site validated the value at all — `human_confrimed`,
 * `Human_Confirmed`, `engine_delivered`, `""`, `123`, `null` all loaded clean and ran with no
 * gate. See `classifyStepTrust`/`isGateTrust` below, and `docs/reference/yaml-schema.md`'s
 * `## Trust levels` section for the authoring contract.
 *
 * **`as const satisfies readonly TrustLevel[]` is NORMATIVE, not stylistic.** An explicit
 * `readonly TrustLevel[]` type annotation WIDENS the array's member type to the full `TrustLevel`
 * union regardless of which literals are actually listed — under that annotation, the
 * `Exclude<>`-based drift guards below type-check even with members missing, shipping dead.
 * `as const` preserves the literal tuple type the guards need to see a real difference. This is
 * the house pattern (`KNOWN_STEP_KEYS`/`KNOWN_RETRY_KEYS` above), and verified here by actually
 * deleting a member and confirming a real compile error results (not merely asserted).
 */
export const TRUST_LEVELS = [
  'auto',
  'human_confirmed',
  'human_reviewed',
] as const satisfies readonly TrustLevel[];

/** The subset of `TRUST_LEVELS` that actually opens a human gate — `'auto'` is the sole
 *  non-gating member of `TrustLevel`. Kept as its OWN array (not derived by filtering
 *  `TRUST_LEVELS` at the type level) so a single hardcoded `TRUST_LEVELS` collapse at the mint
 *  can never silently widen who gets gated — see `classifyStepTrust`'s arm-order comment for why
 *  the drift this guards against is a real, previously-considered mutant shape. */
export const GATE_TRUST_LEVELS = [
  'human_confirmed',
  'human_reviewed',
] as const satisfies readonly TrustLevel[];

/** Every value `ServiceTrust` declares — the `services: <name>: trust:` vocabulary. A DIFFERENT
 *  key from a step's own `trust:` (the dominant real-world confusion this PR's L1 refusal names
 *  directly — six of realm's nine shipped examples carried a `ServiceTrust` literal on a step).
 *  Minted here, single-sourced, so the loader's own Ajv enum (`yaml-loader.ts`) and this PR's
 *  service-trust-confusion refusal can never drift apart into a THIRD hardcoded copy. */
export const SERVICE_TRUST_LEVELS = [
  'engine_delivered',
  'engine_managed',
  'agent_provided',
] as const satisfies readonly ServiceTrust[];

// Compile-time drift guards, the same shape as KNOWN_STEP_KEYS above: each array must be an
// EXACT partition of its type (Missing = the type has a value the array doesn't list; Extra = the
// array lists something the type doesn't declare) — a mismatch in either direction is a real tsc
// error, not a runtime check. GATE_TRUST_LEVELS gets an additional, asymmetric guard: it is
// deliberately a PROPER SUBSET of TrustLevel (never gates on 'auto'), so instead of an exact
// partition it asserts the subset relation is exact, i.e. TRUST_LEVELS minus GATE_TRUST_LEVELS
// is precisely {'auto'} — which does catch a member silently dropped FROM the gate set (the
// complement would then contain more than 'auto'), the direction that actually matters here.
type _TrustLevelsMissing = Exclude<TrustLevel, (typeof TRUST_LEVELS)[number]>;
type _TrustLevelsExtra = Exclude<(typeof TRUST_LEVELS)[number], TrustLevel>;
const _trustLevelsMissingCheck: _TrustLevelsMissing extends never
  ? true
  : ['TRUST_LEVELS is missing a TrustLevel member', _TrustLevelsMissing] = true;
const _trustLevelsExtraCheck: _TrustLevelsExtra extends never
  ? true
  : ['TRUST_LEVELS has a member TrustLevel does not declare', _TrustLevelsExtra] = true;

type _NonGateTrustLevels = Exclude<
  (typeof TRUST_LEVELS)[number],
  (typeof GATE_TRUST_LEVELS)[number]
>;
const _gateTrustSubsetCheck: _NonGateTrustLevels extends 'auto'
  ? 'auto' extends _NonGateTrustLevels
    ? true
    : ['GATE_TRUST_LEVELS is missing a non-gating TrustLevel member it should exclude', never]
  : ['GATE_TRUST_LEVELS complement is not exactly {auto}', _NonGateTrustLevels] = true;

type _ServiceTrustLevelsMissing = Exclude<ServiceTrust, (typeof SERVICE_TRUST_LEVELS)[number]>;
type _ServiceTrustLevelsExtra = Exclude<(typeof SERVICE_TRUST_LEVELS)[number], ServiceTrust>;
const _serviceTrustLevelsMissingCheck: _ServiceTrustLevelsMissing extends never
  ? true
  : ['SERVICE_TRUST_LEVELS is missing a ServiceTrust member', _ServiceTrustLevelsMissing] = true;
const _serviceTrustLevelsExtraCheck: _ServiceTrustLevelsExtra extends never
  ? true
  : ['SERVICE_TRUST_LEVELS has a member ServiceTrust does not declare', _ServiceTrustLevelsExtra] =
  true;

/**
 * The verdict of declaring a given `trust` VALUE on a step of a given execution KIND — issue
 * #508's single predicate, replacing four independent hand-copies of the two-literal gate test.
 *
 * - `'gates'` — a recognized gate literal on a kind that can be gated (auto/agent): a human gate
 *   opens on this step.
 * - `'lawful_no_gate'` — either the key is absent (a no-op declaration is never a defect), or the
 *   value is `'auto'` on a kind where `'auto'` is meaningful (auto/agent/finalizer): no gate, and
 *   nothing is wrong.
 * - `'refuse'` — every other case: an unrecognized/removed value, a service-trust value on a
 *   step, ANY declared value on a guard (guards can never gate, by design), or a non-`'auto'`
 *   value on a finalizer (a finalizer must not gate). The loader's L1 refuses this at load time
 *   for auto/agent; the engine's L2 guard refuses it again for any defintion that reaches
 *   execution without going through the loader.
 */
export type TrustVerdict = 'gates' | 'lawful_no_gate' | 'refuse';

/**
 * Classifies a step's declared `trust` value against its execution kind. `kind` is
 * `ExecutionMode | undefined` because one real call site (`yaml-loader.ts`'s per-step walk) sees
 * this before `execution` has been validated — a step with `execution: bogus` (or a missing
 * `execution` at all) reaches trust classification before the malformed-kind error is the whole
 * verdict, and `undefined` here must classify as harmlessly as an absent trust value: covered by
 * the FIRST arm below.
 *
 * **Arm order is normative** (issue #508 design review, mutant (iii)): `GATE_TRUST_LEVELS`
 * membership is tested BEFORE the `'auto'` shortcut on auto/agent. With the shortcut checked
 * first, collapsing `GATE_TRUST_LEVELS` into `TRUST_LEVELS` (a plausible single-sourcing
 * shortcut) would change NOTHING observable — 'auto' is caught by its own branch either way,
 * and `TRUST_LEVELS` membership alone can never distinguish 'human_confirmed' from 'auto' when
 * the shortcut already resolved it — making that mutation a GUARANTEED EQUIVALENT MUTANT rather
 * than a real regression test. Testing `GATE_TRUST_LEVELS` first means the collapse is
 * observable: `classifyStepTrust('auto', 'auto')` would flip from `'lawful_no_gate'` to
 * `'gates'`, since `TRUST_LEVELS` (unlike `GATE_TRUST_LEVELS`) contains `'auto'`.
 */
export function classifyStepTrust(kind: ExecutionMode | undefined, value: unknown): TrustVerdict {
  if (value === undefined) return 'lawful_no_gate';
  if (kind === 'auto' || kind === 'agent') {
    if ((GATE_TRUST_LEVELS as readonly unknown[]).includes(value)) return 'gates';
    if (value === 'auto') return 'lawful_no_gate';
    return 'refuse';
  }
  if (kind === 'finalizer') {
    return value === 'auto' ? 'lawful_no_gate' : 'refuse';
  }
  // guard, and any kind outside the four (undefined, or a value the loader would itself refuse
  // as an invalid `execution`) — trust is never meaningful there, declared or not.
  return 'refuse';
}

/**
 * Pure VALUE question — "is this a gate-opening literal" — for the two call sites that have no
 * kind in scope at all: the engine's gate mint (`execution-loop.ts`, which only ever reaches a
 * step whose kind already passed L1/L2, so the kind conjunct `classifyStepTrust` would add is
 * inert there) and the loader's gate-choices-empty check (`yaml-loader.ts`, evaluated on a raw
 * step object before this file's own kind-narrowing block). `classifyStepTrust` CONSUMES this
 * function for its own 'gates' arm, so there remains exactly one membership fact — passing a
 * fabricated kind to reach a single call site would not be single-sourcing, it would be lying to
 * a parameter to get there.
 */
export function isGateTrust(value: unknown): boolean {
  return (GATE_TRUST_LEVELS as readonly unknown[]).includes(value);
}

/**
 * Renders a `trust` value into prose — the ONE rendering rule every trust-value message shares,
 * exported so a NON-refusal disclosure (the protocol generator's guard/finalizer inert-trust
 * note) can consume it too, rather than hand-rolling its own renderer that could drift from this
 * one. `JSON.stringify`, unconditionally, no exceptions: `String()` makes `''` print as the
 * unreadable `'trust: '` (reads as MISSING, not empty), `null` print as `'trust: null'`
 * (indistinguishable from the three-character string `"null"`), and — worst — an ARRAY print as
 * its own first element (`String(['a','b'])` is `'a,b'`; a value the author declared as a list is
 * shown as if it were a scalar, with no sign anything was ever dropped).
 */
export function renderTrustValue(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Which of the three priority arms a `trust` value falls into — the ONE classification every
 * refusal surface shares. Order matters: `SERVICE_TRUST_LEVELS` membership is checked before the
 * literal `'human_notified'` tombstone, which is checked before the generic catch-all — none of
 * the three sets overlap today, but the order is still the contract (a future retired value that
 * happened to collide with a service-trust literal would need this documented, not guessed).
 */
type TrustRefusalArm = 'service' | 'removed' | 'generic';

function selectTrustRefusalArm(value: unknown): TrustRefusalArm {
  if ((SERVICE_TRUST_LEVELS as readonly unknown[]).includes(value)) return 'service';
  if (value === 'human_notified') return 'removed';
  return 'generic';
}

/**
 * The surface a trust-refusal message is rendered for — each names a DIFFERENT real consequence,
 * deliberately never harmonised into one shared sentence (issue #508 correction 1's ruling,
 * reaffirmed here): `'load'` is PREVENTED harm (`yaml-loader.ts` — no run of the workflow can
 * exist while the value is wrong); `'dispatch'` is a COMPLETED refusal against a run that already
 * exists (`execution-loop.ts` — the run parks, non-terminal, dependents return `'blocked'`);
 * `'finding'` is the run-health voice, describing a step that has not yet been dispatched but
 * will be refused when it is (`run-health.ts`, rendered by `inspect`/`get_run_state`); `'briefing'`
 * is the agent protocol's own pre-dispatch voice (`generator.ts`) — added beyond the three
 * originally sketched because `'dispatch'`'s "this run is now parked" wording is FALSE there: the
 * agent has not called `execute_step` yet, so nothing has parked — only `'briefing'`'s own
 * conditional framing ("calling execute_step here WILL BE refused") is true at that point.
 */
export type TrustRefusalSurface = 'load' | 'dispatch' | 'finding' | 'briefing';

function trustRefusalConsequence(surface: TrustRefusalSurface): string {
  switch (surface) {
    case 'load':
      // No error-code mention: L1's throw carries `VALIDATION_WORKFLOW_SCHEMA` (yaml-loader.ts
      // joins every load-time error into one `WorkflowError` under that single code) — never
      // `VALIDATION_TRUST_VALUE`, which is exclusively L2's (execution-loop.ts's) code. Naming
      // it here would be a claim this surface cannot back.
      return (
        'refused at load: this workflow cannot create a run while the value is wrong, so no ' +
        'step of it — gated or not — ever executes under it'
      );
    case 'dispatch':
      // No inline code mention either, but for the OPPOSITE reason: `error_code` is a real,
      // separate, structured field on the envelope here (`VALIDATION_TRUST_VALUE`, set on the
      // `WorkflowError` this text becomes the message of) — a reader with programmatic access
      // already has it without parsing prose for it.
      return (
        'refused at dispatch: no gate opens and this step does not run; this run is now ' +
        'parked, non-terminal, until the value is corrected, and any step depending on this ' +
        "one returns 'blocked' in the meantime"
      );
    case 'finding':
      // `RunHealthFinding` has no separate code field the way `dispatch`'s envelope does — the
      // code is only ever visible if it is IN this string.
      return 'the engine will refuse this step at dispatch (VALIDATION_TRUST_VALUE)';
    case 'briefing':
      // Same reasoning as `finding`: `ProtocolStep.agent_involvement` is a bare string, and this
      // is a genuinely true prediction of what L2 will throw if the agent calls execute_step
      // anyway — the code is real information, not decoration.
      return (
        'calling execute_step here will be refused (VALIDATION_TRUST_VALUE): no gate opens ' +
        'and this step does not run; the run would then park, non-terminal, until the value ' +
        "is corrected, with any step depending on this one returning 'blocked'"
      );
  }
}

/**
 * The accepted-set / did-you-mean / remedy tail. `kind: 'finalizer'` is the ONE case that
 * replaces this entirely with the finalizer's own kind clause — reachable only on
 * `surface: 'load'` (see `buildTrustRefusal`'s own doc for why `dispatch`/`finding`/`briefing`
 * never see a finalizer step at all): the generic accepted-set-plus-live-run-remedy text would
 * wrongly imply the two human-gate literals are meaningful on a kind that can never gate.
 */
function trustRefusalTail(
  kind: ExecutionMode,
  surface: TrustRefusalSurface,
  didYouMean: string | undefined,
  move: string | undefined,
): string {
  if (kind === 'finalizer') {
    return (
      `'trust' accepts ${TRUST_LEVELS.join(', ')}, and only 'auto' is meaningful on ` +
      `execution: finalizer steps.`
    );
  }
  switch (surface) {
    case 'load':
      return (
        `A step's 'trust' accepts ${TRUST_LEVELS.join(', ')}.` +
        (didYouMean !== undefined ? ` Did you mean '${didYouMean}'?` : '') +
        ` Correct the value, then 'realm workflow register <path>'. A run already started keeps ` +
        `its version until it is moved: realm run move <run-id> --force.`
      );
    case 'dispatch':
      return (
        `A step's 'trust' accepts ${TRUST_LEVELS.join(', ')}.` +
        (didYouMean !== undefined ? ` Did you mean '${didYouMean}'?` : '') +
        (move !== undefined
          ? ` Correct the value, then 'realm workflow register <path>', '${move}', and retry this step.`
          : ` Correct the value, then 'realm workflow register <path>' and retry this step — ` +
            `this run picks up the corrected definition.`)
      );
    case 'finding':
      return (
        `Accepts ${TRUST_LEVELS.join(', ')}` +
        (didYouMean !== undefined ? `; did you mean '${didYouMean}'?` : '') +
        ` — correct the value and 'realm workflow register <path>'` +
        (move !== undefined ? `, then '${move}'.` : '.')
      );
    case 'briefing':
      return (
        `A step's 'trust' accepts ${TRUST_LEVELS.join(', ')}.` +
        (didYouMean !== undefined ? ` Did you mean '${didYouMean}'?` : '') +
        ` Do NOT call execute_step for it; report this to the user, who must correct the ` +
        `workflow definition and re-register it.`
      );
  }
}

/**
 * The ONE trust-refusal message composer (issue #508 final correction). Four consumers —
 * `yaml-loader.ts`'s load-time refusal (auto/agent, and the finalizer's own non-gate-literal
 * branch), `execution-loop.ts`'s dispatch-time refusal, `run-health.ts`'s `trust_value_invalid`
 * finding, and the protocol generator's pre-dispatch agent briefing — used to hand-compose this
 * text independently, and every defect this issue's prior rounds found (arm divergence across
 * surfaces, mixed bare/quoted value rendering, an array printing as its own first element, a
 * grammar seam where a sentence-ending clause met a lowercase continuation) fell out of that
 * duplication, not out of four separate bugs. This function is the single point where value
 * rendering, arm selection, and the per-surface consequence sentence are assembled — no call site
 * chooses an arm or renders a value on its own again.
 *
 * `kind` only changes the output when `kind === 'finalizer'` — and even then, only reachable on
 * `surface: 'load'`. `dispatch`/`finding`/`briefing` are all scoped, structurally, to
 * `findEligibleSteps`'s auto/agent-only population (see each call site's own comment for why),
 * so a finalizer step's trust value can only ever reach this function through `yaml-loader.ts`'s
 * load-time check. `kind: 'guard'` must never reach this function at all: a guard's blanket
 * `trust` prohibition is a KIND prohibition (the key is the offense, the value is irrelevant),
 * minted by the #517 registry walk, and structurally never routes through a value-refusal
 * composer.
 */
export function buildTrustRefusal(args: {
  kind: ExecutionMode;
  value: unknown;
  step: string;
  surface: TrustRefusalSurface;
  /** The command that brings this run to the corrected workflow, for a run held to one version. */
  move?: string;
}): string {
  const { kind, value, step, surface } = args;
  const arm = selectTrustRefusalArm(value);
  // `closestKey` throws a TypeError on `null` — guarded by the `typeof` check, which also
  // correctly excludes every other non-string value (123, [], {}) from the suggestion without a
  // special case for each. Only the generic arm ever suggests: a service-trust value or the
  // retired tombstone are exact membership matches, not near-misses.
  const didYouMean =
    arm === 'generic' && typeof value === 'string' ? closestKey(value, TRUST_LEVELS) : undefined;
  const rendered = renderTrustValue(value);

  const armClause =
    arm === 'service'
      ? `'trust: ${rendered}' is a SERVICE's trust level (declared under 'services: <name>: ` +
        `trust:'), not a step's`
      : arm === 'removed'
        ? `'trust: ${rendered}' was removed (issue #508): it never triggered a notification, ` +
          `it never opened a gate, and most workflows should simply delete the key`
        : `'trust: ${rendered}' is not a recognized value`;

  const prefix = surface === 'load' || surface === 'dispatch' ? `Step '${step}': ` : '';
  const consequence = trustRefusalConsequence(surface);
  const tail = trustRefusalTail(kind, surface, didYouMean, args.move);

  return `${prefix}${armClause} — ${consequence}. ${tail}`;
}

/**
 * The JSON Schema object a workflow gives for a step's input and for a run's params
 * (`StepDefinition.input_schema`, `WorkflowDefinition.params_schema`).
 * @public
 */
export interface JsonSchema {
  type?: string;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  [key: string]: unknown;
}

/**
 * How fast Realm calls a service: requests per second, the burst it allows, and how long it waits
 * after a 429 (`ServiceDefinition.rate_limit`).
 * @public
 */
export interface RateLimitConfig {
  /** Maximum number of requests per second. Used as the token refill rate. */
  requests_per_second?: number;
  /** Initial token capacity (burst). Defaults to requests_per_second if omitted. */
  burst?: number;
  /**
   * Fallback retry-after delay (seconds) when the service returns HTTP 429 with no header.
   * Overrides adapter.defaultRetryAfterSeconds when set.
   */
  fallback_retry_seconds?: number;
  /**
   * Minimum retry-after floor (seconds). When set, the resolved retry_after is
   * Math.max(header_or_fallback, min_retry_seconds) — prevents short Retry-After
   * header values from causing retries before the rate limit window has cleared.
   */
  min_retry_seconds?: number;
  /**
   * Maximum retry-after window (seconds). When the resolved retry_after exceeds this value,
   * the step fails immediately with agentAction: 'report_to_user' instead of waiting.
   */
  max_retry_seconds?: number;
}

/**
 * A service a workflow declares under `services`: the adapter that calls it, its trust, and its
 * rate limit (`WorkflowDefinition.services`).
 * @public
 */
export interface ServiceDefinition {
  adapter: string;
  trust: ServiceTrust;
  rate_limit?: RateLimitConfig;
}

/**
 * A single parameter declaration in a template.
 * @public
 */
export interface TemplateParam {
  required?: boolean;
  default?: string;
}

/**
 * A named reusable step group with parameter placeholders.
 * @public
 */
export interface TemplateDefinition {
  params?: Record<string, TemplateParam>;
  steps: Record<string, StepDefinition>;
}

/**
 * How a step is tried again after a failure: the most attempts, the backoff and its delays
 * (`StepDefinition.retry`).
 * @public
 */
export interface RetryConfig {
  max_attempts: number;
  backoff?: 'linear' | 'exponential' | 'fixed';
  base_delay_ms?: number;
  /** Cap on the computed backoff delay. When set, no single delay exceeds this value. */
  max_delay_ms?: number;
  /**
   * Opt in to retrying this step's own `STEP_TIMEOUT` in place, consuming a normal retry attempt
   * (issue #140). Legal ONLY when the step also declares `idempotent: true` (E1 — hard error at
   * load otherwise; the engine independently re-checks the same conjunct at dispatch time). A
   * timeout-retry can run CONCURRENTLY with the still-in-flight original attempt (the aborted
   * transport request may still be executing remotely) — `on_timeout: true` is the author's
   * explicit attestation that any number of concurrent executions, including a PARTIAL PRIOR
   * APPLICATION (a committed prefix left by that still-in-flight attempt), are harmless. This
   * claims MORE than `idempotent`'s base (sequential re-apply) guarantee — declare both
   * explicitly; the engine infers neither from the other. Absent/false ⇒ a timeout stays
   * terminal (`retryable: false`), byte-identical to pre-#140 behavior.
   */
  on_timeout?: boolean;
  /**
   * Total budget, measured on the monotonic clock, in seconds, across every attempt of this step
   * (issue #140, Temporal-ScheduleToClose-style) — bounds `max_attempts × per-attempt-timeout`
   * (plus the declared backoffs and any runtime rate-limit `retry_after` sleep) from growing
   * unbounded. Standalone-legal: does NOT require `on_timeout`. **AMENDED default:** when absent,
   * every retry-configured `execution: 'auto'` step is capped at the shared worst-case-schedule
   * formula (`max_attempts × the step's own per-attempt timeout + the declared backoffs between
   * attempts` — the same formula the claim horizon uses) — so the default cap always equals the
   * step's own declared schedule and binds only when a runtime wait pushes an attempt's actual
   * wall-clock MATERIALLY past that schedule (event-loop scheduling overhead is charged to the
   * budget too — negligible at production scales, and a timer may fire early [typically under
   * 1 ms] — the budget is never under-charged at the boundary [issue #573]; a step with no
   * `retry:` block has no cap, as there is nothing to bound). When the cap is reached
   * mid-schedule, the step settles as `STEP_RETRY_EXHAUSTED` with `exhausted_by: 'total_timeout'`
   * instead of sleeping past it. At `total_timeout_seconds` equal to `timeout_seconds` the first
   * attempt runs to its own timeout and, on timing out, exhausts the budget — it is never
   * reported as clipped. Elapsed budget is measured on the monotonic clock; the persisted claim
   * horizon stays wall-clock (it is anchored at claim time).
   * Positive integer (E2) — same convention as `timeout_seconds`. On an agent step that declares
   * `retry`, it is the cap on each model request with all its tries, waits and re-sends, under
   * `realm agent` and `realm listen` (gap 2, unit (i-b)). Inert on a guard step (W5 warns).
   */
  total_timeout_seconds?: number;
}

/**
 * Every key RetryConfig declares. Used by the YAML loader (issue #140) to warn when a `retry:`
 * block declares a key that isn't recognized (misspelling, or a stale field) — same non-breaking
 * posture as KNOWN_STEP_KEYS/KNOWN_WORKFLOW_KEYS (issue #144/#169).
 */
export const KNOWN_RETRY_KEYS = [
  'max_attempts',
  'backoff',
  'base_delay_ms',
  'max_delay_ms',
  'on_timeout',
  'total_timeout_seconds',
] as const;

// Compile-time drift guard: KNOWN_RETRY_KEYS must be an exact partition of RetryConfig's keys —
// see the KNOWN_STEP_KEYS guard above for why this has to be a type-level check.
type _RetryKeysMissing = Exclude<keyof RetryConfig, (typeof KNOWN_RETRY_KEYS)[number]>;
type _RetryKeysExtra = Exclude<(typeof KNOWN_RETRY_KEYS)[number], keyof RetryConfig>;
const _retryKeysMissingCheck: _RetryKeysMissing extends never
  ? true
  : ['KNOWN_RETRY_KEYS is missing a RetryConfig key', _RetryKeysMissing] = true;
const _retryKeysExtraCheck: _RetryKeysExtra extends never
  ? true
  : ['KNOWN_RETRY_KEYS has a key RetryConfig does not declare', _RetryKeysExtra] = true;

/**
 * A gate's settings: its choices, who may answer, its messages, its timeout and what happens when
 * it expires, and its reminders. The timeout is `timeout_seconds`, `on_expiry` and
 * `default_choice`; the reminders are `reminder_seconds` and `reminder_max`.
 * See `docs/reference/yaml-schema.md`'s `structured_output`-
 * adjacent `## Gate timeout` section for the full authoring/enactment/disclosure contract; the
 * loader (`yaml-loader.ts`) is the normative validator for every field below.
 * @public
 */
export interface GateConfig {
  choices?: string[];
  /**
   * The person expected to answer, stored as written: a Slack member ID (`U…`/`W…`), its mention
   * `<@U…>`, or any name. In Slack only a member ID matches a reply.
   * Optional — notifications work without it.
   * Example: '@mihai.lupu' or 'U012AB3CD'
   */
  owner?: string;
  /**
   * Slack member IDs who may also answer in Slack. #603 A3a: a non-empty list of non-empty strings
   * (the loader refuses anything else), frozen on the question when it opens.
   */
  answerers?: string[];
  /**
   * Developer-authored template string presented to the human reviewer when this gate opens.
   * Supports {{ context.resources.STEP.FIELD }} and {{ run.params.FIELD }} references.
   * Resolved from run data at gate-open time. Fail-fast: unresolvable references cause
   * a stop error rather than opening a gate with broken placeholder text.
   * #729 PR-4: minted once, when the gate opens — at the declared tier, and cut to the view budget
   * when longer (with a sentence saying so). When absent, no surface invents a question: every
   * surface shows the step's output (through `display` when authored) as the gate's body.
   */
  message?: string;
  /**
   * Per-choice messages posted to the Slack thread when the gate resolves via Slack.
   * Keys must match entries in `choices`. Values are plain text (not mrkdwn templates).
   * Optional — when absent or when a choice has no entry, the generic fallback is used.
   * Example:
   *   resolution_messages:
   *     send: "✅ Incident report sent to #incidents."
   *     reject: "❌ Draft discarded. Run will not continue."
   */
  resolution_messages?: Record<string, string>;
  /**
   * Issue #291 — the authored ENFORCE clock: seconds after gate-open after which the gate is
   * eligible for level-triggered enactment. Positive integer (E2, same convention as
   * `timeout_seconds`/`retry.total_timeout_seconds`). Frozen into `PendingGate.expires_at` at
   * mint (never re-read from the definition — kills the definition-drift livelock). A
   * `timeout_seconds` with no `on_expiry` is LEGAL — finding-only mode: the run-health
   * `gate_expired_awaiting_drive` finding fires, but no enactment point ever disposes it.
   */
  timeout_seconds?: number;
  /**
   * Issue #291 — the disposition enacted once `timeout_seconds` elapses and no human has
   * responded. `'settle_default'` resolves the gate with `default_choice` (REQUIRED alongside
   * this value — a load-time hard error otherwise); `'abort'` aborts the run with skip-detail
   * kind `'gate_expired'`. Absent (with `timeout_seconds` present) = finding-only mode: never
   * enacted, only disclosed.
   */
  on_expiry?: 'settle_default' | 'abort';
  /**
   * Issue #291 — the choice enacted on expiry when `on_expiry: 'settle_default'`. REQUIRED iff
   * `on_expiry: 'settle_default'` (a load-time hard error otherwise); validated at load time
   * against the step's own effective (static) choice set, exactly like a human's submitted
   * choice is validated at resolve time. Dead-config warn when present without
   * `on_expiry: 'settle_default'`.
   */
  default_choice?: string;
  /**
   * Issue #291 — the authored NOTIFY clock: seconds between reminder occurrences while the gate
   * is unresolved. Positive integer (E2). NOTIFY-ONLY: zero settlement authority — a reminder
   * due/overdue is NEVER a run-health finding (the enforce/notify clocks never cross). Frozen
   * into `PendingGate.reminder_seconds` at mint (record-keyed precedence over the operator's
   * `reminderIntervalMs` config — author-declares doctrine). Standalone-legal: does NOT require
   * `timeout_seconds` (a pure-notify gate). Dead-config warn when
   * `reminder_seconds >= timeout_seconds` (the first occurrence would never fire before expiry).
   */
  reminder_seconds?: number;
  /**
   * Issue #291 — the repetition cap on the authored reminder cycle (Camunda `R<n>` precedent).
   * Positive integer (E2). Default 3 when `reminder_seconds` is declared and this is absent.
   * Reminders stop at whichever comes first: `reminder_max` occurrences, or (when
   * `timeout_seconds` is also declared) the gate's expiry — the LAST occurrence at/after expiry
   * carries the switched "expired — will enact <disposition>" wording instead of a plain
   * reminder.
   */
  reminder_max?: number;
}

/**
 * Every key GateConfig declares. Used by the YAML loader (issue #291) to warn when a `gate:`
 * block declares a key that isn't recognized (misspelling, or a stale field) — same non-breaking
 * posture as KNOWN_STEP_KEYS/KNOWN_RETRY_KEYS (issues #144/#169/#140). This is the FIRST gate
 * sub-key validation the loader has ever had (previously zero gate sub-keys were checked at all).
 */
export const KNOWN_GATE_KEYS = [
  'choices',
  'owner',
  'answerers',
  'message',
  'resolution_messages',
  'timeout_seconds',
  'on_expiry',
  'default_choice',
  'reminder_seconds',
  'reminder_max',
] as const;

// Compile-time drift guard: KNOWN_GATE_KEYS must be an exact partition of GateConfig's keys — see
// the KNOWN_STEP_KEYS guard above for why this has to be a type-level check.
type _GateKeysMissing = Exclude<keyof GateConfig, (typeof KNOWN_GATE_KEYS)[number]>;
type _GateKeysExtra = Exclude<(typeof KNOWN_GATE_KEYS)[number], keyof GateConfig>;
const _gateKeysMissingCheck: _GateKeysMissing extends never
  ? true
  : ['KNOWN_GATE_KEYS is missing a GateConfig key', _GateKeysMissing] = true;
const _gateKeysExtraCheck: _GateKeysExtra extends never
  ? true
  : ['KNOWN_GATE_KEYS has a key GateConfig does not declare', _GateKeysExtra] = true;

/**
 * Controls when a step becomes eligible based on its dependencies' outcomes.
 * Default: 'all_success'.
 * @public
 */
export type TriggerRule =
  'all_success' | 'all_failed' | 'all_done' | 'one_failed' | 'one_success' | 'none_failed';

/**
 * Every trigger rule a step can declare, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d1b).
 * @public
 */
export const TRIGGER_RULES = [
  'all_success',
  'all_failed',
  'all_done',
  'one_failed',
  'one_success',
  'none_failed',
] as const satisfies readonly TriggerRule[];
type MissingTriggerRules = Exclude<TriggerRule, (typeof TRIGGER_RULES)[number]>;
const _everyTriggerRulesListed: [MissingTriggerRules] extends [never] ? true : MissingTriggerRules =
  true;
void _everyTriggerRulesListed;

/**
 * A node in an input_map tree. One of:
 * - string: a dot-path reference resolved against run state
 * - { $literal: value }: a static constant value (any JSON value: scalar, array, or object) —
 *   passed through verbatim by the runtime, never path-resolved or recursed into
 * - { [key: string]: InputMapNode }: a nested object (recursive)
 *
 * The $literal sentinel must appear alone — no sibling keys are permitted.
 * @public
 */
export type LiteralNode = { $literal: unknown };
/**
 * One node of a step's `input_map`: a dot-path string, a `$literal` value, or an object of further
 * nodes (`StepDefinition.input_map`).
 * @public
 */
export type InputMapNode = string | LiteralNode | { [key: string]: InputMapNode };

/**
 * What a step keeps for later runs of its workflow (`StepDefinition.remember`). `as` names the
 * memory; `key` names each part of its key with a path in this run (the step's own output is
 * `context.resources.<this step>`); `value`, in `input_map`'s form, is what is kept (the step's output
 * when absent); `keep_days` is how long, from 1 to 3650 days.
 * @public
 */
export interface RememberConfig {
  as: string;
  key: Record<string, string>;
  value?: Record<string, InputMapNode>;
  keep_days: number;
}

/**
 * What a step looks up of what earlier runs of its workflow saved (`StepDefinition.recall`). `memory`
 * and `key` are the saving step's `remember.as` and `remember.key`, each key part a path in this run;
 * `within_days`, from 1 to 3650, is how far back to look; `limit` is the most entries returned, from 1
 * to 500 (20 when absent). `key` may also be a list of 2 to 5 such keys, for one list of what is saved
 * under any of them; a key of the list that is missing is left out. `newest_per` names one saved field:
 * of the entries that share its value, only the newest is returned. `on_missing_key`: when a key part is
 * not there, null or blank (in a list: when every key is missing), `fail` (the default) stops the step
 * and `empty` returns no entries. `reserve`, with one key: this run also asks to be the one that saves
 * under it, for `for_days` days, from 1 to 30.
 * @public
 */
export interface RecallConfig {
  memory: string;
  key: Record<string, string> | Record<string, string>[];
  within_days: number;
  newest_per?: string;
  limit?: number;
  on_missing_key?: 'fail' | 'empty';
  reserve?: { for_days: number };
}

/**
 * One step of a workflow, as the loaders return it under `WorkflowDefinition.steps`: what it does,
 * how it runs, the steps it waits for, and its input and settings.
 * @public
 */
export interface StepDefinition {
  description: string;
  execution: ExecutionMode;
  /**
   * Step IDs this step waits for. Empty array or omitted = eligible from run start
   * (first tier of the DAG).
   */
  depends_on?: string[];
  /**
   * When to evaluate dependency satisfaction. Default: 'all_success'.
   */
  trigger_rule?: TriggerRule;
  /**
   * Optional condition controlling step eligibility — the step is ineligible until it is truthy.
   * A single string is one comparison/bare-path leaf; a `string[]` is the **implicit AND** of its
   * leaves (every leaf must hold). Compound `and`/`or` *inside a string* is rejected at load — use
   * the array form instead. An empty array is rejected.
   *
   * Leaf grammar: `<path> <op> <literal>` (`op` ∈ `== != > >= < <=`) or a bare `<path>` (truthy test).
   * Path forms:
   *   step_id.field    — prior step output; the step must be in this step's `depends_on` (one-hop)
   *   run.params.field — run start params (`when` only)
   *
   * Unresolved-LHS semantics: `== null` / `!= null` are presence tests (loose null, covering missing
   * and present-null); relational ops require both operands numeric (else false); any other op on an
   * absent LHS is false. A resolved LHS uses strict equality / numeric-guarded relational comparison.
   */
  when?: string | string[];
  /**
   * Array of condition expressions evaluated against prior step evidence.
   * All conditions are evaluated; the run aborts (run_phase: 'aborted') if any is false.
   * A single string is normalised to a single-element array internally.
   * Only valid on execution: 'guard' steps.
   * Expression syntax: "step_id.field op value" — same path syntax as preconditions and when.
   * Supported operators: ==, !=, >, >=, <, <=
   * Bare path resolves as truthy/falsy.
   * Absent path → GUARD_RESOLUTION_ERROR (run_phase: 'failed', not 'aborted').
   */
  abort_unless?: string | string[];
  /**
   * Human-readable message recorded in the guard step's evidence entry when the run aborts.
   * Only valid on execution: 'guard' steps.
   */
  abort_message?: string;
  /**
   * Terminal outcome(s) this finalizer matches (a workflow-level try/catch/finally). The
   * engine runs matching `execution: finalizer` steps at the run's terminal transition —
   * outcome-specific first, then `always` — each at most once, via the injected registry.
   * Required on (and only valid on) execution: 'finalizer' steps.
   */
  on_outcome?: FinalizerTrigger | FinalizerTrigger[];
  /**
   * Advisory hint (issue #101 Phase 2) that this step's handler is safe to re-execute
   * SEQUENTIALLY. It is READ-ONLY and WIDEN-ONLY: declared alone it does nothing to normal
   * execution and never forces an outcome — it only *permits* two separate opt-in mechanisms,
   * each gated by its OWN explicit declaration:
   *   1. The bounded-time auto-reclaim allow-list (`realm run reclaim --all`). A concrete
   *      `claims[S].deadline` is still required, so this function is inert on a step in a
   *      workflow WITH finalizer steps (those write `deadline: null` → `claim_unknown_age` →
   *      never cron-reclaimable; there `realm run reclaim <run-id>` prints the step's command).
   *   2. Since issue #140, `retry.on_timeout: true` — required there (E1, hard error otherwise)
   *      before a timed-out attempt may be retried in place. A timeout-retry can run
   *      CONCURRENTLY with the still-in-flight original attempt, so `on_timeout` claims MORE than
   *      this hint's base sequential-reapply guarantee — declare both explicitly. Unlike function
   *      1, this GATE function is live in every workflow, finalizer-bearing or not.
   * Absent ⇒ false. Deliberately NOT `orphan_policy` (which would force a fail-seal); `idempotent`
   * only ever *permits*, never forces, either mechanism.
   */
  idempotent?: boolean;
  uses_service?: string;
  /**
   * Which adapter method to invoke for this service step.
   * Defaults to 'fetch' if omitted.
   */
  service_method?: 'fetch' | 'create' | 'update' | 'delete';
  /**
   * Operation name passed as the first argument to the adapter method.
   * Defaults to the step name if omitted.
   */
  operation?: string;
  /**
   * Static path-mapping that assembles this step's adapter params from run state.
   * Each key is the param name passed to the adapter; each value is either a dot-path string:
   *   run.params.FIELD            — from the run's initial params
   *   context.resources.STEP.FIELD — from a prior step's evidence output
   * or a nested object of the same shape (InputMapNode), enabling the construction of
   * arbitrarily nested param objects for adapter steps.
   * Only valid on execution: 'auto' steps with uses_service.
   */
  input_map?: Record<string, InputMapNode>;
  handler?: string;
  /**
   * Static key-value configuration passed to the step handler via context.config,
   * or merged into the adapter config object for execution: auto steps with uses_service.
   * Only valid on execution: 'auto' steps with a handler or uses_service declaration.
   */
  config?: Record<string, unknown>;
  input_schema?: JsonSchema;
  /**
   * Validates the agent's submitted output (the params passed to `execute_step`)
   * against this JSON Schema before the engine claims the step.
   * Only valid on `execution: 'agent'` steps. Declaring `output_schema` on an
   * `execution: 'auto'` step is a loader error.
   *
   * Validation runs pre-claim. If it fails the engine returns
   * `agent_action: 'provide_input'` and the step remains unclaimed —
   * the agent can correct its output and re-submit without side effects.
   *
   * For gate steps (`trust: 'human_confirmed'` or `trust: 'human_reviewed'`),
   * the schema validates before the gate opens. `submitHumanResponse` commits
   * the previewed payload unchanged — the human always sees a schema-conformant
   * payload.
   */
  output_schema?: JsonSchema;
  /**
   * JSON Schema validated against the canonical stored trace entries for this step.
   * Only valid on `execution: 'agent'` steps.
   * When `trace_validation_mode` is `'enforce'`, invalid trace fails pre-claim and the
   * step remains unclaimed. When `'warn'` (default), a warning is added to the envelope.
   */
  trace_schema?: JsonSchema;
  /**
   * Controls how `trace_schema` failures are handled.
   * Default when `trace_schema` is set and mode is omitted: `'warn'`.
   * Ignored when no `trace_schema` is declared.
   */
  trace_validation_mode?: 'warn' | 'enforce';
  preconditions?: string[];
  trust?: TrustLevel;
  /**
   * Per-ATTEMPT ceiling for this step's model requests, in seconds (issue #401). Only valid on
   * `execution: agent` steps — every other kind is a load error, because no other kind makes a
   * model request.
   *
   * Distinct from {@link StepDefinition.timeout_seconds}, which bounds the whole step: this one
   * bounds ONE request to the model, and realm derives a whole-create ceiling from it that also
   * covers the SDK's retries and their backoff.
   */
  llm_timeout_seconds?: number;
  /**
   * The model that answers this step's request, under `realm agent`: a model id of the run's vendor
   * (`claude-haiku-5-5`), or one with its vendor before it (`openai:gpt-6.2`). It wins over the run's
   * `--model` and {@link WorkflowDefinition.defaults}. Only valid on `execution: agent` steps. Under
   * MCP the assistant's own model does the step. Added after version 0.51.0.
   */
  model?: string;
  /**
   * How hard the step's model is asked to think, under `realm agent`. It belongs to the model the step
   * asks for: when another one takes that place, it is not sent. Absent: the model's own way. Only valid
   * on `execution: agent` steps. Added after version 0.51.0.
   */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * Gap 2, unit (ii-b2): what happens to this agent step when its model request fails for good
   * (`STEP_RETRY_EXHAUSTED` or `MODEL_REQUEST_FAILED`, with `$settlement.<step>.failure_kind`).
   * `'fail'`: `realm agent` fails the step, so the workflow's failure route can run (a
   * `trigger_rule: one_failed` step, a finalizer). `'default'` (gap 2, unit (iii)): it completes the
   * step with `validation_exhaustion.default_output`, which is then required and checked against
   * the step's `output_schema` at load; the record keeps the error entry, then the default answer
   * marked `settled_by_default`. Absent: the drive stops and gives the step back, and the run stays
   * open. Only valid on `execution: agent` steps.
   */
  on_model_failure?: 'fail' | 'default';
  /**
   * Gap 3, unit 1a: what this step keeps for later runs of its workflow, recorded on the entry its
   * success writes (a gated step's: its answer's, with the choice) as `EvidenceSnapshot.remembered`.
   * Only valid on an agent step, or an auto step with `handler` or `uses_service`. A step with
   * `recall` in a later run reads it back.
   */
  remember?: RememberConfig;
  /**
   * Gap 3, unit 3b: what this step looks up. Realm runs the step itself: its output is `{ memory, key,
   * read_at, items, truncated }`, the `items` newest first, this run's own left out, `truncated` when
   * more matched than came back. Only valid on an auto step with no `handler`, `uses_service` or
   * `remember`.
   */
  recall?: RecallConfig;
  timeout_seconds?: number;
  retry?: RetryConfig;
  /**
   * Issue #220 (PR-1 counting/terminalization + PR-2 declared fail-open): bounds the run of
   * persistent schema-rejections on this step. Only valid on `execution: 'agent'` steps (the
   * countable set — VALIDATION_INPUT_SCHEMA/VALIDATION_OUTPUT_SCHEMA — is agent-only).
   * `threshold` overrides `DEFAULT_VALIDATION_EXHAUSTION_THRESHOLD` (6) for THIS step; must be a
   * positive integer (`1` is legal and documented as disabling in-drive schema-repair, since the
   * very first rejection then already meets the threshold). Absent ⇒ every countable agent step
   * is auto-enrolled at the default threshold — there is no reachable per-step opt-out.
   *
   * `mode` (PR-2): `'fail'` (default when absent) terminalizes the step with `VALIDATION_EXHAUSTED`
   * on exhaustion, byte-unchanged from PR-1. `'default'` instead SETTLES the step successfully with
   * `default_output` once the threshold is reached — bounded, declared, and disclosed (never a
   * silent fallback): the run proceeds as if the agent had submitted `default_output` itself.
   *
   * `default_output` (PR-2): REQUIRED when `mode: 'default'` or (gap 2, unit (iii))
   * `on_model_failure: 'default'`, the answer the step takes when its model request fails; ignored
   * (and warned as dead config) otherwise. Only legal when the step also declares `output_schema` (an undeclared schema makes
   * the substitute unvalidatable — refused at load) — `default_output` is then AJV-validated
   * against that `output_schema` AT LOAD TIME, so a fallback that would itself fail runtime
   * validation is refused before the workflow ever registers. Typed `unknown` here; every runtime
   * sink narrows it via `default_output as Record<string, unknown>` — provably safe because the
   * load-time proof already rejected any value that doesn't validate against the (object-typed)
   * `output_schema`.
   */
  validation_exhaustion?: {
    threshold?: number;
    mode?: 'fail' | 'default';
    default_output?: unknown;
  };
  /** Plain-English instructions for the agent at this step. */
  instructions?: string;
  /**
   * Template-resolved task prompt delivered to the agent at step entry via next_actions[].prompt.
   * Supports {{ context.resources.STEP.FIELD }} and {{ run.params.FIELD }} references.
   * For human_confirmed steps, delivered as gate.prompt when the gate opens.
   */
  prompt?: string;
  /**
   * Optional display template rendered against this step's output. Uses {{ field }} syntax where
   * field is a dot-path into the step's output object. When absent, the output's headline/message,
   * else its JSON, is shown.
   * #729 PR-4: when this step opens a gate, the one question composer renders it as the gate's
   * preview on every surface that shows one (the terminal, `realm run`, Slack, the MCP replies'
   * view), whether or not the gate has a message. Elsewhere it is read once more: realm agent's
   * run-completion result render, for AGENT steps only (the CLI filters on execution === 'agent').
   * On a gateless non-agent step the template is never read (issue #417 PR-2 — the consumption
   * registry's display×auto row).
   */
  display?: string;
  /**
   * When present, this entry is a template instantiation rather than a concrete step.
   * Resolved by loadWorkflowFromString before validation — never present in a
   * WorkflowDefinition returned to callers.
   */
  use_template?: string;
  /** Gate configuration — choices available to the human reviewer. */
  gate?: GateConfig;
  /** Name of the agent profile for this step. Only valid on execution: 'agent' steps. */
  agent_profile?: string;
  /**
   * Allow-list of tools this step may invoke, in 'server_id:tool_name' format.
   * Only valid on execution: 'agent' steps without a handler. Requires input_schema.
   */
  tools?: string[];
  /**
   * Maximum number of tool-call iterations before the agentic loop terminates.
   * Default: 20 (applied at runtime).
   */
  max_tool_calls?: number;
  /**
   * Maximum number of fan-out tool calls (`start_run` / `start_run_batch`) allowed within
   * a single agentic loop execution. Applies only to steps with `tools` declared.
   * When the count reaches this value the loop is terminated early (equivalent to the
   * existing `max_tool_calls` early-termination path).
   * Default: unlimited.
   */
  max_fan_out?: number;
  /**
   * Timeout in seconds for each individual tool call.
   * Default: 30 (applied at runtime).
   */
  tool_timeout?: number;
  /**
   * Issue #236 (L0 prevention layer) — author opt-in to Anthropic grammar-constrained
   * ("strict") decoding for this step's submit tool. Only valid on `execution: 'agent'` steps
   * (mirrors `output_schema`'s agent-only rule). The literal `'strict'` is the only accepted
   * value (a union of one, kept as a string rather than boolean so a future non-Anthropic
   * strict mode can add a sibling literal without a breaking type change).
   *
   * Governed by `assessStructuredOutputEligibility` (core) against the step's EFFECTIVE schema
   * (`output_schema ?? input_schema`): an `ineligible` verdict is a LOADER ERROR at authoring
   * time (`loadWorkflowFrom*`, `validate`, `register`, `create_workflow`) — the API provably
   * rejects some legal schemas (a 400) and silently weakens others (an unsupported keyword is
   * dropped from the grammar with no error), so realm never lets an author ship a schema the
   * gate already knows is unsafe. At runtime the SAME verdict is re-derived (never persisted —
   * self-healing under API drift) and a fallback ladder additionally degrades loudly on a live
   * 400/503 the gate could not have predicted. See `docs/reference/yaml-schema.md`'s
   * `structured_output` section for the full gate table and the runtime disclosure vocabulary.
   */
  structured_output?: 'strict';
}

/**
 * Every key StepDefinition declares (it has no runtime-only fields — everything on a step is
 * authored in YAML). Used by the YAML loader (issue #144) to warn when a step declares a key
 * that isn't recognized — a misspelled field or a leftover from a removed feature (e.g. the old
 * `allowed_from_states`/`produces_state` scalar state-machine fields) is otherwise silently
 * dropped with no signal to the author.
 */
export const KNOWN_STEP_KEYS = [
  'description',
  'execution',
  'depends_on',
  'trigger_rule',
  'when',
  'abort_unless',
  'abort_message',
  'on_outcome',
  'idempotent',
  'uses_service',
  'service_method',
  'operation',
  'input_map',
  'handler',
  'config',
  'input_schema',
  'output_schema',
  'trace_schema',
  'trace_validation_mode',
  'preconditions',
  'trust',
  'timeout_seconds',
  'retry',
  'validation_exhaustion',
  'instructions',
  'prompt',
  'display',
  'use_template',
  'gate',
  'agent_profile',
  'tools',
  'max_tool_calls',
  'max_fan_out',
  'tool_timeout',
  'structured_output',
  'llm_timeout_seconds',
  'model',
  'effort',
  'on_model_failure',
  'remember',
  'recall',
] as const;

/**
 * Issue #586 — the step keys whose VALUE is an authored JSON-Schema block. The loader compiles
 * each of these at admission through `compileCapturing`, so a block that cannot compile is refused
 * on its own line instead of killing every run at run time.
 *
 * `satisfies` the KNOWN_STEP_KEYS member union: a schema-typed key that is not a known step key
 * fails `tsc`. (Alternative B — a branded `JsonSchemaBlock` type so a new schema-bearing field
 * inherits the check by the compiler — is DEFERRED with its trigger: a fifth schema-typed key.)
 */
export const SCHEMA_TYPED_STEP_KEYS = [
  'input_schema',
  'output_schema',
  'trace_schema',
] as const satisfies readonly (typeof KNOWN_STEP_KEYS)[number][];

// Compile-time drift guard: KNOWN_STEP_KEYS must be an exact partition of StepDefinition's keys.
// Types are erased at runtime, so this is the only mechanism that can catch drift — if someone
// adds/removes a StepDefinition field without updating KNOWN_STEP_KEYS, tsc fails the build
// (the assignment below only type-checks when both Exclude<> results are `never`).
type _StepKeysMissing = Exclude<keyof StepDefinition, (typeof KNOWN_STEP_KEYS)[number]>;
type _StepKeysExtra = Exclude<(typeof KNOWN_STEP_KEYS)[number], keyof StepDefinition>;
const _stepKeysMissingCheck: _StepKeysMissing extends never
  ? true
  : ['KNOWN_STEP_KEYS is missing a StepDefinition key', _StepKeysMissing] = true;
const _stepKeysExtraCheck: _StepKeysExtra extends never
  ? true
  : ['KNOWN_STEP_KEYS has a key StepDefinition does not declare', _StepKeysExtra] = true;

/**
 * A workflow as the loaders return it: its id, name and version, its params schema, its steps, and
 * its services, protocol and trigger when it has them.
 * @public
 */
export interface WorkflowDefinition {
  id: string;
  name: string;
  /** Optional human-readable statement of what this workflow does / when to use it. Declarative
   *  purpose — distinct from protocol.quick_start (how to begin). Surfaced in the agent protocol
   *  and CLI. */
  description?: string;
  version: number;
  /** JSON Schema describing the params accepted by start_run. */
  params_schema?: JsonSchema;
  /** Optional protocol customizations — overrides generated sections. */
  protocol?: ProtocolConfig;
  services?: Record<string, ServiceDefinition>;
  /** MCP server configurations available to tool-enabled steps in this workflow. */
  mcp_servers?: McpServerConfig[];
  /** Optional named step groups with {{ param }} placeholders; resolved at load time. */
  templates?: Record<string, TemplateDefinition>;
  steps: Record<string, StepDefinition>;
  /** Optional: directory containing shared profile markdown files.
   *  Resolved relative to the workflow YAML file at load time.
   *  Falls back to <workflow-dir>/profiles/ if omitted. */
  profiles_dir?: string;
  /**
   * Optional project extension module path(s) — RELATIVE to the workflow directory.
   * Authored as `string | string[]`; loadWorkflowFromFile normalizes to `string[]` and the
   * authored relative paths are stored untouched. Absolute paths and empty strings/arrays
   * are rejected at load time. Requires file-based loading — loadWorkflowFromString rejects
   * a declared `extensions` key (no directory context). Core resolves and stores PATHS only;
   * module loading lives in the CLI composition layer (loadProjectExtensions).
   */
  extensions?: string | string[];
  /**
   * Absolutized workflow directory, stamped by loadWorkflowFromFile when `extensions` is
   * declared (precedent: workflow_context path absolutization). Extension paths resolve
   * against this directory. Runtime-only — never write to workflow YAML.
   */
  source_dir?: string;
  /**
   * Containment root for extension resolution: nearest ancestor of source_dir (inclusive)
   * containing package.json or .git; fallback source_dir itself. Stamped at registration
   * time from an operator-given path — this is NOT execution-time discovery-walking.
   * The loader refuses any extension module resolving outside this root (realpath-compared).
   * Runtime-only — never write to workflow YAML.
   */
  trust_root?: string;
  /**
   * Map of resolved profile content keyed by profile name.
   * Populated by loadWorkflowFromFile — absent when loaded from string.
   * Do not serialize/write to workflow YAML — this is a runtime-only field.
   */
  resolved_profiles?: Record<string, { content: string; content_hash: string }>;
  /**
   * Schema version stamped by the loader at registration time.
   * Used by JsonWorkflowStore.get() to reject stale registrations.
   * Runtime-only — not a user-facing YAML field.
   */
  schema_version?: number;
  /**
   * Named context entries available in all step prompts via {{ workflow.context.NAME }}.
   * Loaded once at run start. Separate from step evidence.
   * Paths are resolved to absolute at registration time by the YAML loader.
   */
  workflow_context?: Record<string, WorkflowContextEntry>;
  /**
   * Wrapper format applied to {{ workflow.context.NAME }} template references.
   * Does not affect {{ workflow.context.NAME.raw }}.
   * Default: 'xml'
   */
  context_wrapper?: ContextWrapperFormat;
  /**
   * What happens to an open run when this workflow is registered again. `stay` (the default): the run
   * ends by the version it began with. `follow`: it takes the newest version at its next step. Read
   * once, when a run starts. Added after version 0.51.0.
   */
  open_runs?: 'stay' | 'follow';
  /**
   * What the agent steps get that don't say it themselves: `model`, as {@link StepDefinition.model} is
   * written. The run's `--model` wins over it. Added after version 0.51.0.
   */
  defaults?: WorkflowDefaults;
  /**
   * How the workflow was originally created. Stamped at registration time — runtime-only.
   * Never write to workflow YAML.
   * 'human' — registered via YAML file (CLI register / watch).
   * 'agent'  — created at runtime via the create_workflow MCP tool.
   */
  origin?: 'human' | 'agent';
  /**
   * LLM model identifier used to create this workflow, not one that a step runs on (e.g. "claude-sonnet-4-6", "gpt-4o").
   * Only meaningful when origin is 'agent'. Self-reported — not verified.
   * Runtime-only — do not write to workflow YAML.
   */
  model?: string;
  /**
   * Orchestrating tool or framework that called create_workflow
   * (e.g. "cursor", "github-copilot"). Only meaningful when origin is 'agent'.
   * Self-reported — not verified.
   * Runtime-only — do not write to workflow YAML.
   */
  agent?: string;
  /**
   * Optional automated trigger for this workflow, authored in workflow YAML.
   * When set, 'realm listen' routes incoming webhook requests to this workflow.
   * Validated by the loader at registration time (see normalizeTriggerFilter /
   * validateTriggerStructure) — this is an authorable field, not runtime-only.
   */
  trigger?: TriggerDefinition;
}

/**
 * Every WorkflowDefinition key an author may declare in workflow YAML. Paired with
 * RUNTIME_ONLY_WORKFLOW_KEYS below, this is a complete partition of WorkflowDefinition's keys —
 * used by the YAML loader (issue #144) to warn on an unknown top-level key (misspelling, or a
 * leftover from a removed feature such as `initial_state`).
 */
export const KNOWN_WORKFLOW_KEYS = [
  'id',
  'name',
  'description',
  'version',
  'params_schema',
  'protocol',
  'services',
  'mcp_servers',
  'templates',
  'steps',
  'profiles_dir',
  'extensions',
  'workflow_context',
  'context_wrapper',
  'open_runs',
  'defaults',
  'trigger',
] as const;

/**
 * WorkflowDefinition keys stamped by the loader/engine at load or registration time — never
 * authored in workflow YAML. The yaml-loader's unknown-key check treats KNOWN_WORKFLOW_KEYS
 * ALONE as the authorable allow-list (this list is deliberately excluded from it), so hand-
 * authoring one of these in YAML (e.g. `schema_version:` or `model:`) still warns — it is itself
 * a mistake worth surfacing, since the loader silently overwrites/ignores any authored value.
 * This list's own role is completing the compile-time partition below: every WorkflowDefinition
 * key is either authorable (KNOWN_WORKFLOW_KEYS) or stamped (this list) — never both, never
 * neither.
 */
export const RUNTIME_ONLY_WORKFLOW_KEYS = [
  'source_dir',
  'trust_root',
  'resolved_profiles',
  'schema_version',
  'origin',
  'model',
  'agent',
] as const;

/** Issue #586 — the workflow-level keys whose VALUE is an authored JSON-Schema block. */
export const SCHEMA_TYPED_WORKFLOW_KEYS = [
  'params_schema',
] as const satisfies readonly (typeof KNOWN_WORKFLOW_KEYS)[number][];

// Compile-time drift guard: KNOWN_WORKFLOW_KEYS + RUNTIME_ONLY_WORKFLOW_KEYS together must be an
// exact, non-overlapping partition of WorkflowDefinition's keys. See the StepDefinition guard
// above for why this has to be a type-level check rather than a runtime one.
type _WorkflowKeysAll =
  (typeof KNOWN_WORKFLOW_KEYS)[number] | (typeof RUNTIME_ONLY_WORKFLOW_KEYS)[number];
type _WorkflowKeysMissing = Exclude<keyof WorkflowDefinition, _WorkflowKeysAll>;
type _WorkflowKeysExtra = Exclude<_WorkflowKeysAll, keyof WorkflowDefinition>;
type _WorkflowKeysOverlap = (typeof KNOWN_WORKFLOW_KEYS)[number] &
  (typeof RUNTIME_ONLY_WORKFLOW_KEYS)[number];
const _workflowKeysMissingCheck: _WorkflowKeysMissing extends never
  ? true
  : [
      'KNOWN_WORKFLOW_KEYS + RUNTIME_ONLY_WORKFLOW_KEYS is missing a WorkflowDefinition key',
      _WorkflowKeysMissing,
    ] = true;
const _workflowKeysExtraCheck: _WorkflowKeysExtra extends never
  ? true
  : [
      'KNOWN_WORKFLOW_KEYS + RUNTIME_ONLY_WORKFLOW_KEYS has a key WorkflowDefinition does not declare',
      _WorkflowKeysExtra,
    ] = true;
const _workflowKeysOverlapCheck: _WorkflowKeysOverlap extends never
  ? true
  : ['KNOWN_WORKFLOW_KEYS and RUNTIME_ONLY_WORKFLOW_KEYS overlap', _WorkflowKeysOverlap] = true;

/**
 * The `defaults` of a workflow. Added after version 0.51.0.
 * @public
 */
export interface WorkflowDefaults {
  /** The model of every agent step that names none. */
  model: string;
  /** How hard that model is asked to think, on a step that names neither. */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}
/** Every key {@link WorkflowDefaults} declares. */
export const KNOWN_DEFAULTS_KEYS = [
  'model',
  'effort',
] as const satisfies readonly (keyof WorkflowDefaults)[];

/**
 * A single named entry in the workflow_context section.
 * @public
 */
export interface WorkflowContextEntry {
  /**
   * A file or a folder, by its absolute path — resolved from the YAML-relative path at registration
   * time. Or a program of the machine, by its name in `PATH` or its full path, with the word that it
   * answers with its version (`--version`, `-version`, `version`, `-V` or `-v`), if Realm may start it for
   * that (added after 0.51.0). With any other word, Realm never starts it.
   */
  source:
    | { path: string; program?: undefined; version?: undefined }
    | { path?: undefined; program: string; version?: string };
  /** Optional human-readable description of what this context contains. */
  description?: string;
}

/**
 * The wrapper format Realm puts around a `{{ workflow.context.<name> }}` reference in a template
 * (`WorkflowDefinition.context_wrapper`).
 * @public
 */
export type ContextWrapperFormat = 'xml' | 'brackets' | 'none';

// ─── Webhook Trigger ───────────────────────────────────────────────────────────
// Minimal, Gorgias-anchored trigger config. `auth` carries a verification *mode* (these are
// auth modes, not all signatures) — `shared_secret` (header token; primary) plus the HMAC
// presets github/stripe/hmac, and a documented `none` escape hatch.

/**
 * Header-token auth — the request carries a user-configured header equal to a shared secret.
 * @public
 */
export interface AuthSharedSecret {
  mode: 'shared_secret';
  /** Request header carrying the token (matched case-insensitively), e.g. 'Authorization'. */
  header: string;
  /** Env var name holding the EXACT expected header value (e.g. 'Bearer abc123'). */
  secret_from: string;
}

/**
 * GitHub HMAC-SHA256 hex body signature (header 'X-Hub-Signature-256').
 * @public
 */
export interface AuthGithub {
  mode: 'github';
  secret_from: string;
}

/**
 * Stripe timestamped HMAC body signature (header 'Stripe-Signature').
 * @public
 */
export interface AuthStripe {
  mode: 'stripe';
  secret_from: string;
  /** Maximum age of the signature timestamp in seconds. */
  max_age_seconds?: number;
}

/**
 * Generic HMAC body signature with a configurable header / algorithm / encoding.
 * @public
 */
export interface AuthHmac {
  mode: 'hmac';
  secret_from: string;
  /** Header carrying the computed signature. */
  header: string;
  /** HMAC algorithm. Default: 'sha256'. */
  algorithm?: 'sha1' | 'sha256' | 'sha512';
  /** Signature encoding in the header. Default: 'hex'. */
  encoding?: 'hex' | 'base64';
  /** Optional header carrying the request timestamp for replay prevention. */
  timestamp_header?: string;
  /** Maximum age in seconds when timestamp_header is set. */
  max_age_seconds?: number;
}

/**
 * Documented, discouraged escape hatch — accept without verification (trusted network / localhost only).
 * @public
 */
export interface AuthNone {
  mode: 'none';
}

/**
 * How a webhook trigger checks that a request is genuine: a shared secret, GitHub's or Stripe's
 * signature, an HMAC, or none (`WebhookTrigger.auth`).
 * @public
 */
export type WebhookAuth = AuthSharedSecret | AuthGithub | AuthStripe | AuthHmac | AuthNone;

// Dot-notation: each segment is a property name or zero-based numeric array index.
/**
 * One condition of a webhook trigger's filter: a header or a dot-path into the payload, and the
 * value it must equal or the values one of which it must equal; a request that fails a condition is
 * ignored.
 * @public
 */
export type FilterCondition =
  { header: string; value: string | string[] } | { path: string; value: string | string[] };

/**
 * Post-normalisation form (loader converts shorthand → { all: [...] }). Max 8 conditions.
 * @public
 */
export interface TriggerFilter {
  all: FilterCondition[];
}

/**
 * How a webhook trigger drops a repeated event: the dot-path to the event's id, how long an id is
 * remembered, and what to do when the id cannot be read (`WebhookTrigger.dedup`).
 * @public
 */
export interface DedupConfig {
  /** Dot-path to the unique event ID (e.g. 'body.id' or 'headers.x-gorgias-...').
   *  The dot-path root is { headers, body } (plural 'headers') — matching params_map and the runtime
   *  resolver. A singular 'header.x-...' resolves to undefined and silently disables dedup. */
  id_from: string;
  /** TTL in minutes. Default: 60. Range: 1–10080 (7 days max). */
  ttl_minutes?: number;
  /**
   * Behaviour when the dedup ID cannot be resolved from the payload.
   * 'skip' (default): log warn and proceed without dedup protection.
   * 'reject': return 400.
   */
  on_missing_id?: 'skip' | 'reject';
}

/**
 * A workflow's webhook trigger: the path it answers, how it checks requests, which requests it
 * takes, how it drops repeats, and how it maps a payload to run params.
 * @public
 */
export interface WebhookTrigger {
  type: 'webhook';
  /** URL path for this webhook. Default: /<workflow-id>. */
  path?: string;
  auth: WebhookAuth;
  /** Loader normalises a shorthand FilterCondition → TriggerFilter (all: [...]) at load time. */
  filter?: TriggerFilter;
  /** false = explicit dedup disable. */
  dedup?: DedupConfig | false;
  /** Maps run params from payload: keys = param names, values = dot-paths into { headers, body }. */
  params_map?: Record<string, string>;
  /**
   * R1.1: what the caller of `realm listen` may read of a finished run: keys = the names in the
   * reply's `result`, values = `context.resources.<step>.<field>` paths. `{}` hands out the phase
   * only. Allowed with `auth.mode: shared_secret` only (the loader refuses every other mode).
   */
  result_map?: Record<string, string>;
}

/**
 * What starts a workflow's runs from outside; today a webhook is the only kind
 * (`WorkflowDefinition.trigger`).
 * @public
 */
export type TriggerDefinition = WebhookTrigger;
