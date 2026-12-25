// remember-paths.ts — gap 3, unit 1b-i: every path a step's `remember:` block reads (each `key`
// part and each `value` leaf), judged when the file is loaded through the shared resolver
// (`path-resolver.ts`, `REMEMBER_SURFACE`) as an `input_map` path is, and the words the author reads.
//
// Two loader warning codes carry the findings, in the #169 channel:
//   REMEMBER_PATH_UNRESOLVABLE (policy 'error') — a path that can never be found: validate, register
//     and watch refuse the file, as for INPUT_MAP_PATH_UNRESOLVABLE; every running surface prints it
//     and goes on;
//   REMEMBER_PATH_UNCERTAIN (policy 'warn') — a path that may be absent when the step remembers.
// A path into data the workflow declares no shape for is listed as not checked (`surface:
// 'remember'`). Unit 3c: a `recall:` block's key parts are judged the same way, with codes and words of
// their own (RECALL_PATH_UNRESOLVABLE, RECALL_PATH_UNCERTAIN); it reads them before it runs, so its
// surface is `input_map`'s. And a key part of either block that reads an AI step's output directly
// loads with MEMORY_KEY_FROM_AGENT (policy 'warn'). One that reads a looked-up field no step saves loads
// with MEMORY_FIELD_NOT_SAVED, the code every surface shares. `checkInputMapPaths` walks the blocks the loader passes (the steps `remember` goes
// on, a block its own checks refuse included) and judges each leaf here, over the workflow's one
// index and under its one catch.
import { capText } from '../utils/redaction.js';
import { resolveSeverity, type LoaderWarning, type WarningCode } from './diagnostics.js';
import type { LeafFindings } from './input-map-paths.js';
import { absentWhy, neverWords, notSavedWords } from './path-reasons.js';
import {
  INPUT_MAP_SURFACE,
  REMEMBER_SURFACE,
  resolveReference,
  type AbsentCause,
  type NeverCause,
  type PathIndex,
} from './path-resolver.js';
import type { SourcePosition } from './source-positions.js';

/** One step's `remember:` or `recall:` block, as written, for the path check. */
export interface MemoryBlockAt {
  step: string;
  kind: 'remember' | 'recall';
  block: unknown;
}

/** One path a block reads: a `key` part, or a `remember:` `value` leaf with its key chain. */
export interface MemoryLeaf {
  step: string;
  kind: 'remember' | 'recall';
  /** The memory's name (`as`, or `recall`'s `memory`), as written: a refused block is judged too. */
  as: unknown;
  /** `recall` with `on_missing_key: empty`: a missing key gives an empty list, not a stop. */
  emptyWhenMissing: boolean;
  /** The key's place in `recall`'s list of keys, from 1; absent with one key. */
  nth?: number;
  part: 'key' | 'value';
  /** The key part's name, or the value leaf's key chain. */
  keys: readonly string[];
  rawPath: string;
}

/** A leaf's `key` in `not_checked` and in its finding: `key.<name>`, `key.<nth>.<name>` in a list of
 *  keys, or `value.<chain>`. */
export function memoryLeafKey(leaf: MemoryLeaf): string {
  const place = leaf.nth !== undefined ? [leaf.nth] : [];
  return [leaf.part, ...place, ...leaf.keys].join('.');
}

/** One path's findings; `normalInList` when its warning says only that the data may be missing, which
 *  is normal for a key of a list while another key is sure to be there. */
export type MemoryLeafFindings = LeafFindings & { normalInList?: true };

/** The causes that say how the steps are ordered: warned about in a list too. */
const ORDER_CAUSES: ReadonlySet<AbsentCause['rule']> = new Set(['not_a_dependency', 'runs_after']);

/**
 * Judges one path of a `remember:` or `recall:` block over the workflow's shared index; `positionOf`
 * resolves a key's place in the source.
 */
