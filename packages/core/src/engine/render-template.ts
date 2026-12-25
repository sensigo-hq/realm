// Renders {{ }} template expressions against live run state.
// Syntax: {{ path | filter1: arg | filter2 }} or {{ path }}
// Also handles {{ workflow.context.NAME }} and {{ workflow.context.NAME.raw }}.
// Unknown references are left as-is. Object/array values are JSON-stringified.
import type { WorkflowContextSnapshot } from '../types/run-record.js';
import type { ContextWrapperFormat } from '../types/workflow-definition.js';
import { discloseValueAt, shapeOf } from '../utils/disclosure-walk.js';
import { WHOLE_NAMED_MARKER, type DisclosureSet, type DisclosureTier } from '../utils/redaction.js';
import { splitOnUnquotedDelimiter } from './comparison-expr.js';
import { realmLoops, renderLoops, walkLoops, type Bind, type Rendered } from './template-blocks.js';

/**
 * Resolves a dot-path like "context.resources.review_security.findings"
 * against the given root object. Returns undefined if any segment is missing.
 */
export function resolvePath(path: string, root: Record<string, unknown>): unknown {
  const parts = path.trim().split('.');
  let current: unknown = root;
  for (const part of parts) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

// ─── Filter system ────────────────────────────────────────────────────────────

type FilterResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'unknown_filter'; filterName: string }
  | { ok: false; reason: 'type_mismatch' };

/** Thrown by renderTemplate when strict mode is on and an unknown filter is encountered. */
export class UnknownFilterError extends Error {
  constructor(public readonly filterName: string) {
    super(`Unknown filter: '${filterName}'`);
    this.name = 'UnknownFilterError';
  }
}

// Static lookup table for date formatting presets used by the `date` filter.
const DATE_PRESETS: Record<string, (d: Date) => string> = {
  short: (d) =>
    new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(d),
  long: (d) =>
    new Intl.DateTimeFormat('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(d),
  iso: (d) => d.toISOString().slice(0, 10),
  time: (d) =>
    new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'UTC',
    }).format(d),
  datetime: (d) =>
    new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'UTC',
    }).format(d),
};

/**
 * Applies a single named filter to a value and returns a FilterResult.
 * Exported for direct testing of individual filter behaviour.
 */
/**
 * #715 (b) (02 §D.4, D6-22): the instant a template is rendered at, from its caller — the filter
 * reads no clock. `{ at }`: a text rendered for one reply (a step's prompt), judged at that reply's
 * snapshot. `'stored'`: a text stored in a record (a question's message), where time is written as
 * an absolute instant (a relative phrase would be false by the time anyone reads it).
 */
export type RenderTime = { at: Date } | 'stored';

