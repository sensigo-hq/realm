// template-blocks.ts — the one reader of `{% … %}` tags, and the walk that expands `{% for %}` and
// `{% if %}`. A loop's body is rendered once per item, the item's name standing for its full path in
// the source list, so masking, filters and path rules stay the placeholder renderer's. A value is
// never read for a tag; what a condition or a list filter may not see is in their own modules.
import { splitOnUnquotedDelimiter } from './comparison-expr.js';
import {
  NOT_SHOWN,
  listIndices,
  loopFiltersRun,
  needsHidden,
  parseFilters,
  type ParsedFilter,
} from './list-filters.js';
import {
  conditionNames,
  conditionWords,
  evaluateCondition,
  parseCondition,
  type Condition,
  type NameRead,
} from './template-condition.js';

/** One `{% … %}` tag. `from`/`to` take in its whole line when the line holds nothing else. */
export interface Tag {
  from: number;
  to: number;
  words: string[];
  /** What is between `{%` and `%}`, trimmed. */
  body: string;
  /** The tag as written. */
  written: string;
}

/** A tag that starts a part of a block (`for`, `if`, `elif`, `else`), and the blocks written in it. */
interface Part {
  tag: Tag;
  /** An `if` or `elif` part's condition; a part without one is a loop's body, or an `else`. */
  condition?: Condition | undefined;
  children: Block[];
}

/** Why the reader cannot run a block: what is wrong, and the tag it is in. */
export type Fault =
  | { is: 'form' | 'reserved' | 'source' | 'condition' | 'unknown' | 'too_many'; tag: Tag }
  | { is: 'filter'; tag: Tag; filter: string };

/** One `{% for %}` or `{% if %}`. */
export interface Block {
  kind: 'for' | 'if';
  parts: Part[];
  close?: Tag;
  /** What in its own tags Realm cannot read. */
  faults: Fault[];
  /** Set by {@link realmBlocks}: the names of its conditions that no root or item gives. */
  unknown: string[];
  /** Set by {@link realmBlocks}: readable, closed, and so is every block of Realm's inside it. */
  runnable: boolean;
  /** A loop's: the item's name, the list's path and its filters, as written. */
  item: string;
  source: string;
  filters: ParsedFilter[];
}

const MAX_ITEMS_PER_LOOP = 1_000;
const MAX_ITEMS_PER_TEXT = 10_000;
/** Characters loops may make in one text. */
const MAX_LOOP_CHARS = 400_000;

const ITEM_NAME = /^[A-Za-z_]\w*$/;
const SOURCE_PATH = /^[\w$-]+(\.[\w$-]+)*$/;
const RESERVED_NAMES: readonly string[] = ['context', 'run', 'workflow', 'loop'];
/** A path of Realm's own: in a prompt or instructions, what makes a loop Realm's. */
const REALM_ROOTS: readonly string[] = ['context', 'run', 'workflow'];

const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\r';

function readTags(template: string): Tag[] {
  const tags: Tag[] = [];
  let next = 0;
  for (;;) {
    let start = template.indexOf('{%', next);
    if (start === -1) return tags;
    const end = template.indexOf('%}', start + 2);
    if (end === -1) return tags;
    // A `{%` inside: the tag starts at the last one.
    start += Math.max(0, template.slice(start, end).lastIndexOf('{%'));
    next = end + 2;
    let from = start;
    while (from > 0 && isBlank(template[from - 1])) from -= 1;
    let to = next;
    while (isBlank(template[to])) to += 1;
    const alone =
      (from === 0 || template[from - 1] === '\n') &&
      (to === template.length || template[to] === '\n');
    const body = template.slice(start + 2, end).trim();
    tags.push({
      from: alone ? from : start,
      to: alone ? Math.min(to + 1, template.length) : next,
      words: body.split(/\s+/),
      body,
      written: template.slice(start, next),
    });
  }
}

