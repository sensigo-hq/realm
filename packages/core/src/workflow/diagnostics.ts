// diagnostics.ts — structured loader-warning channel (issue #169).
//
// Turns the loader's fire-and-forget console.warn calls into a structured, code-tagged type
// (LoaderWarning) with a resolvable severity policy. This is what powers `validate`/`register
// --strict`, feeds create_workflow's agent-facing `diagnostics` field, and pre-wires issue #170
// (hard-reject at the next major version) as a dormant per-code policy flip — DEFAULT_POLICY is
// the single datum #170 changes; nothing else in this module encodes the reject/warn decision.

/**
 * Every warning code the loader (or an MCP tool wrapping the same allow-list mechanism) can
 * emit. Deliberately excludes ORPHANED_MANIFEST — that condition already throws a WorkflowError
 * (`Invalid:` + exit 1) at the CLI layer; it is a hard error, never a warning.
 */
import type { SourcePosition } from './source-positions.js';
import { capText } from '../utils/redaction.js';

/**
 * Every warning code the workflow loader can give (`LoaderWarning.code`).
 * @public
 */
export type WarningCode =
  | 'UNKNOWN_WORKFLOW_KEY'
  | 'UNKNOWN_STEP_KEY'
  | 'UNKNOWN_CREATE_WORKFLOW_KEY'
  | 'IDEMPOTENT_INERT_IN_FINALIZER'
  | 'DUAL_SCHEMA_DECLARED'
  | 'RETRY_NO_TIMEOUT'
  | 'EXTENSION_SENTINEL'
  // issue #140 (retryable timeout + total-time cap):
  | 'UNKNOWN_RETRY_KEY'
  | 'ON_TIMEOUT_SINGLE_ATTEMPT'
  | 'TOTAL_TIMEOUT_BELOW_ATTEMPT'
  | 'TOTAL_TIMEOUT_NON_AUTO'
  // issue #218 (extends the #140 W5 family: bare retry sub-keys, not just the cap, on a
  // non-auto step):
  | 'RETRY_INERT_NON_AUTO'
  // issue #220 PR-2 (declared fail-open validation_exhaustion.mode/default_output):
  | 'UNKNOWN_VALIDATION_EXHAUSTION_KEY'
  | 'DEAD_VALIDATION_EXHAUSTION_CONFIG'
  // issue #291 (authorable gate timeout — the FIRST gate sub-key validation the loader has ever
  // had; new codes are the precedent — #140 UNKNOWN_RETRY_KEY / #220 UNKNOWN_VALIDATION_
  // EXHAUSTION_KEY, not a noun-override reuse):
  | 'UNKNOWN_GATE_KEY'
  | 'DEAD_GATE_CONFIG'
  // issue #586 (an authored JSON-Schema block that COMPILES but trips Ajv's strict mode — the
  // block is legal and the run time honours it, so this is advice, never a refusal: refusing
  // would put the loader BELOW the run time's own verdict):
  | 'SCHEMA_STRICT_ADVISORY'
  // issue #620 PR-C: the project's `@sensigo/realm` (the copy its handlers and adapters import) is
  // not the running one. Advice: true whether or not a crossing happens, so it never refuses.
  | 'REALM_RELEASE_LINE_MISMATCH'
  // #627 W (F31, W-l1): a gated step's `instructions` or the workflow's `protocol.rules` names an
  // answer tool. Advice, never a refusal: the text is forwarded labelled as the author's (W-t1) and
  // Realm's own rule follows it; a text match finds tool names, not every phrasing.
  | 'AUTHOR_TEXT_NAMES_ANSWER_TOOL'
  // fix 1, unit 1 (data paths): an `input_map` path judged against what the workflow declares
  // (`input-map-paths.ts`). A path that can never be found is a typo, so it is refused at the
  // boundary and lenient in execution, as an unknown key is; one that may be absent is advice.
  | 'INPUT_MAP_PATH_UNRESOLVABLE'
  | 'INPUT_MAP_PATH_UNCERTAIN'
  // fix 1, piece 2a: a `when` condition judged against what the workflow declares (`when-paths.ts`).
  // A path that can never be found, or a gate's answer compared with a choice it does not offer, is
  // refused at the boundary and lenient in execution; one that may be absent is advice.
  | 'WHEN_PATH_UNRESOLVABLE'
  | 'WHEN_CHOICE_NOT_OFFERED'
  | 'WHEN_PATH_UNCERTAIN'
  // fix 1, piece 2b: a webhook's `params_map` judged against `params_schema`
  // (`params-map-check.ts`). A name a closed schema lacks, or a required parameter left unfilled, is
  // refused at the boundary and lenient in execution; a name an open schema does not list is advice.
  | 'PARAMS_MAP_UNKNOWN_PARAM'
  | 'PARAMS_MAP_REQUIRED_UNMAPPED'
  | 'PARAMS_MAP_UNDECLARED_PARAM'
  // fix 1, piece 4: a handler or adapter a step needs that the project does not provide
  // (`name-check.ts`). Advice only, never a refusal: another runner may provide the name (#134).
  | 'HANDLER_NOT_PROVIDED'
  | 'ADAPTER_NOT_PROVIDED'
  // fix 1, piece 3a-i: a template's filter Realm does not have, a filter argument no value accepts,
  // and a templated field that is not text (`template-check.ts`). Refused at the boundary, lenient in
  // execution: a template with one of them failed or misrendered when the step ran.
  | 'TEMPLATE_FILTER_UNKNOWN'
  | 'TEMPLATE_FILTER_ARGUMENT'
  | 'TEMPLATED_FIELD_NOT_TEXT'
  // #603 A3a: with a Slack notifier that reads replies, a gate naming someone who is not a Slack
  // member ID — no reply from them can count (the CLI mints it at the admission). Advice.
  | 'GATE_ANSWERER_NOT_SLACK_ID'
  // fix 1, piece 3a-ii-a: a path in an approval question or `display` that can never be found, one
  // in an approval question that may be missing and `| default` does not fill (#648 C1), and one in
  // `display` that may be missing (`template-paths.ts`).
  | 'TEMPLATE_PATH_UNRESOLVABLE'
  | 'TEMPLATE_PATH_NO_DEFAULT'
  | 'TEMPLATE_PATH_UNCERTAIN'
  // Text loops: a `{% … %}` block Realm cannot run, or one a schema says cannot work, and a tag in a
  // prompt or instructions that is not Realm's and is sent as written (`template-leaves.ts`).
  | 'TEMPLATE_BLOCK_INVALID'
  | 'TEMPLATE_BLOCK_AS_WRITTEN'
  // gap 3, unit 1b-i: a `remember:` key or value path that can never be found, and one that may be
  // absent when the step remembers (`remember-paths.ts`).
  | 'REMEMBER_PATH_UNRESOLVABLE'
  | 'REMEMBER_PATH_UNCERTAIN'
  // gap 3, unit 3c: the same two for a `recall:` key path; and a key of either block that reads an AI
  // step's output directly, so a sender's words can name someone else.
  | 'RECALL_PATH_UNRESOLVABLE'
  | 'RECALL_PATH_UNCERTAIN'
  | 'MEMORY_KEY_FROM_AGENT'
  // memory unit 5: a path into what a lookup returned names a field no step of the workflow saves, on
  // any surface. Never a refusal: an entry an older version saved may still have it.
  | 'MEMORY_FIELD_NOT_SAVED'
  // #651, unit 651-L: a value whose type is not the one its reference page gives it, or a tool
  // server without `command` or with a `transport` other than `stdio` (`field-types.ts`). Refused
  // by validate, register and watch; printed by run, test, agent and listen, which go on.
  | 'FIELD_TYPE_MISMATCH'
  // An `id` that contains `/`, the character Realm keeps for a project's name in front of a
  // workflow's (`workflow-id.ts`). A warning; a later release refuses it.
  | 'ID_RESERVED_CHARACTER'
  // An agent step's `tools` that is text, a number or a map (`field-types.ts`). A warning; from
  // 0.53.0 on, validate, register and watch refuse it.
  | 'TOOLS_NOT_A_LIST';

