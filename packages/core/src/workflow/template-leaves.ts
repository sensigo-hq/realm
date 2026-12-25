// template-leaves.ts — what the loader judges in one templated field: every `{{ … }}` placeholder,
// an item's name standing for the item of its list; and what each `{% … %}` tag reads, or why the
// reader cannot run it. The blocks are the reader's own (`template-blocks.ts`): a finding about a
// block explains the verdict a run has of it, never a second one.
import {
  bindIn,
  parseBlocks,
  partEnd,
  realmBlocks,
  type Block,
  type Fault,
  type Scope,
  type Tag,
} from '../engine/template-blocks.js';
import {
  conditionFix,
  conditionNames,
  conditionWords,
  rightNames,
  testedNames,
} from '../engine/template-condition.js';
import { TEMPLATE_PLACEHOLDER, placeholderParts } from '../engine/render-template.js';
import { capText } from '../utils/redaction.js';
import { closestKey, type WarningCode } from './diagnostics.js';
import { LIST_ITEM, startsWithStepName } from './path-resolver.js';
import { hasFilterFinding } from './template-check.js';
import {
  BLOCK_LEFT,
  CONSEQUENCE,
  type TagUse,
  type TemplateField,
  type TemplateLeaf,
} from './template-paths.js';

/** Realm's own roots: a placeholder in a prompt or instructions starting with one is judged. */
const ENGINE_ROOTS: readonly string[] = ['context', 'run', 'workflow'];
const BLOCK_TAGS = "'for', 'else', 'endfor', 'if', 'elif' and 'endif'";
const LOOP_FILTERS = "'where', 'sort', 'unique', 'compact' and 'limit'";
const COUNTERS: readonly string[] = ['index', 'first', 'last', 'length'];

const isRealmPath = (path: string): boolean => ENGINE_ROOTS.includes(path.split('.')[0]!);

/** What a run does with a tag outside any block, by field. */
const TAG_LEFT: Record<TemplateField, string> = {
  'gate.message': 'the question shows the tag as written',
  prompt: 'the model is sent the tag as written',
  instructions: 'the instructions show the tag as written',
  display: 'the tag is shown as written',
};

const dashed = (tag: Tag): boolean => tag.body.startsWith('-') || tag.body.endsWith('-');
const dashFix = "Write '{%' and '%}', with no '-' against them";

/** Why the reader cannot run a block, and what to write. */
function faultWords(fault: Fault): { text: string; didYouMean?: string } {
  const { tag } = fault;
  const shown = `'${capText(tag.written)}'`;
  if (dashed(tag)) return { text: `${shown} has a '-' that Realm does not read. ${dashFix}` };
  switch (fault.is) {
    case 'form':
      return {
        text: `Realm cannot read ${shown}. Write '{% for <name> in <path> %}', with one name`,
      };
    case 'reserved':
      return {
        text: `${shown} cannot run: 'context', 'run', 'workflow' and 'loop' can't be an item's name`,
      };
    case 'source':
      return {
        text:
          `Realm cannot read the list in ${shown}. Write a path there, names joined with '.', ` +
          `with no brackets or call`,
      };
    case 'filter':
      return {
        text:
          `${shown} uses the filter '${capText(fault.filter)}' in a way a loop does not take: a ` +
          `loop takes only ${LOOP_FILTERS}, as in where: "<field>", "<a text in quotes>"; ` +
          `sort: "<field>", "down"; limit: 5`,
      };
    case 'condition':
      return {
        text: `Realm cannot read the condition in ${shown}. ${conditionFix(tag.body.replace(/^\w+/, ''))}`,
      };
    case 'too_many':
      return { text: `${shown} is one too many: no block there takes it` };
    case 'unknown':
      return { text: `${shown} is not a tag Realm has: it has ${BLOCK_TAGS}` };
  }
}

interface Walk {
  step: string;
  field: TemplateField;
  stepsRaw: Record<string, unknown>;
  leaves: TemplateLeaf[];
}