function openBlock(tag: Tag, kind: 'for' | 'if'): Block {
  const block: Block = {
    kind,
    parts: [{ tag, children: [] }],
    faults: [],
    unknown: [],
    runnable: false,
    item: '',
    source: '',
    filters: [],
  };
  if (kind === 'if') {
    block.parts[0]!.condition = parseCondition(tag.body.slice(2));
    if (block.parts[0]!.condition === undefined) block.faults.push({ is: 'condition', tag });
    return block;
  }
  const at = tag.words.indexOf('in');
  block.item = at === -1 ? '' : tag.words.slice(1, at).join(' ');
  const header = at === -1 ? '' : tag.body.replace(/^for\s[\s\S]*?\sin\s+/, '');
  block.source = splitOnUnquotedDelimiter(header, '|')[0]!.trim();
  block.filters = parseFilters(header);
  if (!ITEM_NAME.test(block.item)) block.faults.push({ is: 'form', tag });
  else if (RESERVED_NAMES.includes(block.item)) block.faults.push({ is: 'reserved', tag });
  else if (!SOURCE_PATH.test(block.source)) block.faults.push({ is: 'source', tag });
  const filter = block.filters.find((f) => !loopFiltersRun([f]));
  if (filter !== undefined) block.faults.push({ is: 'filter', tag, filter: filter.name });
  return block;
}

/** Every `for` and `if` of a text, nested as written, and the other tags written outside them. */
export function parseBlocks(template: string): { blocks: Block[]; stray: Tag[] } {
  const top: Block[] = [];
  const stray: Tag[] = [];
  const open: Block[] = [];
  // What cannot be read belongs to the block it is written in.
  const spoil = (is: 'unknown' | 'too_many', tag: Tag): void => {
    const inner = open.at(-1);
    if (inner === undefined) stray.push(tag);
    else inner.faults.push({ is, tag });
  };
  for (const tag of readTags(template)) {
    const word = tag.words[0];
    if (word === 'for' || word === 'if') {
      const block = openBlock(tag, word);
      (open.at(-1)?.parts.at(-1)!.children ?? top).push(block);
      open.push(block);
    } else if (word === 'endfor' || word === 'endif') {
      const at = open.map((b) => b.kind).lastIndexOf(word === 'endfor' ? 'for' : 'if');
      if (at === -1) {
        spoil('too_many', tag);
        continue;
      }
      // What was opened inside and not closed stays without an end.
      open.length = at + 1;
      open.pop()!.close = tag;
    } else if (word === 'else' || word === 'elif') {
      const block = open.at(-1);
      if (block === undefined) {
        stray.push(tag);
        continue;
      }
      const last = block.parts.at(-1)!;
      const closedByElse = block.parts.length > 1 && last.condition === undefined;
      if (closedByElse || (word === 'elif' && block.kind === 'for')) {
        block.faults.push({ is: 'too_many', tag });
        continue;
      }
      const condition = word === 'elif' ? parseCondition(tag.body.slice(4)) : undefined;
      if (word === 'elif' && condition === undefined) block.faults.push({ is: 'condition', tag });
      block.parts.push({ tag, condition, children: [] });
    } else {
      spoil('unknown', tag);
    }
  }
  return { blocks: top, stray };
}

const isRealmPath = (path: string): boolean => REALM_ROOTS.includes(path.split('.')[0]!);

const namesRealm = (block: Block): boolean =>
  block.kind === 'for'
    ? isRealmPath(block.source)
    : block.parts.some((part) => conditionWords(part.tag.body).some(isRealmPath));

/**
 * The blocks of a text that are Realm's, outermost first. In an approval question and `display`
 * (`everyBlock`) all are. In a prompt or instructions: a loop whose path starts at a root of Realm's,
 * a condition with a name that does, and every block inside a loop of Realm's; a block that is not
 * Realm's stays as written, and the blocks inside it are judged on their own. A condition's names
 * must be an item's, `loop`'s or a root of Realm's, else it cannot be read (`anyName`, `display`,
 * reads the output's own fields too).
 */
