// Shared redaction/bounding primitives (issue #111 extraction — were inline in
// adapters/adapter-utils.ts's redactErrorBody). Neutral module: no imports from engine/ or
// adapters/, so both can depend on it without creating an import cycle between them.

import { variantsOf } from './redaction-variants.js';

// The realistic PII an API error body or a resolved evidence value echoes back: an email address.
// The three tests below read one character each: no repetition, no backtracking.
const isLocal = (c: string): boolean => /[A-Za-z0-9_.+-]/.test(c);
const isLabel = (c: string): boolean => /[A-Za-z0-9_-]/.test(c);
const isTail = (c: string): boolean => /[A-Za-z0-9_.-]/.test(c);

/** The index after a domain `[\w-]+\.[\w.-]+` starting at `p`, or -1. */
function domainEnd(s: string, p: number): number {
  const n = s.length;
  let q = p;
  // `[\w-]+`, greedy; it cannot contain '.', so a shorter run never helps.
  while (q < n && isLabel(s[q]!)) q += 1;
  if (q === p || q >= n || s[q] !== '.') return -1;
  let r = q + 1;
  // `[\w.-]+`, greedy; nothing follows, so the longest run is the match.
  while (r < n && isTail(s[r]!)) r += 1;
  return r === q + 1 ? -1 : r;
}

/** Scrubs email addresses from `s`, replacing each with `[REDACTED_EMAIL]`. */
export function scrubEmail(s: string): string {
  // The language of /[\w.+-]+@[\w-]+\.[\w.-]+/g, scanned once (CodeQL #28: the regex re-walked a
  // run of local-part characters from every position — quadratic on a hostile body).
  let out = '';
  let i = 0;
  const n = s.length;
  while (i < n) {
    if (!isLocal(s[i]!)) {
      out += s[i];
      i += 1;
      continue;
    }
    // The run of local-part characters from i.
    let k = i;
    while (k < n && isLocal(s[k]!)) k += 1;
    const end = k < n && s[k] === '@' ? domainEnd(s, k + 1) : -1;
    // The leftmost start of the run matches: the whole run is the local part.
    if (end > 0) {
      out += '[REDACTED_EMAIL]';
      i = end;
      continue;
    }
    // No start inside the run can match: all of them end at the same character.
    out += s.slice(i, k);
    i = k;
  }
  return out;
}

/** Shared length cap for a bounded string, in characters. */
export const REDACTION_CHAR_CAP = 500;

/** B0: what a bounded value too long to keep whole becomes — never a cut start of it (RECORD 01 #2). */
export function notKeptMarker(length: number): string {
  return `‹${length} ${length === 1 ? 'character' : 'characters'}, not kept›`;
}

/**
 * B0 (#729 PR-3; RECORD 01 #2): a value is kept whole when it fits the cap, else replaced by
 * {@link notKeptMarker}. No proper prefix of a value is ever stored or printed (I4): a cut start of
 * a value can be the start of a secret, which no later mask can recognise.
 */
export function boundWhole(text: string, cap: number): string {
  return text.length <= cap ? text : notKeptMarker(text.length);
}

/** Bounds `text` at {@link REDACTION_CHAR_CAP} characters by {@link boundWhole}. */
export function capText(text: string): string {
  return boundWhole(text, REDACTION_CHAR_CAP);
}

/**
 * Bounds an arbitrary resolved value (issue #111) for durable storage in a `SkipDetail`'s
 * `resolved_value` — type-faithful for scalars (`null`/`undefined`/`boolean`/`number` pass
 * through verbatim, so the typo case's "absent" vs. "present but falsy" distinction survives),
 * bounded whole ({@link boundWhole}) and email-scrubbed for strings/objects (the same bounding
 * discipline as `redactErrorBody`, applied to an evidence value instead of an error body).
 */
export function boundResolvedValue(v: unknown): unknown {
  if (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'number') {
    return v;
  }
  if (typeof v === 'string') return scrubEmail(boundWhole(v, REDACTION_CHAR_CAP));
  let s: string;
  try {
    s = JSON.stringify(v) ?? String(v);
  } catch {
    s = '<unserializable>';
  }
  return scrubEmail(boundWhole(s, REDACTION_CHAR_CAP));
}

/**
 * decision C183: the ONE spelling of a control character a terminal line shows — JSON's: `\t`,
 * `\n`, `\r`, `\b`, `\f`, and `\u00XX` for the others below U+0020; `\uXXXX` for U+007F–U+009F
 * (the house's control set; U+009B starts a terminal sequence), which JSON leaves raw. `realm run
 * inspect`'s `Message:` and `Warn:` lines, `realm workflow run`'s question and the `check_quotes`
 * warning print the same escape. Moved here from the CLI (issue #760, correction H2) so core's
 * handler and the CLI share one escaper.
 */
export function controlEscape(c: string): string {
  const code = c.charCodeAt(0);
  return code < 0x20 ? JSON.stringify(c).slice(1, -1) : `\\u${code.toString(16).padStart(4, '0')}`;
}

/**
 * The escaped, bounded value renderer (issue #625 PR-2a, F2; F5 renders the precondition refusal's
 * value through it): a free-text or step-output value as one line a surface can print — written as
 * JSON, so a newline, an escape character or any other control character is its escape sequence and
 * can neither start a line nor drive a terminal (the C1 controls and the Unicode line separators,
 * which JSON leaves as they are, are escaped too); THEN bounded whole and email-scrubbed by
 * {@link boundResolvedValue}. Escaping comes first because it can grow a value up to six times
 * (`\u001b` for one character), and the cap must hold on what is printed. `undefined` reads
 * `undefined`.
 */