/** Where the walk is: the items in scope, what the conditions around have tested, and the item
 *  names of the loops around whose tag is too broken to say what they read. */
interface Place {
  scopes: readonly Scope[];
  tested: ReadonlySet<string>;
  broken: readonly string[];
}

const tagLeaf = (
  walk: Walk,
  tag: Pick<Tag, 'written'>,
  path: string,
  use: TagUse,
  read?: string,
): TemplateLeaf => ({
  step: walk.step,
  field: walk.field,
  expr: tag.written,
  path,
  filters: [],
  use,
  ...(read !== undefined ? { read } : {}),
});

function fault(
  walk: Walk,
  tag: Pick<Tag, 'written'>,
  text: string,
  code: WarningCode = 'TEMPLATE_BLOCK_INVALID',
  didYouMean?: string,
): void {
  walk.leaves.push(
    tagLeaf(walk, tag, '', {
      of: 'fault',
      code,
      text,
      ...(didYouMean !== undefined ? { didYouMean } : {}),
    }),
  );
}

/** A `loop.` name that is no counter: it reads nothing on any run. */
function counterFault(walk: Walk, tag: Pick<Tag, 'written'>, path: string, left: string): void {
  const near = closestKey(path.slice('loop.'.length), COUNTERS);
  fault(
    walk,
    tag,
    `reads '${capText(path)}' in '${capText(tag.written)}', which can never be found: 'loop' has ` +
      `'index', 'first', 'last' and 'length', so ${left}.`,
    'TEMPLATE_PATH_UNRESOLVABLE',
    near !== undefined ? `loop.${near}` : undefined,
  );
}

/** A value an `{% if %}` around has tested is there: nothing asks it to be, placeholder or list. */
const guardedBy = (place: Place, read: string): { guarded?: true } =>
  place.tested.has(read) ? { guarded: true } : {};

function placeholders(walk: Walk, text: string, place: Place): void {
  const bind = bindIn(place.scopes);
  for (const match of text.matchAll(TEMPLATE_PLACEHOLDER)) {
    const expr = match[1]!.trim();
    if (hasFilterFinding(expr)) continue;
    const { path, filters } = placeholderParts(expr);
    const bound = bind(path);
    if (bound?.counter !== undefined) {
      if (bound.counter.value === undefined) {
        counterFault(walk, { written: `{{ ${expr} }}` }, path, CONSEQUENCE[walk.field].none);
      }
      continue;
    }
    // A placeholder in a prompt or instructions that starts with none of Realm's roots, nor a wrong
    // start naming a step, is text for the model: there is no `\{{` escape (piece 3a-ii-b).
    const head = path.trim().split('.')[0]!;
    if (bound === undefined && place.broken.includes(head)) continue;
    if (bound === undefined && !isRealmPath(path.trim())) {
      if (place.broken.length > 0) continue;
      const audience = walk.field === 'prompt' || walk.field === 'instructions';
      if (audience && !startsWithStepName(path, walk.stepsRaw)) continue;
    }
    walk.leaves.push({
      step: walk.step,
      field: walk.field,
      expr,
      path,
      filters,
      ...(bound !== undefined ? { read: bound.read } : {}),
      ...guardedBy(place, bound?.read ?? path),
    });
  }
}

/** Why a block cannot run: what its own tags hold, and a missing end. */
function blockFaults(walk: Walk, block: Block): void {
  const open = block.parts[0]!.tag;
  for (const f of block.faults) {
    const words = faultWords(f);
    fault(walk, f.tag, `cannot run a block: ${words.text}. So ${BLOCK_LEFT[walk.field]}.`);
  }
  if (block.close === undefined && !block.faults.some((f) => dashed(f.tag))) {
    fault(
      walk,
      open,
      `cannot run a block: '${capText(open.written)}' has no '{% end${block.kind} %}'. So ` +
        `${BLOCK_LEFT[walk.field]}.`,
    );
  }
}

