// path-resolver.ts — fix 1, unit 1 (data paths): what a data path in a workflow can find, judged
// when the file is loaded, against what the workflow declares.
//
// ONE resolver for every surface that reads a path: `input_map` (this unit), `when` (unit 2) and
// templates (unit 3) call it with their own surface — the roots a path may start with — so nothing
// here is specific to `input_map`. Pure: no I/O and no loader state; the caller renders the words
// and places the line. It is not meant to throw, and the checker that calls it catches anything
// that does, so a bug here never stops a workflow loading (correction 1, N3).
//
// The answers every path in one workflow shares — the dependency graph, each step's output shape,
// and per step read which steps reach it and which reach it safely — live in a `PathIndex`, built
// once per workflow and reused by every path (correction 1: a 1,000-step chain whose every step
// read the first took 65 s when each path rebuilt them, AA-WU1-15). Every walk is a loop with its
// own visited set, never a call per step, so a long chain or a `depends_on` cycle (refused in the
// same load, #424) cannot overflow the stack or loop.
//
// What it answers, for one path read by one step:
//   found          — nothing to say;
//   never          — the path can never find a value (a wrong start, an unknown step, a field a
//                    closed level does not declare), with the fix when one can be derived;
//   may_be_absent  — it might find nothing when the step runs (an undeclared field of an open level,
//                    an optional property, a list position, a step that may not have run);
//   not_checked    — the data it reads declares no shape (a handler's output, params with no
//                    `params_schema`), so nothing can be said about the field.
//
// The engine rules it follows, each read in the engine and recorded in plans/facts-ai-authoring.md:
// a path is split on `.` and walked object by object, arrays indexed by position (`resolvePath`,
// AA-AUU1-07); an agent step's output is its answer, plus `choice` once its gate is answered
// (AA-C1-03, AA-AUU1-03); a handler or adapter step's output declares no shape (AA-C1-02); a bare
// auto step records its one dependency's output (docs/concepts/step-kinds.md); `$settlement.<s>`
// holds three fields (AA-AUU1-04), and a fourth, `failure_kind`, only on a step whose model request
// failed and that has `on_model_failure` (gap 2, units (ii-a) and (iii)); a reader with `all_success` runs only
// after each of its
// dependencies completed (AA-MA4-01), and with exactly one dependency `one_success` is the same
// rule (AA-MA4-07); a step that runs only after `<s>` failed finds `$settlement.<s>`, because a
// failed step has its entry (AA-AUC1U-03); a default settle records `default_output` as written
// (AA-AUU1-02). A lookup (`recall:`) returns what `lookup-checks.ts` says (memory unit 5).
import { classifyStepTrust, type ExecutionMode } from '../types/workflow-definition.js';
import { closestKey } from './diagnostics.js';
import { lookupHas, lookupSchemaOf, savedFieldsOf, type SavedFields } from './lookup-checks.js';
import { isRecallBlock } from './recall-block.js';

/** One root a surface's paths may start with. */
export interface PathRoot {
  /** The segments before the data: `['run', 'params']`, `['context', 'resources']`. */
  readonly prefix: readonly string[];
  /**
   * What follows the prefix: the run's params, a step's output (the next segment names it), a
   * `workflow_context` entry's name (fix 1, piece 3a-ii-a), or the names of the reading step's own
   * output (`display`).
   */
  readonly data: 'params' | 'step' | 'context_entry' | 'self';
}

/** The roots a surface's paths may start with, in the order they are matched. */
export interface PathSurface {
  readonly roots: readonly PathRoot[];
  /**
   * Fix 1, piece 3a-ii-a: the reading step's own output is there when the path is read (an
   * approval question is rendered once the step's work is done, so the step's own answer counts),
   * but not its `$settlement` entry or its gate's `choice`.
   */
  readonly readsOwnOutput?: boolean;
  /**
   * Gap 3, unit 1b-i: with `readsOwnOutput`, the reading step's own gate's `choice` is there too when
   * the step opens a gate (a gated step remembers on its answer's entry, whose output holds `choice`).
   */
  readonly readsOwnChoice?: boolean;
  /** A `workflow_context` entry is read as its text alone, `workflow.context.<name>.raw`, or as the
   *  place of the run's copy, `.path`. */
  readonly readsRawOrPlace?: boolean;
}

/**
 * The surface of the paths `resolveInputMap` reads: `recall:`'s and `remember:`'s keys (the root is
 * `{ run: { params }, context: { resources } }`).
 */
export const INPUT_MAP_SURFACE: PathSurface = {
  roots: [
    { prefix: ['run', 'params'], data: 'params' },
    { prefix: ['context', 'resources'], data: 'step' },
  ],
};

/** `input_map`'s surface: the same, and a file the workflow lists (`resolveStepInput`). */
export const STEP_INPUT_SURFACE: PathSurface = {
  roots: [...INPUT_MAP_SURFACE.roots, { prefix: ['workflow', 'context'], data: 'context_entry' }],
  readsRawOrPlace: true,
};

/**
 * `when`'s surface (fix 1, piece 2a): the root `evaluateWhenCondition` builds
 * (`{ ...evidenceByStep, run: { params } }`). A path starts with `run.params.`, or with a step's
 * name, or with `$settlement.<step>.` (judged under the step root).
 */
export const WHEN_SURFACE: PathSurface = {
  roots: [
    { prefix: ['run', 'params'], data: 'params' },
    { prefix: [], data: 'step' },
  ],
};

/**
 * Fix 1, piece 3a-ii-a: an approval question's surface (`gate.message`): the root the gate mint
 * renders over (`{ context: { resources }, run: { params } }`, the step's own output added) and the
 * workflow's context entries.
 */
export const GATE_MESSAGE_SURFACE: PathSurface = {
  roots: [
    { prefix: ['run', 'params'], data: 'params' },
    { prefix: ['context', 'resources'], data: 'step' },
    { prefix: ['workflow', 'context'], data: 'context_entry' },
  ],
  readsOwnOutput: true,
};

/**
 * Fix 1, piece 3a-ii-b: a step's `prompt`'s surface: the root `stepBrief` renders over (every step's
 * evidence, the run's params, the workflow's context entries). The step's own declared fields are
 * never there when its prompt is sent: on a first attempt it has no evidence entry, and a failed
 * attempt records `output: {}`. Step `instructions` read the approval question's surface (the gate's
 * opening reply renders them over the same root, the step's own output included).
 */
export const PROMPT_SURFACE: PathSurface = {
  roots: [
    { prefix: ['run', 'params'], data: 'params' },
    { prefix: ['context', 'resources'], data: 'step' },
    { prefix: ['workflow', 'context'], data: 'context_entry' },
  ],
};

/**
 * Gap 3, unit 1b-i: a `remember:` block's surface: `input_map`'s roots, read when the step's new
 * entry is written (the stamp resolves over the record with that entry). The step's own output is
 * there, and its gate's `choice` when it opens a gate; its own `$settlement` entry, written after
 * the stamp, never is.
 */