/**
 * A single structured diagnostic. `message` is the full human-readable text, minted once at the
 * source (`findUnknownKeys` below, for the unknown-key family) — `renderLoaderWarning` never
 * reconstructs it from the structured fields; it only ECHOES `message` verbatim, prefixed with
 * `⚠ `. `scope` is always present. `id`/`step`/`key`/`did_you_mean` are populated by the
 * unknown-key family and by the codes that name a specific key — `SCHEMA_STRICT_ADVISORY` carries
 * the schema key plus a position (issue #586), and `AUTHOR_TEXT_NAMES_ANSWER_TOOL` the field whose
 * text names the tool (`instructions` or `protocol`, `yaml-loader.ts`). They exist for consumers that want the PARTS (a machine reader, a
 * different renderer), not for `renderLoaderWarning` to recompose from — that would risk a second,
 * drifting copy of the same prose. Codes that name nothing narrower than their scope carry just
 * `code`/`severity`/`message`.
 * @public
 */
export interface LoaderWarning {
  code: WarningCode;
  severity: 'warn' | 'error';
  message: string;
  scope: 'workflow' | 'step';
  id?: string;
  step?: string;
  key?: string;
  did_you_mean?: string;
  /**
   * Where the offending key sits in the source YAML, 1-based (issue #392). Present only when the
   * warning came from a parsed file AND the key's position could be resolved exactly.
   *
   * `endColumn` is EXCLUSIVE — one past the last character, the convention every editor uses; all
   * other bounds are inclusive. Read as inclusive it produces span edits one character short.
   *
   * ALL FOUR OR NONE — never a partial position. A range with a start and no end is not a range,
   * and a consumer that has to check four fields separately will eventually forget one.
   *
   * ABSENT, never null (the #311 precedent): "this parse could not place the key" and "the key is
   * at line 0" are different facts and the channel keeps them different. Structurally absent for
   * anything not parsed from source text — `create_workflow` builds definitions from structured
   * arguments, so there is no file for a line number to point into.
   */
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  /**
   * issue #620 PR-C — `REALM_RELEASE_LINE_MISMATCH` only: the two copies, as data, so a machine
   * reader (`validate --json`) does not have to parse the prose. `installed_by` is the package that
   * installed the project's copy, or `the project`.
   */
  release_line?: {
    project: { version: string; path: string; installed_by: string };
    engine: { version: string; path: string };
  };
}