export function judgeMemoryLeaf(
  index: PathIndex,
  leaf: MemoryLeaf,
  positionOf: (segments: readonly string[]) => SourcePosition | undefined,
): MemoryLeafFindings {
  const recalls = leaf.kind === 'recall';
  const surface = recalls ? INPUT_MAP_SURFACE : REMEMBER_SURFACE;
  const UNRESOLVABLE = recalls ? 'RECALL_PATH_UNRESOLVABLE' : 'REMEMBER_PATH_UNRESOLVABLE';
  const UNCERTAIN = recalls ? 'RECALL_PATH_UNCERTAIN' : 'REMEMBER_PATH_UNCERTAIN';
  const judgement = resolveReference(leaf.rawPath, surface, leaf.step, index);
  const path = leaf.rawPath.trim();
  const key = memoryLeafKey(leaf);
  const findings: MemoryLeafFindings = {};

  let cause: { code: WarningCode; text: string; didYouMean?: string } | undefined;
  let absent: AbsentCause | undefined;
  if (judgement.verdict === 'never') {
    cause = { code: UNRESOLVABLE, ...neverText(leaf, path, judgement.cause) };
  } else if (judgement.verdict === 'may_be_absent') {
    absent = judgement.cause;
  } else if (judgement.verdict === 'not_checked') {
    findings.notChecked = { surface: leaf.kind, step: leaf.step, key, path, why: judgement.why };
    // The step read may not have run: its words, beside the entry (as `input_map` does).
    absent = judgement.stepCause;
  }
  if (absent !== undefined) {
    if (absent.rule === 'not_saved') {
      cause = notSavedWords(opening(leaf), absent, thenOf(leaf));
    } else {
      cause = { code: UNCERTAIN, text: absentText(leaf, path, absent) };
      if (leaf.nth !== undefined && !ORDER_CAUSES.has(absent.rule)) findings.normalInList = true;
    }
  }
  if (cause === undefined) return findings;
  findings.warning = warningAt(leaf, key, cause, positionOf);
  return findings;
}

/**
 * Unit 3c: the warning for a key part that reads an `execution: agent` step's output directly (the
 * saving step's own included): the AI may have taken it from words the sender wrote.
 */
export function memoryKeyFromAgent(
  steps: Readonly<Record<string, unknown>>,
  leaf: MemoryLeaf,
  positionOf: (segments: readonly string[]) => SourcePosition | undefined,
): LoaderWarning | undefined {
  const [root, resources, producer] = leaf.rawPath.trim().split('.');
  if (leaf.part !== 'key' || root !== 'context' || resources !== 'resources') return undefined;
  if (producer === undefined || !Object.hasOwn(steps, producer)) return undefined;
  if ((steps[producer] as { execution?: unknown } | null)?.execution !== 'agent') return undefined;
  const then =
    leaf.kind === 'recall'
      ? "this run would then find that person's entries"
      : 'this entry would then be saved under that person';
  const text =
    `Step '${leaf.step}': the key '${capText(leaf.keys.join('.'))}' comes from the AI step ` +
    `'${producer}'. A customer can write someone else's address in a message, and ${then}. Take ` +
    `the key from a field the sender can't write, such as the mail's sender address.`;
  return warningAt(leaf, memoryLeafKey(leaf), { code: 'MEMORY_KEY_FROM_AGENT', text }, positionOf);
}

/** A leaf's warning: its words with the key's line, and its place. */
function warningAt(
  leaf: MemoryLeaf,
  key: string,
  cause: { code: WarningCode; text: string; didYouMean?: string },
  positionOf: (segments: readonly string[]) => SourcePosition | undefined,
): LoaderWarning {
  // The key's own line, else the step's: the loader's two-rung cite (#420).
  // An entry of a list written `- { … }` has no place of its own: the list's stands for it.
  const block = ['steps', leaf.step, leaf.kind, leaf.part];
  const keyPos =
    leaf.nth === undefined
      ? positionOf([...block, ...leaf.keys])
      : (positionOf([...block, String(leaf.nth - 1), ...leaf.keys]) ?? positionOf(block));
  const stepLine = positionOf(['steps', leaf.step])?.line;
  const at =
    keyPos !== undefined
      ? ` (line ${keyPos.line})`
      : stepLine !== undefined
        ? ` (step at line ${stepLine})`
        : '';
  const warning: LoaderWarning = {
    code: cause.code,
    severity: resolveSeverity(cause.code),
    message: cause.text + at,
    scope: 'step',
    step: leaf.step,
    key: capText(key),
  };
  if (cause.didYouMean !== undefined) warning.did_you_mean = cause.didYouMean;
  if (keyPos !== undefined) {
    warning.line = keyPos.line;
    warning.column = keyPos.column;
    warning.endLine = keyPos.endLine;
    warning.endColumn = keyPos.endColumn;
  }
  return warning;
}