/** What the conditions of one Realm block read. */
function conditionTags(walk: Walk, block: Block, place: Place): void {
  const bind = bindIn(place.scopes);
  for (const part of block.parts) {
    if (part.condition === undefined) continue;
    const right = rightNames(part.condition);
    for (const name of conditionNames(part.condition)) {
      const bound = bind(name);
      if (bound?.counter !== undefined) {
        if (bound.counter.value === undefined) {
          counterFault(walk, part.tag, name, 'the condition reads it as missing on every run');
        }
        continue;
      }
      const unknown = block.unknown.includes(name);
      const word = bound === undefined && right.includes(name) && !name.includes('.');
      if (walk.field === 'display') {
        walk.leaves.push(
          tagLeaf(walk, part.tag, name, { of: word ? 'word' : 'condition' }, bound?.read),
        );
      } else if (unknown && word && !startsWithStepName(name, walk.stepsRaw)) {
        fault(
          walk,
          part.tag,
          `cannot run a block: in '${capText(part.tag.written)}', '${capText(name)}' is no name ` +
            `Realm has. For the text, write '${capText(name)}' in quotes. So ` +
            `${BLOCK_LEFT[walk.field]}.`,
        );
      } else if (
        bound !== undefined ||
        (!place.broken.includes(name.split('.')[0]!) &&
          (place.broken.length === 0 || isRealmPath(name)))
      ) {
        walk.leaves.push(
          tagLeaf(walk, part.tag, name, { of: unknown ? 'block' : 'condition' }, bound?.read),
        );
      }
    }
  }
}

/** A loop's list, and the field each `where` and `sort` of its tag reads in an item. */
function listTags(walk: Walk, block: Block, place: Place): Scope | undefined {
  const open = block.parts[0]!.tag;
  // With a header Realm cannot read, nothing says what the item's name stands for.
  if (block.faults.some((f) => f.is !== 'filter' && f.tag === open)) return undefined;
  const bound = bindIn(place.scopes)(block.source);
  if (bound?.counter !== undefined) return undefined;
  const read = bound?.read ?? block.source;
  walk.leaves.push({
    ...tagLeaf(walk, open, block.source, { of: 'list', orElse: block.parts.length > 1 }, read),
    ...guardedBy(place, read),
  });
  const item = `${read}.${LIST_ITEM}`;
  for (const { name, args } of block.filters) {
    const field = args[0];
    if ((name !== 'where' && name !== 'sort') || !field) continue;
    walk.leaves.push(tagLeaf(walk, open, field, { of: 'filter', name }, `${item}.${field.trim()}`));
  }
  return {
    item: block.item,
    path: item,
    counters: { index: 1, first: true, last: true, length: 1 },
  };
}

/** `text[lo, hi)`: its placeholders and its blocks, in the order written. */
function range(
  walk: Walk,
  text: string,
  lo: number,
  hi: number,
  blocks: readonly Block[],
  place: Place,
): void {
  let at = lo;
  for (const block of blocks) {
    placeholders(walk, text.slice(at, block.parts[0]!.tag.from), place);
    const scope = block.kind === 'for' ? listTags(walk, block, place) : undefined;
    blockFaults(walk, block);
    conditionTags(walk, block, place);
    block.parts.forEach((part, i) => {
      const inBody = block.kind === 'for' && i === 0;
      const scopes = inBody && scope !== undefined ? [...place.scopes, scope] : place.scopes;
      const bind = bindIn(scopes);
      const tested =
        part.condition === undefined
          ? place.tested
          : new Set([
              ...place.tested,
              ...testedNames(part.condition).map((name) => bind(name)?.read ?? name),
            ]);
      const broken = inBody && scope === undefined ? [...place.broken, block.item] : place.broken;
      // A block with no end runs to the end of what holds it.
      const end = Math.min(partEnd(block, i, text), hi);
      range(walk, text, part.tag.to, end, part.children, { scopes, tested, broken });
    });
    at = Math.min(block.close?.to ?? text.length, hi);
  }
  placeholders(walk, text.slice(at, hi), place);
}

