// template-paths.ts — fix 1, piece 3a-ii-a: every `{{ … }}` path in an approval question
// (`gate.message`) and in a step's `display`, judged against what the workflow declares through the
// shared resolver (`path-resolver.ts`), and the words the author reads. Piece 3a-ii-b: and in a
// step's `prompt` and its `instructions`.
//
// Three loader warning codes carry the findings, in the #169 channel:
//   TEMPLATE_PATH_UNRESOLVABLE (policy 'error') — a path that can never be found, in any field;
//   TEMPLATE_PATH_NO_DEFAULT (policy 'error') — a path in an approval question that may be missing,
//     which `| default` does not fill (#648 C1);
//   TEMPLATE_PATH_UNCERTAIN (policy 'warn') — a path in `display`, a prompt or step instructions
//     that may be missing (prompts stay lenient, #648 D3-3).
// validate, register and watch refuse the two error codes; every running surface prints all three
// and goes on. A path into data the workflow declares no shape for, or a context entry only a file
// adds, is listed as not checked (`surface: 'template'`).
//
// The fields judged are `gate.message` on a step whose trust opens a gate, and `display` on the
// kinds that render it (a gated auto step, an agent step); `prompt` on an auto or agent step, and
// `instructions` on a step whose trust opens a gate (a gateless step's are passed on raw). In a
// prompt or instructions a placeholder is judged only when it starts with Realm's own roots
// (`context`, `run`, `workflow`) or with a wrong start naming a step of the workflow
// (`startsWithStepName`); any other is text for the model. A placeholder piece 3a-i reports (an
// unknown filter, an argument no value accepts) gets nothing here, nor does a field that is not
// text. Whether `| default` fills a missing value is the renderer's own filter code's answer: the
// placeholder's filters run in order on a missing value (`applyFilter`, `'stored'`), as
// `renderTemplate` and `display` run them, never a rule about filter names.
import { applyFilter, holdsFailureMessages } from '../engine/render-template.js';
import { isGateTrust } from '../types/workflow-definition.js';
import { capText } from '../utils/redaction.js';
import { resolveSeverity, type LoaderWarning, type WarningCode } from './diagnostics.js';
import type { LeafFindings } from './input-map-paths.js';
import { absentWhy, noOtherFields, notSavedWords, programWords } from './path-reasons.js';
import {
  DISPLAY_SURFACE,
  GATE_MESSAGE_SURFACE,
  LIST_ITEM,
  PROMPT_SURFACE,
  resolveReference,
  withoutItems,
  type AbsentCause,
  type NeverCause,
  type PathIndex,
} from './path-resolver.js';
import type { SourcePosition } from './source-positions.js';
import { typeWord } from './template-check.js';
import { fieldLeaves } from './template-leaves.js';

/** A field whose paths this piece judges. */
export type TemplateField = 'gate.message' | 'prompt' | 'instructions' | 'display';

/** What a tag does with what it reads, or the finding its reader already has. */
export type TagUse =
  /** A loop's list; `orElse`: the loop has an `{% else %}`, which stands for a missing one. */
  | { of: 'list'; orElse: boolean }
  /** A name of a condition, or a field of a list filter: missing is an answer, never a finding. */
  | { of: 'condition' }
  | { of: 'filter'; name: string }
  /** A name that keeps its block from running. */
  | { of: 'block' }
  /** In `display`, a bare word a condition compares with: a field, or a text without quotes. */
  | { of: 'word' }
  | { of: 'fault'; code: WarningCode; text: string; didYouMean?: string };

