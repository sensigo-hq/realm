// request-facts.ts — issue #600 PR 2 (A3): the free-text fields a request record carries are bounded
// where the record is written. `model` is the provider's text; `cache_requested` and
// `cache_requested_source` are an adapter's or a provider module's (a module may write any string);
// `cache_requested_by` and `provider` a runner's. Each passes through the one rule a stored name
// obeys (`readStoredName`: trimmed, no control character, at most 200 characters with the house
// marker). Issue #600 (the lifetime unit): `cache_auto`, an object, is normalised to its one shape
// (`normalizeCacheAuto`) or dropped.
//
// Caching 3-B (A6): the split's facts are each normalised to their one shape or dropped — a digest is
// 64 lowercase hex characters, a count a non-negative integer, a word one of its closed set — so a
// provider module's record cannot put its own text under a `fact` row.
//
// Caching 3-M (piece A-1): a request's `reference`, the copy of its predecessor, is kept only in its
// one shape, and each field inside it obeys the rule that field obeys on the request itself. Piece
// A-1b: a request's `request_in_call`, its place in its provider call, is kept as a non-negative
// safe integer or dropped. Piece B3a: a request's `cache_diagnostics`, what it asked Anthropic about a
// cache miss and what came back, is rebuilt in one of its shapes from its named keys, or dropped.
//
// Every other field a provider module can write is bounded here too: `endpoint` is free text, as
// `model` is; a count or a place is kept only as a non-negative safe integer, `cache_creation` only in
// its one shape, a yes/no only as a boolean, and `request_start` only as a time in Realm's ISO shape,
// or each is dropped.
import { CONTROL_CHAR, readStoredName } from './holder.js';
import { parseStamp } from './instants.js';
import { normalizeCacheAuto } from '../economics/cache-lifetime.js';
import { counter } from '../economics/price-source.js';
import {
  CACHE_CONTROL_FIELDS,
  CACHE_DIAGNOSTICS_WORDS,
  CACHE_MARKED_PARTS,
  CACHE_MISS_TYPES,
  CACHE_REFERENCE_SOURCES,
  type CacheControlsRejected,
  type CacheDiagnostics,
  type CacheDiagnosticsWord,
  type CacheMissReason,
  type CacheMissType,
  type CacheReference,
  type PrefixParts,
  type UsageRecord,
} from '../types/run-record.js';

/** The request fields that hold free text, bounded at the write. */
const NAME_FIELDS = [
  'model',
  'effort',
  'cache_requested',
  'cache_requested_source',
  'cache_requested_by',
  'provider',
  'endpoint',
] as const;

/**
 * Bounds the free text on each request record: for each entry that is a plain object, `model`, `effort`,
 * `cache_requested`, `cache_requested_source`, `cache_requested_by`, `provider` and `endpoint` go
 * through `readStoredName`, and a field it refuses is dropped. A valid word (`lifetime`, `stated`) is
 * unchanged. Each count and place (`request_index`, `cache_lifetime_s`, the six token counts) is kept
 * only as a non-negative safe integer, `cache_creation` only as an object of its two counts (other
 * keys gone), `cache_ttl_sent` and `cache_split_offered` only as booleans, and `request_start` only as
 * a time in Realm's ISO shape (`normalizeRequestStart`); each is deleted otherwise. An entry's own
 * `cache_auto` is replaced by its normalised form (`normalizeCacheAuto`:
 * `{ basis }`, `{ basis, gaps_s }` or (#898) `{ basis, gaps_s, prices }` with `prices` in one of its
 * five shapes, other keys gone) or deleted when that is `undefined`. Caching 3-B: each split fact
 * (`prefix_sha256`, `prefix_chars`, `prefix_parts`, `cache_marked`, `request_strict_sent`,
 * `cache_controls_rejected`, `cache_key_sent`) is kept in its one shape or deleted. Caching 3-M
 * (piece A-1b): `request_in_call` is kept when it is a non-negative safe integer, as `prefix_chars`
 * is, or deleted. Caching 3-M (piece A-1): `reference` is kept only when its `from` is a word of
 * `CACHE_REFERENCE_SOURCES` and its `request_start` a time in Realm's ISO shape, or deleted whole;
 * inside it, each copied field passes the rule it passes here and is dropped alone when it fails, and
 * any other key (a `reference`, a `request_index`, a `request_in_call`) is dropped; its
 * `agent_profile_changed` (piece C3) is kept only as `true`. Caching 3-M (piece B1):
 * `response_id` is kept only when it passes `normalizeResponseId`, or deleted. Piece B3a:
 * `cache_diagnostics` is rebuilt by `normalizeCacheDiagnostics`, or deleted. Every other field, and every entry that is not an object (a `null`, a number), passes through
 * unchanged. Total: it never throws, because it runs inside `recordDriveFailure`'s fence, where a
 * throw loses the record. It returns new objects; the input is not changed.
 */