export function applyFilter(
  value: unknown,
  filterName: string,
  args: string[],
  // #715 (b) (02 §D.4): the render instant; with none, `from_now` leaves its placeholder (no clock).
  time?: RenderTime,
  // Fix 1, the default piece: per argument, whether it was written in quotes, from the one parse.
  // Absent, every argument counts as quoted, so a direct caller keeps today's result.
  quoted?: readonly boolean[],
): FilterResult {
  switch (filterName) {
    case 'bullets': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      if (value.length === 0) return { ok: true, value: undefined };
      return { ok: true, value: value.map((item) => `• ${String(item)}`).join('\n') };
    }

    case 'join': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      const sep = args[0] ?? ', ';
      return { ok: true, value: value.map((item) => String(item)).join(sep) };
    }

    case 'default': {
      // Fix 1, the default piece: a fallback written without quotes keeps its type when it is a JSON
      // number or true/false (`| default: 0 | round: 2` gives `0.00`); anything else is text.
      const fallback = quoted?.[0] === false ? typedLiteral(args[0] ?? '') : (args[0] ?? '');
      if (value === null || value === undefined) return { ok: true, value: fallback };
      return { ok: true, value };
    }

    case 'upper': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.toUpperCase() };
    }

    case 'lower': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.toLowerCase() };
    }

    case 'capitalize': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      if (value.length === 0) return { ok: true, value: '' };
      return { ok: true, value: value.charAt(0).toUpperCase() + value.slice(1) };
    }

    case 'truncate': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      const rawArg = args[0];
      if (rawArg === undefined) return { ok: false, reason: 'type_mismatch' };
      const limit = parseInt(rawArg, 10);
      if (isNaN(limit)) return { ok: false, reason: 'type_mismatch' };
      if (value.length <= limit) return { ok: true, value };
      // Find last word boundary at or before limit.
      const sub = value.slice(0, limit);
      const boundary = sub.lastIndexOf(' ');
      const cut = boundary > 0 ? sub.slice(0, boundary) : sub;
      return { ok: true, value: `${cut}…` };
    }

    // ─── Tier 2 filters ───────────────────────────────────────────────────

    case 'pluck': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      const key = args[0];
      if (!key) return { ok: false, reason: 'type_mismatch' };
      const result: unknown[] = [];
      for (const item of value) {
        if (typeof item !== 'object' || item === null) continue;
        const record = item as Record<string, unknown>;
        if (Object.prototype.hasOwnProperty.call(record, key)) {
          result.push(record[key]);
        }
      }
      return { ok: true, value: result };
    }

    case 'count': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: String(value.length) };
    }

    case 'limit': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      const rawLimit = args[0];
      if (rawLimit === undefined) return { ok: false, reason: 'type_mismatch' };
      const n = parseInt(rawLimit, 10);
      if (isNaN(n)) return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.slice(0, n) };
    }

    case 'compact': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.filter((item) => item !== null && item !== undefined) };
    }

    case 'round': {
      if (typeof value !== 'number') return { ok: false, reason: 'type_mismatch' };
      const rawDecimals = args[0];
      let decimals = 0;
      if (rawDecimals !== undefined && rawDecimals !== '') {
        const parsed = parseInt(rawDecimals, 10);
        if (isNaN(parsed)) return { ok: false, reason: 'type_mismatch' };
        decimals = parsed;
      }
      return { ok: true, value: value.toFixed(decimals) };
    }

    case 'floor': {
      if (typeof value !== 'number') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: String(Math.floor(value)) };
    }

    case 'ceil': {
      if (typeof value !== 'number') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: String(Math.ceil(value)) };
    }

    case 'abs': {
      if (typeof value !== 'number') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: String(Math.abs(value)) };
    }

    case 'number_format': {
      if (typeof value !== 'number') return { ok: false, reason: 'type_mismatch' };
      const rawDecimals = args[0];
      let decimals = 0;
      if (rawDecimals !== undefined && rawDecimals !== '') {
        const parsed = parseInt(rawDecimals, 10);
        if (isNaN(parsed)) return { ok: false, reason: 'type_mismatch' };
        decimals = parsed;
      }
      const opts: Intl.NumberFormatOptions =
        decimals === 0
          ? { maximumFractionDigits: 0 }
          : { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
      return { ok: true, value: new Intl.NumberFormat('en-US', opts).format(value) };
    }

    case 'percent': {
      if (typeof value !== 'number') return { ok: false, reason: 'type_mismatch' };
      const rawDecimals = args[0];
      let decimals = 0;
      if (rawDecimals !== undefined && rawDecimals !== '') {
        const parsed = parseInt(rawDecimals, 10);
        if (isNaN(parsed)) return { ok: false, reason: 'type_mismatch' };
        decimals = parsed;
      }
      return { ok: true, value: `${(value * 100).toFixed(decimals)}%` };
    }

    case 'replace': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      const search = args[0];
      const replacement = args[1];
      if (search === undefined || replacement === undefined)
        return { ok: false, reason: 'type_mismatch' };
      if (search === '') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.replaceAll(search, replacement) };
    }

    case 'yesno': {
      if (typeof value !== 'boolean') return { ok: false, reason: 'type_mismatch' };
      if (args.length >= 2) {
        return { ok: true, value: value ? args[0] : args[1] };
      }
      // zero or one arg: fall back to defaults (preserves Phase 43b promise)
      return { ok: true, value: value ? 'yes' : 'no' };
    }

    case 'and_join': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      if (value.length === 0) return { ok: true, value: undefined };
      const strs = value.map((item) => String(item));
      if (strs.length === 1) return { ok: true, value: strs[0] };
      if (strs.length === 2) return { ok: true, value: `${strs[0]} and ${strs[1]}` };
      const last = strs[strs.length - 1];
      const rest = strs.slice(0, -1);
      return { ok: true, value: `${rest.join(', ')}, and ${last}` };
    }

    case 'trim': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.trim() };
    }

    case 'first': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      if (value.length === 0) return { ok: true, value: undefined };
      return { ok: true, value: value[0] };
    }

    case 'last': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      if (value.length === 0) return { ok: true, value: undefined };
      return { ok: true, value: value[value.length - 1] };
    }

    case 'sum': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      if (value.length === 0) return { ok: true, value: '0' };
      let total = 0;
      for (const item of value) {
        if (typeof item !== 'number') return { ok: false, reason: 'type_mismatch' };
        total += item;
      }
      return { ok: true, value: String(total) };
    }

    case 'flatten': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.flat(1) };
    }

    case 'split': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      const delimiter = args[0];
      if (delimiter === undefined || delimiter === '')
        return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: value.split(delimiter) };
    }

    case 'sort': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      const sorted = [...value].sort((a, b) => String(a).localeCompare(String(b)));
      return { ok: true, value: sorted };
    }

    case 'unique': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type_mismatch' };
      const seen = new Set<string>();
      const result: unknown[] = [];
      for (const item of value) {
        const key = JSON.stringify(item);
        if (!seen.has(key)) {
          seen.add(key);
          result.push(item);
        }
      }
      return { ok: true, value: result };
    }

    case 'title': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      return {
        ok: true,
        value: value.replace(/\S+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1)),
      };
    }

    case 'code': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: `\`${value}\`` };
    }

    case 'indent': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      const raw = args[0];
      if (raw === undefined) return { ok: false, reason: 'type_mismatch' };
      const n = parseInt(raw, 10);
      if (isNaN(n)) return { ok: false, reason: 'type_mismatch' };
      if (n === 0) return { ok: true, value };
      const prefix = ' '.repeat(n);
      return {
        ok: true,
        value: value
          .split('\n')
          .map((line) => (line.length > 0 ? prefix + line : line))
          .join('\n'),
      };
    }

    case 'date': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      const d = new Date(value);
      if (isNaN(d.getTime())) return { ok: false, reason: 'type_mismatch' };
      const preset = args[0] ?? 'short';
      const formatter = DATE_PRESETS[preset];
      if (!formatter) return { ok: false, reason: 'type_mismatch' };
      return { ok: true, value: formatter(d) };
    }

    case 'from_now': {
      if (typeof value !== 'string') return { ok: false, reason: 'type_mismatch' };
      const d = new Date(value);
      if (isNaN(d.getTime())) return { ok: false, reason: 'type_mismatch' };
      // #715 (b) (02 §D.4, D6-22): no clock read — the caller's instant, or the absolute instant
      // in a stored text; with neither, the placeholder stays.
      if (time === undefined) return { ok: false, reason: 'type_mismatch' };
      if (time === 'stored') return { ok: true, value: d.toISOString() };
      const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
      const diffMs = d.getTime() - time.at.getTime();
      const diffSec = Math.round(diffMs / 1000);
      const absSec = Math.abs(diffSec);
      if (absSec < 60) return { ok: true, value: rtf.format(diffSec, 'second') };
      const diffMin = Math.round(diffMs / 60000);
      const absMin = Math.abs(diffMin);
      if (absMin < 60) return { ok: true, value: rtf.format(diffMin, 'minute') };
      const diffHr = Math.round(diffMs / 3600000);
      const absHr = Math.abs(diffHr);
      if (absHr < 24) return { ok: true, value: rtf.format(diffHr, 'hour') };
      const diffDay = Math.round(diffMs / 86400000);
      return { ok: true, value: rtf.format(diffDay, 'day') };
    }

    case 'duration': {
      if (typeof value !== 'number') return { ok: false, reason: 'type_mismatch' };
      if (value < 0) return { ok: false, reason: 'type_mismatch' };
      const totalSec = Math.floor(value / 1000);
      if (totalSec < 60) return { ok: true, value: `${totalSec}s` };
      const mins = Math.floor(totalSec / 60);
      const secs = totalSec % 60;
      return { ok: true, value: `${mins}m ${secs}s` };
    }

    default:
      return { ok: false, reason: 'unknown_filter', filterName };
  }
}