/** One placeholder of one judged field, or one thing a tag of it reads. */
export interface TemplateLeaf {
  step: string;
  field: TemplateField;
  /** The placeholder's inside, trimmed; for a tag, the tag as written. */
  expr: string;
  /** Its path as written, before the first filter. */
  path: string;
  filters: ReadonlyArray<{ name: string; args: string[]; quoted: boolean[] }>;
  /** Text loops: the path to judge, an item's name standing for the item of its list. */
  read?: string;
  /** Text loops: an `if` around it has tested that its path is there. */
  guarded?: boolean;
  /** Absent: a placeholder. */
  use?: TagUse;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Every placeholder and tag judged, in the steps' file order, each step's fields in 3a-i's order
 * (`gate.message`, `prompt`, `instructions`, `display`). A placeholder piece 3a-i reports, a field
 * that is not text, and text for the model in a prompt or instructions, are left out.
 */
export function templateLeaves(stepsRaw: unknown): TemplateLeaf[] {
  const leaves: TemplateLeaf[] = [];
  if (!isObj(stepsRaw)) return leaves;
  for (const [step, raw] of Object.entries(stepsRaw)) {
    if (!isObj(raw)) continue;
    const kind = raw['execution'];
    if (kind !== 'auto' && kind !== 'agent') continue;
    const gated = isGateTrust(raw['trust']);
    const fields: Array<[TemplateField, unknown]> = [];
    const gate = raw['gate'];
    if (gated && isObj(gate)) fields.push(['gate.message', gate['message']]);
    fields.push(['prompt', raw['prompt']]);
    if (gated) fields.push(['instructions', raw['instructions']]);
    if (kind === 'agent' || gated) fields.push(['display', raw['display']]);
    for (const [field, value] of fields) {
      if (typeof value !== 'string') continue;
      leaves.push(...fieldLeaves(step, field, value, stepsRaw));
    }
  }
  return leaves;
}

/**
 * Whether the placeholder's filters, run in order on a missing value, give a value: every filter
 * succeeds and the result is not `undefined` or `null`. Only `default` accepts a missing value, and
 * the filters after it must take its value: a bare number or true/false keeps its type (the one
 * parse's quote flags, as the renderer reads them).
 */
function filledByDefault(filters: TemplateLeaf['filters']): boolean {
  if (filters.length === 0) return false;
  let value: unknown = undefined;
  for (const filter of filters) {
    let result: ReturnType<typeof applyFilter>;
    try {
      result = applyFilter(value, filter.name, filter.args, 'stored', filter.quoted);
    } catch {
      return false;
    }
    if (!result.ok) return false;
    value = result.value;
  }
  return value !== undefined && value !== null;
}

/** What a run does with a placeholder that finds nothing, by the placeholder's form. */
export const CONSEQUENCE: Record<TemplateField, Record<'none' | 'default' | 'other', string>> = {
  'gate.message': {
    none: 'the gate does not open, and the run stays open with the step not done',
    default: "the question always shows what '| default' gives",
    other: 'the question shows the placeholder as written',
  },
  prompt: {
    none: 'the model is sent the placeholder as written',
    default: "the prompt always shows what '| default' gives",
    other: 'the model is sent the placeholder as written',
  },
  instructions: {
    none: 'the instructions show the placeholder as written',
    default: "the instructions always show what '| default' gives",
    other: 'the instructions show the placeholder as written',
  },
  display: {
    none: 'the placeholder is shown as nothing',
    default: "the placeholder always shows what '| default' gives",
    other: 'the placeholder is shown as nothing',
  },
};

const READS = "'context.resources.<step>.', 'run.params.' and 'workflow.context.<name>'";
const ROOT_REASON: Record<TemplateField, string> = {
  'gate.message': `an approval question reads only ${READS}`,
  prompt: `a prompt reads only ${READS}`,
  instructions: `step instructions read only ${READS}`,
  display: "display reads only the names of the step's own answer",
};

/** Piece 3a-ii-b: when the field is read, for the reasons and the may-be-missing words. */
const WHEN_READ: Record<TemplateField, string> = {
  'gate.message': ' when the gate opens',
  prompt: ' when the prompt is sent',
  instructions: ' when the gate opens',
  display: '',
};

/** The field's surface: instructions read what an approval question reads (the gate's root). */
const SURFACE = {
  'gate.message': GATE_MESSAGE_SURFACE,
  prompt: PROMPT_SURFACE,
  instructions: GATE_MESSAGE_SURFACE,
  display: DISPLAY_SURFACE,
} as const;

/** What a run does with a block it cannot run. */
export const BLOCK_LEFT: Record<TemplateField, string> = {
  'gate.message': 'the gate does not open, and the run stays open with the step not done',
  prompt: 'the model is sent the block as written',
  instructions: 'the instructions show the block as written',
  display: "nothing is shown in the block's place",
};

const DEFAULT_FIX =
  "Add '| default: <value>' as its first filter, keeping after it only filters that take that value";
const NOT_FILLED =
  "The filters after '| default' give nothing from its value, so its default is never shown.";

/**
 * Judges one placeholder over the workflow's shared index; `positionOf` resolves a key's place in
 * the source.
 */
export function judgeTemplateLeaf(
  index: PathIndex,
  leaf: TemplateLeaf,
  positionOf: (segments: readonly string[]) => SourcePosition | undefined,
): LeafFindings {
  const { use } = leaf;
  if (use?.of === 'fault') {
    const text = `Step '${capText(leaf.step)}': ${leaf.field} ${use.text}`;
    return { warning: mint(leaf, { ...use, text }, positionOf) };
  }
  const judge = (path: string) => resolveReference(path, SURFACE[leaf.field], leaf.step, index);
  const read = leaf.read ?? leaf.path;
  // Text loops: an item's path says something only where its list is found, or its shape is not
  // known; a list that is wrong or may be missing gets the finding of its own loop's tag.
  const segments = read.split('.');
  const item = segments.lastIndexOf(LIST_ITEM);
  if (item !== -1) {
    const list = judge(segments.slice(0, item + 1).join('.'));
    if (list.verdict === 'never' || list.verdict === 'may_be_absent') return {};
  }
  const judgement = judge(read);
  if (use?.of === 'word') {
    const undeclared =
      judgement.verdict === 'never' ||
      (judgement.verdict === 'may_be_absent' && judgement.cause.rule === 'undeclared_field');
    if (!undeclared) return {};
    const word = capText(leaf.path);
    const text =
      `${opening(leaf)}: step '${capText(leaf.step)}' declares no field '${word}', so the run ` +
      `finds nothing there to compare with. For the text, write '${word}' in quotes.`;
    return { warning: mint(leaf, { code: 'TEMPLATE_BLOCK_INVALID', text }, positionOf) };
  }
  const filled =
    use === undefined ? filledByDefault(leaf.filters) : use.of === 'list' && use.orElse;
  const form = leaf.filters.length === 0 ? 'none' : filled ? 'default' : 'other';
  const findings: LeafFindings = {};

  // What the run does when the path finds nothing.
  const consequence =
    use === undefined
      ? CONSEQUENCE[leaf.field][form]
      : use.of === 'condition'
        ? 'the condition reads it as missing on every run'
        : use.of === 'filter'
          ? `'${use.name}' finds it in no item`
          : use.of === 'list' && use.orElse
            ? "the loop prints its '{% else %}' part"
            : BLOCK_LEFT[leaf.field];
  let finding: Finding | undefined;
  const never = (reason: Reason): void => {
    finding = {
      code: 'TEMPLATE_PATH_UNRESOLVABLE',
      text:
        `${opening(leaf)}, which can never be found: ${reason.text}, so ${consequence}.` +
        (reason.fix !== undefined ? ` Write it as '${capText(reason.fix)}'.` : ''),
      ...(reason.didYouMean !== undefined ? { didYouMean: reason.didYouMean } : {}),
    };
  };
  const mayBeMissing = (cause: AbsentCause): void => {
    if (cause.rule === 'runs_after') {
      // Piece 3a-ii-b: a prompt never finds its own step's output (no evidence entry yet, or a
      // failed attempt's `output: {}`).
      never({
        text:
          leaf.field === 'prompt' && cause.step === leaf.step
            ? "this step's own output is not there when its prompt is sent"
            : runsAfterReason(cause.step, leaf.field),
      });
      return;
    }
    // Only a placeholder and a loop's list ask for a value; an `if` around either asked first.
    const asks = !filled && leaf.guarded !== true && (use === undefined || use.of === 'list');
    if (cause.rule === 'not_saved') {
      const words = notSavedWords(
        `Step '${capText(leaf.step)}': ${leaf.field}`,
        cause,
        leaf.guarded === true && !filled
          ? "the part inside its '{% if %}' is left out"
          : use?.of === 'filter'
            ? `'${use.name}' finds nothing there`
            : consequence.replace(' always', '').replace(' on every run', ''),
      );
      // The one refusal: a question that needs a value nothing saves would not open.
      const refused = asks && leaf.field === 'gate.message';
      finding = { ...words, ...(refused ? { code: 'TEMPLATE_PATH_NO_DEFAULT' } : {}), said: true };
      return;
    }
    if (!asks) return;
    const words = absentWords(cause);
    let fix = leaf.filters[0]?.name === 'default' ? NOT_FILLED : words.fix;
    if (use !== undefined && fix !== undefined) {
      fix = fix.replace(
        DEFAULT_FIX,
        `Add an '{% else %}' part to the loop, or put it inside '{% if ${capText(leaf.path)} %}'`,
      );
    }
    finding = {
      code: leaf.field === 'gate.message' ? 'TEMPLATE_PATH_NO_DEFAULT' : 'TEMPLATE_PATH_UNCERTAIN',
      text:
        `${opening(leaf)}, which may be missing${WHEN_READ[leaf.field]} (${words.why}), so then ` +
        `${consequence}.` +
        (fix !== undefined ? ` ${fix}` : ''),
      ...(words.didYouMean !== undefined ? { didYouMean: words.didYouMean } : {}),
    };
  };

  // A list is asked for its item too: the schema may rule a list out.
  const listed = use?.of === 'list' ? judge(`${read}.${LIST_ITEM}`) : undefined;
  if (listed?.verdict === 'never' && listed.cause.rule === 'not_a_list') {
    finding = {
      code: 'TEMPLATE_BLOCK_INVALID',
      text:
        `${opening(leaf)}, but ${listed.cause.lookup === true ? 'in a lookup' : 'the schema says'} ` +
        `it is ${listed.cause.types.map(typeName).join(' or ')}, so it can never be a list, and a loop ` +
        `needs a list: the loop would run once, with the whole value as its item.`,
    };
  } else if (judgement.verdict === 'never') {
    never(neverReason(judgement.cause, leaf.field));
  } else if (judgement.verdict === 'may_be_absent') {
    mayBeMissing(judgement.cause);
  } else if (judgement.verdict === 'not_checked') {
    findings.notChecked = {
      surface: 'template',
      step: leaf.step,
      key: leaf.field,
      path: leaf.path,
      why: judgement.why,
    };
    if (judgement.stepCause !== undefined) mayBeMissing(judgement.stepCause);
  }
  // Gap 2, unit (iv-a1), Words 5: a failure message put into a prompt or instructions, unless the
  // loader refuses the placeholder.
  if (
    (leaf.field === 'prompt' || leaf.field === 'instructions') &&
    use === undefined &&
    holdsFailureMessages(withoutItems(read)) &&
    (finding === undefined || resolveSeverity(finding.code) !== 'error')
  ) {
    findings.note = {
      step: leaf.step,
      placement: leaf.field,
      reads: leaf.path,
      message:
        `Step '${capText(leaf.step)}' puts a failure message (\`${capText(leaf.path)}\`) into its ` +
        `${leaf.field}: the text is the failure's own (a provider's, a handler's, an adapter's or ` +
        `Realm's own), so it can carry anything the failed request echoed back.`,
    };
  }
  if (finding !== undefined) findings.warning = mint(leaf, finding, positionOf);
  return findings;
}

interface Finding {
  code: WarningCode;
  text: string;
  didYouMean?: string;
  /** The text has its did-you-mean already. */
  said?: true;
}

/** A finding as the loader's warning, placed at the field's key line, else the step's. */
function mint(
  leaf: TemplateLeaf,
  finding: Finding,
  positionOf: (segments: readonly string[]) => SourcePosition | undefined,
): LoaderWarning {
  // The field's key line, else the step's: the loader's two-rung cite (#420).
  const keyPos = positionOf([
    'steps',
    leaf.step,
    ...(leaf.field === 'gate.message' ? ['gate', 'message'] : [leaf.field]),
  ]);
  const stepLine = positionOf(['steps', leaf.step])?.line;
  const at =
    keyPos !== undefined
      ? ` (line ${keyPos.line})`
      : stepLine !== undefined
        ? ` (step at line ${stepLine})`
        : '';
  const out: LoaderWarning = {
    code: finding.code,
    severity: resolveSeverity(finding.code),
    message:
      finding.text +
      (finding.didYouMean !== undefined && finding.said !== true
        ? ` Did you mean '${capText(finding.didYouMean)}'?`
        : '') +
      at,
    scope: 'step',
    step: leaf.step,
    key: leaf.field,
  };
  if (finding.didYouMean !== undefined) out.did_you_mean = finding.didYouMean;
  if (keyPos !== undefined) {
    out.line = keyPos.line;
    out.column = keyPos.column;
    out.endLine = keyPos.endLine;
    out.endColumn = keyPos.endColumn;
  }
  return out;
}

/** A schema type as the words say it. */
const typeName = (type: string): string =>
  type === 'string' ? 'text' : typeWord(type === 'object' ? {} : type === 'boolean' ? true : 0);

/** The finding's opening, every part bounded. */
function opening(leaf: TemplateLeaf): string {
  const written = leaf.use === undefined ? `{{ ${capText(leaf.expr)} }}` : capText(leaf.expr);
  return `Step '${capText(leaf.step)}': ${leaf.field} reads '${capText(leaf.path)}' in '${written}'`;
}

interface Reason {
  text: string;
  fix?: string;
  didYouMean?: string;
}

function runsAfterReason(step: string, field: TemplateField): string {
  return (
    `step '${capText(step)}' runs after this one, so its output is not there` +
    (field === 'prompt' ? ' when the prompt is sent' : ' when the gate opens')
  );
}

/** Item 1's reasons, by the resolver's never rows, worded as unit 1 and piece 2a word them. */
function neverReason(cause: NeverCause, field: TemplateField): Reason {
  const dym =
    'didYouMean' in cause && cause.didYouMean !== undefined ? { didYouMean: cause.didYouMean } : {};
  switch (cause.rule) {
    case 'bad_start':
    case 'bad_root':
    case 'template':
      return { text: ROOT_REASON[field], ...(cause.fix !== undefined ? { fix: cause.fix } : {}) };
    case 'no_step':
      return { text: `the workflow has no step '${capText(cause.step)}'`, ...dym };
    case 'no_field':
      return {
        text:
          `step '${capText(cause.step)}' has no field '${capText(cause.field)}' there, ` +
          noOtherFields(cause),
        ...dym,
      };
    case 'no_settlement_field':
      return {
        text:
          `'$settlement.${capText(cause.step)}' holds only 'failed', 'settled_by_default', ` +
          `'validation_rejections', 'failure_kind' and 'message'`,
        ...dym,
      };
    case 'no_param':
      return {
        text: `params_schema has no parameter '${capText(cause.param)}' and allows no others`,
        ...dym,
      };
    case 'own_settlement':
      return {
        text:
          `'$settlement.${capText(cause.step)}' is there only once the step is settled, after its ` +
          `gate is answered`,
      };
    case 'own_choice':
      return {
        text: `'choice' is the answer to this question, so it is not there when the gate opens`,
      };
    // Asked of a loop's list only, which words it itself; a template reads an entry with or without
    // `.raw`.
    case 'not_a_list':
    case 'context_not_raw':
      return { text: 'it is not a list' };
    case 'is_a_program':
      return { text: programWords(cause.name) };
    case 'no_context_entry':
      return cause.name === ''
        ? { text: `'workflow.context' must be followed by the name of a workflow_context entry` }
        : { text: `workflow_context declares no entry '${capText(cause.name)}'`, ...dym };
  }
}

/** Item 3's `<why>`, its fix where it has one, and its did-you-mean. */
function absentWords(cause: Exclude<AbsentCause, { rule: 'runs_after' | 'not_saved' }>): {
  why: string;
  fix?: string;
  didYouMean?: string;
} {
  switch (cause.rule) {
    case 'optional':
      return {
        why: absentWhy(cause),
        fix:
          cause.has !== undefined
            ? `${DEFAULT_FIX}.`
            : `${DEFAULT_FIX}, or make '${capText(cause.field)}' required.`,
      };
    case 'trigger_rule':
      return { why: absentWhy(cause), fix: `${DEFAULT_FIX}, or change the trigger_rule.` };
    case 'list_position':
    case 'default_only':
    case 'model_failure_only':
    case 'failure_only':
      return { why: absentWhy(cause), fix: `${DEFAULT_FIX}.` };
    case 'undeclared_field':
      return {
        why: `step '${capText(cause.step)}' does not declare this path`,
        ...(cause.didYouMean !== undefined ? { didYouMean: cause.didYouMean } : {}),
      };
    case 'undeclared_param':
      return {
        why: 'params_schema does not declare this path',
        ...(cause.didYouMean !== undefined ? { didYouMean: cause.didYouMean } : {}),
      };
    case 'not_a_dependency':
      return {
        why: `this step does not depend on '${capText(cause.step)}'`,
        fix: `Add '${capText(cause.step)}' to depends_on.`,
      };
  }
}