export function escapedBoundedValue(v: unknown): string {
  let json: string;
  if (v === undefined) {
    json = 'undefined';
  } else {
    try {
      json = JSON.stringify(v) ?? String(v);
    } catch {
      json = '<unserializable>';
    }
  }
  const escaped = json.replace(
    // eslint-disable-next-line no-control-regex -- the control characters are what is escaped
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  return boundResolvedValue(escaped) as string;
}

// ── #729 PR-3: the disclosure law ───────────────────────────────────────────────────────────────
// ONE law for every exit (RECORD 01 #1–#5): the store keeps execution values raw, and each surface
// masks what it shows for its audience. Pure: the caller passes the environment and the declared
// values in (core stays I/O-free). PR-M1 later swaps the matcher inside `disclose` with no caller
// change; it keeps `tier`, the kind codes, `unchecked` and the anchors.

/** The marker a hidden run becomes. */
export const REDACTED_MARKER = '[REDACTED]';
/** PR-M1's marker for a region it could not check. Named here so `disclose` never matches inside it. */
export const NOT_CHECKED_MARKER = '[REDACTED: not checked]';
/** Export's marker for a live claim token. */
export const LIVE_CLAIM_MARKER = '[redacted-live-claim]';
/** {@link scrubEmail}'s marker. */
export const REDACTED_EMAIL_MARKER = '[REDACTED_EMAIL]';

/** The CLI writer's print-time span marks, U+E000–E002. */
const SPAN_MARKS = /[\uE000-\uE002]/g;

/**
 * The span marks (U+E000–E002) removed from a text, each character singly. One planted in run data
 * would part a hidden value and defeat the whole-value match, so they go before a value is masked:
 * the disclosure walk's text step calls this before every match (the filter-mask fix, B3).
 * `engine/question-view.ts`'s `stripSpanMarks` calls it for a text and for every string of a JSON
 * value.
 */
export function stripSpanMarkText(text: string): string {
  return text.replace(SPAN_MARKS, '');
}

/** Fix 1, piece 3b: a text that is wholly one named marker or one shape — the closed form of
 *  {@link NAMED_MARKER}'s members, anchored. `display` leaves such a value as it is, unfiltered.
 *  The one pattern: `NAMED_MARKER` is built from it. */
export const WHOLE_NAMED_MARKER =
  /^(?:\[REDACTED(?:_EMAIL|: not checked)?\](?:#\d+)?|\[redacted-live-claim\]|‹\d+ characters?, not kept›|‹(?:string, \d+ characters?|array, \d+ items?|object, \d+ keys?|number|boolean|bigint|symbol|function|cycle)›)$/;

/** Every named marker (I11): `disclose` never matches inside one, so disclosing twice changes
 *  nothing. With D6's five, the shapes `disclosure-walk.ts`'s `shapeOf` writes (`‹string, 12
 *  characters›`, `‹string, 1 character›`, `‹object, 3 keys›`, `‹cycle›`, …): a member such as
 *  `characters` must not match inside them; and a walked key's `[REDACTED]#2` (F25).
 *  {@link WHOLE_NAMED_MARKER} without its anchors (`^(?:` … `)$`), found anywhere in a text. */
const NAMED_MARKER = new RegExp(WHOLE_NAMED_MARKER.source.slice('^(?:'.length, -')$'.length), 'g');

/**
 * #729 PR-3 (D1 D5): the named markers an INBOUND value carries — an answer, a model's output, a
 * run's params — in its strings and keys. An agent shown `[REDACTED]` may send it back; Realm records
 * what was sent, so the sender is told.
 */
export function markersIn(value: unknown): string[] {
  const found = new Set<string>();
  const seen = new Set<object>();
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      for (const m of node.matchAll(NAMED_MARKER)) found.add(m[0]);
      return;
    }
    if (node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    for (const [key, child] of Object.entries(node)) {
      visit(key);
      visit(child);
    }
  };
  visit(value);
  return [...found];
}

/**
 * The warning for an inbound value that carries a named marker (four clauses; no value). The zod 4
 * unit's reply bounds (M6): it names the first ten markers, then the count, so an answer holding
 * 40,000 distinct markers is not answered with one sentence of 789 KB.
 */
export function inboundMarkerWarning(markers: readonly string[]): string {
  const rest = markers.length - 10;
  const more =
    rest > 0
      ? `, and ${rest} more ${rest === 1 ? 'marker' : 'markers'} (${markers.length} in all)`
      : '';
  return (
    `This answer holds ${markers
      .slice(0, 10)
      .map((m) => `'${m}'`)
      .join(', ')}${more}: a value Realm hid when it showed it, sent back. ` +
    'Realm records what was sent, the marker included, so the run now holds the marker, not the value. ' +
    'Send the value itself, or leave the field out. ' +
    'An answer with no marker is recorded as sent.'
  );
}

/** The floors, in one place (RECORD 01 #5): an environment value shorter than 8 characters is not
 *  swept (the owner's Q2); a declared value shorter than 4 cannot be masked without hiding ordinary
 *  text, so it is reported in `unmaskable` (I8), never dropped silently. */
export const DISCLOSURE_FLOORS = { environment: 8, declared: 4 } as const;

/**
 * Who reads a surface (`DisclosureSet.audience`).
 * @public
 */
export type DisclosureAudience = 'agent' | 'broadcast' | 'log' | 'private' | 'file';
/** `declared` hides declared members only (question text, private terminals); `all` adds the
 *  environment members and the patterns.
 * @public
 */
export type DisclosureTier = 'declared' | 'all';
/**
 * Whether the declared values are known.
 * @public
 */
export type DeclaredState = 'resolved' | 'partial' | 'unknown';

/**
 * Every state the declared values of a disclosure receipt can be in, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d1b).
 * @public
 */
export const DECLARED_STATES = [
  'resolved',
  'partial',
  'unknown',
] as const satisfies readonly DeclaredState[];
type MissingDeclaredStates = Exclude<DeclaredState, (typeof DECLARED_STATES)[number]>;
const _everyDeclaredStatesListed: [MissingDeclaredStates] extends [never]
  ? true
  : MissingDeclaredStates = true;
void _everyDeclaredStatesListed;
/**
 * Why they are not (or `resolved` with zero members because there is no manifest).
 * @public
 */
export type DeclaredCause = 'no_manifest' | 'load_failed' | 'embedder_none' | 'manifest_changed';

/**
 * Every cause a disclosure receipt can give for declared values it could not resolve, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d1b).
 * @public
 */
export const DECLARED_CAUSES = [
  'no_manifest',
  'load_failed',
  'embedder_none',
  'manifest_changed',
] as const satisfies readonly DeclaredCause[];
type MissingDeclaredCauses = Exclude<DeclaredCause, (typeof DECLARED_CAUSES)[number]>;
const _everyDeclaredCausesListed: [MissingDeclaredCauses] extends [never]
  ? true
  : MissingDeclaredCauses = true;
void _everyDeclaredCausesListed;
/**
 * Whether the environment was swept.
 * @public
 */
export type EnvironmentState = 'swept' | 'not_swept';

/**
 * Every state the environment sweep of a disclosure receipt can be in, in the type's order.
 * Compile-checked both ways: a word added to the type and not to the list fails the build,
 * and so does a word in the list the type does not have (Q1, #592, unit d1b).
 * @public
 */
export const ENVIRONMENT_STATES = [
  'swept',
  'not_swept',
] as const satisfies readonly EnvironmentState[];
type MissingEnvironmentStates = Exclude<EnvironmentState, (typeof ENVIRONMENT_STATES)[number]>;
const _everyEnvironmentStatesListed: [MissingEnvironmentStates] extends [never]
  ? true
  : MissingEnvironmentStates = true;
void _everyEnvironmentStatesListed;
/**
 * Why the environment was not swept: the host set the members itself and passed no environment
 * (`DisclosureSet.environmentCause`).
 * @public
 */
export type EnvironmentCause = 'host_set';

/** One value to hide, with where it came from (a name, never shown on a shared surface). */
export interface DisclosureEntry {
  value: string;
  source: `env:${string}` | `declared:${string}`;
}

/**
 * The kind codes of a disclosure set's marks: where marks overlap, the higher code wins.
 * @public
 */
export const KIND = { pattern: 1, environment: 2, declared: 3 } as const;
/**
 * Where a value a disclosure set hides came from: the environment, or the values declared to it;
 * the declared kind wins where two overlap (`DisclosureSet.forms`).
 * @public
 */
export type MemberKind = typeof KIND.environment | typeof KIND.declared;

/**
 * A compiled set: opaque to callers; built once per (entries, options).
 * @public
 */
export interface DisclosureSet {
  readonly audience: DisclosureAudience;
  readonly declared: DeclaredState;
  readonly declaredCause?: DeclaredCause;
  readonly environment: EnvironmentState;
  readonly environmentCause?: EnvironmentCause;
  /** Every form of every member, longest first. */
  readonly forms: readonly {
    readonly form: string;
    readonly kind: MemberKind;
    readonly member: number;
  }[];
  /** The longest form's length: a stream that masks chunk by chunk keeps back at most this many
   *  units less one between writes, so no form can straddle two of its emissions (aho-corasick's
   *  `max_pattern_len`). */
  readonly maxFormLength: number;
  /** Each member's source, by member index (named only on a private surface). */
  readonly sources: readonly string[];
  /** How many declared values are under the declared floor (I8). */
  readonly unmaskable: number;
}

/** The tier a surface applies (RECORD 01 #12): a private terminal hides declared values only (Q3). */
export function tierFor(audience: DisclosureAudience): DisclosureTier {
  return audience === 'private' ? 'declared' : 'all';
}

/**
 * Compiles the entries into a set. A value both declared and in the environment is ONE member,
 * declared. A declared value under {@link DISCLOSURE_FLOORS}.declared is not a member: its source is
 * returned in `unmaskable` for the caller's four-clause load warning (I8). An environment value under
 * the environment floor is not a member (the filter drops it first; this is its second guard).
 */
export function compileDisclosure(
  entries: readonly DisclosureEntry[],
  options: {
    declared: DeclaredState;
    cause?: DeclaredCause;
    audience: DisclosureAudience;
    /** Required (D-8): a set built without the environment never claims it was swept. */
    environment: EnvironmentState;
    environmentCause?: EnvironmentCause;
  },
): { set: DisclosureSet; unmaskable: string[] } {
  const unmaskable: string[] = [];
  const byValue = new Map<string, { kind: MemberKind; source: string }>();
  for (const entry of entries) {
    const declared = entry.source.startsWith('declared:');
    if (declared && entry.value.length < DISCLOSURE_FLOORS.declared) {
      unmaskable.push(entry.source);
      continue;
    }
    if (!declared && entry.value.length < DISCLOSURE_FLOORS.environment) continue;
    const kind: MemberKind = declared ? KIND.declared : KIND.environment;
    const seen = byValue.get(entry.value);
    if (seen === undefined || seen.kind < kind)
      byValue.set(entry.value, { kind, source: entry.source });
  }
  const sources: string[] = [];
  const formKind = new Map<string, { kind: MemberKind; member: number }>();
  for (const [value, { kind, source }] of byValue) {
    const member = sources.push(source) - 1;
    for (const form of variantsOf(value, { parts: kind === KIND.declared })) {
      if (form === '') continue;
      const prior = formKind.get(form);
      if (prior === undefined || prior.kind < kind) formKind.set(form, { kind, member });
    }
  }
  const forms = [...formKind]
    .map(([form, { kind, member }]) => ({ form, kind, member }))
    .sort((a, b) => b.form.length - a.form.length);
  const set: DisclosureSet = {
    audience: options.audience,
    declared: options.declared,
    ...(options.cause !== undefined ? { declaredCause: options.cause } : {}),
    environment: options.environment,
    ...(options.environmentCause !== undefined
      ? { environmentCause: options.environmentCause }
      : {}),
    forms,
    maxFormLength: forms[0]?.form.length ?? 0,
    sources,
    unmaskable: unmaskable.length,
  };
  return { set, unmaskable };
}

/**
 * The load warning for one declared value under the declared floor (I8; the four clauses of the
 * inert-config policy: validity, consequence, remedy, re-admission). It names the secret, and (F37)
 * the manifest and the `config` keys that refer to it — never its value.
 */
export function unmaskableWarning(
  source: string,
  where?: { manifest: string; keys: readonly string[] },
): string {
  const name = source.startsWith('declared:') ? source.slice('declared:'.length) : source;
  const referredBy =
    where === undefined
      ? ''
      : ` (in ${where.manifest}${where.keys.length > 0 ? `, at ${where.keys.join(', ')}` : ''})`;
  return (
    `Secret '${name}'${referredBy} is shorter than ${DISCLOSURE_FLOORS.declared} characters, so realm cannot recognise it in printed text without hiding ordinary words. ` +
    `It shows wherever it appears outside a credential's name: in replies, logs, exports and Slack posts (after a name such as password=, a surface that hides every kind still hides it). ` +
    `Fix: give it a value of at least ${DISCLOSURE_FLOORS.declared} characters. ` +
    `It is hidden again from the next load at which it is that long.`
  );
}

/** The declared part of a set: its state, and why when it is not `resolved`. */
export interface DeclaredStanding {
  declared: DeclaredState;
  declaredCause?: DeclaredCause;
}

const DECLARED_RANK: Readonly<Record<DeclaredState, number>> = {
  unknown: 0,
  partial: 1,
  resolved: 2,
};

/**
 * D-11 (F11): the standing of a reply that covers several projects (`list_workflows`): the weakest
 * state of theirs (unknown < partial < resolved) and that weakest standing's own cause (correction
 * 4, I-3; else the first cause that is not `resolved`). No standing given is `unknown`, cause
 * `embedder_none`.
 */
export function weakestDeclared(standings: readonly DeclaredStanding[]): DeclaredStanding {
  if (standings.length === 0) return { declared: 'unknown', declaredCause: 'embedder_none' };
  let declared: DeclaredState = 'resolved';
  for (const s of standings)
    if (DECLARED_RANK[s.declared] < DECLARED_RANK[declared]) declared = s.declared;
  // Correction 4 (I-3): the cause is the weakest standing's own; else the first non-resolved one.
  const cause =
    standings.find((s) => s.declared === declared && s.declaredCause !== undefined)
      ?.declaredCause ??
    standings.find((s) => s.declared !== 'resolved' && s.declaredCause !== undefined)
      ?.declaredCause;
  return {
    declared,
    ...(declared !== 'resolved' && cause !== undefined ? { declaredCause: cause } : {}),
  };
}

/** `set` with another declared standing (its members unchanged: D-11 keeps them the union). */
export function withDeclaredStanding(
  set: DisclosureSet,
  standing: DeclaredStanding,
): DisclosureSet {
  const { declaredCause: _old, ...rest } = set;
  return {
    ...rest,
    declared: standing.declared,
    ...(standing.declaredCause !== undefined ? { declaredCause: standing.declaredCause } : {}),
  };
}

/** An empty set (a surface with nothing declared and no environment swept). */
export function emptyDisclosureSet(
  audience: DisclosureAudience,
  declared: DeclaredState = 'unknown',
  cause?: DeclaredCause,
): DisclosureSet {
  return compileDisclosure([], {
    declared,
    ...(cause !== undefined ? { cause } : {}),
    audience,
    environment: 'not_swept',
  }).set;
}

// ── The environment filter (RECORD 01 #5; ONE filter, every set builder calls it) ──────────────

/** Launcher keys whose values are public by name (issue #407; exact, case-sensitive), and the
 *  shell's own path metadata (D-6): the shell sets `PWD`, `OLDPWD` and `_` to paths, and a secret is
 *  never only such a path. The three names that `brew shellenv` exports on a Mac are folders too, such
 *  as `/opt/homebrew`; no other `HOMEBREW_` name is here, for one can hold a token. A value another variable
 *  also holds stays a member (the shadow rule),
 *  except a value that names the working directory, which no variable makes a member (F2). */
const EXCLUDED_LAUNCHER_METADATA = new Set([
  'npm_package_name',
  'npm_package_version',
  'npm_lifecycle_event',
  'PWD',
  'OLDPWD',
  '_',
  'HOMEBREW_PREFIX',
  'HOMEBREW_CELLAR',
  'HOMEBREW_REPOSITORY',
]);
/**
 * D-14: realm's own settings, excluded by name — every `REALM_*` variable realm's code reads from
 * the environment that holds a setting (an enum, a number, a flag or a name), never a credential.
 * Derived from the source (`git grep -ohE "REALM_[A-Z0-9_]+" -- 'packages/**\/src/**'`, then each
 * read classified); a cell re-derives it, so a new setting must be classified here or in
 * {@link REALM_CREDENTIAL_VARIABLES}. A value another, non-exempt variable also holds stays hidden.
 */
export const REALM_SETTING_VARIABLES: ReadonlySet<string> = new Set([
  'REALM_DEV', // a flag ('1')
  'REALM_ENCRYPTION_KEY_FILE', // a path: the file holding the master key (callback K1), not the key
  'REALM_MCP_FAILURE_TEXT', // an enum: shown, hidden (gap 2, unit (iv-b1))
  'REALM_MCP_FORM_WAIT_SECONDS', // a number of seconds
  'REALM_MCP_GATE_ANSWERS', // an enum: asked, offered, withheld
  'REALM_NO_NUDGE', // a flag ('1')
  'REALM_OPERATOR', // a name (attribution, axis 1)
  'REALM_REQUIRE_WRITER_NONCE', // a flag
  'REALM_STORE_FS', // an enum: 'local' (#616 PR-1a unit 5, the filesystem gate's escape)
]);
/** D-14: realm's own variables that hold a credential: never excluded. */
export const REALM_CREDENTIAL_VARIABLES: ReadonlySet<string> = new Set([
  'REALM_SERVE_TOKEN',
  // Callback K1: the master key the callback signing keys are sealed under.
  'REALM_ENCRYPTION_KEY',
  // Callback K2b: a command that prints that key; its words may hold a token.
  'REALM_ENCRYPTION_KEY_COMMAND',
]);
/**
 * U1b: names realm's own processes pass to each other and delete at their init — a relay to its
 * worker, and (CP-W) `realm listen` to the agents it starts. Never a setting (no exemption from the environment sweep: a
 * value that ever reached an output is judged as any other — the key's hex is swept, a pid is
 * under the environment floor), never a credential an operator holds, never on the environment
 * page.
 */
export const REALM_INTERNAL_VARIABLES: ReadonlySet<string> = new Set([
  'REALM_RELAY_CHILD', // the relay's pid
  'REALM_RELAY_KEY', // the relay's span key
  'REALM_DEPRECATIONS_SAID', // CP-W: the deprecation ids the parent process has already said
]);
/** Values public by shape: 2- or 3-segment dotted versions (issue #407). (Booleans are under the
 *  environment floor, so they never reach this test.) */
const PUBLIC_VALUE_SHAPE = /^\d+\.\d+(\.\d+)?$/;
/** D-7: the names whose values are personal (shown on `private` and `file`), beside values at or
 *  under HOME. Never "any value equal to USER's": a password equal to the user name stays hidden. */
const PERSONAL_NAMES = new Set(['HOME', 'USER', 'LOGNAME', 'USERNAME']);
/** The environment variable that names other variables as not secret (a comma list of NAMES). */
export const NOT_SECRET_ENV = 'REALM_NOT_SECRET';

/** The names `REALM_NOT_SECRET` lists. */
export function notSecretNames(env: Readonly<Record<string, string | undefined>>): string[] {
  const raw = env[NOT_SECRET_ENV];
  return raw === undefined
    ? []
    : raw
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '');
}

/**
 * F2: whether two paths name the same folder for the working-directory rule — string equality
 * after removing ONE trailing `/` from each side that is longer than `/`. No `node:path`, no
 * realpath, no case folding, no symlink resolution (core reads no file system): a differently
 * spelled path to the same folder is NOT the working directory for this rule.
 */
function samePath(a: string, b: string | undefined): boolean {
  if (b === undefined) return false;
  const trimmed = (p: string): string => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);
  return trimmed(a) === trimmed(b);
}