// Whether a single token is written in matching outer quotes.
function isQuoted(token: string): boolean {
  return (
    (token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))
  );
}

// Strip outer matching quotes from a single token.
function stripOuterQuotes(token: string): string {
  return isQuoted(token) ? token.slice(1, -1) : token;
}

/** A JSON number: no leading zero (`007` stays text), an optional fraction and exponent. */
const JSON_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/**
 * Fix 1, the default piece: an argument written without quotes, as `default` reads it — a JSON number
 * as a number, `true` or `false` as true or false, anything else as the text it is.
 */
function typedLiteral(text: string): unknown {
  if (text === 'true') return true;
  if (text === 'false') return false;
  return JSON_NUMBER.test(text) ? Number(text) : text;
}

// splitOnUnquotedDelimiter now lives in comparison-expr.ts (shared with condition splitting) and is
// imported above — keeping one quote-aware primitive across template rendering and condition parsing.

function splitOnUnquotedPipes(expr: string): string[] {
  return splitOnUnquotedDelimiter(expr, '|');
}

// Parses a comma-separated filter argument list with quote awareness.
// Calls splitOnUnquotedDelimiter, then strips outer quotes and trims each token; `quoted` says, per
// argument, whether it was written in quotes (fix 1, the default piece).
// An empty or whitespace-only raw string returns no argument.
function parseFilterArgs(raw: string): { args: string[]; quoted: boolean[] } {
  if (!raw.trim()) return { args: [], quoted: [] };
  const tokens = splitOnUnquotedDelimiter(raw, ',').map((token) => token.trim());
  return { args: tokens.map(stripOuterQuotes), quoted: tokens.map(isQuoted) };
}