export function boundRequestFacts(requests: readonly unknown[]): unknown[] {
  return requests.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    return boundFields({ ...(entry as Record<string, unknown>) });
  });
}

/** Applies each field's rule to `out`, in place: a field its rule refuses is deleted. */
function boundFields(out: Record<string, unknown>): Record<string, unknown> {
  for (const field of NAME_FIELDS) {
    if (!Object.hasOwn(out, field)) continue;
    const read = readStoredName(out[field]);
    if (read === undefined) delete out[field];
    else out[field] = read;
  }
  if (Object.hasOwn(out, 'cache_auto')) {
    const auto = normalizeCacheAuto(out['cache_auto']);
    if (auto === undefined) delete out['cache_auto'];
    else out['cache_auto'] = auto;
  }
  for (const [field, normalize] of SPLIT_FACT_NORMALIZERS) {
    if (!Object.hasOwn(out, field)) continue;
    const kept = normalize(out[field]);
    if (kept === undefined) delete out[field];
    else out[field] = kept;
  }
  return out;
}

/** The longest answer id kept: pydantic-ai's bound on the id it sends back. */
const RESPONSE_ID_MAX_CHARS = 256;

/**
 * Caching 3-M (piece B1) — the one check a request's `response_id` passes, at the provider adapter
 * and at the write gate (`boundRequestFacts`): a string that starts `msg_`, is at most 256
 * characters and holds no character of the house control set; anything else is `undefined`, so
 * it is dropped with no marker. An id that fails would fail the request it is later sent back in.
 */
export function normalizeResponseId(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.startsWith('msg_') &&
    value.length <= RESPONSE_ID_MAX_CHARS &&
    !CONTROL_CHAR.test(value)
    ? value
    : undefined;
}

/** A named id's answer: a word, or a reason whose `type` is a string (outside the list: `unknown`). */
function normalizeCacheMissResult(
  value: unknown,
): CacheDiagnosticsWord | CacheMissReason | undefined {
  if ((CACHE_DIAGNOSTICS_WORDS as readonly unknown[]).includes(value)) {
    return value as CacheDiagnosticsWord;
  }
  if (!plainObject(value) || typeof value['type'] !== 'string') return undefined;
  const type = (CACHE_MISS_TYPES as readonly string[]).includes(value['type'])
    ? (value['type'] as CacheMissType)
    : 'unknown';
  const tokens = counter(value['cache_missed_input_tokens']);
  return typeof tokens === 'number' ? { type, cache_missed_input_tokens: tokens } : { type };
}

/**
 * Caching 3-M (piece B3a) — the one check a request's `cache_diagnostics` passes, at the write gate
 * (`boundRequestFacts`), so a provider module's own field obeys it too. It rebuilds the value from
 * its named keys, at both levels, in one of the three shapes of `CacheDiagnostics`, and anything else
 * is `undefined`: dropped whole. A `cache_missed_input_tokens` that is no counter goes alone.
 */