/**
 * The environment's members for an audience. A variable is swept when its value is at least
 * {@link DISCLOSURE_FLOORS}.environment characters, is not public by shape, and its name is neither
 * launcher metadata nor exempt. Exempt names = `REALM_NOT_SECRET` ∪ `notSecret` (the caller's
 * intersection of the loaded manifests' `disclosure.not_secret` lists, or a host's list); a value an
 * exempt variable holds is still hidden when another, non-exempt variable holds it too, except a
 * value that names the working directory, which no variable makes a member. F2: a variable whose
 * value is `options.cwd` (the host's working directory — core never reads it) is skipped whatever
 * its name (npm's `INIT_CWD` and `npm_config_local_prefix`, a CI runner's workspace variable), unless
 * that value is HOME's: the home folder stays a member on a log even when it is the working
 * directory. Paths compare by {@link samePath}. HOME, USER, LOGNAME and USERNAME, and values at or
 * under HOME, are members on agent, broadcast and log audiences, and exempt on private and file
 * audiences (the operator's own terminal and record; D-7).
 */
export function environmentEntries(
  env: Readonly<Record<string, string | undefined>>,
  options: { audience: DisclosureAudience; notSecret?: readonly string[]; cwd?: string },
): DisclosureEntry[] {
  const exempt = new Set([NOT_SECRET_ENV, ...notSecretNames(env), ...(options.notSecret ?? [])]);
  const ownSurface = options.audience === 'private' || options.audience === 'file';
  const home = env['HOME'];
  const homePrefix = home !== undefined && home !== '' ? `${home}/` : undefined;
  const out: DisclosureEntry[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (
      value === undefined ||
      exempt.has(name) ||
      EXCLUDED_LAUNCHER_METADATA.has(name) ||
      REALM_SETTING_VARIABLES.has(name)
    )
      continue;
    // F2: the working directory is never a secret, whatever variable holds it — HOME's value aside.
    if (options.cwd !== undefined && samePath(value, options.cwd) && !samePath(value, home))
      continue;
    if (value.length < DISCLOSURE_FLOORS.environment || PUBLIC_VALUE_SHAPE.test(value)) continue;
    const personal =
      PERSONAL_NAMES.has(name) ||
      value === home ||
      (homePrefix !== undefined && value.startsWith(homePrefix));
    if (personal && ownSurface) continue;
    out.push({ value, source: `env:${name}` });
  }
  return out;
}