/** One filter of a chain: its name, its arguments, and whether each was written in quotes. */
export interface ParsedFilter {
  name: string;
  args: string[];
  quoted: boolean[];
}

// Parse the filter chain from the pipe-separated expression tail.
// Returns an array of { name, args, quoted } entries.
function parseFilters(expr: string): ParsedFilter[] {
  const segments = splitOnUnquotedPipes(expr).slice(1); // first segment is the path
  return segments.map((seg) => {
    const colonIdx = seg.indexOf(':');
    if (colonIdx === -1) {
      return { name: seg.trim(), args: [], quoted: [] };
    }
    const name = seg.slice(0, colonIdx).trim();
    return { name, ...parseFilterArgs(seg.slice(colonIdx + 1)) };
  });
}

/**
 * Fix 1, piece 3b: one placeholder's parts by the filter chain's own split — its path (the text
 * before the first unquoted `|`, trimmed) and its chain as {@link parseFilters} reads it. `display`
 * renders by it; an expression with no unquoted `|` has an empty chain.
 */
export function placeholderParts(expr: string): {
  path: string;
  filters: ParsedFilter[];
} {
  return { path: splitOnUnquotedPipes(expr)[0]!.trim(), filters: parseFilters(expr) };
}

// ─── renderTemplate ────────────────────────────────────────────────────────────

/**
 * Matches {{ path }} and {{ path | filter | filter: arg }} — renderTemplate's own placeholder.
 * [^{}]+ excludes both { and } from the expression body:
 *   - Excluding } prevents the match from spanning past the closing }}.
 *   - Excluding { prevents O(N²) backtracking on adversarial inputs like many repetitions of
 *     "{{{{|" — where [^}]+ would try matching { chars repeatedly at each start position. Valid
 *     template expressions never contain { or }. Whitespace is trimmed in code below via .trim().
 * #729 PR-4: exported so the gate mint counts a message's placeholders, filtered ones included, by
 * the same rule this function substitutes them by.
 */
export const TEMPLATE_PLACEHOLDER = /\{\{([^{}]+)\}\}/g;

/**
 * The filter-mask fix (B1): what a render masks each resolved value with, BEFORE its filters run — the
 * host's disclosure set and the tier the render site names (a gate's question: `declared`; a step's
 * prompt and instructions: the set's audience tier).
 */
export interface RenderDisclosure {
  readonly set: DisclosureSet;
  readonly tier: DisclosureTier;
  /**
   * Gap 2, unit (iv-a1): a stronger tier for a step's failure message (`$settlement.<step>.message`).
   * A value at a path that holds such messages ({@link holdsFailureMessages}) has each of them hidden
   * at this tier first, on a copy, before the `tier` pass and before any filter (a question's: `all`).
   */
  readonly failureMessagesAt?: DisclosureTier;
  /**
   * Gap 2, unit (iv-a2-i): each failure message at such a path shown as its shape instead,
   * `‹string, N characters›` (N its length on the record), first, on a copy, before the `tier` pass
   * and before any filter — so a filter sees the shape whole. A message already wholly a named
   * marker (over 500 characters, `‹N characters, not kept›`) stays as it is. `onShaped` is called for
   * each message shaped. Set by the renders a door's `hidden` set reaches (a step's prompt, a gated
   * step's instructions), never by the question's.
   */
  readonly failureMessagesShaped?: { readonly onShaped?: () => void };
}

/** Where a failure message sits in a render's context: `context.resources.$settlement.<step>.message`. */
const FAILURE_MESSAGE_LEAF: readonly string[] = [
  'context',
  'resources',
  '$settlement',
  '*',
  'message',
];

/**
 * Gap 2, unit (iv-a1): whether the value at `path` holds a step's failure message — the field's own
 * path, or a shorter one that holds it (`context.resources.$settlement.<step>`,
 * `context.resources.$settlement`, `context.resources`, `context`).
 */
export function holdsFailureMessages(path: string): boolean {
  const segments = path.trim().split('.');
  if (segments.length > FAILURE_MESSAGE_LEAF.length) return false;
  return segments.every((s, i) => FAILURE_MESSAGE_LEAF[i] === '*' || FAILURE_MESSAGE_LEAF[i] === s);
}