/**
 * The tags outside Realm's blocks. In an approval question and `display` each is refused. In a
 * prompt or instructions a block whose path starts with a step's name is judged, as the slip it
 * most likely is; every other tag is text for the model, and the first one is warned about.
 */
function otherTags(walk: Walk, text: string, realm: readonly Block[]): void {
  const { blocks, stray } = parseBlocks(text);
  if (walk.field === 'gate.message' || walk.field === 'display') {
    const dash = stray.some(dashed);
    for (const tag of stray) {
      const end = ['endfor', 'endif', 'else', 'elif'].includes(tag.words[0]!);
      // A tag written with '-' leaves its partner without one: say the first thing only.
      if (end && dash && !dashed(tag)) continue;
      const words = faultWords({ is: end ? 'too_many' : 'unknown', tag });
      // With '-' the tag may have been meant as a loop's: what is then shown is not the tag alone.
      const left = dashed(tag) ? 'Realm runs no block there' : TAG_LEFT[walk.field];
      fault(walk, tag, `holds a tag Realm does not run: ${words.text}. So ${left}.`);
    }
    return;
  }
  const run = new Set<number>();
  const seen = (list: readonly Block[]): void => {
    for (const block of list) {
      run.add(block.parts[0]!.tag.from);
      block.parts.forEach((part) => seen(part.children));
    }
  };
  seen(realm);
  const foreign: Tag[] = [...stray];
  const look = (list: readonly Block[]): void => {
    for (const block of list) {
      block.parts.forEach((part) => look(part.children));
      if (run.has(block.parts[0]!.tag.from)) continue;
      const names =
        block.kind === 'for'
          ? [{ tag: block.parts[0]!.tag, name: block.source }]
          : block.parts.flatMap((part) =>
              conditionWords(part.tag.body).map((name) => ({ tag: part.tag, name })),
            );
      const slips = names.filter(({ name }) => startsWithStepName(name, walk.stepsRaw));
      if (slips.length === 0) {
        foreign.push(...block.parts.map((part) => part.tag));
        if (block.close !== undefined) foreign.push(block.close);
        continue;
      }
      for (const { tag, name } of slips) {
        walk.leaves.push(tagLeaf(walk, tag, name, { of: 'block' }));
      }
      blockFaults(walk, block);
    }
  };
  look(blocks);
  const first = foreign.sort((a, b) => a.from - b.from)[0];
  if (first === undefined) return;
  const word = first.words[0]!.replace(/^-/, '') || first.words[1];
  const how = dashed(first)
    ? `${dashFix}, and start its path with 'context', 'run' or 'workflow' to make Realm run it.`
    : word === 'for' || word === 'if'
      ? `To make Realm run it, start its path with 'context', 'run' or 'workflow'.`
      : `Realm runs ${BLOCK_TAGS}, and only with a path that starts with 'context', 'run' or ` +
        `'workflow'.`;
  fault(
    walk,
    first,
    `holds '${capText(first.written)}', which is not Realm's, so ` +
      `${TAG_LEFT[walk.field].replace('the tag', 'that text')}. ${how}`,
    'TEMPLATE_BLOCK_AS_WRITTEN',
  );
}

/** Every leaf of one templated field, in the text's order; the other tags' findings last. */
export function fieldLeaves(
  step: string,
  field: TemplateField,
  text: string,
  stepsRaw: Record<string, unknown>,
): TemplateLeaf[] {
  const walk: Walk = { step, field, stepsRaw, leaves: [] };
  const everyBlock = field === 'gate.message' || field === 'display';
  const blocks = realmBlocks(text, everyBlock, field === 'display');
  range(walk, text, 0, text.length, blocks, { scopes: [], tested: new Set(), broken: [] });
  if (text.includes('{%')) otherTags(walk, text, blocks);
  return walk.leaves;
}