/**
 * The not-secret names the loaded manifests agree on (RECORD 01 #5; D3/07 R3-7): the INTERSECTION
 * of their `disclosure.not_secret` lists. A manifest with no list contributes none, so one manifest
 * that does not list a name keeps it hidden. No manifest loaded → no names.
 */
export function notSecretIntersection(lists: readonly (readonly string[] | undefined)[]): string[] {
  if (lists.length === 0) return [];
  const [first, ...rest] = lists.map((list) => new Set(list ?? []));
  return [...first!].filter((name) => rest.every((set) => set.has(name)));
}

/**
 * The one builder of a disclosure set: every surface builds its set here.
 * Every
 * surface builds its set here: the environment's members through {@link environmentEntries} (or
 * none, with `environment: 'not_swept'` and cause `host_set`, when the caller passes no
 * environment), the declared values by name, then {@link compileDisclosure}.
 * @public
 */
export function buildDisclosureSet(input: {
  env: Readonly<Record<string, string | undefined>> | undefined;
  declared: Readonly<Record<string, string>>;
  declaredState: DeclaredState;
  declaredCause?: DeclaredCause;
  audience: DisclosureAudience;
  notSecret?: readonly string[];
  /** F2: the host's working directory (`process.cwd()`); a variable holding it is never a member. */
  cwd?: string;
}): { set: DisclosureSet; unmaskable: string[] } {
  const envEntries =
    input.env === undefined
      ? []
      : environmentEntries(input.env, {
          audience: input.audience,
          ...(input.notSecret !== undefined ? { notSecret: input.notSecret } : {}),
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        });
  const declaredEntries: DisclosureEntry[] = Object.entries(input.declared).map(
    ([name, value]) => ({ value, source: `declared:${name}` }),
  );
  return compileDisclosure([...envEntries, ...declaredEntries], {
    declared: input.declaredState,
    ...(input.declaredCause !== undefined ? { cause: input.declaredCause } : {}),
    audience: input.audience,
    ...(input.env === undefined
      ? { environment: 'not_swept' as const, environmentCause: 'host_set' as const }
      : { environment: 'swept' as const }),
  });
}

// ── The credential-name rule (RECORD 01 #4; 05 "name rule") ───────────────────────────────────

/** ONE joined list: a key matches when the join of its last k segments is in it, for any k. */
const CREDENTIAL_NAMES = new Set([
  'token',
  'secret',
  'password',
  'passwd',
  'apikey',
  'credential',
  'credentials',
  'cookie',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'clientsecret',
  'authorization',
  'secretaccesskey',
  'sessiontoken',
  'privatekey',
  'authtoken',
  'signingsecret',
  'webhooksecret',
  'tokensecret',
  'apitoken',
  'secretkey',
  // D-5 (F9): `secrets` (never `tokens`: `max_tokens` is a count), and the store and framework keys.
  'passphrase',
  'pwd',
  'secretkeybase',
  'encryptionkey',
  'masterkey',
  'secrets',
]);

/** A key's segments: split at camelCase, at an acronym before a capitalised word, and at `-`, `_`,
 *  `.` (D-5: `db.password`) and spaces; lower-cased. */
function keySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[-_.\s]+/)
    .filter((s) => s !== '')
    .map((s) => s.toLowerCase());
}

/** Whether a key names a credential (the value at it is hidden whatever its length). A key whose
 *  ONLY segment is `pwd` is the shell's working folder when its value is a path (E-6': it starts
 *  with `/` or `~`), and a password otherwise; without a value it is read as the folder (D-5). */
export function isCredentialName(key: string, value?: string): boolean {
  const segments = keySegments(key);
  if (segments.length === 1 && segments[0] === 'pwd') return value !== undefined && !isPath(value);
  for (let k = 1; k <= segments.length; k++) {
    if (CREDENTIAL_NAMES.has(segments.slice(segments.length - k).join(''))) return true;
  }
  return false;
}

/** E-6': a value that starts with `/` or `~` is a path. */
function isPath(value: string): boolean {
  return value.startsWith('/') || value.startsWith('~');
}

// ── disclose ──────────────────────────────────────────────────────────────────────────────────

/**
 * What `disclose` found, by kind (counts of hidden runs).
 * @public
 */
export interface HiddenCounts {
  declared: number;
  environment: number;
  pattern: number;
}

/**
 * `disclose`'s result. `members` (sources) is filled on a private audience only.
 * @public
 */
export interface Disclosed {
  text: string;
  hidden: HiddenCounts;
  unchecked: number;
  members?: string[];
}

/** The characters a `token=` run takes, beside positions already marked (moved unchanged from the
 *  CLI's composer). */
const TOKEN_RUN_CHAR = /[A-Za-z0-9._-]/;
/** The body characters of a `Basic` or `Bearer` credential (RFC 7235's token68; `=` padding follows). */
const TOKEN68_CHAR = /[A-Za-z0-9._~+/-]/;
/** D-4: a scheme anchor marks only a token-shaped run: at least {@link TOKEN_MIN} characters holding a
 *  digit, an uppercase letter, `+`, `/` or `=`. An ordinary word after `Basic` or `Bearer` is shown. */
const TOKEN_SHAPED = /[0-9A-Z+/=]/;
const TOKEN_MIN = 8;
/** The scheme anchors (token-shaped runs only, D-4). */
const SCHEME_ANCHORS: readonly string[] = ['Bearer ', 'Basic '];
/** The longest key-like name read back from a `=` or `:` — quoted, or bare. A bare name has no `.`,
 *  so the name read in `db.password=` is `password`. */
