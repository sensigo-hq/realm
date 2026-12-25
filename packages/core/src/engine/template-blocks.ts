// template-blocks.ts — the one reader of `{% … %}` tags, and the walk that expands `{% for %}`. A
// body is rendered once per item, the item's name standing for its full path in the source list, so
// masking, filters and path rules stay the placeholder renderer's. A value is never read for a tag;
// which items a tag's filters keep is `list-filters.ts`'s.
import { splitOnUnquotedDelimiter } from './comparison-expr.js';
import {
  NOT_SHOWN,
  listIndices,
  loopFiltersRun,
  needsHidden,
  parseFilters,
  type ParsedFilter,
} from './list-filters.js';

/** One `{% … %}` tag. `from`/`to` take in its whole line when the line holds nothing else. */
interface Tag {
  from: number;
  to: number;
  words: string[];
  /** What is between `{%` and `%}`, trimmed. */
  body: string;
  /** The tag as written. */
  written: string;
}

/** One `{% for %}`. */
export interface Loop {
  open: Tag;
  orElse?: Tag;
  close?: Tag;
  /** The item's name, the list's path and its filters, as written. */
  item: string;
  source: string;
  filters: ParsedFilter[];
  /** False: no `endfor`, a header Realm cannot read, or a tag inside that Realm does not have. */
  runnable: boolean;
  /** The loops written in the body, and in the `else` part. */
  body: Loop[];
  other: Loop[];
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

function openLoop(open: Tag): Loop {
  const at = open.words.indexOf('in');
  const item = at === -1 ? '' : open.words.slice(1, at).join(' ');
  const header = at === -1 ? '' : open.body.replace(/^for\s[\s\S]*?\sin\s+/, '');
  const source = splitOnUnquotedDelimiter(header, '|')[0]!.trim();
  const filters = parseFilters(header);
  return {
    open,
    item,
    source,
    filters,
    runnable:
      ITEM_NAME.test(item) &&
      !RESERVED_NAMES.includes(item) &&
      SOURCE_PATH.test(source) &&
      loopFiltersRun(filters),
    body: [],
    other: [],
  };
}

/** Every `for` of a text, nested as written. `if` is read only to know whose `else` is whose. */
function parseLoops(template: string): Loop[] {
  const top: Loop[] = [];
  const open: Array<Loop | 'if'> = [];
  const loops = (): Loop[] => open.filter((frame): frame is Loop => frame !== 'if');
  const spoil = (): void => loops().forEach((loop) => (loop.runnable = false));
  for (const tag of readTags(template)) {
    const word = tag.words[0];
    if (word === 'for') {
      const loop = openLoop(tag);
      const parent = loops().at(-1);
      if (parent === undefined) top.push(loop);
      else (parent.orElse === undefined ? parent.body : parent.other).push(loop);
      open.push(loop);
    } else if (word === 'endfor') {
      if (loops().length === 0) continue;
      let loop = open.pop();
      while (loop === 'if') loop = open.pop();
      loop!.close = tag;
      // A loop that cannot run takes the loops around it with it.
      if (!loop!.runnable) spoil();
    } else if (word === 'else') {
      const frame = open.at(-1);
      if (frame === 'if' || frame === undefined) continue;
      if (frame.orElse === undefined) frame.orElse = tag;
      else spoil();
    } else {
      if (word === 'if') open.push('if');
      else if (word === 'endif' && open.at(-1) === 'if') open.pop();
      spoil();
    }
  }
  // What is still open has no `endfor`.
  loops().forEach((loop) => (loop.runnable = false));
  return top;
}

/**
 * The loops of a text that are Realm's, outermost first. In an approval question and `display`
 * (`everyLoop`) all are. In a prompt or instructions: one whose path starts at a root of Realm's,
 * and every loop inside one; a loop that is not Realm's stays as written, and the loops inside it
 * are judged on their own.
 */
export function realmLoops(template: string, everyLoop: boolean): Loop[] {
  if (!template.includes('{%')) return [];
  const own = (loops: Loop[]): Loop[] =>
    loops.flatMap((loop) =>
      everyLoop || REALM_ROOTS.includes(loop.source.split('.')[0]!)
        ? [loop]
        : own([...loop.body, ...loop.other]),
    );
  return own(parseLoops(template));
}

/** What `loop.` reads. */
interface Counters {
  index: number;
  first: boolean;
  last: boolean;
  length: number;
}

interface Scope {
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

const bindIn =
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

export interface LoopHost<E> {
  valueAt: (path: string) => unknown;
  /** The value at `path` as the reader is shown it, `value` being what it is. */
  shownAt: (path: string, value: unknown) => unknown;
  /** `notShown`: what to print where a placeholder's answer needs a hidden value. */
  renderText: (text: string, bind: Bind, notShown: () => string) => Rendered<E>;
  /** A loop that cannot run, or whose missing list has no `else`: kept as written, else dropped. */
  keepNotRun: boolean;
  /** Called at each outermost loop with the offset in the output where its line starts. */
  onLoop?: (lineStart: number) => void;
}

/**
 * How a part came out against the limits of the whole text: `stopped`, one stopped a loop in it that
 * had room when it started; `no_room`, a loop in it started past the character limit.
 */
type Fit = 'whole' | 'stopped' | 'no_room';

/** The whole text, its loops expanded as the text is made, within the limits. */
export function renderLoops<E extends { start: number; end: number }>(
  template: string,
  loops: readonly Loop[],
  host: LoopHost<E>,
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

  /** Renders `template[lo, hi)`. */
  const range = (
    lo: number,
    hi: number,
    children: readonly Loop[],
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
    for (const loop of children) {
      text(loop.open.from);
      const outermost = outermostAt === undefined;
      if (outermost) {
        host.onLoop?.(out.lastIndexOf('\n') + 1);
        outermostAt = out.length;
        said = false;
      }
      const noRoom = tooLong();
      const ran = run(loop, scopes);
      if (fit === 'whole') fit = noRoom ? 'no_room' : ran;
      if (outermost) {
        made += out.length - outermostAt!;
        outermostAt = undefined;
      }
      at = loop.close?.to ?? template.length;
    }
    text(hi);
    return fit;
  };

  const notRun = (loop: Loop, ref: string): Fit => {
    missed.push([ref, ref]);
    if (host.keepNotRun) out += template.slice(loop.open.from, loop.close?.to ?? template.length);
    return 'whole';
  };

  /** `stopped`: a limit of the whole text stopped it, or a loop in it; the loops around it stop. */
  const run = (loop: Loop, scopes: readonly Scope[]): Fit => {
    if (!loop.runnable) return notRun(loop, loop.open.written);
    const bound = bindIn(scopes)(loop.source);
    const path = bound?.read ?? loop.source;
    const value = bound?.counter !== undefined ? bound.counter.value : host.valueAt(path);
    const otherwise = (): Fit =>
      loop.orElse !== undefined
        ? range(loop.orElse.to, loop.close!.from, loop.other, scopes)
        : 'whole';
    if (value === undefined) return loop.orElse !== undefined ? otherwise() : notRun(loop, path);
    // A value that is no list is one item, read at the loop's own path; null is an empty list.
    const list: unknown[] = Array.isArray(value) ? value : value === null ? [] : [value];
    // The source positions of the items the filters keep, in their order.
    let kept = list.map((_, i) => i);
    for (const filter of loop.filters) {
      const real = kept.map((i) => list[i]);
      if (filter.name !== 'limit') {
        const seen = bound?.counter !== undefined ? value : host.shownAt(path, value);
        const shownList: unknown = Array.isArray(value) ? seen : [seen];
        const shown = Array.isArray(shownList) ? kept.map((i) => shownList[i]) : shownList;
        if (needsHidden(filter, real, shown, true)) {
          // The line takes the whole loop's place: no body, and no `else`.
          const line = notShown();
          if (line !== '') out += template[loop.close!.to - 1] === '\n' ? `${line}\n` : line;
          return 'whole';
        }
      }
      kept = listIndices(filter.name, real, filter.args, filter.quoted)!.map((k) => kept[k]!);
    }
    if (kept.length === 0) return otherwise();
    const bodyEnd = (loop.orElse ?? loop.close!).from;
    const stopAt = (count: number): void => {
      out += `…[cut: ${count} of ${kept.length} items]`;
      if (template.slice(loop.open.to, bodyEnd).endsWith('\n')) out += '\n';
    };
    for (let i = 0; i < kept.length; i++) {
      if (items === MAX_ITEMS_PER_TEXT) {
        stopAt(i);
        return 'stopped';
      }
      // The loop's own limit: the loops around it go on.
      if (i === MAX_ITEMS_PER_LOOP) {
        stopAt(i);
        break;
      }
      const mark = { out: out.length, events: events.length, missed: missed.length, said };
      items += 1;
      const inner = range(loop.open.to, bodyEnd, loop.body, [
        ...scopes,
        {
          item: loop.item,
          path: Array.isArray(value) ? `${path}.${kept[i]}` : path,
          counters: {
            index: i + 1,
            first: i === 0,
            last: i === kept.length - 1,
            length: kept.length,
          },
        },
      ]);
      // An item whose inner loop was stopped while it had room stays, and is the last one.
      if (inner === 'stopped') {
        if (i + 1 < kept.length) stopAt(i + 1);
        return 'stopped';
      }
      if (tooLong()) {
        out = out.slice(0, mark.out);
        events.length = mark.events;
        missed.length = mark.missed;
        said = mark.said;
        stopAt(i);
        return 'stopped';
      }
    }
    return 'whole';
  };

  range(0, template.length, loops, []);
  return { text: out, events, missed };
}

/**
 * Every part of a text as written, with what its paths read (an item's name standing for its list's
 * path, with no position), and every list a loop reads; `chosen`: a filter of its tag chooses or
 * orders its items.
 */
export function walkLoops(
  template: string,
  loops: readonly Loop[],
  visitText: (text: string, bind: Bind) => void,
  visitSource: (path: string, bind: Bind, chosen: boolean) => void = () => {},
): void {
  const range = (
    lo: number,
    hi: number,
    children: readonly Loop[],
    scopes: readonly Scope[],
  ): void => {
    let at = lo;
    for (const loop of children) {
      visitText(template.slice(at, loop.open.from), bindIn(scopes));
      const bound = bindIn(scopes)(loop.source);
      const chosen = loop.filters.some((f) => f.name === 'where' || f.name === 'sort');
      visitSource(loop.source, bindIn(scopes), chosen);
      const end = loop.close?.from ?? template.length;
      const inside = [
        ...scopes,
        {
          item: loop.item,
          path: bound?.read ?? loop.source,
          counters: { index: 1, first: true, last: true, length: 1 },
        },
      ];
      range(loop.open.to, loop.orElse?.from ?? end, loop.body, inside);
      if (loop.orElse !== undefined) range(loop.orElse.to, end, loop.other, scopes);
      at = loop.close?.to ?? template.length;
    }
    visitText(template.slice(at, hi), bindIn(scopes));
  };
  range(0, template.length, loops, []);
}