export const REMEMBER_SURFACE: PathSurface = {
  roots: INPUT_MAP_SURFACE.roots,
  readsOwnOutput: true,
  readsOwnChoice: true,
};

/** Fix 1, piece 3a-ii-a: `display`'s surface: the names of the step's own output, bare. */
export const DISPLAY_SURFACE: PathSurface = {
  roots: [{ prefix: [], data: 'self' }],
};

/** The first words `display` reads as another root unless the step's own answer declares them. */
const FOREIGN_ROOTS: readonly string[] = ['context', 'run', 'workflow'];

/**
 * The workflow as the resolver reads it: the steps after templates are expanded, the workflow's
 * `params_schema`, and its `workflow_context` entries. Raw on purpose — the loader calls it before
 * the definition is typed, and a malformed value is read as "declares nothing", never thrown on.
 */
export interface PathWorkflow {
  readonly steps: Readonly<Record<string, unknown>>;
  readonly params_schema?: unknown;
  readonly workflow_context?: unknown;
}

/** Why a path can never be found. */
export type NeverCause =
  /** Starts with none of the surface's roots (`steps.propose.output.amount_cents`, `review.verdict`). */
  | { readonly rule: 'bad_start'; readonly fix?: string }
  /** Starts with a root's first word but not the root (`run.param.x`, `context.propose.x`). */
  | { readonly rule: 'bad_root'; readonly fix?: string }
  /** Written with template braces. */
  | { readonly rule: 'template'; readonly fix?: string }
  /** Names a step the workflow does not have. */
  | { readonly rule: 'no_step'; readonly step: string; readonly didYouMean?: string }
  /** A field a closed level of a step's declared answer does not declare. */
  | {
      readonly rule: 'no_field';
      readonly step: string;
      readonly field: string;
      readonly didYouMean?: string;
      /** The step is a lookup (`recall:`): the names it has there. */
      readonly lookup?: readonly string[];
    }
  /** A field `$settlement.<s>` does not hold. */
  | {
      readonly rule: 'no_settlement_field';
      readonly step: string;
      readonly field: string;
      readonly didYouMean?: string;
    }
  /** A parameter a closed `params_schema` does not declare. */
  | { readonly rule: 'no_param'; readonly param: string; readonly didYouMean?: string }
  /** Piece 3a-ii-a: the reading step's own `$settlement` entry, read where the step is not settled. */
  | { readonly rule: 'own_settlement'; readonly step: string }
  /** Piece 3a-ii-a: the reading step's own gate's `choice`, read before the gate is answered. */
  | { readonly rule: 'own_choice'; readonly step: string }
  /** Piece 3a-ii-a: a `workflow.context.<name>` the workflow does not declare (`''`: no name). */
  | { readonly rule: 'no_context_entry'; readonly name: string; readonly didYouMean?: string }
  /** A declared entry read without `.raw` or `.path`, where only its text or its place can be read. */
  | { readonly rule: 'context_not_raw'; readonly fix: string }
  /** A declared entry that is a program of the machine. */
  | { readonly rule: 'is_a_program'; readonly name: string }
  /** Text loops: an item ({@link LIST_ITEM}) of a value whose schema can never be a list or `null`. */
  | { readonly rule: 'not_a_list'; readonly types: readonly string[]; readonly lookup?: true };

/** Why a path may find nothing when the step runs. */
export type AbsentCause =
  /**
   * A field an open level does not declare, or one a bare step's inherited shape lacks. Piece 3a-ii-a:
   * with the closest name that level declares, when one is close.
   */
  | { readonly rule: 'undeclared_field'; readonly step: string; readonly didYouMean?: string }
  /** A parameter an open `params_schema` does not declare (and the closest it does, piece 3a-ii-a). */
  | { readonly rule: 'undeclared_param'; readonly didYouMean?: string }
  /** The step read is not in the reader's `depends_on` ancestry, and does not run after it. */
  | { readonly rule: 'not_a_dependency'; readonly step: string }
  /** The step read is the reader itself, or runs after it. */
  | { readonly rule: 'runs_after'; readonly step: string }
  /**
   * The step read is upstream, but every dependency path down to it passes a step whose
   * `trigger_rule` lets it run without the step read completing. `through` is the nearest such step
   * when it is not the reader itself.
   */
  | { readonly rule: 'trigger_rule'; readonly step: string; readonly through?: string }
  /** A property its schema does not require; `has`: when a lookup's output has it. */
  | { readonly rule: 'optional'; readonly field: string; readonly has?: string }
  /** Memory unit 5: a field of a looked-up entry's `value` that no step of the workflow saves. */
  | {
      readonly rule: 'not_saved';
      readonly field: string;
      readonly memory: string;
      readonly saved: readonly string[];
      readonly didYouMean?: string;
    }
  /** A field only `default_output` carries (both schemas; `mode: default` or `on_model_failure: default`). */
  | { readonly rule: 'default_only'; readonly field: string }
  /** A position in a list, which may be shorter. */
  | { readonly rule: 'list_position'; readonly position: string }
  /**
   * Gap 2, unit (ii-a): `$settlement.<step>.failure_kind`, set only when the step's model request
   * failed and the step has `on_model_failure` (it failed, or took its default answer, unit (iii)).
   */
  | { readonly rule: 'model_failure_only'; readonly step: string }
  /**
   * Gap 2, unit (iv-a1): `$settlement.<step>.message`, set only when the step failed, or took its
   * default answer after its model request failed.
   */
  | { readonly rule: 'failure_only'; readonly step: string };

/**
 * Why a path was not checked. Piece 3a-ii-a: `added_from_file` is `workflow.context.schema`, an entry
 * the file loader adds from a `schema.json` beside the file when the workflow declares none.
 * @public
 */
export type NotCheckedWhy = 'producer_declares_no_shape' | 'no_params_schema' | 'added_from_file';

/** The resolver's one answer for one path. */
export type PathJudgement =
  | { readonly verdict: 'found' }
  | { readonly verdict: 'never'; readonly cause: NeverCause }
  | { readonly verdict: 'may_be_absent'; readonly cause: AbsentCause }
  | {
      readonly verdict: 'not_checked';
      readonly why: NotCheckedWhy;
      /** The step cause (rows 8–9), or a lookup's list position before a field nothing says is saved,
       *  still applies to data whose fields cannot be judged. */
      readonly stepCause?: AbsentCause;
    };

/**
 * The fields `$settlement.<s>` holds, in the order the words name them: the three every settled step
 * has (AA-AUU1-04), then `failure_kind`, which only a model failure's settle sets (gap 2, unit (ii-a);
 * judged may be absent), then `message`, the failure's own text (unit (iv-a1); may be absent, except
 * for a reader that runs only after that step failed).
 */