const NAME_MAX = 200;
/** A bare name's characters. */
const NAME_CHAR = /[A-Za-z0-9_-]/;
/** An `Authorization` value's scheme word (`Bearer`, `Basic`, `Digest`, …). */
const AUTH_SCHEME = /^[A-Za-z][A-Za-z0-9!#$%&'*+.^_`|~-]*$/;
/** Where a value outside quotes ends (RECORD 05 "name rule"). */
const VALUE_END = /[\s&;,]/;
/** D-1: what may follow a quote that closes a value (a PEM body's string, a quoted value). */
const AFTER_CLOSING_QUOTE = /[\s,})\]]/;
/** E-3': the letters of an escaped line break or tab (`\n`, `\t`, `\r`). */
const ESCAPE_LETTER = /[ntr]/;
/** E-2': a letter on both sides of `'` makes it an apostrophe ("it's"): it never opens a quote
 *  (it may close one). */
const LETTER = /[A-Za-z]/;
/** A URL scheme's characters (`scheme://user:<SECRET>@host`). */
const SCHEME_CHAR = /[A-Za-z0-9+.-]/;
/** D-5: where a URL's userinfo region stops (a `"` too: a URL holds none unencoded, and a JSON
 *  string's end must not reach a later field's `@`). */
const URL_STOP = /[\s/"]/;
/** E-4: `${secret:IDENT}` is a reference only with the manifest's grammar (IDENT = `[A-Z0-9_]+`,
 *  `manifest/secret-refs.ts`), then `}`. */
const SECRET_REFERENCE = /^[A-Z0-9_]+\}/;
/** D-5: a PEM block's armour lines. */
const PEM_BEGIN = '-----BEGIN ';
const PEM_END = '-----END ';
const PEM_DASHES = '-----';

/**
 * Hides every member of `set` and, with `tier: 'all'`, every pattern, in `text`. Everything is
 * marked on the ORIGINAL text, then each maximal marked run is written as ONE {@link REDACTED_MARKER}:
 * a short member inside a longer one leaves no fragment, and two side by side become one marker. It
 * never matches inside a named marker (I11), so disclosing twice changes nothing.
 *
 * - members: every form of every member; with `tier: 'declared'` only the declared ones (question
 *   text, a private terminal);
 * - patterns (`tier: 'all'`): `Bearer `, `Basic ` and `token=` runs; a URL's user part; and the
 *   value after any credential name (`<name>=`, `<name>:`, `"<name>": "…"`) — inside JSON to the first
 *   unescaped quote, otherwise to whitespace, `&`, `;` or `,`. For `authorization`, the
 *   scheme word and the credential after it are both hidden.
 *
 * `hidden` counts the runs by the highest kind inside each; `unchecked` is 0 (PR-M1 fills it).
 * @public
 */
export function disclose(text: string, set: DisclosureSet, tier: DisclosureTier): Disclosed {
  const { marks, memberAt } = markText(text, set, tier);
  const members = new Set<number>();
  const { out, hidden } = emitRuns(text, marks, memberAt, 0, text.length, members);
  return {
    text: out,
    hidden,
    unchecked: 0,
    ...(memberAt !== undefined ? { members: [...members].map((m) => set.sources[m]!) } : {}),
  };
}

/** `disclose`'s emit loop over `text[from, to)`: each maximal marked run becomes ONE marker, counted by
 *  the highest kind inside it; the members that marked it are added to `members`. A range whose ends
 *  sit on run boundaries emits exactly its share of `disclose`'s text. */
function emitRuns(
  text: string,
  marks: Uint8Array,
  memberAt: Int32Array | undefined,
  from: number,
  to: number,
  members: Set<number>,
): { out: string; hidden: HiddenCounts } {
  const hidden: HiddenCounts = { declared: 0, environment: 0, pattern: 0 };
  let out = '';
  let k = from;
  while (k < to) {
    const start = k;
    if (marks[k] !== 0) {
      let top = 0;
      while (k < to && marks[k] !== 0) {
        top = Math.max(top, marks[k]!);
        if (memberAt !== undefined && memberAt[k]! >= 0) members.add(memberAt[k]!);
        k++;
      }
      if (top === KIND.declared) hidden.declared++;
      else if (top === KIND.environment) hidden.environment++;
      else hidden.pattern++;
      out += REDACTED_MARKER;
    } else {
      while (k < to && marks[k] === 0) k++;
      out += text.slice(start, k);
    }
  }
  return { out, hidden };
}

/**
 * A text disclosed in two pieces, cut where a provider's cache head ends.
 * @public
 */
export interface DisclosedSplit {
  /** The disclosed `text.slice(0, cutSent)`. */
  head: string;
  /** The disclosed rest. `head + tail` is `disclose(text, set, tier).text`. */
  tail: string;
  /** Where the cut landed, in the INPUT text's coordinates: `cut`, or moved back to the start of a
   *  marked run that crossed it. Internal: never recorded. */
  cutSent: number;
  hiddenHead: HiddenCounts;
  hiddenTail: HiddenCounts;
  /** As {@link disclose} reports it. */
  unchecked: number;
}

/**
 * `disclose` cut in two at `cut`, from the one marking pass `disclose` uses. `cut` is in input
 * coordinates, clamped to `[0, text.length]`.
 * A marked run
 * that crosses the cut (`marks[cut-1] ≠ 0 ∧ marks[cut] ≠ 0`) moves the cut back to the run's start —
 * across two adjacent runs, to the first one's start, since adjacent marks are one run — so no head
 * ever holds part of a hidden value, and `head + tail` is exactly `disclose`'s text (the law cell
 * proves it at every cut). Callers (pinned by a source cell): `discloseForAgentSplit` (the CLI), the
 * MCP door's `stable_prefix`, and {@link discloseSplitSize}. Never a print path or the writer.
 * @public
 */
export function discloseSplit(
  text: string,
  cut: number,
  set: DisclosureSet,
  tier: DisclosureTier,
): DisclosedSplit {
  const { marks } = markText(text, set, tier);
  const n = text.length;
  let c = Math.max(0, Math.min(n, Math.trunc(cut)));
  if (c > 0 && c < n && marks[c - 1] !== 0 && marks[c] !== 0) {
    while (c > 0 && marks[c - 1] !== 0) c--;
  }
  const unused = new Set<number>();
  const head = emitRuns(text, marks, undefined, 0, c, unused);
  const tail = emitRuns(text, marks, undefined, c, n, unused);
  return {
    head: head.out,
    tail: tail.out,
    cutSent: c,
    hiddenHead: head.hidden,
    hiddenTail: tail.hidden,
    unchecked: 0,
  };
}

/**
 * The sizes of `discloseSplit`'s pieces and nothing of their text, for a caller that must never
 * hold a disclosed head. Numbers only: the describer of `validate`, `register` and `watch` imports
 * this, never `discloseSplit`.
 * `headAsciiChars` counts the
 * head's UTF-16 code units below 0x80, so the describer's token interval is the one its text gives.
 * @public
 */
export function discloseSplitSize(
  text: string,
  cut: number,
  set: DisclosureSet,
  tier: DisclosureTier,
): DisclosedSplitSize {
  const { head, tail } = discloseSplit(text, cut, set, tier);
  let headAsciiChars = 0;
  for (let i = 0; i < head.length; i += 1) if (head.charCodeAt(i) < 0x80) headAsciiChars += 1;
  return { headChars: head.length, tailChars: tail.length, headAsciiChars };
}

/**
 * {@link discloseSplitSize}'s return: numbers only (a source cell pins that no field is a string).
 * @public
 */
export interface DisclosedSplitSize {
  headChars: number;
  tailChars: number;
  headAsciiChars: number;
}

/**
 * {@link disclose}'s one marking pass (caching 3-B, A0): every member form and, with `tier: 'all'`,
 * every pattern, marked on the ORIGINAL text. `marks[k]` is the highest kind covering character `k`
 * (0: not hidden); `memberAt[k]` is the member that marked it, kept only for a private audience (the
 * only surface that names members). Module-private: `disclose` and `discloseSplit` consume it, so
 * the head and tail of a split are cut from exactly the marks `disclose` writes.
 */