/**
 * Issue #170, FLIPPED: `UNKNOWN_WORKFLOW_KEY` / `UNKNOWN_STEP_KEY` are `'error'`, which makes the
 * dormant boundary-reject at validate/register/watch (see yaml-loader.ts consumers) live — those
 * three commands now REFUSE a workflow carrying an unrecognised key.
 *
 * The refusal is BOUNDARY-GATED, not global: run/agent/listen load through the lenient
 * `loadWorkflowFromFile`, so an already-deployed workflow carrying an unknown key keeps executing
 * and keeps printing its warning. That asymmetry is the #169 design, deliberately preserved — the
 * flip stops new offenders entering, it does not strand running ones.
 *
 * UNKNOWN_CREATE_WORKFLOW_KEY is deliberately never flipped — create_workflow stays lenient for
 * agents forever (a distinct, permanent design decision, not an oversight).
 */
export const DEFAULT_POLICY: Record<WarningCode, 'warn' | 'error'> = {
  // issue #586 — advice about a block Ajv accepts, never escalated by the boundary policy.
  SCHEMA_STRICT_ADVISORY: 'warn',
  UNKNOWN_WORKFLOW_KEY: 'error',
  UNKNOWN_STEP_KEY: 'error',
  UNKNOWN_CREATE_WORKFLOW_KEY: 'warn',
  IDEMPOTENT_INERT_IN_FINALIZER: 'warn',
  DUAL_SCHEMA_DECLARED: 'warn',
  RETRY_NO_TIMEOUT: 'warn',
  EXTENSION_SENTINEL: 'warn',
  UNKNOWN_RETRY_KEY: 'warn',
  ON_TIMEOUT_SINGLE_ATTEMPT: 'warn',
  TOTAL_TIMEOUT_BELOW_ATTEMPT: 'warn',
  TOTAL_TIMEOUT_NON_AUTO: 'warn',
  RETRY_INERT_NON_AUTO: 'warn',
  UNKNOWN_VALIDATION_EXHAUSTION_KEY: 'warn',
  DEAD_VALIDATION_EXHAUSTION_CONFIG: 'warn',
  UNKNOWN_GATE_KEY: 'warn',
  DEAD_GATE_CONFIG: 'warn',
  // issue #620 PR-C — advice: register and watch keep registering; `--strict` fails.
  REALM_RELEASE_LINE_MISMATCH: 'warn',
  // #627 W (F31) — advice about author text; the load goes on.
  AUTHOR_TEXT_NAMES_ANSWER_TOOL: 'warn',
  // fix 1, unit 1 — validate, register and watch refuse a path that can never be found; run,
  // agent, listen and workflow test print it and go on.
  INPUT_MAP_PATH_UNRESOLVABLE: 'error',
  INPUT_MAP_PATH_UNCERTAIN: 'warn',
  // fix 1, piece 2a — the same boundary for a `when` condition that cannot work as written.
  WHEN_PATH_UNRESOLVABLE: 'error',
  WHEN_CHOICE_NOT_OFFERED: 'error',
  WHEN_PATH_UNCERTAIN: 'warn',
  // fix 1, piece 2b — the same boundary for a webhook `params_map` that cannot fill its parameters.
  PARAMS_MAP_UNKNOWN_PARAM: 'error',
  PARAMS_MAP_REQUIRED_UNMAPPED: 'error',
  PARAMS_MAP_UNDECLARED_PARAM: 'warn',
  // fix 1, piece 4 — a warning everywhere; `--strict` fails on it as on any warning.
  HANDLER_NOT_PROVIDED: 'warn',
  ADAPTER_NOT_PROVIDED: 'warn',
  // fix 1, piece 3a-i — refused by validate, register and watch; printed by run, test, agent, listen.
  TEMPLATE_FILTER_UNKNOWN: 'error',
  TEMPLATE_FILTER_ARGUMENT: 'error',
  TEMPLATED_FIELD_NOT_TEXT: 'error',
  // #603 A3a — a warning; `--strict` fails on it as on any warning.
  GATE_ANSWERER_NOT_SLACK_ID: 'warn',
  // fix 1, piece 3a-ii-a — the two errors refused by validate, register and watch; printed elsewhere.
  TEMPLATE_PATH_UNRESOLVABLE: 'error',
  TEMPLATE_PATH_NO_DEFAULT: 'error',
  TEMPLATE_PATH_UNCERTAIN: 'warn',
  // Text loops — the error refused by validate, register and watch; printed elsewhere.
  TEMPLATE_BLOCK_INVALID: 'error',
  TEMPLATE_BLOCK_AS_WRITTEN: 'warn',
  // gap 3, unit 1b-i — the error refused by validate, register and watch, as
  // INPUT_MAP_PATH_UNRESOLVABLE; printed elsewhere.
  REMEMBER_PATH_UNRESOLVABLE: 'error',
  REMEMBER_PATH_UNCERTAIN: 'warn',
  // gap 3, unit 3c — as the two above; and advice about where a key comes from.
  RECALL_PATH_UNRESOLVABLE: 'error',
  RECALL_PATH_UNCERTAIN: 'warn',
  MEMORY_KEY_FROM_AGENT: 'warn',
  MEMORY_FIELD_NOT_SAVED: 'warn',
  // #651 — refused by validate, register and watch (0.51.0 warned first); printed elsewhere.
  FIELD_TYPE_MISMATCH: 'error',
  // A warning until ids carry a project's name; `--strict` fails on it as on any warning.
  ID_RESERVED_CHARACTER: 'warn',
  // A warning in 0.52.0, 'error' in 0.53.0: a run driven over MCP doesn't read the field.
  TOOLS_NOT_A_LIST: 'warn',
};