/**
 * Gap 2, unit (iv-a2-ii): whether any placeholder of `template` reads a path that holds a failure
 * message ({@link holdsFailureMessages}): the only placeholders a shape mode can change, so a question
 * whose template has none is never rendered a second time for its twin.
 */
export function templateReadsFailureMessages(template: string): boolean {
  let reads = false;
  // A question's template: every loop is Realm's, and an item's name stands for its list's path.
  walkLoops(template, realmLoops(template, true), (text, bind) => {
    for (const m of text.matchAll(TEMPLATE_PLACEHOLDER)) {
      const path = m[1]!.split('|')[0]!.trim();
      if (holdsFailureMessages(bind(path)?.read ?? path)) reads = true;
    }
  });
  return reads;
}

/** Where a condition reads a failure message: `$settlement.<step>.message`, on the bare root a
 *  `when`, a guard and a precondition resolve against. */
const CONDITION_FAILURE_MESSAGE_LEAF: readonly string[] = ['$settlement', '*', 'message'];

/**
 * Gap 2, unit (iv-a2-i): whether a condition's left-hand `path` reads a step's failure message — the
 * field's own path, or a shorter one that holds it (`$settlement.<step>`, `$settlement`).
 */
export function conditionReadsFailureMessages(path: string): boolean {
  const segments = path.trim().split('.');
  if (segments.length > CONDITION_FAILURE_MESSAGE_LEAF.length) return false;
  return segments.every(
    (s, i) => CONDITION_FAILURE_MESSAGE_LEAF[i] === '*' || CONDITION_FAILURE_MESSAGE_LEAF[i] === s,
  );
}

/** `value`, read at `path`, with each failure message it holds passed through `leaf`: a copy, never a
 *  write. */
function failureMessagesHidden(
  value: unknown,
  path: string,
  leaf: (message: unknown) => unknown,
): unknown {
  if (!holdsFailureMessages(path)) return value;
  const hide = (node: unknown, depth: number): unknown => {
    if (depth === FAILURE_MESSAGE_LEAF.length) return leaf(node);
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return node;
    const obj = node as Record<string, unknown>;
    const key = FAILURE_MESSAGE_LEAF[depth]!;
    if (key === '*') {
      return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, hide(v, depth + 1)]));
    }
    return Object.hasOwn(obj, key) ? { ...obj, [key]: hide(obj[key], depth + 1) } : node;
  };
  return hide(value, path.trim().split('.').length);
}

/** #729 PR-4: renderTemplate's options. */
export interface RenderTemplateOptions {
  strict?: boolean;
  /**
   * #729 PR-4 (01 (b)): called with each RESOLVED value, as rendered, and its path; its return is
   * substituted instead. Never called for a placeholder left unresolved (an unknown path, a type
   * mismatch, an unknown filter in lenient mode), which stays in the text as before — so a caller's
   * scan for unresolved placeholders reads the same text it read before the hook.
   */
  onSubstitution?: (rendered: string, path: string) => string;
  /**
   * Caching 3-B (C1): a pure OBSERVER, called for EVERY placeholder — resolved or not — after its
   * replacement text is final (after {@link onSubstitution} has returned). Its return is ignored: it
   * cannot change the output. `start`/`end` are the replacement's offsets in the OUTPUT, accumulated
   * from the actual replacement lengths (an unresolved placeholder's re-emitted text counts).
   */
  onPlaceholder?: (event: PlaceholderEvent) => void;
  /**
   * #715 (b) (02 §D.4, D6-22): the instant the template is rendered at — `{ at }` for a text rendered
   * for one reply, `'stored'` for a text stored in a record (time written as an absolute instant).
   * With none, a `from_now` placeholder is left as written: the filter never reads a clock.
   */
  time?: RenderTime;
  /**
   * The filter-mask fix (B1): when given, each RESOLVED value is masked before its filter chain runs
   * (the disclosure walk over its string leaves and keys, at the given tier), so a filter never sees
   * a hidden value and never changes one into a form the sink's mask no longer knows. A value that
   * is wholly a marker stops its chain: it is shown as the marker. The hooks keep their contracts
   * ({@link onSubstitution} still sees the final string). Without it, values render as before.
   */
  disclosure?: RenderDisclosure;
  /** Text loops: an approval question's render, where every loop is Realm's (`realmLoops`). */
  everyLoop?: boolean;
  /**
   * Only for a template with a loop of Realm's: the path first read by each reference that found
   * nothing (a loop not run, an unfiltered placeholder left), once per reference as written.
   */
  onUnresolved?: (path: string) => void;
  /** Text loops: called at each loop of Realm's with the output offset where its line starts. */
  onLoop?: (lineStart: number) => void;
}