function markText(
  text: string,
  set: DisclosureSet,
  tier: DisclosureTier,
): { marks: Uint8Array; memberAt: Int32Array | undefined } {
  const n = text.length;
  const marks = new Uint8Array(n);
  const blocked = new Uint8Array(n);
  for (const m of text.matchAll(NAMED_MARKER)) blocked.fill(1, m.index, m.index + m[0].length);
  const memberAt = set.audience === 'private' ? new Int32Array(n).fill(-1) : undefined;
  const isBlocked = (from: number, to: number): boolean => {
    for (let k = from; k < to; k++) if (blocked[k] === 1) return true;
    return false;
  };
  const mark = (from: number, to: number, kind: number, member = -1): void => {
    for (let k = from; k < to; k++) {
      if (blocked[k] === 1) continue;
      if (marks[k]! < kind) {
        marks[k] = kind;
        if (memberAt !== undefined) memberAt[k] = member;
      }
    }
  };
  for (const { form, kind, member } of set.forms) {
    if (tier === 'declared' && kind !== KIND.declared) continue;
    for (let i = text.indexOf(form); i !== -1; i = text.indexOf(form, i + 1)) {
      if (!isBlocked(i, i + form.length)) mark(i, i + form.length, kind, member);
    }
  }
  if (tier === 'all')
    markPatterns(text, marks, blocked, (from, to) => mark(from, to, KIND.pattern));
  return { marks, memberAt };
}

/** Marks the patterns of {@link disclose}'s `all` tier. Every scan is linear in the text: each
 *  starts at a fixed anchor or separator and reads a bounded name back from it, never a pattern
 *  tried at every position (a 200,000-character value made the regex form quadratic). */