/**
 * Pure lookup: resolves a warning code's severity against a policy table. `--strict` passes an
 * all-'error' policy; issue #170 changes DEFAULT_POLICY itself; the dormant boundary-reject and
 * tests inject a selective policy (e.g. only UNKNOWN_WORKFLOW_KEY/UNKNOWN_STEP_KEY → 'error').
 */
export function resolveSeverity(
  code: WarningCode,
  policy: Record<WarningCode, 'warn' | 'error'> = DEFAULT_POLICY,
): 'warn' | 'error' {
  return policy[code];
}

/**
 * Levenshtein (edit) distance between two strings. Small, iterative, single-row DP — no
 * dependency, kept internal to this module.
 */
function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prevRow = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const currRow = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      currRow.push(Math.min(currRow[j - 1]! + 1, prevRow[j]! + 1, prevRow[j - 1]! + cost));
    }
    prevRow = currRow;
  }
  return prevRow[b.length]!;
}

/**
 * Suggests the closest allow-list entry to `key`, or undefined when nothing is close enough to
 * be a plausible typo. Threshold: min(2, floor(key.length/3)+1) — tuned so a one-character-off
 * typo like 'dependson' (missing the underscore in 'depends_on') hits, but an unrelated key from
 * a different vocabulary entirely (e.g. the retired 'produces_state', 14 chars, edit-distance
 * far from every current StepDefinition field) suggests nothing rather than a misleading guess.
 * On a tie, the first allow-list entry (in its declared order) at the minimum distance wins —
 * deterministic, not alphabetical.
 */
