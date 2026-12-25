// list-filters.ts — a placeholder's filter chain as written, the filters that choose or order a
// list's items (`where`, `sort`, `unique`, `compact`, `limit`: one implementation, for placeholders
// and loop tags), and whether such a choice would rest on a value the reader may not see.
import { stripSpanMarkText } from '../utils/redaction.js';
import { compareValues, parseWhenRhs, splitOnUnquotedDelimiter } from './comparison-expr.js';

/** What is printed where the answer needs a value the reader may not see. */
export const NOT_SHOWN = '[not shown: this depends on a hidden value]';

// Whether a single token is written in matching outer quotes.
function isQuoted(token: string): boolean {
  return (
    (token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))
  );
}

// Parses a comma-separated filter argument list with quote awareness.
// Calls splitOnUnquotedDelimiter, then strips outer quotes and trims each token; `quoted` says, per
// argument, whether it was written in quotes (fix 1, the default piece).
// An empty or whitespace-only raw string returns no argument.
function parseFilterArgs(raw: string): { args: string[]; quoted: boolean[] } {
  if (!raw.trim()) return { args: [], quoted: [] };
  const tokens = splitOnUnquotedDelimiter(raw, ',').map((token) => token.trim());
  return {
    args: tokens.map((t) => (isQuoted(t) ? t.slice(1, -1) : t)),
    quoted: tokens.map(isQuoted),
  };
}

/** One filter of a chain: its name, its arguments, and whether each was written in quotes. */
export interface ParsedFilter {
  name: string;
  args: string[];
  quoted: boolean[];
}

// Parse the filter chain from the pipe-separated expression tail.
export function parseFilters(expr: string): ParsedFilter[] {
  const segments = splitOnUnquotedDelimiter(expr, '|').slice(1); // first segment is the path
  return segments.map((seg) => {
    const colonIdx = seg.indexOf(':');
    if (colonIdx === -1) {
      return { name: seg.trim(), args: [], quoted: [] };
    }
    const name = seg.slice(0, colonIdx).trim();
    return { name, ...parseFilterArgs(seg.slice(colonIdx + 1)) };
  });
}

const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** An item's field, by a path; `undefined` when it has none, or is not a map. */
function fieldOf(item: unknown, field: string): unknown {
  let current = item;
  for (const part of field.split('.')) {
    if (!isMap(current) || !Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

/** `where`'s value: a quoted one is text; a bare one must be a number, `true`, `false` or `null`. */
function wantedBy(args: readonly string[], quoted?: readonly boolean[]): { value: unknown } | null {
  const raw = args[1]!;
  if (quoted?.[1] !== false) return { value: raw };
  const { value } = parseWhenRhs(raw);
  return typeof value === 'string' ? null : { value };
}

/** Numbers first, then texts, then anything else; an item without the field last. */
const rank = (v: unknown): number =>
  v === undefined ? 3 : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2;

/**
 * The positions of the items a filter keeps, in its order. `undefined`: a bad argument, or a filter
 * that does not choose or order items.
 */
export function listIndices(
  name: string,
  values: readonly unknown[],
  args: readonly string[],
  quoted?: readonly boolean[],
): number[] | undefined {
  const all = values.map((_, i) => i);
  switch (name) {
    case 'limit': {
      const n = parseInt(args[0] ?? '', 10);
      return isNaN(n) ? undefined : all.slice(0, n);
    }
    case 'compact':
      return all.filter((i) => values[i] !== null && values[i] !== undefined);
    case 'unique': {
      const seen = new Set<string>();
      return all.filter((i) => {
        const key = JSON.stringify(values[i]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    case 'sort': {
      if (args.length === 0) {
        const last = (i: number): number => (values[i] === undefined ? 1 : 0);
        return all.sort(
          (a, b) => last(a) - last(b) || String(values[a]).localeCompare(String(values[b])),
        );
      }
      const [field, direction = 'up'] = args;
      if (!field || args.length > 2 || (direction !== 'up' && direction !== 'down')) {
        return undefined;
      }
      const sign = direction === 'up' ? 1 : -1;
      const keys = values.map((v) => fieldOf(v, field));
      return all.sort((a, b) => {
        const x = keys[a];
        const y = keys[b];
        // The direction turns numbers among numbers and texts among texts; the kinds keep places.
        if (rank(x) !== rank(y)) return rank(x) - rank(y);
        if (typeof x === 'number') return sign * (x - (y as number));
        return typeof x === 'string' ? sign * x.localeCompare(y as string) : 0;
      });
    }
    case 'where': {
      if (args.length !== 2 || !args[0]) return undefined;
      const wanted = wantedBy(args, quoted);
      if (wanted === null) return undefined;
      return all.filter((i) =>
        compareValues('==', fieldOf(values[i], args[0]!), wanted.value, wanted.value === null),
      );
    }
    default:
      return undefined;
  }
}

/** The filters a loop's tag takes. */
const LOOP_FILTERS: readonly string[] = ['where', 'sort', 'unique', 'compact', 'limit'];

/** Whether a loop's tag can run its chain: the five filters, each with arguments it accepts. */
export function loopFiltersRun(filters: readonly ParsedFilter[]): boolean {
  return filters.every(
    (f) => LOOP_FILTERS.includes(f.name) && listIndices(f.name, [], f.args, f.quoted) !== undefined,
  );
}

/** Whether the reader is shown this value as it is (span marks, which every mask strips, aside). */
export function shownAsIs(shown: unknown, real: unknown): boolean {
  if (shown === real) return true;
  if (shown === undefined || real === undefined) return false;
  return JSON.stringify(shown) === stripSpanMarkText(JSON.stringify(real));
}

/** Whether a comparison's answer would rest on a part of `real` that is hidden. A list or a map
 *  shown as one is not: that it is there, and its length, are visible. */
export function hidesAnswer(shown: unknown, real: unknown): boolean {
  if (typeof shown === 'object' && typeof real === 'object') return false;
  return !shownAsIs(shown, real);
}

/**
 * Whether a filter's choice or order rests on a value the reader may not see: `where` and `sort` by
 * a field on each item's field, and (in a loop's tag, `whole`) `sort` and `unique` on the whole
 * items. `compact` asks only whether an item is there, which is visible. `shown` is `real` as the
 * reader is shown it, position by position.
 */
export function needsHidden(
  filter: ParsedFilter,
  real: unknown,
  shown: unknown,
  whole: boolean,
): boolean {
  const { name, args, quoted } = filter;
  const byField = name === 'where' || (name === 'sort' && args.length > 0);
  if (!byField && !(whole && (name === 'sort' || name === 'unique'))) return false;
  // A bad argument is the filter's own to report.
  if (!Array.isArray(real) || listIndices(name, [], args, quoted) === undefined) return false;
  if (!Array.isArray(shown) || shown.length !== real.length) return !shownAsIs(shown, real);
  return real.some((item, i) => {
    if (!byField) return !shownAsIs(shown[i], item);
    const value = fieldOf(item, args[0]!);
    const seen = fieldOf(shown[i], args[0]!);
    // `null` asks only whether the field is there.
    if (name === 'where' && seen !== undefined && wantedBy(args, quoted)?.value === null) {
      return false;
    }
    return hidesAnswer(seen, value);
  });
}