function markPatterns(
  text: string,
  marks: Uint8Array,
  blocked: Uint8Array,
  mark: (from: number, to: number) => void,
): void {
  const n = text.length;
  // E-3: a name is read twice — stopped at a position marked BEFORE this pass (a member: so
  // `x<member>password: v` reads `password`), and through it (so a member that spells part of the
  // name, `client_<secret>`, still lets the name read whole). Never through a named marker (I11).
  const preMarked = marks.slice();

  // The scheme anchors: a token-shaped token68 run (D-4), through positions a member marked.
  for (const anchor of SCHEME_ANCHORS) {
    for (let i = text.indexOf(anchor); i !== -1; i = text.indexOf(anchor, i + 1)) {
      const start = i + anchor.length;
      let end = start;
      while (
        end < n &&
        blocked[end] !== 1 &&
        (marks[end] !== 0 || TOKEN68_CHAR.test(text.charAt(end)))
      )
        end++;
      while (end < n && blocked[end] !== 1 && text.charAt(end) === '=') end++;
      const run = text.slice(start, end);
      if (run.length >= TOKEN_MIN && TOKEN_SHAPED.test(run)) mark(start, end);
    }
  }
  // `token=`: the run after it, whatever its shape.
  for (let i = text.indexOf('token='); i !== -1; i = text.indexOf('token=', i + 1)) {
    const start = i + 'token='.length;
    let end = start;
    while (
      end < n &&
      blocked[end] !== 1 &&
      (marks[end] !== 0 || TOKEN_RUN_CHAR.test(text.charAt(end)))
    )
      end++;
    if (end > start) mark(start, end);
  }

  // A URL's userinfo (D-5): `scheme://user:<SECRET>@host` (the user may be empty; the password runs
  // to the last `@` before the region's end), or a colon-less `scheme://<TOKEN>@host` of 8+. E-7: one
  // forward pass finds the region's end, its last `@` and its first `:`; a `://` inside the region
  // just read shares that region, and the `:` pointer only moves forward, so the rule is linear.
  let regionStop = -1;
  let regionLastAt = -1;
  let colonAt = 0;
  for (let i = text.indexOf('://'); i !== -1; i = text.indexOf('://', i + 3)) {
    let s = i;
    while (s > 0 && SCHEME_CHAR.test(text.charAt(s - 1))) s--;
    while (s < i && !/[A-Za-z]/.test(text.charAt(s))) s++;
    if (s === i) continue;
    const from = i + 3;
    if (from >= regionStop) {
      regionStop = from;
      regionLastAt = -1;
      while (regionStop < n && !URL_STOP.test(text.charAt(regionStop))) {
        if (text.charAt(regionStop) === '@') regionLastAt = regionStop;
        regionStop++;
      }
    }
    const at = regionLastAt;
    if (at < from) continue;
    if (colonAt < from) colonAt = from;
    while (colonAt < at && text.charAt(colonAt) !== ':') colonAt++;
    if (colonAt < at) {
      if (at > colonAt + 1) mark(colonAt + 1, at);
    } else if (at - from >= TOKEN_MIN) {
      mark(from, at);
    }
  }

  // A quote that closes a value (D-1): followed by the end, white space, `,`, `}`, `]` or `)`.
  const closesValue = (k: number): boolean => {
    const ch = text.charAt(k);
    return (
      (ch === '"' || ch === "'") && (k + 1 >= n || AFTER_CLOSING_QUOTE.test(text.charAt(k + 1)))
    );
  };
  // A value that ends at a closing quote leaves that quote's escape (`\"` in JSON held inside a
  // JSON string) outside the value, so the text around it stays what it was (C2).
  const beforeEscape = (from: number, end: number): number => {
    let e = end;
    if (e < n && closesValue(e)) while (e > from && text.charAt(e - 1) === '\\') e--;
    return e;
  };

  // A PEM block's body (D-5): from its BEGIN armour line to the first of its END armour line, the
  // quote that closes the string holding it, or the end of the text — never past that quote, so a
  // JSON text stays JSON. The blank space at the body's edges (and an encoded text's escaped line
  // breaks `\n`, `\r`) is kept, so the armour lines still read as lines. Linear: each body is read
  // once, the next BEGIN is looked for after it, and the END is searched for again only once the
  // last one found lies behind.
  // A blank at k — white space, or a line break escaped at any encoding level (a run of
  // backslashes, then `n` or `r`) — and its length; 0 when there is none.
  const blankAt = (k: number): number => {
    if (/[ \t\r\n]/.test(text.charAt(k))) return 1;
    let e = k;
    while (text.charAt(e) === '\\') e++;
    return e > k && /[nr]/.test(text.charAt(e)) ? e - k + 1 : 0;
  };
  let endArmourAt = -2;
  for (let i = text.indexOf(PEM_BEGIN); i !== -1;) {
    const close = text.indexOf(PEM_DASHES, i + PEM_BEGIN.length);
    if (close === -1) break;
    let from = close + PEM_DASHES.length;
    if (endArmourAt !== -1 && endArmourAt < from) endArmourAt = text.indexOf(PEM_END, from);
    const limit = endArmourAt === -1 ? n : endArmourAt;
    let to = from;
    while (to < limit && !closesValue(to)) to++;
    const resume = to;
    to = beforeEscape(from, to);
    for (let w = blankAt(from); w > 0 && from < to; w = blankAt(from)) from += w;
    // The body's end never splits an escape: a trailing blank, escaped line break or backslash run
    // stays outside it.
    while (to > from) {
      if (/[ \t\r\n]/.test(text.charAt(to - 1))) {
        to -= 1;
        continue;
      }
      const run = /[nr]/.test(text.charAt(to - 1)) ? to - 2 : to - 1;
      let e = run;
      while (e >= from && text.charAt(e) === '\\') e--;
      if (e === run) break;
      to = e + 1;
    }
    if (to > from) mark(from, to);
    i = text.indexOf(PEM_BEGIN, Math.max(i + 1, resume));
  }

  // E-2: the quotes open where each position starts, on its line. A quote is `"` or `'` after a run
  // of L backslashes — one token per character and L, so a JSON string held inside a JSON string
  // has its own `\"` — and toggles its token; a logical line's end closes them all, except that a
  // token still open there is closed by its first quote on the next logical line — the closer the
  // quoted-value scan takes, which then opens nothing (correction 7, C7-1); a backslash before the
  // break continues the line (C6-3); a `'` with a letter on both sides is an apostrophe, which never
  // opens a quote but closes an open one (E-2'). One forward pass.
  // The letter before it is a letter of the text, not an escape's (`\n'x` is a line break, then a
  // quote), and it is read before the quote's backslash run too (H-4: `it\'s` is an apostrophe).
  const apostrophe = (k: number): boolean => {
    let b = k;
    while (b > 0 && text.charAt(b - 1) === '\\') b--;
    return (
      b > 0 &&
      LETTER.test(text.charAt(b - 1)) &&
      text.charAt(b - 2) !== '\\' &&
      LETTER.test(text.charAt(k + 1))
    );
  };
  const quoteToken = (k: number): number => {
    const ch = text.charAt(k);
    if (ch !== '"' && ch !== "'") return -1;
    let level = 0;
    while (k - level > 0 && text.charAt(k - level - 1) === '\\') level++;
    // Sixteen levels of each quote (four encodings deep); a quote under more backslashes is no
    // token, so it never ends a value (it hides more, never less).
    if (level > 15) return -1;
    return (ch === '"' ? 0 : 1) + 2 * level;
  };
  const openAt = new Uint32Array(n + 1);
  let openNow = 0;
  // Correction 7 (C7-1): the tokens the previous logical line left open. Its first closer on this
  // logical line is the scan's closer (one line ahead, never two): it is consumed and toggles nothing.
  let pending = 0;
  for (let k = 0; k < n; k++) {
    openAt[k] = openNow;
    const ch = text.charAt(k);
    if (ch === '\n') {
      // A continuation (an odd run of backslashes right before the break, before its `\r` for CRLF)
      // keeps the logical line; any other break ends it, its open tokens pending for the next line.
      let b = k - 1;
      if (b >= 0 && text.charAt(b) === '\r') b--;
      let run = 0;
      while (b - run >= 0 && text.charAt(b - run) === '\\') run++;
      if (run % 2 === 1) continue;
      pending = openNow;
      openNow = 0;
      continue;
    }
    if (ch !== '"' && ch !== "'") continue;
    let run = 0;
    while (k - run > 0 && text.charAt(k - run - 1) === '\\') run++;
    // A pending level-0 token closes at the first quote of its character after an even backslash run
    // (the scan steps backslash pairs: `\\'` closes a `'`); an escaped-level one at its own token.
    const level0 = ch === '"' ? 1 : 2;
    if ((pending & level0) !== 0 && run % 2 === 0) {
      pending = (pending & ~level0) >>> 0;
      continue;
    }
    const token = quoteToken(k);
    if (token === -1) continue;
    const bit = (1 << token) >>> 0;
    if (token >= 2 && (pending & bit) !== 0) {
      pending = (pending & ~bit) >>> 0;
      continue;
    }
    if ((openNow & bit) !== 0 || !(ch === "'" && apostrophe(k))) openNow = (openNow ^ bit) >>> 0;
  }
  openAt[n] = openNow;

  // Correction 7 (C7-2; correction 1, G-1): whether the foreign quote at `q` closes — after a run,
  // possibly empty, of closing characters (`}` `]` `)` `"` `'`, a quote in it possibly escaped:
  // `\"}\"`), a value terminator (a blank, `&`, `;`, `,`) or the text's end. Anything else there — a
  // letter, a digit, a backslash before anything but a quote (a written `\n`, as round 1 read it),
  // any other character — glues the quote into the value. Every quote inside one run reaches the
  // same end, so the last run read is remembered (no quadratic re-read of a long run of quotes).
  let runFrom = -1;
  let runTo = -1;
  let runCloses = false;
  const closesHere = (q: number): boolean => {
    let k = q + 1;
    if (k >= runFrom && k <= runTo) return runCloses;
    runFrom = k;
    let closes = true;
    while (k < n) {
      const c = text.charAt(k);
      if (c === '}' || c === ']' || c === ')' || c === '"' || c === "'") {
        k++;
        continue;
      }
      if (c !== '\\') {
        closes = VALUE_END.test(c);
        break;
      }
      let b = k;
      while (b < n && text.charAt(b) === '\\') b++;
      const d = text.charAt(b);
      if (d !== '"' && d !== "'") {
        closes = false;
        break;
      }
      k = b + 1;
    }
    runTo = k;
    runCloses = closes;
    return closes;
  };

  // Where an unquoted value ends: whitespace, `&`, `;`, `,`, or (E-2) a quote whose token was open
  // before the value's name on its line and that a blank, `&`, `;`, `,` or the text's end follows
  // (past a run of closing characters: `closesHere`) — a quote glued to more text is part of the
  // value (correction 7) — with that quote's escape left outside the value.
  const unquotedEnd = (from: number, open: number): number => {
    let end = from;
    while (end < n) {
      const ch = text.charAt(end);
      if (VALUE_END.test(ch)) break;
      if (open !== 0) {
        const token = quoteToken(end);
        if (token !== -1 && (open & (1 << token)) !== 0 && closesHere(end)) {
          let e = end;
          while (e > from && text.charAt(e - 1) === '\\') e--;
          return e;
        }
      }
      end++;
    }
    return end;
  };
  // F21 / E-7: the high-water mark of the unquoted scans. An unquoted value (or a quoted value's
  // glued tail) starting inside the last unquoted run resumes at that run's end: a quote open before
  // the earlier name is still open before the later one, so the run's end ends the later value too.
  // Only the part past the old end is marked, so repeated separators stay linear. A quoted value is
  // read from its own start (E-7), never from the mark.
  let highWater = -1;
  const unquotedRun = (from: number, open: number, extend?: (end: number) => number): void => {
    const start = Math.max(from, highWater);
    let end = unquotedEnd(start, open);
    if (extend !== undefined) end = extend(end);
    highWater = Math.max(highWater, end);
    if (end > start) mark(start, end);
  };
  // How a value starting at `start` opens (H-1): with a quote, or with a backslash run and a quote
  // (a quoted value at that backslash level, either quote character); `first` is its first
  // character. A run of more than fifteen backslashes before the quote is no token: not an opening.
  const opening = (start: number): { level: number; quote: string; first: number } | undefined => {
    let level = 0;
    while (start + level < n && text.charAt(start + level) === '\\') level++;
    const quote = text.charAt(start + level);
    if ((quote !== '"' && quote !== "'") || level > 15) return undefined;
    return { level, quote, first: start + level + 1 };
  };
  // The first character of a value (past blanks and its opening), for the `pwd` rule (E-6').
  const valueHead = (valueStart: number): string => {
    let k = valueStart;
    while (k < n && (text.charAt(k) === ' ' || text.charAt(k) === '\t')) k++;
    return text.charAt(opening(k)?.first ?? k);
  };
  // Correction 5 (J-1): a value that runs through a line break is hidden on both of its lines and
  // the line break itself stays, so what the next line is does not change from one pass to the next
  // (I11) and a log keeps its lines.
  const markLines = (from: number, to: number): void => {
    let a = from;
    for (let k = from; k < to; k++) {
      if (text.charAt(k) !== '\n') continue;
      const b = k > a && text.charAt(k - 1) === '\r' ? k - 1 : k;
      if (b > a) mark(a, b);
      a = k + 1;
    }
    if (to > a) mark(a, to);
  };
  const markValue = (name: string, valueStart: number, open: number): void => {
    let start = valueStart;
    while (start < n && (text.charAt(start) === ' ' || text.charAt(start) === '\t')) start++;
    if (start >= n) return;
    // I11: a value that is already a marker (an earlier pass hid it) is left as it is: its end was
    // decided when it was hidden.
    const opened = opening(start);
    if (blocked[opened?.first ?? start] === 1) return;
    const q = text.charAt(start);
    if (opened !== undefined && opened.level === 0) {
      // E-2: a quoted value runs from its own start to its own quote (unescaped; an apostrophe
      // closes it too, E-2'). That quote closes the value when what follows may follow a value; otherwise a tail
      // is glued to it (`'abc'x`, R2-L1-09) and the value goes on as an unquoted value would.
      const from = start + 1;
      // Correction 5 (J-1, H-1''''): the closer is looked for on the value's line and, when it is
      // not there, on the NEXT line only — never past the second line, never to the end of the text.
      // Correction 6 (C6-3): a backslash before a raw line break, LF or CRLF alike, continues the
      // line (a logical line), so both endings read as every earlier law read them.
      const closerOnLine = (i: number): number => {
        let k = i;
        while (k < n && text.charAt(k) !== '\n') {
          const ch = text.charAt(k);
          if (ch === '\\') {
            k += text.charAt(k + 1) === '\r' && text.charAt(k + 2) === '\n' ? 3 : 2;
            continue;
          }
          if (ch === q) return k;
          k++;
        }
        return -(k + 1);
      };
      let k = closerOnLine(from);
      if (k < 0 && -k - 1 < n) k = closerOnLine(-k);
      if (k < 0) {
        // No closer on either line: the value ends on its own line, read from past blanks.
        let first = from;
        while (first < n && (text.charAt(first) === ' ' || text.charAt(first) === '\t')) first++;
        // I11: past the blanks, a value an earlier pass hid is left as it is.
        if (blocked[first] === 1) return;
        let end = first;
        while (end < n && text.charAt(end) !== '\n') end++;
        if (end > first && text.charAt(end - 1) === '\r') end--;
        if (end > first) mark(first, end);
        return;
      }
      if (k > from) markLines(from, k);
      // The quote stays, so a later pass reads the same quoted value (I11). Correction 7, correction 1
      // (C1-5): it closes the value as a foreign quote closes one (`closesHere`: past a run of closing
      // brackets and quotes, a blank, `&`, `;`, `,` or the text's end); anything else glues a tail to
      // it — the SQL doubled quote `'a''b'` too (I-2, R42: one value).
      if (!closesHere(k)) unquotedRun(k + 1, open);
      return;
    }
    if (opened !== undefined) {
      // H-1: a value opened by a backslash run and a quote (`\"v\"`, `\'v\'`, `\\\"v\\\"`, …) is a
      // quoted value at that level: it runs to the next quote carrying the same token on its line
      // (a line break closes every quote). That quote closes it as a foreign quote closes a value
      // (`closesHere`; correction 7, correction 1, C1-5); anything else glues a tail to it, read as an
      // unquoted value would be.
      // With no such quote on its line, the value ends as an unquoted value would. Never the
      // unquoted path from the opening itself: its quote may be open already (R3-L1-08).
      const token = quoteToken(opened.first - 1);
      let k = opened.first;
      while (k < n && text.charAt(k) !== '\n' && quoteToken(k) !== token) k++;
      if (k < n && text.charAt(k) === '\n') {
        // Correction 5 (J-1, H-1''''): no closer on its line — the closer on the NEXT line only.
        let j = k + 1;
        while (j < n && text.charAt(j) !== '\n' && quoteToken(j) !== token) j++;
        if (j < n && quoteToken(j) === token) k = j;
      }
      if (k >= n || text.charAt(k) === '\n') {
        // Correction 4 (I-1, H-1'''): read as an unquoted value is, from past blanks and tabs.
        let first = opened.first;
        while (first < n && (text.charAt(first) === ' ' || text.charAt(first) === '\t')) first++;
        // I11: past the blanks, a value an earlier pass hid is left as it is.
        if (blocked[first] === 1) return;
        unquotedRun(first, open);
        return;
      }
      const closer = k - opened.level;
      if (closer > opened.first) markLines(opened.first, closer);
      if (!closesHere(k)) unquotedRun(k + 1, open);
      return;
    }
    unquotedRun(start, open, (end) => {
      // `authorization`: the scheme word and the credential after it. Only when the first run is a
      // scheme word (RFC 9110 auth-scheme), so a marker already there extends nothing (I11).
      // Correction 7 (C7-2b; correction 1, G-2): when the first run ended at an E-2 cut (`end` on the
      // quote or on its backslash run) and that quote's closing run holds quotes only (either
      // character, at any backslash level; an empty run too), the blank is read past the run, which is
      // then hidden with the credential; a bracket in the run leaves the quote and the run outside the
      // mark, as the base left them. The credential is never structure: a second run of `}` `]` `)`
      // `:` and quotes alone extends nothing, so a JSON string's closers stay; any other run does.
      let gap = end;
      let q = end;
      while (q < n && text.charAt(q) === '\\') q++;
      const cutToken = quoteToken(q);
      if (cutToken !== -1 && (open & (1 << cutToken)) !== 0 && closesHere(q)) {
        let k = q + 1;
        while (
          k < runTo &&
          text.charAt(k) !== '}' &&
          text.charAt(k) !== ']' &&
          text.charAt(k) !== ')'
        )
          k++;
        if (k === runTo) gap = runTo;
      }
      if (
        keySegments(name).at(-1) === 'authorization' &&
        text.charAt(gap) === ' ' &&
        AUTH_SCHEME.test(text.slice(start, end))
      ) {
        const next = unquotedEnd(gap + 1, open);
        let k = gap + 1;
        while (k < next && '}]):"\''.includes(text.charAt(k))) k++;
        if (k < next) return next;
      }
      return end;
    });
  };

  // A name read back from `e`: quoted (`"name"`, `'name'`, an escaped JSON key `\"name\"`, D-5), back
  // to its opening quote, at most NAME_MAX characters, no newline; or bare. `through`: read through
  // positions a member marked (E-3). `escapes`: a bare name read through an escape's letter (H-2).
  const readName = (
    e: number,
    through: boolean,
    escapes: boolean,
  ): { name: string; start: number } | undefined => {
    const free = (k: number): boolean => blocked[k] !== 1 && (through || preMarked[k] === 0);
    const q = text.charAt(e - 1);
    if (e > 1 && (q === '"' || q === "'") && free(e - 1)) {
      const escaped = q === '"' && text.charAt(e - 2) === '\\';
      const last = escaped ? e - 3 : e - 2;
      let b = last;
      while (b >= 0 && last - b < NAME_MAX) {
        const ch = text.charAt(b);
        if (ch === q || ch === '\n' || !free(b)) break;
        if (!escaped && ch === '\\') break;
        b--;
      }
      const opened = escaped
        ? b >= 1 && text.charAt(b) === '"' && text.charAt(b - 1) === '\\'
        : b >= 0 && text.charAt(b) === q;
      if (opened && b < last)
        return { name: text.slice(b + 1, last + 1), start: escaped ? b - 1 : b };
    }
    // E-3': a bare name stops before an escape's letter (`n`, `t` or `r` after a backslash), so a
    // name right after an encoded line break or tab (`\npassword=`) is read whole, never `npassword`.
    // H-2: it is also read through that letter (a literal backslash before `token`: `C:\app\token`).
    let b = e;
    while (
      b > 0 &&
      e - b < NAME_MAX &&
      NAME_CHAR.test(text.charAt(b - 1)) &&
      free(b - 1) &&
      (escapes || !(ESCAPE_LETTER.test(text.charAt(b - 1)) && text.charAt(b - 2) === '\\'))
    )
      b--;
    return b < e ? { name: text.slice(b, e), start: b } : undefined;
  };
  // The readings of a name, E-3' first; a credential name in any of them is the name (E-3's
  // doctrine: a reading that hides more wins).
  const READINGS = [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const;

  // A credential name before `=`, `:` or `":"`: the name is read back from each separator.
  for (let c = 0; c < n; c++) {
    const sep = text.charAt(c);
    if (sep !== '=' && sep !== ':') continue;
    // E-5: `==`, `!=`, `<=` and `>=` compare only with white space on both sides
    // (`x.token == true`); `password==v` is a value that starts with `=`.
    if (sep === '=') {
      const op =
        text.charAt(c + 1) === '='
          ? ([c, c + 2] as const)
          : /[=!<>]/.test(text.charAt(c - 1))
            ? ([c - 1, c + 1] as const)
            : undefined;
      if (op !== undefined && /\s/.test(text.charAt(op[0] - 1)) && /\s/.test(text.charAt(op[1])))
        continue;
    }
    let e = c;
    while (e > 0 && (text.charAt(e - 1) === ' ' || text.charAt(e - 1) === '\t')) e--;
    const head = valueHead(c + 1);
    let found: { name: string; start: number } | undefined;
    for (const [through, escapes] of READINGS) {
      const read = readName(e, through, escapes);
      if (read !== undefined && isCredentialName(read.name, head)) {
        found = read;
        break;
      }
    }
    if (found === undefined) continue;
    // E-4: `${secret:IDENT}` names a secret; it holds none.
    if (
      sep === ':' &&
      found.name === 'secret' &&
      text.slice(found.start - 2, found.start) === '${' &&
      SECRET_REFERENCE.test(text.slice(c + 1, c + 2 + NAME_MAX))
    )
      continue;
    markValue(found.name, c + 1, openAt[found.start]!);
  }

  // `--name value` flags (D-5): a credential-named flag hides the next word; `--name=value` is the
  // separator rule above. E-7: the flags are read in a pass of their own, so the mark starts again.
  highWater = -1;
  for (let i = text.indexOf('--'); i !== -1; i = text.indexOf('--', i + 2)) {
    if (i > 0 && !/\s/.test(text.charAt(i - 1))) continue;
    let e = i + 2;
    while (e < n && e - i - 2 < NAME_MAX && NAME_CHAR.test(text.charAt(e))) e++;
    if (e === i + 2 || text.charAt(e) !== ' ') continue;
    const next = text.charAt(e + 1);
    if (next === '' || next === '-' || /\s/.test(next)) continue;
    const name = text.slice(i + 2, e);
    if (isCredentialName(name, valueHead(e + 1))) markValue(name, e + 1, openAt[i]!);
  }
}