/**
 * Caching 3-B (C1): one placeholder as rendered. `resolved` is true exactly when a value came out of
 * it — the same funnel that calls {@link RenderTemplateOptions.onSubstitution}, never a comparison
 * of the output with `{{ … }}` (a value can be that text). `filters` is its chain's filter names, in
 * order; `path` is the text before the first `|`, trimmed.
 */
export interface PlaceholderEvent {
  path: string;
  filters: readonly string[];
  resolved: boolean;
  start: number;
  end: number;
}

/**
 * Renders all {{ ... }} expressions in a template string against the provided context.
 * Supports pipe-filter syntax: {{ path | filter1: arg | filter2 }}
 *
 * - Strings: inserted as-is (after filter chain)
 * - Objects/arrays: JSON.stringify with 2-space indent (no filters)
 * - undefined/unresolvable or type_mismatch: left as {{ expression }}
 * - unknown_filter in strict mode: throws UnknownFilterError
 * - unknown_filter in lenient mode: leaves placeholder intact
 * - every filter NAME in a chain is checked before any filter runs, so an unknown name is reported
 *   even where an earlier filter would fail on the value (the filter-mask fix, B1)
 * - with `options.disclosure`: each resolved value masked before its filters (see the option)
 *
 * Handles the workflow.context.* namespace when workflowContext is provided.
 */