export function realmBlocks(template: string, everyBlock: boolean, anyName = false): Block[] {
  if (!template.includes('{%')) return [];
  const own = (blocks: Block[], inLoop: boolean, items: readonly string[]): Block[] =>
    blocks.flatMap((block) => {
      if (!(everyBlock || inLoop || namesRealm(block))) {
        return own(
          block.parts.flatMap((part) => part.children),
          false,
          items,
        );
      }
      const known = (name: string): boolean =>
        anyName || isRealmPath(name) || ['loop', ...items].includes(name.split('.')[0]!);
      let runnable = block.faults.length === 0 && block.close !== undefined;
      block.parts.forEach((part, i) => {
        const inBody = block.kind === 'for' && i === 0;
        part.children = own(
          part.children,
          inLoop || block.kind === 'for',
          inBody ? [...items, block.item] : items,
        );
        if (part.children.some((child) => !child.runnable)) runnable = false;
        if (part.condition !== undefined) {
          const unknown = conditionNames(part.condition).filter((name) => !known(name));
          block.unknown.push(...unknown);
          if (unknown.length > 0) runnable = false;
        }
      });
      block.runnable = runnable;
      return [block];
    });
  return own(parseBlocks(template).blocks, false, []);
}

/** Where the text of a block's part ends: at the next part's tag, or at its end tag. */
export const partEnd = (block: Block, i: number, template: string): number =>
  block.parts[i + 1]?.tag.from ?? block.close?.from ?? template.length;

/** What `loop.` reads. */
interface Counters {
  index: number;
  first: boolean;
  last: boolean;
  length: number;
}

export interface Scope {
  item: string;
  path: string;
  counters: Counters;
}

/** What a path written inside a loop reads: an item's full path, or a counter's value. */
export interface LoopBinding {
  read: string;
  counter?: { value: unknown };
}

/** `undefined`: the path is read as written. */
export type Bind = (path: string) => LoopBinding | undefined;

export const bindIn =
  (scopes: readonly Scope[]): Bind =>
  (path) => {
    const [head, ...rest] = path.split('.');
    if (head === 'loop') {
      const counters = scopes.at(-1)?.counters;
      if (counters === undefined) return undefined;
      const value =
        rest.length === 1 && Object.hasOwn(counters, rest[0]!)
          ? counters[rest[0] as keyof Counters]
          : undefined;
      return { read: path, counter: { value } };
    }
    const scope = [...scopes].reverse().find((s) => s.item === head);
    return scope === undefined ? undefined : { read: [scope.path, ...rest].join('.') };
  };

/** A part of the text, rendered: offsets of `events` are into `text`. */
export interface Rendered<E> {
  text: string;
  events: E[];
  /** `[as written, path read]` of each reference that found nothing. */
  missed: Array<[string, string]>;
}

export interface BlockHost<E> {
  valueAt: (path: string) => unknown;
  /** The value at `path` as the reader is shown it, `value` being what it is. */
  shownAt: (path: string, value: unknown) => unknown;
  /** `notShown`: what to print where a placeholder's answer needs a hidden value. */
  renderText: (text: string, bind: Bind, notShown: () => string) => Rendered<E>;
  /** A block that cannot run, or a missing list with no `else`: kept as written, else dropped. */
  keepNotRun: boolean;
  /** Called at each block outside a loop with the offset in the output where its line starts. */
  onBlock?: (lineStart: number) => void;
}

/**
 * How a part came out against the limits of the whole text: `stopped`, one stopped a loop in it that
 * had room when it started; `no_room`, a loop in it started past the character limit.
 */
type Fit = 'whole' | 'stopped' | 'no_room';