/** Words 1: `Step '<s>': remember '<as>' key '<name>'`, or `… value '<key>'` for a value leaf; a
 *  lookup's starts `recall '<memory>'`, and in a list of keys says which: `… key 2 '<name>'`. */
function opening(leaf: MemoryLeaf): string {
  const as = typeof leaf.as === 'string' ? ` '${capText(leaf.as)}'` : '';
  const part = leaf.nth !== undefined ? `${leaf.part} ${leaf.nth}` : leaf.part;
  return `Step '${leaf.step}': ${leaf.kind}${as} ${part} '${capText(leaf.keys.join('.'))}'`;
}

/** Words 2: `input_map`'s sentence, with this opening; the two own-output causes have their own. */
function neverText(
  leaf: MemoryLeaf,
  path: string,
  cause: NeverCause,
): { text: string; didYouMean?: string } {
  const p = capText(path);
  switch (cause.rule) {
    case 'own_settlement':
      return {
        text:
          `${opening(leaf)} reads '${p}', but a step's own '$settlement' is written after it ` +
          `remembers, so it is never there.`,
      };
    case 'own_choice':
      return {
        text:
          `${opening(leaf)} reads '${p}', but step '${cause.step}' opens no gate and its answer ` +
          `declares no 'choice'.`,
      };
    default:
      return neverWords(opening(leaf), path, cause, leaf.kind);
  }
}

/** What the step then remembers, or the lookup does, when a path finds nothing. */
function thenOf(leaf: MemoryLeaf): string {
  const noKey = leaf.emptyWhenMissing ? 'the lookup gives an empty list' : 'the step stops';
  return leaf.kind === 'recall'
    ? leaf.nth === undefined
      ? noKey
      : `the lookup leaves this key out, and when every key is missing, ${noKey}`
    : leaf.part === 'key'
      ? 'the step remembers nothing'
      : `the remembered value has no '${capText(leaf.keys.join('.'))}'`;
}

/** Words 3: why the path may be absent, and what then happens. */
function absentText(
  leaf: MemoryLeaf,
  path: string,
  cause: Exclude<AbsentCause, { rule: 'not_saved' }>,
): string {
  const o = opening(leaf);
  const p = capText(path);
  const when = leaf.kind === 'recall' ? 'runs' : 'remembers';
  const then = thenOf(leaf);
  switch (cause.rule) {
    case 'undeclared_field':
      return `${o} reads '${p}', which step '${cause.step}' does not declare; when it is absent, ${then}.`;
    case 'undeclared_param':
      return `${o} reads '${p}', which params_schema does not declare; when it is absent, ${then}.`;
    case 'not_a_dependency':
      return (
        `${o} reads step '${cause.step}', which this step does not depend on, so it may not have ` +
        `run yet; add '${cause.step}' to depends_on if this step needs it. When it is absent, ` +
        `${then}.`
      );
    case 'runs_after':
      return (
        `${o} reads step '${cause.step}', which runs after this step, so it may have no output ` +
        `when this step ${when}: ${then}.`
      );
    case 'trigger_rule':
    case 'optional':
    case 'default_only':
    case 'list_position':
    case 'model_failure_only':
    case 'failure_only':
      return (
        `${o} reads '${p}', which may be absent when this step ${when} (${absentWhy(cause)}); ` +
        `when it is absent, ${then}.`
      );
  }
}