const SETTLEMENT_FIELDS: readonly string[] = [
  'failed',
  'settled_by_default',
  'validation_rejections',
  'failure_kind',
  'message',
];

const SETTLEMENT = '$settlement';

/**
 * Text loops: the segment that stands for an item of the list before it, as a `{% for %}` reads one.
 * The item is always there, so it is no list position, and what may be missing is judged from the
 * item down: the list's own path says whether the list is there. No author can write it.
 */
export const LIST_ITEM = '\u0000item';

/** A path as the words print it: the item segments left out. */
export const withoutItems = (path: string): string =>
  path
    .split('.')
    .filter((segment) => segment !== LIST_ITEM)
    .join('.');
const FOUND: PathJudgement = { verdict: 'found' };
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null']);
/** The keywords that keep a level from being closed: each can let the value carry other fields. */
const OPENING_KEYWORDS = [
  'oneOf',
  'anyOf',
  'allOf',
  '$ref',
  'patternProperties',
  'if',
  'then',
  'dependentSchemas',
] as const;
const WHOLE_NUMBER = /^(0|[1-9]\d*)$/;
/** One `{{ x }}` whose inside is a plain path (no filter, no spaces): the only form a fix is given for. */
const ONE_TEMPLATE = /^\{\{\s*([^\s{}|]+)\s*\}\}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Judges one path, read by `reader`, on `surface`, against what `workflow` declares. Pass the
 * workflow's `PathIndex` when judging several paths of one workflow, so its answers are built once;
 * a bare `PathWorkflow` builds its own.
 *
 * The order is fixed (the prompt's row order): braces, then the start, then the root, then the step
 * name, then the field; a path that can never be found gets no other finding. The step cause (the
 * step read may not have run) comes before a field cause, and a path into data that declares no
 * shape is `not_checked`, carrying the step cause beside it.
 */
export function resolveReference(
  path: string,
  surface: PathSurface,
  reader: string,
  workflow: PathWorkflow | PathIndex,
): PathJudgement {
  const index = workflow instanceof PathIndex ? workflow : new PathIndex(workflow);
  const ctx = new Context(index, reader, surface);
  const trimmed = path.trim();

  // Row 3: braces. `input_map` (and `when`) take a path; the braces make it one no value has.
  if (trimmed.includes('{{') || trimmed.includes('}}')) {
    const inner = ONE_TEMPLATE.exec(trimmed)?.[1];
    return never(inner !== undefined ? { rule: 'template', fix: inner } : { rule: 'template' });
  }

  const segments = trimmed.split('.');
  const stepRoot = surface.roots.find((r) => r.data === 'step');

  // Row 1: the first word is no root's (`steps.propose.output.amount_cents`, `review.verdict`). The
  // fix moves a step's name under the step root, when the path names a step; nothing else is
  // guessed.
  const byHead = surface.roots.filter((r) => r.prefix.length > 0 && r.prefix[0] === segments[0]);
  if (byHead.length === 0) {
    const bare = surface.roots.find((r) => r.prefix.length === 0);
    if (bare !== undefined) return ctx.dispatch(bare, segments);
    const fix = stepFix(segments, stepRoot, ctx);
    return never(fix !== undefined ? { rule: 'bad_start', fix } : { rule: 'bad_start' });
  }

  // Row 2: the first word is a root's, the rest of the root is not (`run.param.x`,
  // `context.propose.x`); a fix as row 1's, from what follows the first word.
  const root = byHead.find((r) =>
    r.prefix.every((s, i) => i >= segments.length || segments[i] === s),
  );
  if (root === undefined) {
    const fix = stepFix(segments.slice(1), stepRoot, ctx);
    return never(fix !== undefined ? { rule: 'bad_root', fix } : { rule: 'bad_root' });
  }

  // A path that stops inside a root (`run`, `context.resources`) reads the whole object there; one
  // that stops inside `workflow.context` names no entry, so it never renders (piece 3a-ii-a).
  if (segments.length <= root.prefix.length) {
    if (root.data !== 'context_entry') return FOUND;
    // `workflow.context` names no entry; `workflow` alone is not the root at all (correction 1).
    return segments.length === root.prefix.length
      ? never({ rule: 'no_context_entry', name: '' })
      : never({ rule: 'bad_root' });
  }
  return ctx.dispatch(root, segments.slice(root.prefix.length));
}

function never(cause: NeverCause): PathJudgement {
  return { verdict: 'never', cause };
}

/** `<s>.<rest>` or `steps.<s>.output(s).<rest>`, for a step `<s>`, written under the step root. */
function stepFix(
  segments: readonly string[],
  stepRoot: PathRoot | undefined,
  ctx: Context,
): string | undefined {
  if (stepRoot === undefined) return undefined;
  const rest = wrongStepStart(segments, (name) => ctx.isStep(name));
  return rest === undefined ? undefined : [...stepRoot.prefix, ...rest].join('.');
}

/**
 * The wrong starts the step fix names, for a step `<s>` of the workflow: a bare step name
 * (`<s>.<f>`, the `when` spelling), `$settlement.<s>.<f>`, and `steps.<s>.output(s).<f>`. Gives
 * the segments to write under the step root, or `undefined` when the path starts with none of them.
 */
function wrongStepStart(
  segments: readonly string[],
  isStep: (name: string) => boolean,
): readonly string[] | undefined {
  if (segments.length === 0) return undefined;
  if (isStep(segments[0]!)) return segments;
  // Piece 3a-ii-a: `$settlement.<s>.<f>`, the `when` spelling, under the step root.
  if (segments[0] === SETTLEMENT && segments.length >= 2 && isStep(segments[1]!)) return segments;
  if (
    segments[0] === 'steps' &&
    segments.length >= 3 &&
    isStep(segments[1]!) &&
    (segments[2] === 'output' || segments[2] === 'outputs')
  ) {
    return [segments[1]!, ...segments.slice(3)];
  }
  return undefined;
}

/**
 * Fix 1, piece 3a-ii-b: whether `path` starts the way the step fix names (`wrongStepStart`) for a
 * step of `steps`, the workflow's raw steps, judged as `PathIndex` judges a step name.
 */
export function startsWithStepName(path: string, steps: unknown): boolean {
  return wrongStepStart(path.trim().split('.'), (name) => isStepOf(steps, name)) !== undefined;
}

/** Whether `name` is a step of the raw `steps` (`$settlement` never is). */
function isStepOf(steps: unknown, name: string): boolean {
  return name !== SETTLEMENT && isObj(steps) && Object.prototype.hasOwnProperty.call(steps, name);
}

/** What a step's output is, as the resolver knows it at load. */
type Shape =
  /** Declares nothing: a handler's or adapter's output, a guard, a finalizer, an unknown kind. */
  | { readonly kind: 'none'; readonly choice: boolean }
  /** An agent step's answer: every declared schema (the answer fits each), and a default answer. */
  | {
      readonly kind: 'schemas';
      readonly schemas: readonly Obj[];
      readonly defaultOutput: unknown;
      readonly choice: boolean;
    }
  /** Memory unit 5, a `recall:` step: what it returns, and what the steps saving its memory save. */
  | {
      readonly kind: 'lookup';
      readonly schema: Obj;
      readonly memory: string;
      readonly saved: readonly string[] | undefined;
      readonly choice: boolean;
    }
  /** A bare auto step: what it records comes from elsewhere, so its fields are at most absent. */
  | { readonly kind: 'inherited'; readonly from: InheritedFrom; readonly choice: boolean };

type InheritedFrom =
  /** No `depends_on`: the run's params. */
  | { readonly kind: 'params' }
  /** Several `depends_on`: `{}`. */
  | { readonly kind: 'empty' }
  /** One `depends_on`: that step's output (followed by a loop, never a call per step). */
  | { readonly kind: 'step'; readonly step: string };

/** The outcome of walking one schema down a path's fields. */
type Walk =
  | { readonly kind: 'declared'; readonly cause?: AbsentCause }
  | {
      readonly kind: 'closed_miss';
      readonly field: string;
      /** The field's position in the path's fields. */
      readonly index: number;
      /** The names declared there. */
      readonly names: readonly string[];
      readonly didYouMean?: string;
    }
  | { readonly kind: 'open_miss'; readonly field: string; readonly didYouMean?: string }
  | { readonly kind: 'not_a_list'; readonly types: readonly string[] };

/** The judgement of the field part of a path, before the step cause is added. */
type FieldJudgement =
  | { readonly kind: 'found' }
  | { readonly kind: 'never'; readonly cause: NeverCause }
  | { readonly kind: 'absent'; readonly cause: AbsentCause }
  | { readonly kind: 'not_checked'; readonly why: NotCheckedWhy; readonly cause?: AbsentCause };

/** A set of step positions, one bit each. */
type Bits = Uint32Array;
const has = (bits: Bits, i: number): boolean => ((bits[i >>> 5] ?? 0) & (1 << (i & 31))) !== 0;
const add = (bits: Bits, i: number): void => {
  bits[i >>> 5] = (bits[i >>> 5] ?? 0) | (1 << (i & 31));
};

/**
 * The answers every path read in one workflow shares (correction 1, N3), built once per workflow:
 * the steps, each step's dependencies, dependents, trigger rule and output shape, and, per step
 * read, the steps that reach it and the steps that reach it safely. Each per-step answer is built
 * by a loop with its own visited set and stored only once complete, so a throw part-way through
 * never leaves half an answer for a later path.
 */
export class PathIndex {
  /** Every step name, in the file's order (the did-you-mean candidates). */
  readonly names: readonly string[];
  readonly paramsSchema: unknown;
  /** The `workflow_context` entries the workflow declares (piece 3a-ii-a). */
  readonly contextNames: readonly string[];
  /** Those of them that are programs of the machine. */
  readonly programNames: readonly string[];
  private readonly steps: Readonly<Record<string, unknown>>;
  private readonly position = new Map<string, number>();
  private readonly depsOf: readonly (readonly number[])[];
  private readonly dependentsOf: readonly (readonly number[])[];
  private readonly rules: readonly string[];
  private readonly shapes: readonly Shape[];
  private readonly words: number;
  private readonly reaching = new Map<number, Bits>();
  private readonly reachingSafely = new Map<string, Bits>();

  constructor(workflow: PathWorkflow) {
    this.steps = isObj(workflow.steps) ? workflow.steps : {};
    this.paramsSchema = workflow.params_schema;
    this.contextNames = isObj(workflow.workflow_context)
      ? Object.keys(workflow.workflow_context)
      : [];
    this.programNames = this.contextNames.filter((name) => {
      const entry = (workflow.workflow_context as Record<string, unknown>)[name];
      return isObj(entry) && isObj(entry['source']) && entry['source']['program'] !== undefined;
    });
    this.names = Object.keys(this.steps);
    this.names.forEach((name, i) => this.position.set(name, i));
    this.words = Math.ceil(this.names.length / 32);
    // The step's `depends_on`, keeping only names of other steps (what the loader admits as edges).
    const depNames = this.names.map((name) => {
      const raw = this.step(name)['depends_on'];
      if (!Array.isArray(raw)) return [];
      return raw.filter((d): d is string => typeof d === 'string' && d !== name && this.isStep(d));
    });
    this.depsOf = depNames.map((deps) => deps.map((d) => this.at(d)));
    const dependents: number[][] = this.names.map(() => []);
    this.depsOf.forEach((deps, x) => {
      for (const d of deps) dependents[d]!.push(x);
    });
    this.dependentsOf = dependents;
    this.rules = this.names.map((name) => {
      const raw = this.step(name)['trigger_rule'];
      return raw === undefined ? 'all_success' : String(raw);
    });
    const saved = savedFieldsOf(this.steps);
    this.shapes = this.names.map((name, i) => localShape(this.step(name), depNames[i]!, saved));
  }

  isStep(name: string): boolean {
    return isStepOf(this.steps, name);
  }

  /** What step `name` records, one level deep: a bare step's points at the step it inherits from. */
  shapeOf(name: string): Shape {
    return this.shapes[this.at(name)]!;
  }

  /**
   * Piece 3a-ii-a: whether step `name`'s own declared answer has a top-level property `field` (an
   * agent step's schemas; a bare or handler step declares none).
   */
  declaresTop(name: string, field: string): boolean {
    const shape = this.shapeOf(name);
    return (
      shape.kind === 'schemas' &&
      shape.schemas.some(
        (schema) =>
          isObj(schema['properties']) &&
          Object.prototype.hasOwnProperty.call(schema['properties'], field),
      )
    );
  }

  /** Whether step `name` opens a gate (its trust classifies as `gates`), so its answer carries `choice`. */
  opensGate(name: string): boolean {
    return this.shapes[this.at(name)]!.choice;
  }

  /**
   * Rows 8 and 9: can step `s` be without output when `reader`'s input is built? `settlement` is
   * true for a `$settlement.<s>` read, which a step that runs only after `s` failed also finds.
   */
  stepCause(reader: string, s: string, settlement: boolean): AbsentCause | undefined {
    if (s === reader) return { rule: 'runs_after', step: s };
    const r = this.at(reader);
    const t = this.at(s);
    const reach = this.reachTo(t);
    if (!has(reach, r)) {
      return has(this.reachTo(r), t)
        ? { rule: 'runs_after', step: s }
        : { rule: 'not_a_dependency', step: s };
    }
    // Upstream. One dependency path down to `s` with a safe rule at every step on it (the reader
    // included, `s` itself not) means `s` completed before the reader ran (AA-MA4-01).
    if (has(this.safelyTo(t, settlement), r)) return undefined;
    // Every path passes a step that may run without `s`: name the nearest one, by the same test.
    if (!this.safeStep(r, t, settlement)) return { rule: 'trigger_rule', step: s };
    const seen = new Uint32Array(this.words);
    const queue: number[] = [];
    const enqueueDeps = (x: number): void => {
      for (const d of this.depsOf[x]!) {
        if (d === t || !has(reach, d) || has(seen, d)) continue;
        add(seen, d);
        queue.push(d);
      }
    };
    enqueueDeps(r);
    for (let i = 0; i < queue.length; i++) {
      const d = queue[i]!;
      if (!this.safeStep(d, t, settlement)) {
        return { rule: 'trigger_rule', step: s, through: this.names[d]! };
      }
      enqueueDeps(d);
    }
    return { rule: 'trigger_rule', step: s };
  }

  private step(name: string): Obj {
    const s = this.steps[name];
    return isObj(s) ? s : {};
  }

  private at(name: string): number {
    const i = this.position.get(name);
    if (i === undefined) throw new Error(`path-resolver: no step '${name}' in the index`);
    return i;
  }

  /** The steps that reach step `t` through `depends_on` (`t` itself included). */
  private reachTo(t: number): Bits {
    const known = this.reaching.get(t);
    if (known !== undefined) return known;
    const bits = new Uint32Array(this.words);
    add(bits, t);
    const queue = [t];
    for (let i = 0; i < queue.length; i++) {
      for (const x of this.dependentsOf[queue[i]!]!) {
        if (has(bits, x)) continue;
        add(bits, x);
        queue.push(x);
      }
    }
    this.reaching.set(t, bits);
    return bits;
  }

  /**
   * The steps with a dependency path down to step `t` that has a safe rule at every step on it
   * (`t` itself not counted): a walk out from `t` through its dependents, entering only such steps.
   * A cycle never makes a path safe: the walk enters a step at most once, and only from a step
   * already safe.
   */
  private safelyTo(t: number, settlement: boolean): Bits {
    const key = `${String(t)}:${settlement ? 's' : 'f'}`;
    const known = this.reachingSafely.get(key);
    if (known !== undefined) return known;
    const bits = new Uint32Array(this.words);
    const queue: number[] = [];
    for (const x of this.dependentsOf[t]!) {
      if (has(bits, x) || !this.edgeSafe(x, settlement)) continue;
      add(bits, x);
      queue.push(x);
    }
    for (let i = 0; i < queue.length; i++) {
      for (const x of this.dependentsOf[queue[i]!]!) {
        if (x === t || has(bits, x) || !this.ruleSafe(x)) continue;
        add(bits, x);
        queue.push(x);
      }
    }
    this.reachingSafely.set(key, bits);
    return bits;
  }

  /** A rule that lets step `x` run only after each of its dependencies completed. */
  private ruleSafe(x: number): boolean {
    const rule = this.rules[x];
    return rule === 'all_success' || (rule === 'one_success' && this.depsOf[x]!.length === 1);
  }

  /**
   * Step `x`'s rule, for its edge to the step read. A `$settlement` read is also found by a step that
   * runs only after that step failed: `all_failed`, or `one_failed` over that step alone (D1).
   */
  private edgeSafe(x: number, settlement: boolean): boolean {
    if (this.ruleSafe(x)) return true;
    if (!settlement) return false;
    const rule = this.rules[x];
    return rule === 'all_failed' || (rule === 'one_failed' && this.depsOf[x]!.length === 1);
  }

  /**
   * Gap 2, unit (iv-a1): whether step `reader` runs only after step `t` failed — `trigger_rule:
   * all_failed` with `t` in its `depends_on`, or `one_failed` with `t` its only dependency. Every
   * write that fails a step records its error text in that write, so `$settlement.<t>.message` is
   * there for such a reader.
   */
  runsOnlyAfterFailureOf(reader: string, t: string): boolean {
    const x = this.position.get(reader);
    const target = this.position.get(t);
    if (x === undefined || target === undefined || !this.depsOf[x]!.includes(target)) return false;
    const rule = this.rules[x];
    return rule === 'all_failed' || (rule === 'one_failed' && this.depsOf[x]!.length === 1);
  }

  /** The one test, for the reader's own rule and the step a warning names (F7). */
  private safeStep(x: number, t: number, settlement: boolean): boolean {
    return this.depsOf[x]!.includes(t) ? this.edgeSafe(x, settlement) : this.ruleSafe(x);
  }
}

/** What one step records as its output, as far as its own definition says. */
function localShape(step: Obj, deps: readonly string[], saved: SavedFields): Shape {
  const kind = step['execution'];
  const gated =
    (kind === 'auto' || kind === 'agent') &&
    classifyStepTrust(kind as ExecutionMode, step['trust']) === 'gates';
  if (kind === 'agent') {
    const schemas = [step['input_schema'], step['output_schema']].filter(isObj);
    if (schemas.length === 0) return { kind: 'none', choice: gated };
    const exhaustion = step['validation_exhaustion'];
    // Gap 2, unit (iii): either trigger records `default_output` as written.
    const defaultOutput =
      isObj(exhaustion) &&
      (exhaustion['mode'] === 'default' || step['on_model_failure'] === 'default')
        ? exhaustion['default_output']
        : undefined;
    return { kind: 'schemas', schemas, defaultOutput, choice: gated };
  }
  if (kind === 'auto') {
    if (step['handler'] !== undefined || step['uses_service'] !== undefined) {
      return { kind: 'none', choice: gated };
    }
    // Gap 3, unit 3b: a `recall` step's output is its own too, never its dependency's.
    const block = step['recall'];
    if (block !== undefined) {
      if (!isRecallBlock(block)) return { kind: 'none', choice: gated };
      const { memory } = block;
      const fields = saved.get(memory);
      return {
        kind: 'lookup',
        schema: lookupSchemaOf(block),
        memory,
        saved: fields,
        choice: gated,
      };
    }
    // A bare step records its one dependency's output (run params with none, `{}` with several).
    if (deps.length === 0) return { kind: 'inherited', from: { kind: 'params' }, choice: gated };
    if (deps.length > 1) return { kind: 'inherited', from: { kind: 'empty' }, choice: gated };
    return { kind: 'inherited', from: { kind: 'step', step: deps[0]! }, choice: gated };
  }
  return { kind: 'none', choice: false };
}

/** One path's view: the reader, over the workflow's shared answers. */
class Context {
  constructor(
    private readonly index: PathIndex,
    private readonly reader: string,
    private readonly surface: PathSurface,
  ) {}

  isStep(name: string): boolean {
    return this.index.isStep(name);
  }

  /** Judges what follows a root: params, a step's output, a context entry, or the reader's own output. */
  dispatch(root: PathRoot, rest: readonly string[]): PathJudgement {
    switch (root.data) {
      case 'params':
        return this.judgeParams(rest);
      case 'step':
        return this.judgeStepPath(rest);
      case 'context_entry':
        return this.judgeContextEntry(rest);
      case 'self':
        return this.judgeSelf(rest);
    }
  }

  /**
   * Piece 3a-ii-a: `workflow.context.<name>`. The name is the text after `workflow.context.`, less a
   * final `.raw` — the renderer's own rule (`resolveWorkflowContextRef`), restated; names may hold
   * dots. `schema`, when not declared, is the entry the file loader adds from a `schema.json`.
   */
  private judgeContextEntry(rest: readonly string[]): PathJudgement {
    // An entry is a text, so a loop's one item of it is the entry itself.
    const at = rest.indexOf(LIST_ITEM);
    const written = at === -1 ? rest : rest.slice(0, at);
    const last = written[written.length - 1];
    const raw =
      last === 'raw' ||
      (last === 'path' && this.surface.readsRawOrPlace === true && written.length > 1);
    const name = (raw ? written.slice(0, -1) : written).join('.');
    const [, program] = /^(.+?)(?:\.(?:raw|path))?$/.exec(written.join('.')) ?? [];
    if (program !== undefined && this.index.programNames.includes(program))
      return never({ rule: 'is_a_program', name: program });
    const declared = name !== '' && this.index.contextNames.includes(name);
    if (this.surface.readsRawOrPlace === true && !raw && (declared || name === 'schema')) {
      return never({ rule: 'context_not_raw', fix: `workflow.context.${name}.raw` });
    }
    if (declared) return FOUND;
    if (name === 'schema') return { verdict: 'not_checked', why: 'added_from_file' };
    const didYouMean = name !== '' ? closestKey(name, this.index.contextNames) : undefined;
    return never({
      rule: 'no_context_entry',
      name,
      ...(didYouMean !== undefined ? { didYouMean } : {}),
    });
  }

  /**
   * Piece 3a-ii-a: `display`'s bare names, read in the reader's own output. A first word `context`,
   * `run` or `workflow` the answer does not declare is another root, which `display` never reads.
   * The gate's `choice` is not in the output `display` reads, so it is judged as any other field.
   */
  private judgeSelf(rest: readonly string[]): PathJudgement {
    const first = rest[0]!;
    if (FOREIGN_ROOTS.includes(first) && !this.index.declaresTop(this.reader, first)) {
      const fix =
        first === 'context' && rest[1] === 'resources' && rest[2] === this.reader && rest.length > 3
          ? rest.slice(3).join('.')
          : undefined;
      return never({ rule: 'bad_root', ...(fix !== undefined ? { fix } : {}) });
    }
    const field = this.judgeShape(this.reader, rest, true);
    if (field.kind === 'never') return never(field.cause);
    if (field.kind === 'not_checked') {
      const { why, cause } = field;
      return { verdict: 'not_checked', why, ...(cause !== undefined ? { stepCause: cause } : {}) };
    }
    if (field.kind === 'absent') return { verdict: 'may_be_absent', cause: field.cause };
    return FOUND;
  }

  judgeParams(rest: readonly string[]): PathJudgement {
    if (rest.length === 0) return FOUND;
    const field = this.judgeParamFields(rest);
    if (field.kind === 'never') return never(field.cause);
    if (field.kind === 'not_checked') return { verdict: 'not_checked', why: field.why };
    if (field.kind === 'absent') return { verdict: 'may_be_absent', cause: field.cause };
    return FOUND;
  }

  private judgeParamFields(rest: readonly string[]): FieldJudgement {
    const schema = this.index.paramsSchema;
    if (!isObj(schema)) return { kind: 'not_checked', why: 'no_params_schema' };
    // The run's params may be a list (CLI `--params`, AA-AUC1U-11): the top level follows the rule
    // for a level that can hold one.
    const walk = walkSchema(schema, rest, true);
    if (walk.kind === 'not_a_list') {
      return { kind: 'never', cause: { rule: 'not_a_list', types: walk.types } };
    }
    if (walk.kind === 'closed_miss') {
      // The parameter named is the path below `run.params` down to the missing field.
      const param = withoutItems(rest.slice(0, walk.index + 1).join('.'));
      return {
        kind: 'never',
        cause: {
          rule: 'no_param',
          param,
          ...(walk.didYouMean !== undefined ? { didYouMean: walk.didYouMean } : {}),
        },
      };
    }
    if (walk.kind === 'open_miss') {
      return {
        kind: 'absent',
        cause: {
          rule: 'undeclared_param',
          ...(walk.didYouMean !== undefined ? { didYouMean: walk.didYouMean } : {}),
        },
      };
    }
    return walk.cause !== undefined ? { kind: 'absent', cause: walk.cause } : { kind: 'found' };
  }

  /** `<s>.<fields…>` under the step root (`context.resources.` for `input_map`). */
  judgeStepPath(rest: readonly string[]): PathJudgement {
    if (rest.length === 0) return FOUND;
    const s = rest[0]!;

    // `$settlement.<t>.<field>`: `<t>` is judged as a step name, then only its four fields exist.
    if (s === SETTLEMENT) {
      if (rest.length === 1) return FOUND;
      const t = rest[1]!;
      if (!this.isStep(t)) return this.noStep(t);
      // The reading step's own entry: there only once it is settled, after its gate is answered.
      if (t === this.reader && this.surface.readsOwnOutput === true) {
        return never({ rule: 'own_settlement', step: t });
      }
      const fields = rest.slice(2);
      if (fields.length > 0 && fields[0] !== LIST_ITEM && !SETTLEMENT_FIELDS.includes(fields[0]!)) {
        const didYouMean = closestKey(fields[0]!, SETTLEMENT_FIELDS);
        return never({
          rule: 'no_settlement_field',
          step: t,
          field: fields[0]!,
          ...(didYouMean !== undefined ? { didYouMean } : {}),
        });
      }
      const stepCause = this.index.stepCause(this.reader, t, true);
      if (stepCause !== undefined) return { verdict: 'may_be_absent', cause: stepCause };
      // Gap 2, unit (ii-a): set only on a model failure's settle, so never judged found.
      if (fields[0] === 'failure_kind') {
        return { verdict: 'may_be_absent', cause: { rule: 'model_failure_only', step: t } };
      }
      // Gap 2, unit (iv-a1): set on a failed step (or a model-failure default), so found only for a
      // reader that runs after that step failed and never otherwise.
      if (fields[0] === 'message' && !this.index.runsOnlyAfterFailureOf(this.reader, t)) {
        return { verdict: 'may_be_absent', cause: { rule: 'failure_only', step: t } };
      }
      return FOUND;
    }

    if (!this.isStep(s)) return this.noStep(s);
    const fields = rest.slice(1);
    // Piece 3a-ii-a: on a surface read once the step's work is done, the step's own output is there
    // (no step cause), but its gate's `choice` is not, unless its own answer declares one.
    const own = s === this.reader && this.surface.readsOwnOutput === true;
    // Gap 3, unit 1b-i: a gated step's own `choice`, on a surface read once its gate is answered.
    if (
      own &&
      fields[0] === 'choice' &&
      this.surface.readsOwnChoice === true &&
      this.index.opensGate(s)
    ) {
      return FOUND;
    }
    // Correction 1: only a step whose own answer schema is declared (an agent step) is judged so; a
    // bare step's own `choice` follows its chain and a handler step's declares no shape, as their
    // other own fields do.
    if (
      own &&
      fields[0] === 'choice' &&
      ['schemas', 'lookup'].includes(this.index.shapeOf(s).kind) &&
      !this.index.declaresTop(s, 'choice')
    ) {
      return never({ rule: 'own_choice', step: s });
    }
    const field: FieldJudgement =
      fields.length === 0 ? { kind: 'found' } : this.judgeShape(s, fields, own);
    if (field.kind === 'never') return never(field.cause);
    // An item is read only once its list is there, so its step has run.
    const stepCause =
      own || fields.includes(LIST_ITEM) ? undefined : this.index.stepCause(this.reader, s, false);
    if (field.kind === 'not_checked') {
      const cause = stepCause ?? field.cause;
      return {
        verdict: 'not_checked',
        why: field.why,
        ...(cause !== undefined ? { stepCause: cause } : {}),
      };
    }
    // Memory unit 5: a field no step saves is the mistake to name, unless the lookup runs only later.
    if (
      field.kind === 'absent' &&
      field.cause.rule === 'not_saved' &&
      stepCause?.rule !== 'runs_after'
    ) {
      return { verdict: 'may_be_absent', cause: field.cause };
    }
    if (stepCause !== undefined) return { verdict: 'may_be_absent', cause: stepCause };
    if (field.kind === 'absent') return { verdict: 'may_be_absent', cause: field.cause };
    return FOUND;
  }

  private noStep(name: string): PathJudgement {
    const didYouMean = closestKey(name, this.index.names);
    return never({
      rule: 'no_step',
      step: name,
      ...(didYouMean !== undefined ? { didYouMean } : {}),
    });
  }

  /**
   * Judges `fields` against step `s`'s output. A bare step's output is followed down its chain of
   * single dependencies by a loop, to the step that declares it; a chain that comes back to a step
   * already walked (a cycle, refused at load) declares nothing.
   */
  private judgeShape(s: string, fields: readonly string[], ownRead = false): FieldJudgement {
    const walked = new Set<string>([s]);
    let shape = this.index.shapeOf(s);
    let bare = false;
    let inner: FieldJudgement;
    for (;;) {
      // A gated step's evidence carries `choice` once its gate is answered (AA-AUU1-03). Only on the
      // step read: a bare step copies its dependency's own entry, not the gate's answer (piece 2a,
      // AA-AU2A-24), so `choice` is never found through a bare step's chain.
      // Piece 3a-ii-a: not for the reading step's own output, which its gate's answer is not yet in.
      if (!ownRead && !bare && shape.choice && fields[0] === 'choice') return { kind: 'found' };
      if (shape.kind === 'none') {
        inner = { kind: 'not_checked', why: 'producer_declares_no_shape' };
        break;
      }
      if (shape.kind === 'schemas') {
        inner = judgeAnswer(s, shape, fields);
        break;
      }
      if (shape.kind === 'lookup') {
        inner = judgeLookup(s, shape, fields);
        break;
      }
      // A bare step: what it records may come from a caller, so nothing is refused, only warned.
      bare = true;
      const from = shape.from;
      if (from.kind === 'empty') {
        inner = { kind: 'absent', cause: { rule: 'undeclared_field', step: s } };
        break;
      }
      if (from.kind === 'params') {
        const params = this.judgeParamFields(fields);
        inner =
          params.kind === 'absent' && params.cause.rule === 'undeclared_param'
            ? {
                kind: 'absent',
                cause: {
                  rule: 'undeclared_field',
                  step: s,
                  ...(params.cause.didYouMean !== undefined
                    ? { didYouMean: params.cause.didYouMean }
                    : {}),
                },
              }
            : params;
        break;
      }
      if (walked.has(from.step)) {
        inner = { kind: 'not_checked', why: 'producer_declares_no_shape' };
        break;
      }
      walked.add(from.step);
      shape = this.index.shapeOf(from.step);
    }
    if (!bare) return inner;
    if (
      inner.kind === 'never' ||
      (inner.kind === 'absent' && inner.cause.rule === 'undeclared_field')
    ) {
      // Piece 3a-ii-a: the closest name the producer declares, when the miss gave one.
      const near =
        inner.kind === 'never'
          ? 'didYouMean' in inner.cause
            ? inner.cause.didYouMean
            : undefined
          : 'didYouMean' in inner.cause
            ? inner.cause.didYouMean
            : undefined;
      return {
        kind: 'absent',
        cause: {
          rule: 'undeclared_field',
          step: s,
          ...(near !== undefined ? { didYouMean: near } : {}),
        },
      };
    }
    return inner;
  }
}

/**
 * Memory unit 5: what a lookup returns, walked as an agent step's answer is. Below `items.<n>.value` the
 * steps that save the memory say what is there: only the field's own name is judged, and when one of
 * them doesn't say, not even that.
 */
function judgeLookup(
  s: string,
  { schema, memory, saved }: Extract<Shape, { kind: 'lookup' }>,
  fields: readonly string[],
): FieldJudgement {
  const field = fields[0] === 'items' && fields[2] === 'value' ? fields[3] : undefined;
  const inValue = field !== undefined && field !== LIST_ITEM;
  const walk = walkSchema(schema, inValue ? fields.slice(0, 3) : fields, false);
  if (walk.kind === 'not_a_list') {
    return { kind: 'never', cause: { rule: 'not_a_list', types: walk.types, lookup: true } };
  }
  if (walk.kind === 'closed_miss') {
    const { names, didYouMean } = walk;
    return {
      kind: 'never',
      cause: {
        rule: 'no_field',
        step: s,
        field: walk.field,
        lookup: names,
        ...(didYouMean !== undefined ? { didYouMean } : {}),
      },
    };
  }
  if (walk.kind === 'open_miss') {
    return { kind: 'absent', cause: { rule: 'undeclared_field', step: s } };
  }
  const cause: AbsentCause | undefined =
    walk.cause?.rule === 'optional'
      ? { ...walk.cause, has: lookupHas(walk.cause.field) }
      : walk.cause;
  if (inValue && saved !== undefined && !saved.includes(field)) {
    const didYouMean = closestKey(field, saved);
    return {
      kind: 'absent',
      cause: {
        rule: 'not_saved',
        field,
        memory,
        saved,
        ...(didYouMean !== undefined ? { didYouMean } : {}),
      },
    };
  }
  if (inValue && (saved === undefined || fields.length > 4)) {
    const why = 'producer_declares_no_shape';
    return { kind: 'not_checked', why, ...(cause !== undefined ? { cause } : {}) };
  }
  return cause !== undefined ? { kind: 'absent', cause } : { kind: 'found' };
}

/** An agent step's answer: it fits every declared schema; a default answer may carry more. */
function judgeAnswer(
  s: string,
  shape: Extract<Shape, { kind: 'schemas' }>,
  fields: readonly string[],
): FieldJudgement {
  // An agent answer is always a record (AA-AUC1U-11): its top level never holds a list.
  const walks = shape.schemas.map((schema) => walkSchema(schema, fields, false));
  // The answer fits every schema, so one that rules a list out settles it.
  for (const walk of walks) {
    if (walk.kind === 'not_a_list') {
      return { kind: 'never', cause: { rule: 'not_a_list', types: walk.types } };
    }
  }
  const refused = walks.find(
    (w): w is Extract<Walk, { kind: 'closed_miss' }> => w.kind === 'closed_miss',
  );
  if (refused !== undefined) {
    // With `validation_exhaustion.mode: default` or `on_model_failure: default` (gap 2, unit (iii))
    // the step can record `default_output` as written,
    // which the loader proves against `output_schema` alone (AA-AUU1-02, -21): a path it holds is
    // at most absent, never refused.
    if (resolvesIn(shape.defaultOutput, fields)) {
      return { kind: 'absent', cause: { rule: 'default_only', field: refused.field } };
    }
    return {
      kind: 'never',
      cause: {
        rule: 'no_field',
        step: s,
        field: refused.field,
        ...(refused.didYouMean !== undefined ? { didYouMean: refused.didYouMean } : {}),
      },
    };
  }
  const declared = walks.filter(
    (w): w is Extract<Walk, { kind: 'declared' }> => w.kind === 'declared',
  );
  if (declared.length === 0) {
    const near = walks.find(
      (w): w is Extract<Walk, { kind: 'open_miss' }> =>
        w.kind === 'open_miss' && w.didYouMean !== undefined,
    );
    return {
      kind: 'absent',
      cause: {
        rule: 'undeclared_field',
        step: s,
        ...(near?.didYouMean !== undefined ? { didYouMean: near.didYouMean } : {}),
      },
    };
  }
  // The answer fits every schema: one that declares the field as always there settles it.
  if (declared.some((w) => w.cause === undefined)) return { kind: 'found' };
  return { kind: 'absent', cause: declared[0]!.cause! };
}

/**
 * Walks one JSON Schema down `fields`, level by level. A level is closed only when it says
 * `additionalProperties: false` and uses none of the keywords that can let other fields in; a miss
 * is refused only at a closed level whose every level above declared its segment (each segment
 * walked here was declared, or stepped into an array's `items`). Nothing below a scalar is judged.
 *
 * Correction 1 (N1): a closed level that can also hold a list — no `type`, or `array` beside another
 * type — may find a value at a position or at `length`, so those are at most absent there; any other
 * miss is still refused. `topCanBeList` is false for an agent's answer, whose top is a record.
 */
function walkSchema(root: Obj, fields: readonly string[], topCanBeList: boolean): Walk {
  let level: unknown = root;
  let cause: AbsentCause | undefined;
  for (const [index, field] of fields.entries()) {
    if (!isObj(level)) return { kind: 'open_miss', field };
    if (field === LIST_ITEM) {
      const types = typesOf(level);
      if (types !== undefined && types.length > 0) {
        if (!types.includes('array') && !types.includes('null')) {
          return { kind: 'not_a_list', types };
        }
      }
      level = level['items'];
      cause = undefined;
      continue;
    }
    if (isScalarLevel(level)) break;
    if (isArrayLevel(level)) {
      if (field === 'length') break;
      if (WHOLE_NUMBER.test(field)) {
        cause ??= { rule: 'list_position', position: field };
        level = level['items'];
        continue;
      }
      return { kind: 'open_miss', field };
    }
    const properties = isObj(level['properties']) ? level['properties'] : undefined;
    if (properties !== undefined && Object.prototype.hasOwnProperty.call(properties, field)) {
      const required = level['required'];
      if (!(Array.isArray(required) && required.includes(field))) {
        cause ??= { rule: 'optional', field };
      }
      level = properties[field];
      continue;
    }
    if (isClosedLevel(level)) {
      if ((index > 0 || topCanBeList) && canHoldList(level)) {
        if (WHOLE_NUMBER.test(field)) {
          cause ??= { rule: 'list_position', position: field };
          level = level['items'];
          continue;
        }
        if (field === 'length') return { kind: 'open_miss', field };
      }
      const names = properties !== undefined ? Object.keys(properties) : [];
      const didYouMean = closestKey(field, names);
      return {
        kind: 'closed_miss',
        field,
        index,
        names,
        ...(didYouMean !== undefined ? { didYouMean } : {}),
      };
    }
    // Piece 3a-ii-a: an open level's miss, with the closest name the level declares.
    const nearest =
      properties !== undefined ? closestKey(field, Object.keys(properties)) : undefined;
    return { kind: 'open_miss', field, ...(nearest !== undefined ? { didYouMean: nearest } : {}) };
  }
  return cause !== undefined ? { kind: 'declared', cause } : { kind: 'declared' };
}

function typesOf(level: Obj): string[] | undefined {
  const t = level['type'];
  if (typeof t === 'string') return [t];
  if (Array.isArray(t) && t.every((x) => typeof x === 'string')) return t as string[];
  return undefined;
}

function isScalarLevel(level: Obj): boolean {
  const types = typesOf(level);
  return types !== undefined && types.length > 0 && types.every((t) => SCALAR_TYPES.has(t));
}

function isArrayLevel(level: Obj): boolean {
  const types = typesOf(level)?.filter((t) => t !== 'null');
  return types !== undefined && types.length > 0 && types.every((t) => t === 'array');
}

/** A level that may be a list as well as something else: no `type`, or `array` beside another type. */
function canHoldList(level: Obj): boolean {
  const types = typesOf(level);
  return (
    types === undefined ||
    (types.includes('array') && types.some((t) => t !== 'array' && t !== 'null'))
  );
}

/**
 * A level is closed when it says `additionalProperties: false` and uses none of the keywords that can
 * let other fields in. Exported as the one rule for "closed" (fix 1, piece 2b reads it for a
 * webhook's `params_schema`).
 */
export function isClosedLevel(level: Obj): boolean {
  return (
    level['additionalProperties'] === false &&
    OPENING_KEYWORDS.every((k) => !Object.prototype.hasOwnProperty.call(level, k))
  );
}

/** Does `fields` find a value in `value`, walked as the engine walks a path (`resolvePath`)? */
function resolvesIn(value: unknown, fields: readonly string[]): boolean {
  if (value === undefined) return false;
  let current: unknown = value;
  for (const field of fields) {
    if (typeof current !== 'object' || current === null) return false;
    current = (current as Obj)[field];
  }
  return current !== undefined;
}