/** The whole text, its blocks expanded as the text is made, within the limits. */
export function renderBlocks<E extends { start: number; end: number }>(
  template: string,
  blocks: readonly Block[],
  host: BlockHost<E>,
): Rendered<E> {
  let out = '';
  const events: E[] = [];
  const missed: Array<[string, string]> = [];
  let items = 0;
  let made = 0;
  let outermostAt: number | undefined;
  // Whether this outermost loop has said that something is not shown.
  let said = false;

  const tooLong = (): boolean =>
    outermostAt !== undefined && made + out.length - outermostAt > MAX_LOOP_CHARS;

  /** The line, once per outermost loop; outside a loop, each time. */
  const notShown = (): string => {
    if (outermostAt !== undefined && said) return '';
    said = true;
    return NOT_SHOWN;
  };

  /** A whole block's place taken by the line. */
  const sayInstead = (block: Block): Fit => {
    const line = notShown();
    if (line !== '') out += template[block.close!.to - 1] === '\n' ? `${line}\n` : line;
    return 'whole';
  };

  /** A name in a condition. */
  const read = (name: string, scopes: readonly Scope[]): NameRead => {
    const bound = bindIn(scopes)(name);
    const counter = bound?.counter;
    if (counter !== undefined) return { value: counter.value, shown: () => counter.value };
    const path = bound?.read ?? name;
    const value = host.valueAt(path);
    return { value, shown: () => host.shownAt(path, value) };
  };

  /** Renders `template[lo, hi)`. */
  const range = (
    lo: number,
    hi: number,
    children: readonly Block[],
    scopes: readonly Scope[],
  ): Fit => {
    let at = lo;
    let fit: Fit = 'whole';
    const text = (to: number): void => {
      const part = host.renderText(template.slice(at, to), bindIn(scopes), notShown);
      const shift = out.length;
      for (const event of part.events) {
        events.push({ ...event, start: event.start + shift, end: event.end + shift });
      }
      missed.push(...part.missed);
      out += part.text;
    };
    for (const block of children) {
      const open = block.parts[0]!.tag;
      text(open.from);
      const outside = outermostAt === undefined;
      if (outside) host.onBlock?.(out.lastIndexOf('\n') + 1);
      // A condition alone makes no items, and its text is not counted.
      const outermost = outside && block.kind === 'for';
      if (outermost) {
        outermostAt = out.length;
        said = false;
      }
      const noRoom = block.kind === 'for' && tooLong();
      const ran = block.kind === 'for' ? loop(block, scopes) : condition(block, scopes);
      if (fit === 'whole') fit = noRoom ? 'no_room' : ran;
      if (outermost) {
        made += out.length - outermostAt!;
        outermostAt = undefined;
      }
      at = block.close?.to ?? template.length;
    }
    text(hi);
    return fit;
  };

  const part = (block: Block, i: number, scopes: readonly Scope[]): Fit =>
    range(block.parts[i]!.tag.to, partEnd(block, i, template), block.parts[i]!.children, scopes);

  const notRun = (block: Block, ref: string): Fit => {
    missed.push([ref, ref]);
    if (host.keepNotRun) {
      out += template.slice(block.parts[0]!.tag.from, block.close?.to ?? template.length);
    }
    return 'whole';
  };

  const condition = (block: Block, scopes: readonly Scope[]): Fit => {
    if (!block.runnable) return notRun(block, block.parts[0]!.tag.written);
    for (const [i, { condition: test }] of block.parts.entries()) {
      if (test !== undefined) {
        const answer = evaluateCondition(test, (name) => read(name, scopes));
        if (answer === null) return sayInstead(block);
        if (!answer) continue;
      }
      return part(block, i, scopes);
    }
    return 'whole';
  };

  /** `stopped`: a limit of the whole text stopped it, or a loop in it; the loops around it stop. */
  const loop = (block: Block, scopes: readonly Scope[]): Fit => {
    if (!block.runnable) return notRun(block, block.parts[0]!.tag.written);
    const bound = bindIn(scopes)(block.source);
    const path = bound?.read ?? block.source;
    const value = bound?.counter !== undefined ? bound.counter.value : host.valueAt(path);
    const otherwise = (): Fit => (block.parts.length > 1 ? part(block, 1, scopes) : 'whole');
    if (value === undefined) {
      return block.parts.length > 1 ? otherwise() : notRun(block, path);
    }
    // A value that is no list is one item, read at the loop's own path; null is an empty list.
    const list: unknown[] = Array.isArray(value) ? value : value === null ? [] : [value];
    // The source positions of the items the filters keep, in their order.
    let kept = list.map((_, i) => i);
    for (const filter of block.filters) {
      const real = kept.map((i) => list[i]);
      if (filter.name !== 'limit') {
        const seen = bound?.counter !== undefined ? value : host.shownAt(path, value);
        const shownList: unknown = Array.isArray(value) ? seen : [seen];
        const shown = Array.isArray(shownList) ? kept.map((i) => shownList[i]) : shownList;
        if (needsHidden(filter, real, shown, true)) return sayInstead(block);
      }
      kept = listIndices(filter.name, real, filter.args, filter.quoted)!.map((k) => kept[k]!);
    }
    if (kept.length === 0) return otherwise();
    const bodyFrom = block.parts[0]!.tag.to;
    const bodyEnd = partEnd(block, 0, template);
    const stopAt = (count: number): void => {
      out += `…[cut: ${count} of ${kept.length} items]`;
      if (template.slice(bodyFrom, bodyEnd).endsWith('\n')) out += '\n';
    };
    for (let k = 0; k < kept.length; k++) {
      if (items === MAX_ITEMS_PER_TEXT) {
        stopAt(k);
        return 'stopped';
      }
      // The loop's own limit: the loops around it go on.
      if (k === MAX_ITEMS_PER_LOOP) {
        stopAt(k);
        break;
      }
      const mark = { out: out.length, events: events.length, missed: missed.length, said };
      items += 1;
      const inner = part(block, 0, [
        ...scopes,
        {
          item: block.item,
          path: Array.isArray(value) ? `${path}.${kept[k]}` : path,
          counters: {
            index: k + 1,
            first: k === 0,
            last: k === kept.length - 1,
            length: kept.length,
          },
        },
      ]);
      // An item whose inner loop was stopped while it had room stays, and is the last one.
      if (inner === 'stopped') {
        if (k + 1 < kept.length) stopAt(k + 1);
        return 'stopped';
      }
      if (tooLong()) {
        out = out.slice(0, mark.out);
        events.length = mark.events;
        missed.length = mark.missed;
        said = mark.said;
        stopAt(k);
        return 'stopped';
      }
    }
    return 'whole';
  };

  range(0, template.length, blocks, []);
  return { text: out, events, missed };
}