export function renderTemplate(
  template: string,
  context: {
    evidenceByStep: Record<string, Record<string, unknown>>;
    runParams: Record<string, unknown>;
    workflowContext?: {
      snapshots: Record<string, WorkflowContextSnapshot>;
      wrapper: ContextWrapperFormat;
    };
  },
  options?: RenderTemplateOptions,
): string {
  // One placeholder's replacement, and whether a value came out of it: a resolved value passes
  // through the hook when one is given (and only a resolved one does — `resolved()` is the funnel the
  // observer's `resolved` reads).
  let came: boolean;
  const resolved = (rendered: string, path: string): string => {
    came = true;
    return options?.onSubstitution !== undefined
      ? options.onSubstitution(rendered, path)
      : rendered;
  };
  // The filter-mask fix (B1): a resolved value as the render site masks it, before any filter.
  const disclosure = options?.disclosure;
  // Gap 2, unit (iv-a1): a failure message first at its own tier, then every value at the site's.
  // Unit (iv-a2-i): or first as its shape, under a door's `hidden`.
  const shaped = disclosure?.failureMessagesShaped;
  const messageLeaf = (message: unknown): unknown => {
    if (shaped !== undefined) {
      if (typeof message !== 'string' || WHOLE_NAMED_MARKER.test(message)) return message;
      shaped.onShaped?.();
      return shapeOf(message);
    }
    return discloseValueAt(message, disclosure!.set, disclosure!.failureMessagesAt!);
  };
  const masked = (value: unknown, path: string): unknown =>
    disclosure !== undefined && value !== undefined
      ? discloseValueAt(
          shaped !== undefined || disclosure.failureMessagesAt !== undefined
            ? failureMessagesHidden(value, path, messageLeaf)
            : value,
          disclosure.set,
          disclosure.tier,
        )
      : value;
  // `rawPath`: the path read (inside a loop, the item's own); `counter`: a loop counter's value.
  const replacementOf = (expr: string, rawPath: string, counter?: { value: unknown }): string => {
    const hasFilters = expr.includes('|');
    const fullExpr = expr.trim();

    // Workflow context namespace — handled before the generic path resolver.
    if (rawPath.startsWith('workflow.context.') && context.workflowContext) {
      if (!hasFilters) {
        const value = resolveWorkflowContextRef(rawPath, context.workflowContext);
        return value === undefined
          ? `{{ ${fullExpr} }}`
          : resolved(String(masked(value, rawPath)), rawPath);
      }
    }

    const rawValue = counter !== undefined ? counter.value : valueAt(rawPath);
    // A counter is Realm's own number, not run data: it is not masked.
    const funnel = (value: unknown): unknown =>
      counter !== undefined ? value : masked(value, rawPath);

    if (!hasFilters) {
      // Original coercion behaviour.
      if (rawValue === undefined) return `{{ ${fullExpr} }}`;
      const value = funnel(rawValue);
      if (typeof value === 'string') return resolved(value, rawPath);
      return resolved(JSON.stringify(value, null, 2), rawPath);
    }

    // Filter chain processing.
    const filters = parseFilters(expr);
    // The filter-mask fix (B1): every filter NAME is checked before any filter runs, for every value
    // (a hidden one stops its chain early, so a later unknown name would otherwise go unreported).
    for (const { name } of filters) {
      if (!Object.hasOwn(FILTER_STABILITY, name)) {
        if (options?.strict === true) throw new UnknownFilterError(name);
        return `{{ ${fullExpr} }}`;
      }
    }
    let current: unknown = funnel(rawValue);

    for (const { name, args, quoted } of filters) {
      // B1: a value that is wholly a marker (a member masked whole, or a shape) is shown as it is —
      // no filter re-cases, cuts or reads it. Only on a masking render: without a set, as before.
      if (
        disclosure !== undefined &&
        typeof current === 'string' &&
        WHOLE_NAMED_MARKER.test(current)
      ) {
        break;
      }
      const result = applyFilter(current, name, args, options?.time, quoted);
      if (!result.ok) {
        if (result.reason === 'unknown_filter') {
          if (options?.strict === true) {
            throw new UnknownFilterError(result.filterName);
          }
          // Lenient: leave placeholder intact.
          return `{{ ${fullExpr} }}`;
        }
        // type_mismatch: always leave placeholder intact.
        return `{{ ${fullExpr} }}`;
      }
      current = result.value;
    }

    // After filter chain — coerce to string.
    if (current === undefined || current === null) return `{{ ${fullExpr} }}`;
    if (typeof current === 'string') return resolved(current, rawPath);
    return resolved(JSON.stringify(current, null, 2), rawPath);
  };
  // Generic path resolution — context.resources.* and run.params.*
  const root: Record<string, unknown> = {
    context: { resources: context.evidenceByStep },
    run: { params: context.runParams },
  };
  const valueAt = (path: string): unknown =>
    path.startsWith('workflow.context.') && context.workflowContext
      ? resolveWorkflowContextRef(path, context.workflowContext)
      : resolvePath(path, root);
  // The text between placeholders is copied as is, and each placeholder's replacement is inserted
  // literally (as `String.prototype.replace` inserts a replacer function's return): the output is
  // byte-identical to the former `template.replace(TEMPLATE_PLACEHOLDER, …)`, with or without an
  // observer.
  const renderText = (part: string, bind?: Bind): Rendered<PlaceholderEvent> => {
    let out = '';
    let last = 0;
    const events: PlaceholderEvent[] = [];
    const missed: Array<[string, string]> = [];
    for (const m of part.matchAll(TEMPLATE_PLACEHOLDER)) {
      const expr = m[1]!;
      out += part.slice(last, m.index);
      came = false;
      // The path is the text before the first pipe; inside a loop, an item's name reads the item's
      // own path, and `loop.` reads a counter.
      const written = expr.split('|')[0]!.trim();
      const bound = bind?.(written);
      const path = bound?.read ?? written;
      const text = replacementOf(expr, path, bound?.counter);
      const start = out.length;
      out += text;
      last = m.index + m[0].length;
      // Only an unfiltered reference counts as not found, as in the gate's own search of a text.
      if (!came && /^\s*[\w.$-]+\s*$/.test(expr)) missed.push([expr.trim(), path]);
      if (options?.onPlaceholder !== undefined) {
        const pipeIdx = expr.indexOf('|');
        events.push({
          path,
          filters: pipeIdx === -1 ? [] : parseFilters(expr).map((f) => f.name),
          resolved: came,
          start,
          end: out.length,
        });
      }
    }
    return { text: out + part.slice(last), events, missed };
  };
  const loops = realmLoops(template, options?.everyLoop === true);
  const rendered =
    loops.length === 0
      ? renderText(template)
      : renderLoops(template, loops, {
          valueAt,
          renderText,
          keepNotRun: true,
          ...(options?.onLoop !== undefined ? { onLoop: options.onLoop } : {}),
        });
  for (const event of rendered.events) options?.onPlaceholder?.(event);
  if (loops.length > 0 && options?.onUnresolved !== undefined) {
    // One per reference as written: a field missing from every item is one reference.
    const found = new Map<string, string>();
    for (const [reference, path] of rendered.missed) {
      if (!found.has(reference)) found.set(reference, path);
    }
    for (const path of found.values()) options.onUnresolved(path);
  }
  return rendered.text;
}

/**
 * Caching 3-B (C1, D4.4-3): whether a filter's output depends only on its input. `from_now` reads
 * the clock: UNSTABLE. `date` and `sort` are STABLE per runner only — `date` parses a zone-less
 * string in the runner's zone, `sort` compares by the runner's locale — the named exceptions to the
 * differential cell, their per-runner cost recorded. Keyed by EVERY case label of
 * {@link applyFilter}'s switch (a witness cell parses the switch and compares the key sets);
 * `wrapContent`'s three are not filters. A name not in the table is UNSTABLE.
 */