function normalizeCacheDiagnostics(value: unknown): CacheDiagnostics | undefined {
  if (!plainObject(value)) return undefined;
  if (value['asked'] === false) {
    return value['cause'] === 'rejected' ? { asked: false, cause: 'rejected' } : undefined;
  }
  if (value['asked'] !== true) return undefined;
  if (value['reference_id'] === null) {
    return value['result'] === undefined ? { asked: true, reference_id: null } : undefined;
  }
  const id = normalizeResponseId(value['reference_id']);
  const result = normalizeCacheMissResult(value['result']);
  return id === undefined || result === undefined
    ? undefined
    : { asked: true, reference_id: id, result };
}

/** A SHA-256 as Realm writes it: 64 lowercase hex characters, no prefix. */
function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `prefix_parts`: `system` required, the others optional, each a digest; other keys gone. */
function normalizePrefixParts(value: unknown): PrefixParts | undefined {
  if (!plainObject(value) || !isSha256Hex(value['system'])) return undefined;
  const parts: PrefixParts = { system: value['system'] };
  for (const key of ['tools', 'prompt', 'format'] as const) {
    if (value[key] === undefined) continue;
    if (!isSha256Hex(value[key])) return undefined;
    parts[key] = value[key];
  }
  return parts;
}

/** `cache_marked`: a non-empty list of distinct words from `CACHE_MARKED_PARTS`. */
function normalizeCacheMarked(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  if (!value.every((w) => (CACHE_MARKED_PARTS as readonly unknown[]).includes(w))) return undefined;
  return new Set(value).size === value.length ? [...(value as string[])] : undefined;
}

/** `cache_controls_rejected`: its one shape — status 400, `['cache_fields']`, a `proven` word, and a
 *  non-empty list of distinct names from `CACHE_CONTROL_FIELDS`. */
function normalizeCacheControlsRejected(value: unknown): CacheControlsRejected | undefined {
  if (!plainObject(value) || value['status'] !== 400) return undefined;
  const dropped = value['dropped'];
  if (!Array.isArray(dropped) || dropped.length !== 1 || dropped[0] !== 'cache_fields') {
    return undefined;
  }
  const proven = value['proven'];
  if (proven !== 'cache_fields' && proven !== 'none') return undefined;
  const fields = value['fields'];
  if (
    !Array.isArray(fields) ||
    fields.length === 0 ||
    !fields.every((f) => (CACHE_CONTROL_FIELDS as readonly unknown[]).includes(f)) ||
    new Set(fields).size !== fields.length
  ) {
    return undefined;
  }
  return {
    status: 400,
    dropped: ['cache_fields'],
    proven,
    fields: [...(fields as CacheControlsRejected['fields'])],
  };
}

/** The keys a `reference` keeps: compile-forced to be exactly `CacheReference`'s. */
const REFERENCE_KEYS = {
  from: true,
  request_start: true,
  request_id: true,
  provider: true,
  model: true,
  effort: true,
  endpoint: true,
  cache_requested: true,
  cache_read_input_tokens: true,
  cache_creation_input_tokens: true,
  cache_write_tokens: true,
  cache_creation: true,
  cache_lifetime_s: true,
  cache_ttl_sent: true,
  cache_auto: true,
  prefix_chars: true,
  prefix_parts: true,
  cache_marked: true,
  request_strict_sent: true,
  agent_profile_changed: true,
} as const satisfies Record<keyof CacheReference, true>;

/**
 * Caching 3-M (piece A-1): `reference` in its one shape — a plain object whose `from` is a word of
 * `CACHE_REFERENCE_SOURCES` and whose `request_start` is a time in Realm's ISO shape
 * (`normalizeRequestStart`) — or `undefined` (dropped whole).
 * Its other keys of `CacheReference` each pass the rule they pass on a request (`boundFields`), and
 * one that fails is dropped alone; `agent_profile_changed` (piece C3), which no request holds, is
 * kept only as `true`, as `cache_key_sent` is, and dropped alone otherwise; every other key is
 * dropped. Key order is kept.
 */