/**
 * Why a walked name is read: a loop's `list`; a list whose items a filter of the loop's chooses or
 * orders (`chosen`); a `condition`.
 */
export type NameUse = 'list' | 'chosen' | 'condition';

/**
 * Every part of a text as written, with what its paths read (an item's name standing for its list's
 * path, with no position), and every name a tag of Realm's reads.
 */
export function walkBlocks(
  template: string,
  blocks: readonly Block[],
  visitText: (text: string, bind: Bind) => void,
  visitName: (name: string, bind: Bind, use: NameUse) => void = () => {},
): void {
  const range = (
    lo: number,
    hi: number,
    children: readonly Block[],
    scopes: readonly Scope[],
  ): void => {
    const bind = bindIn(scopes);
    let at = lo;
    for (const block of children) {
      visitText(template.slice(at, block.parts[0]!.tag.from), bind);
      let inside = scopes;
      if (block.kind === 'for') {
        const chosen = block.filters.some((f) => f.name === 'where' || f.name === 'sort');
        visitName(block.source, bind, chosen ? 'chosen' : 'list');
        inside = [
          ...scopes,
          {
            item: block.item,
            path: bind(block.source)?.read ?? block.source,
            counters: { index: 1, first: true, last: true, length: 1 },
          },
        ];
      }
      block.parts.forEach((part, i) => {
        if (part.condition !== undefined) {
          conditionNames(part.condition).forEach((name) => visitName(name, bind, 'condition'));
        }
        const inBody = block.kind === 'for' && i === 0;
        range(part.tag.to, partEnd(block, i, template), part.children, inBody ? inside : scopes);
      });
      at = block.close?.to ?? template.length;
    }
    visitText(template.slice(at, hi), bind);
  };
  range(0, template.length, blocks, []);
}