export const FILTER_STABILITY = {
  bullets: 'stable',
  join: 'stable',
  default: 'stable',
  upper: 'stable',
  lower: 'stable',
  capitalize: 'stable',
  truncate: 'stable',
  pluck: 'stable',
  count: 'stable',
  limit: 'stable',
  compact: 'stable',
  round: 'stable',
  floor: 'stable',
  ceil: 'stable',
  abs: 'stable',
  number_format: 'stable',
  percent: 'stable',
  replace: 'stable',
  yesno: 'stable',
  and_join: 'stable',
  trim: 'stable',
  first: 'stable',
  last: 'stable',
  sum: 'stable',
  flatten: 'stable',
  split: 'stable',
  sort: 'stable',
  unique: 'stable',
  title: 'stable',
  code: 'stable',
  indent: 'stable',
  date: 'stable',
  from_now: 'unstable',
  duration: 'stable',
} as const satisfies Record<string, 'stable' | 'unstable'>;

/**
 * Caching 3-B (C1, D4.4-3): a placeholder is STABLE — its replacement is the same on every run of the
 * workflow — iff a value came out of it, its path is `workflow.context.*` (the workflow's own files,
 * loaded at the run's start), and every filter in its chain is STABLE in {@link FILTER_STABILITY}. An
 * unresolved placeholder is unstable (its text may resolve on a later run), as is any other path (a
 * run's parameters, a step's evidence). `default` rescuing an absent context path is stable.
 */
export function isStablePlaceholder(event: PlaceholderEvent): boolean {
  return (
    event.resolved &&
    event.path.startsWith('workflow.context.') &&
    event.filters.every(
      (name) =>
        Object.hasOwn(FILTER_STABILITY, name) &&
        FILTER_STABILITY[name as keyof typeof FILTER_STABILITY] === 'stable',
    )
  );
}

/**
 * Where a rendered text stops repeating between runs, in UTF-16 code units.
 * @public
 */
export interface StableBoundary {
  chars: number;
  unit: 'utf16';
}

/**
 * Caching 3-B (C1): {@link renderTemplate} with an observer that finds the FIRST UNSTABLE placeholder.
 * `stable.chars` is that placeholder's `start` in the output, or the text's length when none is
 * unstable: everything before it repeats on every run, so a provider can cache it. The text is
 * byte-identical to `renderTemplate`'s (the observer cannot change it). No digest of the raw head is
 * computed: both consumers digest the DISCLOSED head (M4). The gate mint never calls this.
 */
export function renderTemplateWithBoundary(
  template: string,
  context: Parameters<typeof renderTemplate>[1],
  options?: RenderTemplateOptions,
): { text: string; stable: StableBoundary } {
  let firstUnstable: number | undefined;
  // A loop's text depends on run data: the head ends where the first loop's line starts, at the latest.
  let firstLoop: number | undefined;
  const text = renderTemplate(template, context, {
    ...options,
    onPlaceholder: (event) => {
      options?.onPlaceholder?.(event);
      if (firstUnstable === undefined && !isStablePlaceholder(event)) firstUnstable = event.start;
    },
    onLoop: (lineStart) => {
      firstLoop ??= lineStart;
    },
  });
  const chars = Math.min(firstUnstable ?? text.length, firstLoop ?? text.length);
  return { text, stable: { chars, unit: 'utf16' } };
}

function resolveWorkflowContextRef(
  path: string,
  ctx: { snapshots: Record<string, WorkflowContextSnapshot>; wrapper: ContextWrapperFormat },
): string | undefined {
  // path format: "workflow.context.NAME" or "workflow.context.NAME.raw"
  const segments = path.split('.');
  if (segments.length < 3) return undefined;

  const isRaw = segments[segments.length - 1] === 'raw';
  // Name is everything between "workflow.context." and the optional ".raw"
  const name = isRaw ? segments.slice(2, -1).join('.') : segments.slice(2).join('.');

  const snapshot = ctx.snapshots[name];
  if (!snapshot || snapshot.error !== undefined) return undefined;

  return isRaw ? snapshot.content : wrapContent(name, snapshot.content, ctx.wrapper);
}

function wrapContent(name: string, content: string, wrapper: ContextWrapperFormat): string {
  switch (wrapper) {
    case 'xml':
      return `<${name}>\n${content}\n</${name}>`;
    case 'brackets':
      return `[${name}]\n${content}\n[/${name}]`;
    case 'none':
      return content;
  }
}