function normalizeReference(value: unknown): CacheReference | undefined {
  if (!plainObject(value)) return undefined;
  if (!(CACHE_REFERENCE_SOURCES as readonly unknown[]).includes(value['from'])) return undefined;
  if (normalizeRequestStart(value['request_start']) === undefined) return undefined;
  const kept: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (Object.hasOwn(REFERENCE_KEYS, key)) kept[key] = value[key];
  }
  if (Object.hasOwn(kept, 'agent_profile_changed') && kept['agent_profile_changed'] !== true) {
    delete kept['agent_profile_changed'];
  }
  return boundFields(kept) as CacheReference;
}

/** A count or a place as Realm writes it: a non-negative safe integer. */
const nonNegativeSafeInteger = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

/** A yes/no as Realm writes it: a boolean. */
const booleanOnly = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

/** Realm's ISO time, as `toISOString()` writes it: `YYYY-MM-DDTHH:mm:ss`, an optional fraction of
 *  1–3 digits, then `Z` or a `±HH:MM` offset. Digits and ISO punctuation only: no other letter, no
 *  space, no parenthesis. */
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * A request's `request_start`: a string in Realm's ISO shape (`ISO_STAMP`) that is a real time
 * (`parseStamp`, the one parser of a stored stamp, reads it: a month 99 fails); anything else is
 * `undefined`. The shape comes first: `Date.parse` alone also reads a date with words or a comment
 * around it, and this field is shown as Realm's own stamp. Watcher W1b: a failed try's `sent_at`
 * is kept, and read by the step view, through this same check.
 */
export function normalizeRequestStart(value: unknown): string | undefined {
  return typeof value === 'string' && ISO_STAMP.test(value) && parseStamp(value) !== undefined
    ? value
    : undefined;
}

/** `cache_creation`: an object whose two optional keys, when present, are counts; other keys gone.
 *  Key order is kept. */
function normalizeCacheCreation(value: unknown): UsageRecord['cache_creation'] {
  if (!plainObject(value)) return undefined;
  const kept: Record<string, number> = {};
  for (const key of Object.keys(value)) {
    if (key !== 'ephemeral_5m_input_tokens' && key !== 'ephemeral_1h_input_tokens') continue;
    const count = nonNegativeSafeInteger(value[key]);
    if (count === undefined) return undefined;
    kept[key] = count;
  }
  return kept;
}

/** Caching 3-B (A6): each split fact and the one shape it is kept in (or `undefined`: dropped).
 *  Caching 3-M (piece A-1): and the request's `reference`; (piece A-1b) and its `request_in_call`;
 *  and every count, yes/no and date a request carries. */
const SPLIT_FACT_NORMALIZERS: readonly [string, (value: unknown) => unknown][] = [
  // The fields every request carries, each in its one shape.
  ['request_index', nonNegativeSafeInteger],
  ['request_start', normalizeRequestStart],
  ['prompt_tokens', nonNegativeSafeInteger],
  ['uncached_input_tokens', nonNegativeSafeInteger],
  ['cache_read_input_tokens', nonNegativeSafeInteger],
  ['cache_creation_input_tokens', nonNegativeSafeInteger],
  ['cache_write_tokens', nonNegativeSafeInteger],
  ['output_tokens', nonNegativeSafeInteger],
  ['cache_creation', normalizeCacheCreation],
  ['cache_lifetime_s', nonNegativeSafeInteger],
  ['cache_ttl_sent', booleanOnly],
  ['cache_split_offered', booleanOnly],
  ['prefix_sha256', (v) => (isSha256Hex(v) ? v : undefined)],
  ['prefix_chars', nonNegativeSafeInteger],
  ['prefix_parts', normalizePrefixParts],
  ['cache_marked', normalizeCacheMarked],
  ['request_strict_sent', (v) => (typeof v === 'boolean' ? v : undefined)],
  ['cache_controls_rejected', normalizeCacheControlsRejected],
  ['cache_key_sent', (v) => (v === true ? true : undefined)],
  ['reference', normalizeReference],
  ['request_in_call', nonNegativeSafeInteger],
  ['response_id', normalizeResponseId],
  ['cache_diagnostics', normalizeCacheDiagnostics],
];