export function closestKey(key: string, allowList: readonly string[]): string | undefined {
  const threshold = Math.min(2, Math.floor(key.length / 3) + 1);
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of allowList) {
    const distance = levenshteinDistance(key, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best !== undefined && bestDistance <= threshold ? best : undefined;
}

/**
 * Builds the templated "unknown key" message text (everything after the `⚠ ` prefix).
 *
 * The position is spliced in HERE, at the mint, rather than at any render site (issue #392):
 * `renderLoaderWarning` is the single source of the `⚠ ` line format and stays byte-untouched, so
 * nothing downstream has to learn about positions. (Issue #540 removed the one other reason this
 * comment used to give — a CLI print-time substitution that rewrote `— ignored` for a refusing
 * boundary, and whose anchor this splice point had to land before. That substitution is gone;
 * `— ignored` now renders unmodified everywhere. See `plans/issue-540/design-d2.md`.)
 *
 * The prose carries the START line only. A human reading an error wants somewhere to look, not a
 * range; the range lives on the structured channel where a span-editing agent can use it.
 */
function renderUnknownKeyMessage(
  target: string,
  key: string,
  didYouMean: string | undefined,
  noun: string,
  line: number | undefined,
): string {
  const at = line === undefined ? '' : ` (line ${line})`;
  // #872 (b1): a key over 500 characters is named by its length (I4), never quoted whole.
  const quoted = capText(key);
  // Punctuation deliberately differs by form, matching the design's own literal examples exactly:
  // the no-suggestion form ends with a period (byte-identical to the pre-#169 text); the
  // did_you_mean form's trailing '?)' is the sentence's natural end — no additional period.
  if (didYouMean !== undefined) {
    return `${target}: unknown key '${quoted}'${at} — ignored (did you mean '${didYouMean}'?)`;
  }
  return `${target}: unknown key '${quoted}'${at} — ignored (not a recognized ${noun} field).`;
}

/**
 * The author-extension namespace (issue #559). A top-level key beginning `x-` is the AUTHOR's:
 * realm carries it verbatim into the registered copy and never reads it — a place for YAML
 * anchor hosts (e.g. a shared enum) and tooling notes. Docker Compose's `^x-` is the same
 * mechanism, and its own docs direct anchors into it.
 *
 * `x-realm-` is reserved for realm's own future extension keys from the day the namespace
 * opens — so a key in it is NOT an extension key and still refuses, with a message naming the
 * reservation (OpenAPI reserved `x-oai-`/`x-oas-` only retroactively; realm does it up front).
 *
 * The reserved sub-namespace is matched in EVERY capitalization — `x-Realm-foo` and `x-REALM-foo`
 * are NOT the author's keys (issue #582): the reservation exists so no case-variant can sit
 * beside a future realm key, so it must not depend on the author's Shift key. The reservation is
 * the PREFIX `x-realm-` (OpenAPI reserves `x-oai-` the same way): the dash-less word `x-realm` is
 * the author's.
 *
 * Case-sensitive: `X-Foo` is not an extension key (OpenAPI's and Compose's `^x-` are lowercase).
 * The dash is load-bearing: `xtra` is not one. A bare `x-` IS one — an empty extension name is
 * still the author's; it renders as `x-` in the disclosure clause.
 */
export const EXTENSION_KEY_PREFIX = 'x-' as const;

/** What `defaults` without `model` is refused with. Shared YAML often sat there before Realm read it. */
export const DEFAULTS_WITHOUT_MODEL =
  `'defaults' must be a map with 'model', the model of every agent step that names none. ` +
  `YAML shared between steps goes under a field that starts with 'x-', such as 'x-shared'.`;
/** The same of an `effort` that stands there without its model. */
export const DEFAULT_EFFORT_ALONE =
  `'defaults.effort' would never be used without 'defaults.model': an effort belongs to the model it ` +
  `is written with. Add 'model' beside it, or write 'effort' on the steps.`;
export const RESERVED_EXTENSION_PREFIX = 'x-realm-' as const;

/** True when `key` is the author's own extension key (see `EXTENSION_KEY_PREFIX`). */
export function isExtensionKey(key: string): boolean {
  return (
    key.startsWith(EXTENSION_KEY_PREFIX) && !key.toLowerCase().startsWith(RESERVED_EXTENSION_PREFIX)
  );
}

/**
 * Finds every own-key of `obj` not present in `allowList` and returns one LoaderWarning per
 * offender. Pure — no printing, no throwing. Severity is resolved against DEFAULT_POLICY at
 * construction time (a caller applying a different policy, e.g. `--strict`, re-resolves
 * `code`/nothing-else via `resolveSeverity` rather than mutating this result).
 */
export function findUnknownKeys(
  obj: Record<string, unknown>,
  allowList: readonly string[],
  ctx: {
    scope: 'workflow' | 'step';
    code: WarningCode;
    id?: string;
    step?: string;
    /**
     * Overrides the "not a recognized ___ field" noun independently of `scope` — e.g.
     * UNKNOWN_RETRY_KEY keeps `scope: 'step'` (the LoaderWarning's own scope union has no 'retry'
     * value) but reads "not a recognized retry field", not "step field". Defaults to `scope`,
     * byte-identical to pre-#140 behavior for every other unknown-key code.
     */
    noun?: string;
    /**
     * Resolves a key's position in the source YAML (issue #392). The caller supplies it because
     * only the caller knows the semantic path this object sits at — `findUnknownKeys` sees a bare
     * record and could not construct `steps.s1` on its own.
     *
     * Optional, so every existing caller compiles and behaves byte-identically. Returning
     * `undefined` for a key is the normal, expected answer (an unparsed definition, a shape the
     * position map declined to place) and produces exactly the pre-#392 warning.
     */
    positionOf?: (key: string) => SourcePosition | undefined;
    /**
     * Skips a key entirely (issue #559) — no allow-list check, no warning. Passed by the ONE
     * top-level workflow-key site in yaml-loader.ts, where `x-` keys are the author's namespace.
     * The step site deliberately does NOT pass it: step keys are the #417 consumption registry, a
     * closed set where an inert key is a load error by ratified policy — there is no namespace at
     * step level.
     *
     * Optional, so every existing caller compiles and behaves byte-identically.
     */
    isExtension?: (key: string) => boolean;
  },
): LoaderWarning[] {
  const warnings: LoaderWarning[] = [];
  const target =
    ctx.scope === 'workflow' ? `workflow '${ctx.id ?? '<unknown>'}'` : `step '${ctx.step}'`;
  const noun = ctx.noun ?? ctx.scope;
  for (const key of Object.keys(obj)) {
    if (ctx.isExtension?.(key) === true) continue;
    if (allowList.includes(key)) continue;
    const did_you_mean = closestKey(key, allowList);
    const pos = ctx.positionOf?.(key);
    const warning: LoaderWarning = {
      code: ctx.code,
      severity: resolveSeverity(ctx.code),
      message: renderUnknownKeyMessage(target, key, did_you_mean, noun, pos?.line),
      scope: ctx.scope,
      // #872 (b1): the structured channel bounds the key as the message does.
      key: capText(key),
    };
    if (ctx.id !== undefined) warning.id = ctx.id;
    if (ctx.step !== undefined) warning.step = ctx.step;
    if (did_you_mean !== undefined) warning.did_you_mean = did_you_mean;
    // All four or none — assigned together so a partial position is not expressible here.
    if (pos !== undefined) {
      warning.line = pos.line;
      warning.column = pos.column;
      warning.endLine = pos.endLine;
      warning.endColumn = pos.endColumn;
    }
    warnings.push(warning);
  }
  return warnings;
}

/**
 * The SINGLE source of the `⚠ ` line format — every printer (the core plain wrappers in
 * yaml-loader.ts, and the CLI's `printLoaderWarnings` helper) renders through this, never by
 * hand-rolling a `⚠ ` string itself.
 *
 * THE LAW (issue #444): every warning renders as `⚠ ` + its message, verbatim, whatever its
 * code. One grammar, one owner.
 *
 * It used to be three grammars in four homes: the six unknown-key codes were prefixed here, two
 * CLI mints baked a two-space `⚠  ` into the message itself, and the remaining advisory codes
 * rendered bare — so one `validate` run could print a prefixed line, an unprefixed line and a
 * double-spaced line in the same block. The prefix belongs to the renderer because the renderer
 * is the only place that knows it is rendering; a mint knows only what it is warning about.
 *
 * The obligation that comes with owning it: a MINT MUST NOT carry a prefix of its own, or the
 * two compose into `⚠ ⚠  …` — the #417 double-prefix class. Each producer has a hygiene cell
 * asserting its message does not start with `⚠`.
 */
export function renderLoaderWarning(w: LoaderWarning): string {
  return `⚠ ${w.message}`;
}
