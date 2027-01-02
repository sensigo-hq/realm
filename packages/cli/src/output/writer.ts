// output/writer.ts — #729 PR-3 (RECORD 01 #11–#14; D3/01, D3/02; prompt 03 L-1, L-2): the ONE
// writer of a realm CLI process. Every byte the process writes to stdout or stderr passes the
// disclosure law for its stream's audience (I12), except `realm mcp`'s JSON-RPC channel, which the
// MCP door's serializer masks instead.
//
// - Audiences, per stream: `broadcast` for `realm listen`, and for `realm agent` under listen or
//   with `--log-mode` (value fields as shapes); `private` for a TTY (the declared tier, Q3); `log`
//   for any other stream (every tier); `off` for `realm mcp`'s channel.
// - Spans (I9, I13): a command a reader is meant to copy is printed whole. A composer marks it with
//   `ctx.cmd(text)`: private-use marks around the text, tagged with an HMAC over its kind and text
//   under a per-process key. The writer shows a verified span as built (a question span at the
//   declared tier), strips every other mark, and masks the rest. A value can never mint a span: it
//   cannot know the key, and `ctx.value` strips marks.
// - The set: the environment part is built at install through core's one filter; when a manifest
//   loads, its declared values are unioned in and the environment part is rebuilt with the
//   manifests' not-secret lists (their intersection).
// - U1b: in log mode `realm agent` runs its drive in a second process, the worker (`relay.ts`). The
//   first process, the relay, owns the piped streams and masks them here; the worker's writer passes
//   a piped stream's text through unchanged, sends what it learns of the declared values to the
//   relay (numbered, acknowledged), and ends with one end message.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Socket } from 'node:net';
import { writeSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { Writable } from 'node:stream';
import util from 'node:util';
import type { Command } from 'commander';
import {
  buildDisclosureSet,
  disclose,
  discloseByTable,
  type ClassTable,
  notSecretIntersection,
  notSecretNames,
  shapeOf,
  tierFor,
  weakestDeclared,
  withDeclaredStanding,
  WITHHELD_WORDS,
  type WithheldCause,
  type DeclaredStanding,
  type DisclosureAudience,
  type DisclosureSet,
  type DisclosureTally,
  type RunPhase,
  type RunRecord,
  WorkflowError,
  type WorkflowDefinition,
  stripSpanMarks,
  seedSaid,
  outcomeUnknownError,
  StepOutcomeUnknown,
} from '@sensigo/realm';
import { readRunManifest, type RunManifest } from '../lib/read-run-manifest.js';
import { shownEnvironment } from '../lib/settings-file.js';
import { deprecationWriterInstalled, isKnownDeprecation } from './deprecations.js';

// ─── Spans ──────────────────────────────────────────────────────────────────────────────────────

const SPAN_START = '\uE000';
const SPAN_MID = '\uE001';
const SPAN_END = '\uE002';
const SPAN = /\uE000([cqd])([A-Za-z0-9_-]{22})\uE001([^\uE000-\uE002]*)\uE002/g;

/** A span's kind: a command (`c`), question text (`q`), or data built by a class table (`d`). */
type SpanKind = 'c' | 'q' | 'd';

// ─── The relay's worker (U1b) ───────────────────────────────────────────────────────────────────

/** The two markers a relay sets in its worker's environment: the relay's pid, and its span key. */
export const RELAY_CHILD_ENV = 'REALM_RELAY_CHILD';
export const RELAY_KEY_ENV = 'REALM_RELAY_KEY';
/** CP-W (W3): the third marker: the deprecation ids this command's parent process has already said,
 *  `<the parent's pid>:<the ids, comma-separated, empty when none>` — set by a relay for its worker
 *  and by `realm listen` for each agent it starts. */
export const DEPRECATIONS_SAID_ENV = 'REALM_DEPRECATIONS_SAID';

/**
 * U1b: the relay's span key and pid, when this process is that relay's worker: the markers are
 * honoured only when the parent's pid is the one named AND an IPC channel exists. Both markers are
 * deleted here, at the module's init, whether honoured or not, so a handler never sees either.
 */
function readRelayMarkers(): { key: Buffer; parent: number } | undefined {
  const parent = process.env[RELAY_CHILD_ENV];
  const key = process.env[RELAY_KEY_ENV];
  delete process.env[RELAY_CHILD_ENV];
  delete process.env[RELAY_KEY_ENV];
  if (parent === undefined || key === undefined || !/^[0-9a-f]{64}$/.test(key)) return undefined;
  if (process.ppid !== Number(parent) || typeof process.send !== 'function') return undefined;
  return { key: Buffer.from(key, 'hex'), parent: Number(parent) };
}

const relayMarkers = readRelayMarkers();

/**
 * CP-W (W3): seeds this process's said-set from the parent's marker, so a deprecation is said once
 * per command the operator ran, not once per process. Read and deleted here, with the relay's two
 * markers and before the start-environment snapshot; honoured only when the pid it names is this
 * process's parent (a shell can silence only its own command's warning with it; the deletion at init
 * is what keeps it from leaking). A marker that names another pid, or an id not in the table, is
 * ignored whole; nothing here throws.
 */
function readDeprecationsSaid(): void {
  const raw = process.env[DEPRECATIONS_SAID_ENV];
  delete process.env[DEPRECATIONS_SAID_ENV];
  if (raw === undefined) return;
  try {
    const m = /^(\d+):(.*)$/.exec(raw);
    if (m === null || Number(m[1]) !== process.ppid) return;
    const ids = m[2] === '' ? [] : m[2]!.split(',');
    if (!ids.every(isKnownDeprecation)) return;
    seedSaid(ids);
  } catch {
    // A marker that cannot be read is ignored.
  }
}
readDeprecationsSaid();
const relayKey = relayMarkers?.key;
/** U1b: this process is a relay's worker. */
const relayWorker = relayKey !== undefined;
/** U1b correction 1 (C1): in a relay's worker, its environment and working folder at its start
 *  (the relay's own, its markers aside); what changes after is told to the relay. */
const startEnvironment = relayWorker
  ? { env: { ...process.env } as Record<string, string | undefined>, cwd: currentCwd() }
  : undefined;
/** U1b: in a relay's worker, which streams are pipes to the relay (a terminal is inherited). */
const relayed: Record<'stdout' | 'stderr', boolean> = {
  stdout: relayWorker && process.stdout.isTTY !== true,
  stderr: relayWorker && process.stderr.isTTY !== true,
};

/** The per-process key — in a relay's worker, the relay's. Never part of any string the process
 *  writes. */
const KEY = relayKey ?? randomBytes(32);

/** U1b: the span key a relay hands its worker (the marker's value). */
export function spanKeyHex(): string {
  return KEY.toString('hex');
}

/** U1b: whether this process is a relay's worker. */
export function isRelayWorker(): boolean {
  return relayWorker;
}

/** U1b: the pid the operator sees for this drive: in a relay's worker the relay's, else this
 *  process's. */
export function drivePid(): number {
  return relayMarkers?.parent ?? process.pid;
}

/** U1b: the one line said when a stream's pipe cannot be made blocking: never a run unmasked. */
const notBlockingFor = (command: string): string =>
  `Error: ${command} cannot hide what its programs print here: this Node.js cannot make the output pipe blocking. Nothing was started.`;
export const NOT_BLOCKING_LINE = notBlockingFor('realm agent');

/** U1b Unit 2 (D6): the full name of the command that runs (`realm run drain`), recorded by the
 *  pre-action hook; `undefined` when no hook ran. */
let runningCommand: string | undefined;

/** D6: the running command's full name, when the pre-action hook recorded one. */
export function runningCommandName(): string | undefined {
  return runningCommand;
}

/** D6: the not-blocking line for the running command — `realm agent`'s when none was recorded. */
export function notBlockingLine(): string {
  return runningCommand === undefined ? NOT_BLOCKING_LINE : notBlockingFor(runningCommand);
}

/**
 * U1b: sets `stream` blocking when it has a handle (a pipe or a socket), so every exit completes its
 * pending writes (Node's own remedy, `tty.js`/`net.js`; `_handle.setBlocking` is internal and
 * untyped). `'none'` for a stream with no handle (a file, `/dev/null`: written synchronously);
 * `'missing'` for a handle that lacks the call (another runtime) — the caller then refuses.
 */
export function setStreamBlocking(
  stream: NodeJS.WriteStream | { _handle?: unknown },
): 'blocking' | 'none' | 'missing' {
  const handle = (stream as { _handle?: unknown })._handle as
    { setBlocking?: (blocking: boolean) => unknown } | null | undefined;
  if (handle === undefined || handle === null) return 'none';
  if (typeof handle.setBlocking !== 'function') return 'missing';
  handle.setBlocking(true);
  return 'blocking';
}

/** #947: what the pipe rule did with a stream. */
type PipeRule = 'blocking' | 'none' | 'missing' | 'terminal' | 'mcp';

/**
 * #947: the pipe rule, for every command: each stream given that is a pipe or a socket is set
 * blocking ({@link setStreamBlocking}), so a write into a full pipe waits for its reader and nothing
 * is left queued for an exit to drop. Never in mode `mcp` (`realm mcp`'s stdout is its client's
 * channel: neither stream is touched) and never a terminal; a file or `/dev/null` has no handle;
 * `'missing'` leaves the stream as it is (the relay refuses on its own).
 */
function blockPipes(
  mode: WriterMode,
  streams: Partial<Record<'stdout' | 'stderr', { isTTY?: boolean; _handle?: unknown }>>,
): Partial<Record<'stdout' | 'stderr', PipeRule>> {
  const done: Partial<Record<'stdout' | 'stderr', PipeRule>> = {};
  for (const name of ['stdout', 'stderr'] as const) {
    const stream = streams[name];
    if (stream === undefined) continue;
    done[name] =
      mode === 'mcp' ? 'mcp' : stream.isTTY === true ? 'terminal' : setStreamBlocking(stream);
  }
  return done;
}

/** U1b: what a relay's worker sends: a numbered piece of the declared set, or its end message. */
export type RelayDelta =
  | {
      kind: 'declared';
      payload: { declared: Record<string, string>; notSecret: readonly string[] | null };
    }
  | {
      kind: 'values';
      payload: { declared: Record<string, string>; manifestNotSecret: readonly string[] | null };
    }
  | { kind: 'standing'; payload: { path: string; standing: DeclaredStanding } }
  | {
      kind: 'environment';
      payload: { env: Record<string, string>; unset: string[]; cwd: string | null };
    };

export type RelayMessage =
  | ({ t: 'realm-relay-delta'; seq: number } & RelayDelta)
  | { t: 'realm-relay-end'; receipt: boolean; tally?: RelayTally };

/** A worker's tally as it crosses the channel (`members` an array). */
export type RelayTally = Omit<WriterTally, 'members'> & { members: string[] };

let deltaSent = 0;
let deltaAcked = 0;
const syncWaiters: Array<() => void> = [];
/** U1b: set when this worker's receipt printer was reached in broadcast mode. */
let receiptReached = false;

function relayChannel(): (Socket & { ref(): void; unref(): void }) | undefined {
  return (process as unknown as { channel?: Socket & { ref(): void; unref(): void } }).channel;
}

/** U1b: sends one numbered piece of the declared set to the relay. The channel holds the loop
 *  only while an ack is pending. */
function sendDelta(delta: RelayDelta): void {
  if (!relayWorker) return;
  if (deltaAcked === deltaSent) relayChannel()?.ref();
  deltaSent += 1;
  process.send!({ t: 'realm-relay-delta', seq: deltaSent, ...delta }, undefined, undefined, () => {
    // A dead channel: the worker ends on the disconnect.
  });
}

/**
 * U1b: resolves when the relay has acknowledged every piece of the declared set sent so far, so it
 * holds every declared value before this process prints next. Resolved at once outside a relay's
 * worker, or with nothing pending.
 */
export function writerSynced(): Promise<void> {
  if (!relayWorker || deltaAcked >= deltaSent) return Promise.resolve();
  return new Promise((resolve) => syncWaiters.push(resolve));
}

if (relayWorker) {
  // The pipes to the relay are blocking, so every exit completes its pending writes.
  for (const stream of ['stdout', 'stderr'] as const) {
    if (relayed[stream] && setStreamBlocking(process[stream]) === 'missing') {
      writeSync(2, `${NOT_BLOCKING_LINE}\n`);
      process.send!({ t: 'realm-relay-end', receipt: false }, undefined, undefined, () => {});
      process.exit(1);
    }
  }
  // The channel never keeps the worker alive on its own: refed only while an ack is pending.
  relayChannel()?.unref();
  process.on('message', (message: unknown) => {
    const m = message as { t?: unknown; seq?: unknown } | null;
    if (m === null || typeof m !== 'object' || m.t !== 'realm-relay-ack') return;
    if (typeof m.seq === 'number' && m.seq > deltaAcked) deltaAcked = m.seq;
    if (deltaAcked >= deltaSent) {
      relayChannel()?.unref();
      for (const resolve of syncWaiters.splice(0)) resolve();
    }
  });
  // The relay is gone (its channel closed, whatever ended it): the worker's whole process group
  // ends as on SIGTERM, the programs its handlers started included (correction 1, C2). The worker
  // leads its group (spawned detached); a worker that does not (a test's fork) ends itself.
  process.on('disconnect', () => {
    try {
      process.kill(-process.pid, 'SIGTERM');
    } catch {
      process.kill(process.pid, 'SIGTERM');
    }
  });
}

function currentCwd(): string | undefined {
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
}

/** C1: what the relay holds of the worker's environment beyond its own start: the values sent,
 *  the names sent as unset, and the working folder sent. */
const sentEnvironment = new Map<string, string | undefined>();
let sentCwd: string | undefined;

/**
 * U1b correction 1 (C1): in a relay's worker, tells the relay which environment names appeared,
 * changed or were removed since the worker started (each value it has not yet sent), and the
 * working folder when it changed: what a project module's top-level code put there while it loaded
 * (`dotenv.config()`, a token read for a child CLI). The relay sweeps them as the worker's own
 * writer would. The caller awaits {@link writerSynced} before this process prints next. Sends
 * nothing outside a relay's worker, or when nothing changed.
 */
export function noteLoadedEnvironment(): void {
  if (startEnvironment === undefined) return;
  const known = (name: string): string | undefined =>
    sentEnvironment.has(name) ? sentEnvironment.get(name) : startEnvironment.env[name];
  const env: Record<string, string> = {};
  const unset: string[] = [];
  const now = shownEnvironment();
  for (const [name, value] of Object.entries(now)) {
    if (value !== undefined && value !== known(name)) env[name] = value;
  }
  for (const name of new Set([...Object.keys(startEnvironment.env), ...sentEnvironment.keys()])) {
    if (now[name] === undefined && known(name) !== undefined) unset.push(name);
  }
  const cwd = currentCwd();
  const cwdChanged = cwd !== undefined && cwd !== (sentCwd ?? startEnvironment.cwd);
  if (Object.keys(env).length === 0 && unset.length === 0 && !cwdChanged) return;
  for (const [name, value] of Object.entries(env)) sentEnvironment.set(name, value);
  for (const name of unset) sentEnvironment.set(name, undefined);
  if (cwdChanged) sentCwd = cwd;
  sendDelta({ kind: 'environment', payload: { env, unset, cwd: cwdChanged ? cwd : null } });
}

/**
 * U1b: ends this process with `code`. In a relay's worker, its one end message goes first (whether
 * the receipt printer was reached in broadcast mode, and then the tally); everywhere else it is
 * `process.exit(code)` and sends nothing.
 */
export function exitProcess(code: number): never {
  if (relayWorker) sendEnd(receiptReached && state?.mode === 'broadcast');
  return process.exit(code);
}

function sendEnd(receipt: boolean): void {
  const t = state?.tally;
  const message: RelayMessage =
    receipt && t !== undefined
      ? { t: 'realm-relay-end', receipt: true, tally: { ...t, members: [...t.members] } }
      : { t: 'realm-relay-end', receipt: false };
  try {
    process.send!(message, undefined, undefined, () => {});
  } catch {
    // The relay is gone: it reads the exit as an abrupt end.
  }
}

/**
 * U1b: in a relay's worker the drive's `Disclosure:` line is the relay's to print (its stderr is a
 * pipe to the relay): notes that the receipt was reached and answers `true`; elsewhere `false`.
 */
export function receiptIsTheRelays(): boolean {
  if (!relayed.stderr) return false;
  receiptReached = true;
  return true;
}

function tagOf(kind: SpanKind, text: string): string {
  return createHmac('sha256', KEY)
    .update(kind)
    .update('\0')
    .update(text)
    .digest('base64url')
    .slice(0, 22);
}

function verified(kind: SpanKind, tag: string, text: string): boolean {
  const a = Buffer.from(tag);
  const b = Buffer.from(tagOf(kind, text));
  return a.length === b.length && timingSafeEqual(a, b);
}

function span(kind: SpanKind, text: string): string {
  const clean = stripMarks(text);
  return clean === ''
    ? ''
    : `${SPAN_START}${kind}${tagOf(kind, clean)}${SPAN_MID}${clean}${SPAN_END}`;
}

/** Removes every span mark (U+E000–E002): the edges that leave the process (Slack, a provider) and
 *  any value printed beside a span. #729 PR-4: core's {@link stripSpanMarks}, the one strip. */
export function stripMarks(text: string): string {
  return stripSpanMarks(text);
}

/**
 * F26 (#729 PR-3 correction 1; RECORD 01 #13): a JSON value with every span mark removed from every
 * string in it, keys included — taken BEFORE the value is masked, so a mark planted in run data can
 * never part a credential's name from its value. JSON never escapes U+E000–E002, so the marks are
 * removed from the serialised text and the value read back.
 */
export function withoutMarks<T>(value: T): T {
  return stripSpanMarks(value);
}

// ─── The render context ─────────────────────────────────────────────────────────────────────────

/**
 * What a composer marks with (D3/01): `cmd` a command a reader copies, `value` a value printed
 * beside it. Passed by the caller: print sites pass {@link writerCtx}; every non-print consumer (the
 * MCP person block, a stored string) passes {@link PLAIN}.
 */
export interface RenderCtx {
  cmd(text: string): string;
  /** #729 PR-3 correction 2 (E-11''): a value that stands alone and equals a word of realm's fixed
   *  `vocabulary` (a phase, a gate-answers value, a fixed sentence) prints whole, as a verified span;
   *  any other value is printed as text the writer masks. Never for text mixing words and values. */
  word(value: string, vocabulary: readonly string[]): string;
  value(value: unknown): string;
  /** A value the run holds escaped and bounded (E1 (b); a precondition's value): as written, or on
   *  `broadcast` the shape of the value it escapes (F27) — never the shape of its escaped text. */
  escaped(text: string): string;
}

function plainValue(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? String(value);
}

/** F27: the value an escaped text spells (the shapes describe it), or the text itself when it spells
 *  none (a `not kept` marker, `undefined`). */
function unescaped(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** The plain context: commands and values as they are. */
export const PLAIN: RenderCtx = {
  cmd: (text) => text,
  word: (value) => value,
  value: plainValue,
  escaped: (text) => text,
};

/** E-11'': the run phases, every one (a phase added to `RunPhase` fails the compile here). */
const RUN_PHASE_SET: Record<RunPhase, true> = {
  running: true,
  gate_waiting: true,
  completed: true,
  failed: true,
  abandoned: true,
  aborted: true,
};
export const RUN_PHASE_WORDS: readonly string[] = Object.keys(RUN_PHASE_SET);

/** The writer's context: commands as verified spans; values as their shapes on `broadcast`, else
 *  their text with every mark stripped (the writer masks it). {@link PLAIN} when no writer runs. */
export function writerCtx(): RenderCtx {
  if (state === undefined) return PLAIN;
  // #729 PR-3 correction 3 (H-7''): a read command under a failed or changed manifest withholds
  // values as a broadcast shows them.
  const shaped = (): boolean => state?.mode === 'broadcast' || valuesWithheldFor() !== undefined;
  return {
    cmd: (text) => span('c', text),
    word: (value, vocabulary) =>
      vocabulary.includes(value) ? span('c', value) : stripMarks(value),
    value: (value) => {
      if (!shaped()) return stripMarks(plainValue(value));
      state!.tally.shaped += 1;
      return plainValue(shapeOf(value));
    },
    escaped: (text) => {
      if (!shaped()) return stripMarks(text);
      state!.tally.shaped += 1;
      return plainValue(shapeOf(unescaped(text)));
    },
  };
}

/**
 * #729 PR-3 correction 3 (H-7''): a read command that prints a run's stored values (`inspect`,
 * `attempts`) turns the withholding rule on, `accepted` when `--accept-partial-disclosure` was given.
 */
export function withholdUnlessAccepted(accepted: boolean): void {
  if (state !== undefined) state.readRule = { accepted };
}

/** H-7'': the cause this read command withholds values for — the rule is on, the flag was not given,
 *  and the process's declared cause is a failed or changed manifest (never `no_manifest`). */
export function valuesWithheldFor(): WithheldCause | undefined {
  if (state?.readRule === undefined || state.readRule.accepted) return undefined;
  const cause = processStanding(state).declaredCause;
  return cause === 'load_failed' || cause === 'manifest_changed' ? cause : undefined;
}

/** H-7'': the line a read command prints first while it withholds, naming the cause and the flag.
 *  Correction 4 (I-11): a command that takes no flag passes `flagCommand`, the command that does
 *  (`realm run inspect <id> --accept-partial-disclosure`) as a command span (`ctx.cmd`). */
export function valuesWithheldLine(cause: WithheldCause, flagCommand?: string): string {
  return (
    `Values withheld (${WITHHELD_WORDS[cause]}): Realm does not know every declared secret of this run, ` +
    'so each stored value prints as its type and size, and a question is not shown. ' +
    (flagCommand === undefined
      ? 'Pass --accept-partial-disclosure to print them masked with what is known.'
      : `Run ${flagCommand} to print them masked with what is known.`)
  );
}

/**
 * #729 PR-3 correction 4 (I-9b, R43'): a digest printed beside the record, the law asked the walk's
 * question — did it hide anything inside the content the digest derives from (`source`), for this
 * process's stdout at its tier? Then the digest is shown as its type and size; otherwise it is a
 * value (I-9: its shape on a broadcast or under withholding, else its text). Plain when no writer
 * runs.
 */
export function digestSpan(hash: string, source: unknown): string {
  if (state === undefined) return hash;
  const stream = audienceOf('stdout');
  const audience: DisclosureAudience = stream === 'off' ? 'log' : stream;
  let text: string;
  try {
    text = JSON.stringify(source) ?? '';
  } catch {
    text = '';
  }
  const { hidden } = disclose(text, setFor(audience), tierFor(audience));
  if (hidden.declared + hidden.environment + hidden.pattern === 0) return writerCtx().value(hash);
  state.tally.shaped += 1;
  return plainValue(shapeOf(hash));
}

/** Correction 4 (I-6): the cause this read command SHOWS values for on the operator's acceptance —
 *  the rule is on, the flag was given, and without it the values would have been withheld. */
export function valuesShownFor(): WithheldCause | undefined {
  if (state?.readRule === undefined || !state.readRule.accepted) return undefined;
  const cause = processStanding(state).declaredCause;
  return cause === 'load_failed' || cause === 'manifest_changed' ? cause : undefined;
}

/** I-6: the line a read command prints first when the flag shows values it would have withheld. */
export function valuesShownLine(cause: WithheldCause): string {
  return (
    `Values shown on --accept-partial-disclosure (${WITHHELD_WORDS[cause]}): ` +
    'Realm does not know every declared secret of this run; they print masked with what is known.'
  );
}

/**
 * Correction 4 (I-4, I-9, I-11): the read-command rule's manifest half, in one place — the run's
 * manifest read without the loader, its declared values and not-secret list joined, its standing
 * noted (by its path, or by `key` when one process reads several runs that may name one path).
 */
export async function noteRunManifest(
  definition: WorkflowDefinition | undefined,
  run: RunRecord,
  key?: string,
): Promise<RunManifest> {
  const manifest = await readRunManifest(definition, run);
  warnManifestNotSecretUnset(manifest.path, manifest.notSecret);
  addDeclaredValues(
    manifest.declared,
    manifest.document !== undefined ? (manifest.notSecret ?? []) : undefined,
  );
  noteDeclaredStanding(key ?? manifest.path ?? `run ${run.id}`, {
    declared: manifest.declaredState,
    ...(manifest.declaredCause !== undefined ? { declaredCause: manifest.declaredCause } : {}),
  });
  // U1b: the relay holds the run's declared values before this process prints next (the ended-run
  // refusal prints its reason).
  await writerSynced();
  return manifest;
}

/**
 * #729 PR-3 correction 2 (G7, C1): `text` with `command` (a repair act's shell command, core's
 * `RepairAct.command`) printed whole as a command span where it appears; the rest stays text the
 * writer masks. The text as it is when no command is given or it does not appear.
 */
export function withCommand(text: string, command: string | undefined, ctx: RenderCtx): string {
  if (command === undefined || command === '') return text;
  const at = text.indexOf(command);
  return at === -1 ? text : text.slice(0, at) + ctx.cmd(command) + text.slice(at + command.length);
}

/** G7: an error's text, its repair command (`details.repair_command`) printed whole. */
export function errorWithCommand(err: unknown, ctx: RenderCtx): string {
  if (err instanceof StepOutcomeUnknown) err = outcomeUnknownError(err, false);
  if (!(err instanceof Error)) return String(err);
  const command =
    err instanceof WorkflowError
      ? (err.details as Record<string, unknown>)['repair_command']
      : undefined;
  return withCommand(err.message, typeof command === 'string' ? command : undefined, ctx);
}

/** Question text, shown at the declared tier on every stream (P-9). Plain when no writer runs. */
export function questionSpan(text: string): string {
  // H-7'': withheld, the question is not shown; the words say why and name the flag.
  const withheld = valuesWithheldFor();
  if (withheld !== undefined)
    return `withheld (${WITHHELD_WORDS[withheld]} — pass --accept-partial-disclosure)`;
  return state === undefined ? text : span('q', text);
}

/** Output built by a class table (`--json`): shown as built. Plain when no writer runs. */
export function dataSpan(text: string): string {
  return state === undefined ? text : span('d', text);
}

/**
 * #729 PR-3 (L-5; RECORD 01 #14): a `--json` output — walked by its class table for stdout's
 * audience (ids and other facts raw, values disclosed), printed as ONE `data` span the writer shows
 * as built. With no writer, the object as given.
 */
export function printJsonByTable(value: object, table: ClassTable): void {
  const audience = stdoutAudience();
  const withhold = valuesWithheldFor();
  const shown =
    audience === undefined
      ? value
      : discloseByTable(withoutMarks(value), table, setFor(audience), audience, {
          ...(withhold !== undefined ? { withhold } : {}),
        }).value;
  console.log(dataSpan(JSON.stringify(shown, null, 2)));
}

// ─── The writer's state ─────────────────────────────────────────────────────────────────────────

/** How this process writes: an ordinary command, a broadcast (listen; agent in log mode), or
 *  `realm mcp` (stdout is the JSON-RPC channel). */
export type WriterMode = 'default' | 'broadcast' | 'mcp';

type StreamAudience = DisclosureAudience | 'off';

interface WriterState {
  mode: WriterMode;
  /** Declared secret values by name, unioned over every manifest this process loaded. */
  declared: Map<string, string>;
  /** Each loaded manifest's `disclosure.not_secret` list (undefined: none). */
  notSecretLists: (readonly string[] | undefined)[];
  /** One set per audience, rebuilt when the declared part changes. */
  sets: Map<DisclosureAudience, DisclosureSet>;
  original: { stdout: Writable['write']; stderr: Writable['write'] };
  /** What this process's writes and walks hid, by kind, and how many values were shown as their
   *  shapes (F10: the walks' counts are added by {@link recordWalk}). */
  tally: WriterTally;
  /** The manifests whose declared values and not-secret list this process has unioned in (F11). */
  unioned: Set<string>;
  /** #729 PR-3 correction 3 (H-10): each manifest read's own standing, by its path — the last read
   *  of a path replaces its earlier one. */
  standings: Map<string, DeclaredStanding>;
  /** H-7'': set by a read command that prints a run's stored values. */
  readRule?: { accepted: boolean };
  /** U1: each stream's held tail on a log (`log`, `broadcast`), and the idle timer that flushes it. */
  carry: Record<'stdout' | 'stderr', { chunk: ChunkCarry; idle?: NodeJS.Timeout }>;
  /** U1b correction 1 (C1): in a relay, its worker's environment changes (a value, or `undefined`
   *  for a name removed) and working folder, as the worker sent them. */
  worker?: { env: Map<string, string | undefined>; cwd?: string };
}

/** What this process's output hid and shaped, its sources on a private terminal, and whether it
 *  showed a question (masked at the declared tier only, P-9). */
export interface WriterTally {
  declared: number;
  environment: number;
  pattern: number;
  unchecked: number;
  shaped: number;
  tooDeep: number;
  question: boolean;
  members: Set<string>;
}

function newWriterTally(): WriterTally {
  return {
    declared: 0,
    environment: 0,
    pattern: 0,
    unchecked: 0,
    shaped: 0,
    tooDeep: 0,
    question: false,
    members: new Set(),
  };
}

let state: WriterState | undefined;

/** The process's declared standing (H-10): the weakest of the manifest reads it noted; with none
 *  noted, `resolved` once a manifest's values or list joined, else `unknown` / `no_manifest`. */
function processStanding(s: WriterState): DeclaredStanding {
  if (s.standings.size > 0) return weakestDeclared([...s.standings.values()]);
  return s.notSecretLists.length > 0 || s.declared.size > 0
    ? { declared: 'resolved' }
    : { declared: 'unknown', declaredCause: 'no_manifest' };
}

function setFor(audience: DisclosureAudience): DisclosureSet {
  const s = state!;
  let set = s.sets.get(audience);
  if (set === undefined) {
    const standing = processStanding(s);
    set = buildDisclosureSet({
      env: environmentOf(s),
      cwd: s.worker?.cwd ?? process.cwd(),
      declared: Object.fromEntries(s.declared),
      declaredState: standing.declared,
      ...(standing.declaredCause !== undefined ? { declaredCause: standing.declaredCause } : {}),
      audience,
      notSecret: notSecretIntersection(s.notSecretLists),
    }).set;
    s.sets.set(audience, set);
  }
  return set;
}

/** The environment the sweep and `REALM_NOT_SECRET` are read from: this process's own; in a relay,
 *  with its worker's changes over it (the worker's value winning, a name it removed gone). */
function environmentOf(s: WriterState): Readonly<Record<string, string | undefined>> {
  if (s.worker === undefined) return shownEnvironment();
  const env: Record<string, string | undefined> = { ...process.env };
  for (const [name, value] of s.worker.env) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

/**
 * U1b correction 1 (C1): in a relay, its worker's environment changes and working folder (the
 * `environment` piece) join what its sets are built from, and the sets are rebuilt.
 */
export function addWorkerEnvironment(
  env: Readonly<Record<string, string>>,
  unset: readonly string[],
  cwd: string | undefined,
): void {
  if (state === undefined) return;
  state.worker ??= { env: new Map() };
  for (const [name, value] of Object.entries(env)) state.worker.env.set(name, value);
  for (const name of unset) state.worker.env.set(name, undefined);
  if (cwd !== undefined) state.worker.cwd = cwd;
  state.sets.clear();
}

function audienceOf(stream: 'stdout' | 'stderr'): StreamAudience {
  const s = state!;
  if (s.mode === 'broadcast') return 'broadcast';
  if (s.mode === 'mcp' && stream === 'stdout') return 'off';
  return process[stream].isTTY === true ? 'private' : 'log';
}

/** The constant written when a line cannot be checked: never the line. */
export const PASS_FAILED_LINE =
  'realm: a line could not be checked for secrets, so it was not written.\n';

/** U1: how long a log keeps a held tail when nothing follows it. A log read live (`tee`, a tail)
 *  must show a line's unfinished end although nothing follows it; pipe chunks of a live child arrive
 *  within microseconds; 200 ms is below what a person notices and above any back-to-back producer's
 *  gap. */
export const CARRY_IDLE_MS = 200;

/** A span mark in raw text (`span`'s three marks). */
const SPAN_MARK = /[\uE000-\uE002]/;

/**
 * U1: one stream's state across writes on a log — the masked tail of its trailing partial line,
 * held back so a value cut by a write boundary is masked with its rest (Buildkite's held-back
 * buffer; aho-corasick's `max_pattern_len`). Pure: no I/O, no timer.
 */
class ChunkCarry {
  private held = '';

  /** Splits masked text into what is written now and what is held: at most `k` units of its
   *  trailing partial line (none when the raw text's trailing partial line holds a span mark),
   *  never parting a surrogate pair; a line ends at `\n` or `\r` — a carriage-return redraw ends
   *  its frame. */
  push(shown: string, k: number, rawTail: string): { emit: string; held: string } {
    const tail = shown.slice(Math.max(shown.lastIndexOf('\n'), shown.lastIndexOf('\r')) + 1);
    let keep = Math.min(k, tail.length);
    // A span's verified body is shown as built; a re-pass would mask it.
    if (SPAN_MARK.test(rawTail)) keep = 0;
    if (keep > 0) {
      const before = shown.charCodeAt(shown.length - keep - 1);
      if (before >= 0xd800 && before <= 0xdbff) keep += 1;
    }
    this.held = shown.slice(shown.length - keep);
    return { emit: shown.slice(0, shown.length - keep), held: this.held };
  }

  /** Returns the held text and clears it. */
  take(): string {
    const held = this.held;
    this.held = '';
    return held;
  }

  /** Returns the held text, leaving it held. */
  peek(): string {
    return this.held;
  }
}

/** A verified span of a line: its kind and body, and (the echo's correction 1) the count of line
 *  breaks (`\n`, `\r`) at the body's start (`lead`) and at its end (`trail`); a body that is empty or
 *  only breaks has no core: `lead` is its length and `trail` 0. */
interface LineSpan {
  kind: SpanKind;
  body: string;
  lead: number;
  trail: number;
}

/** A body's line breaks at its start and end (`\n`, `\r` only); a body that is empty or only breaks
 *  has no core: all of it is `lead`. */
function bodyEdges(body: string): { lead: number; trail: number } {
  const isBreak = (c: string | undefined): boolean => c === '\n' || c === '\r';
  let lead = 0;
  while (lead < body.length && isBreak(body[lead])) lead++;
  if (lead === body.length) return { lead, trail: 0 };
  let trail = 0;
  while (isBreak(body[body.length - 1 - trail])) trail++;
  return { lead, trail };
}

/**
 * The abandon echo (#729 PR-3): the text a line's mask reads — every verified span (its whole
 * envelope) replaced by one placeholder character per code point of its body, the body's line breaks
 * (`\n`, `\r`) kept at their places; every other character as it is, marks stripped. The two
 * placeholder characters are the first two of the Private Use Area from U+E003 that `cleaned` does not
 * hold (none of the law's classes matches them, and a character chosen for its absence cannot be
 * planted), alternating span by span so adjacent spans never merge. Each span is recorded with its
 * body's shape — the breaks at its start and end — which `pass` matches the masked text against
 * (correction 1). `undefined` when no two are free.
 */
function maskInput(
  cleaned: string,
): { input: string; spans: LineSpan[]; placeholders: [string, string] } | undefined {
  const present = new Set<number>();
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code >= 0xe003 && code <= 0xf8ff) present.add(code);
  }
  const free: string[] = [];
  for (let code = 0xe003; code <= 0xf8ff && free.length < 2; code++)
    if (!present.has(code)) free.push(String.fromCharCode(code));
  if (free.length < 2) return undefined;
  const placeholders: [string, string] = [free[0]!, free[1]!];
  const spans: LineSpan[] = [];
  let input = '';
  let from = 0;
  for (const m of cleaned.matchAll(SPAN)) {
    const [whole, kind, , body] = m as unknown as [string, SpanKind, string, string];
    const mark = placeholders[spans.length % 2]!;
    input += stripMarks(cleaned.slice(from, m.index));
    for (const c of body) input += c === '\n' || c === '\r' ? c : mark;
    spans.push({ kind, body, ...bodyEdges(body) });
    from = m.index + whole.length;
  }
  input += stripMarks(cleaned.slice(from));
  return { input, spans, placeholders };
}

/**
 * Text as `audience` is shown it: each verified span as built (a question span at the declared
 * tier); everything else with its marks stripped FIRST, then masked with the audience's tier — as ONE
 * text, in the order it stands, with every span's body held fixed (the abandon echo, #729 PR-3: a
 * piece masked alone read the closing quote of the span before it as a quote left open). A line whose
 * spans cannot be placed back — a span's run not matching its body's shape (a run inside a value's run
 * or glued to a closing quote, a body with no character but line breaks), or no free placeholder — is
 * masked whole with every body inline, so a credential is never shown (owner: "Hiding values when
 * Realm can't tell which ones are secret: yes"); a realm word on such a line may be masked. On such a
 * line a question span is masked at the line's tier, not the declared one, and the tally's question
 * flag stays unset (hide-first).
 */
export function pass(text: string, audience: StreamAudience): string {
  if (audience === 'off' || state === undefined) return text;
  const set = setFor(audience);
  const tier = tierFor(audience);
  const tally = state.tally;
  const count = (d: ReturnType<typeof disclose>): string => {
    tally.declared += d.hidden.declared;
    tally.environment += d.hidden.environment;
    tally.pattern += d.hidden.pattern;
    tally.unchecked += d.unchecked;
    for (const member of d.members ?? []) tally.members.add(member);
    return d.text;
  };
  // F26: an envelope that does not verify — a forgery, or text changed after it was marked — loses
  // its whole envelope (kind and tag too) BEFORE the text is read, so its body is read with what is
  // around it: a forged envelope can never part a credential's name from its value.
  const cleaned = text.replace(SPAN, (whole: string, kind: SpanKind, tag: string, body: string) =>
    verified(kind, tag, body) ? whole : body,
  );
  const whole = (): string =>
    count(
      disclose(
        stripMarks(
          cleaned.replace(
            SPAN,
            (_whole: string, _kind: string, _tag: string, body: string) => body,
          ),
        ),
        set,
        tier,
      ),
    );
  const mask = maskInput(cleaned);
  if (mask === undefined) return whole();
  const { input, spans, placeholders } = mask;
  if (spans.length === 0) return count(disclose(input, set, tier));
  const d = disclose(input, set, tier);
  // Correction 1: each span is MATCHED against its body's shape, in order — never found by scanning
  // for placeholder runs. At a placeholder, the next unmatched span's leading breaks must close the
  // plain text before it (taken back out of it), its core must follow code point by code point (its
  // placeholder for every character but a `\n` or `\r`, which must stand as itself), and its trailing
  // breaks must follow it (consumed). Any mismatch, a placeholder of the other span's parity, the text
  // ending early, a span never reached, or a placeholder after the last span → the whole line
  // hide-first.
  const isBreak = (c: string): boolean => c === '\n' || c === '\r';
  const pieces: Array<string | number> = [];
  let matched = 0;
  let i = 0;
  let plain = '';
  const masked = d.text;
  while (i < masked.length) {
    const c = masked.charAt(i);
    if (c !== placeholders[0] && c !== placeholders[1]) {
      plain += c;
      i++;
      continue;
    }
    if (matched === spans.length) return whole();
    const { body, lead, trail } = spans[matched]!;
    const mark = placeholders[matched % 2]!;
    if (lead === body.length || c !== mark) return whole();
    // (i) the body's leading breaks, at the end of the plain text before it
    if (plain.length < lead || plain.slice(plain.length - lead) !== body.slice(0, lead))
      return whole();
    plain = plain.slice(0, plain.length - lead);
    // (ii) the core, code point by code point: one code unit of the text per code point
    let k = i;
    for (const cp of body.slice(lead, body.length - trail)) {
      if (k >= masked.length || masked.charAt(k) !== (isBreak(cp) ? cp : mark)) return whole();
      k++;
    }
    // (iii) the body's trailing breaks, after it
    if (masked.slice(k, k + trail) !== body.slice(body.length - trail)) return whole();
    k += trail;
    pieces.push(plain, matched);
    plain = '';
    matched++;
    i = k;
  }
  if (matched !== spans.length) return whole();
  count(d);
  let out = '';
  for (const piece of pieces) {
    if (typeof piece === 'string') {
      out += piece;
      continue;
    }
    const { kind, body } = spans[piece]!;
    // A verified span is shown as built; a question at the declared tier (P-9), and said so (D-10).
    if (kind === 'q') {
      if (body !== '') tally.question = true;
      out += count(disclose(body, set, 'declared'));
    } else {
      out += body;
    }
  }
  return out + plain;
}

/** F10: adds a walk's counts (a log-mode drive's shaped gate and Result) to this process's tally. */
export function recordWalk(walk: DisclosureTally): void {
  if (state === undefined) return;
  const t = state.tally;
  t.declared += walk.hidden.declared;
  t.environment += walk.hidden.environment;
  t.pattern += walk.hidden.pattern;
  t.unchecked += walk.unchecked;
  t.shaped += walk.shapedCount;
  t.tooDeep += walk.tooDeep;
  if (walk.question) t.question = true;
  for (const member of walk.members) t.members.add(member);
}

/** F13: a copy of this process's tally (a surface's own counts are a later copy minus this one). */
export function writerTally(): WriterTally | undefined {
  if (state === undefined) return undefined;
  return { ...state.tally, members: new Set(state.tally.members) };
}

/** The words a receipt line uses for a set's declared standing. */
export function declaredWords(set: Pick<DisclosureSet, 'declared' | 'declaredCause'>): string {
  return set.declared === 'resolved'
    ? `declared values ${set.declaredCause === 'no_manifest' ? 'resolved (no manifest)' : 'resolved'}`
    : `declared values ${set.declared}${set.declaredCause !== undefined ? ` (${set.declaredCause.replace('_', ' ')})` : ''}`;
}

/** D-10 (F16): the clause a receipt line ends with when a question was shown. */
export const QUESTION_DECLARED_ONLY_WORDS = 'question: declared tier only';

/** Correction 4 (I-6): the receipt's question clause — under `--accept-partial-disclosure`, where
 *  the values would have been withheld, a shown question was masked with what is known. */
export function questionReceiptWords(): string {
  return valuesShownFor() !== undefined
    ? 'question: shown with what is known (--accept-partial-disclosure)'
    : QUESTION_DECLARED_ONLY_WORDS;
}

/**
 * The one receipt line `realm agent` prints per run in log mode (RECORD 05 "shaped sites"): kinds
 * and counts, never a name. `undefined` when no writer runs.
 */
export function writerReceiptLine(): string | undefined {
  if (state === undefined) return undefined;
  return receiptLineFor(state.tally);
}

/** U1b: the relay's standing words when its worker ended before it sent any of the declared set. */
export const RELAY_STANDING_UNKNOWN_WORDS =
  'declared values unknown (the drive ended before it said)';
/** U1b: the relay's walks clause when its worker ended before its end message. */
export const RELAY_WALKS_NOT_COUNTED_WORDS =
  'values shown as their type and size: not counted (the drive ended before it said)';

/** The receipt line for tally `t`; `ended` when the worker ended before its end message (U1b). */
function receiptLineFor(t: WriterTally, ended?: { heardDelta: boolean }): string {
  const set = setFor(
    audienceOf('stderr') === 'off' ? 'log' : (audienceOf('stderr') as DisclosureAudience),
  );
  const standing =
    ended !== undefined && !ended.heardDelta ? RELAY_STANDING_UNKNOWN_WORDS : declaredWords(set);
  const shaped =
    ended !== undefined
      ? RELAY_WALKS_NOT_COUNTED_WORDS
      : t.shaped === 1
        ? '1 value shown as its type and size'
        : `${t.shaped} values shown as their type and size`;
  return (
    `Disclosure: ${standing}; environment ${set.environment === 'swept' ? 'swept' : 'not swept'}; ` +
    `hidden ${t.declared} declared, ${t.environment} environment, ${t.pattern} by pattern; ` +
    `${t.unchecked} not checked; ${set.unmaskable} too short to hide; ${shaped}` +
    `${ended === undefined && t.question ? `; ${questionReceiptWords()}` : ''}.`
  );
}

/**
 * U1b: the relay's one `Disclosure:` line. With the worker's end message, this process's own stream
 * counts merged with the worker's tally (sums; the question flag OR'd; the standings from the
 * pieces received, read as today). Without one (the worker died by a signal or crashed), this
 * process's own counts, the walks' clause "not counted", no question clause, and — when no piece of
 * the declared set arrived either — the standing "unknown (the drive ended before it said)".
 * `undefined` when no writer runs.
 */
export function relayReceiptLine(
  worker: RelayTally | undefined,
  heardDelta: boolean,
): string | undefined {
  if (state === undefined) return undefined;
  if (worker === undefined) return receiptLineFor(state.tally, { heardDelta });
  const own = state.tally;
  return receiptLineFor({
    declared: own.declared + worker.declared,
    environment: own.environment + worker.environment,
    pattern: own.pattern + worker.pattern,
    unchecked: own.unchecked + worker.unchecked,
    shaped: own.shaped + worker.shaped,
    tooDeep: own.tooDeep + worker.tooDeep,
    question: own.question || worker.question,
    members: new Set([...own.members, ...worker.members]),
  });
}

/** Text as this process's stdout shows it: the pass for its audience, or the text when no writer
 *  runs. A CLI cut calls it BEFORE cutting (I4: no start of a value is emitted unpassed). */
export function passForStdout(text: string): string {
  if (state === undefined) return text;
  const audience = audienceOf('stdout');
  return pass(text, audience === 'off' ? 'log' : audience);
}

/** The C1 controls and the Unicode line separators as `\uXXXX` (JSON leaves them as they are). */
export function escapeC1(text: string): string {
  return text.replace(
    /[\u0080-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * D3/08 S2: a CLI cut of a stored value — JSON text (every C0 control its escape), the C1 controls
 * and line separators escaped too, passed for stdout's audience, THEN cut at `cap` with
 * `ellipsis`. A long ordinary value shows its first `cap` characters; a secret across the cut
 * point leaves no fragment.
 */
export function escapePassCut(json: string, cap: number, ellipsis = '…'): string {
  const passed = passForStdout(escapeC1(json));
  return passed.length > cap ? `${passed.slice(0, cap)}${ellipsis}` : passed;
}

/** Text as this process's stderr shows it (a fatal handler, a masked log line). */
export function passForStderr(text: string): string {
  return state === undefined ? text : pass(text, audienceOf('stderr'));
}

type WriteArgs = [chunk: unknown, encoding?: unknown, callback?: unknown];

function patch(stream: 'stdout' | 'stderr'): void {
  const target = process[stream];
  const original = state!.original[stream];
  const decoder = new StringDecoder('utf8');
  target.write = function write(...args: WriteArgs): boolean {
    const [chunk, encoding, callback] = args;
    // U1b: a pipe to the relay — the relay masks it; spans stay enveloped, nothing held or counted.
    if (relayed[stream])
      return original.call(target, chunk as never, encoding as never, callback as never);
    const cb = (typeof encoding === 'function' ? encoding : callback) as
      ((err?: Error | null) => void) | undefined;
    let text: string;
    if (typeof chunk === 'string') {
      text =
        typeof encoding === 'string' && encoding !== 'utf8' && encoding !== 'utf-8'
          ? Buffer.from(chunk, encoding as BufferEncoding).toString('utf8')
          : chunk;
    } else {
      text = decoder.write(Buffer.from(chunk as Uint8Array));
    }
    const audience = audienceOf(stream);
    if (audience === 'off') {
      // `realm mcp`: stdout is the channel, written only through `channelStdout()`; any other write
      // goes to the masked stderr.
      return process.stderr.write(text, cb);
    }
    if (audience === 'private') {
      // A terminal never carries: a held echo would lag each character the person types.
      let shown: string;
      try {
        shown = pass(text, audience);
      } catch {
        shown = PASS_FAILED_LINE;
      }
      return original.call(target, shown, cb as never);
    }
    const carry = state!.carry[stream];
    text = carry.chunk.take() + text;
    clearIdle(carry);
    let shown: string;
    let k = 0;
    try {
      shown = pass(text, audience);
      k = Math.max(setFor(audience).maxFormLength - 1, 0);
    } catch {
      shown = PASS_FAILED_LINE;
    }
    // U1: a member form with no line break running into the next write has at most `k` units here,
    // all in the trailing partial line's last `k`, so none is emitted; one complete in `text` was
    // masked above. The held tail is masked text, re-passed with the next piece: idempotent for
    // members (`disclose` skips its markers); a pattern hide carries what its marker leaves; a
    // multi-line form hides per line; a member holding another, cut after the inner one ends, only
    // up to the inner one (already a marker on the re-pass; as before U1).
    const { emit, held } = carry.chunk.push(
      shown,
      k,
      text.slice(Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1),
    );
    if (held !== '') carry.idle = setTimeout(() => flush(stream, 'idle'), CARRY_IDLE_MS).unref();
    if (emit !== '') return original.call(target, emit, cb as never);
    if (cb !== undefined) queueMicrotask(() => cb(null));
    return true;
  } as typeof target.write;
}

function clearIdle(carry: { idle?: NodeJS.Timeout }): void {
  if (carry.idle === undefined) return;
  clearTimeout(carry.idle);
  delete carry.idle;
}

/**
 * U1: writes a stream's held tail (already masked) and clears its idle timer: through the original
 * write for the idle timer and the test seam's reset; by `writeSync` for a fatal error and the
 * process's exit, which end the process before a pending pipe write completes on POSIX.
 */
function flush(stream: 'stdout' | 'stderr', how: 'idle' | 'reset' | 'fatal' | 'exit'): void {
  if (state === undefined) return;
  const carry = state.carry[stream];
  clearIdle(carry);
  const held = carry.chunk.take();
  if (held === '') return;
  if (how === 'idle' || how === 'reset') {
    state.original[stream].call(process[stream], held, undefined as never);
    return;
  }
  // #947: a program a handler started may have made the shared pipe non-blocking again.
  blockPipes(state.mode, { [stream]: process[stream] });
  try {
    writeSync(stream === 'stdout' ? 1 : 2, held);
  } catch {
    // Nothing more can be written.
  }
}

function onExit(): void {
  if (state === undefined) return;
  flush('stdout', 'exit');
  flush('stderr', 'exit');
}

/** U1b: the relay's synchronous flush of both held tails, before it exits or re-raises a signal. */
export function flushHeld(): void {
  onExit();
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
  return String(err);
}

/** The constant a fatal handler writes when the pass fails: never the error's text. */
export const FATAL_CONSTANT =
  'realm: a fatal error occurred; its text could not be checked for secrets.\n';

function fatal(err: unknown): void {
  // U1: the held tails precede the error's text.
  flush('stdout', 'fatal');
  flush('stderr', 'fatal');
  let text: string;
  try {
    // U1b: on a pipe to the relay, the raw text — the relay masks it.
    text = relayed.stderr ? errorText(err) : passForStderr(errorText(err));
    if (!text.endsWith('\n')) text += '\n';
  } catch {
    text = FATAL_CONSTANT;
  }
  // #947: the error's text waits for the reader too, whether or not stderr held a tail.
  if (state !== undefined) blockPipes(state.mode, { stderr: process.stderr });
  try {
    writeSync(2, text);
  } catch {
    // Nothing more can be written.
  }
  // U1b: a fatal error's end message never asks for the receipt (as today, none is printed).
  if (relayWorker) sendEnd(false);
  process.exit(1);
}

/**
 * Installs the writer once per process, and sets its mode (a later call — the command's own hook
 * after an early default — only changes the mode). Synchronous.
 */
export function installWriter(mode: WriterMode = 'default'): void {
  if (state !== undefined) {
    if (state.mode !== mode && mode !== 'default') {
      state.mode = mode;
      state.sets.clear();
    }
    return;
  }
  state = {
    mode,
    declared: new Map(),
    notSecretLists: [],
    sets: new Map(),
    tally: newWriterTally(),
    unioned: new Set(),
    standings: new Map(),
    original: {
      stdout: process.stdout.write.bind(process.stdout) as Writable['write'],
      stderr: process.stderr.write.bind(process.stderr) as Writable['write'],
    },
    carry: { stdout: { chunk: new ChunkCarry() }, stderr: { chunk: new ChunkCarry() } },
  };
  // #947: from here on a piped stdout or stderr waits for its reader (never `realm mcp`'s channel).
  blockPipes(mode, { stdout: process.stdout, stderr: process.stderr });
  // A value printed through `util.inspect` (console.log of an object) is never cut (I4).
  util.inspect.defaultOptions.maxStringLength = Infinity;
  patch('stdout');
  patch('stderr');
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
  process.once('exit', onExit);
  // F32: a name REALM_NOT_SECRET lists that is not set has no effect — said once per process; in a
  // relay's worker, the relay has said it (U1b).
  const env = shownEnvironment();
  const unset = notSecretNames(env).filter((name) => env[name] === undefined);
  if (unset.length > 0 && !relayWorker) process.stderr.write(`${notSecretUnsetWarning(unset)}\n`);
  // CP-W (W2): a deprecation raised before this install goes out now, through the patched stderr.
  deprecationWriterInstalled(true);
}

/**
 * F32: the warning for names `REALM_NOT_SECRET` lists that are not set — the four clauses of the
 * inert-config policy: validity, consequence, remedy, re-admission. It names variables, never values.
 */
export function notSecretUnsetWarning(names: readonly string[]): string {
  const listed = names.map((name) => `'${name}'`).join(', ');
  return (
    `Warning: REALM_NOT_SECRET lists ${listed}, which ${names.length === 1 ? 'is' : 'are'} not set in this environment, ` +
    `so listing ${names.length === 1 ? 'it' : 'them'} has no effect. ` +
    'Fix the name, or remove it from REALM_NOT_SECRET. ' +
    'Nothing else needs to change; a listed name takes effect once it is set.'
  );
}

/**
 * #729 PR-3 correction 2 (C5): the warning for names a manifest's `disclosure.not_secret` lists that
 * are not set — F32's four clauses (validity, consequence, remedy, re-admission), naming the manifest.
 * It names variables, never values.
 */
export function manifestNotSecretUnsetWarning(
  manifest: string,
  names: readonly string[],
  ctx: RenderCtx = PLAIN,
): string {
  const listed = names.map((name) => `'${name}'`).join(', ');
  const one = names.length === 1;
  // #729 PR-3 correction 3 (H-10, R31's logic): the manifest's path is a fact the reader acts on, so
  // it prints whole, a path under HOME included.
  const path = ctx.cmd(manifest);
  return (
    `Warning: the manifest ${path} lists ${listed} under disclosure.not_secret, which ${one ? 'is' : 'are'} not set in this environment, ` +
    `so listing ${one ? 'it' : 'them'} has no effect. ` +
    `Fix the name, or remove it from disclosure.not_secret in ${path}. ` +
    'Nothing else needs to change; a listed name takes effect once it is set.'
  );
}

/** C5: (manifest, name) pairs already warned about in this process. */
const warnedManifestNotSecret = new Set<string>();

/** C5: warns, once per manifest and name in this process, for listed names that are not set. */
export function warnManifestNotSecretUnset(
  manifest: string | undefined,
  listed: readonly string[] | undefined,
): void {
  if (manifest === undefined || listed === undefined) return;
  const env = shownEnvironment();
  const unset = listed.filter(
    (name) => env[name] === undefined && !warnedManifestNotSecret.has(`${manifest}\u0000${name}`),
  );
  if (unset.length === 0) return;
  for (const name of unset) warnedManifestNotSecret.add(`${manifest}\u0000${name}`);
  process.stderr.write(`${manifestNotSecretUnsetWarning(manifest, unset, writerCtx())}\n`);
}

/** The sets are built again at their next use: the values of a `.env` are known now. */
export function forgetSets(): void {
  state?.sets.clear();
}

/** Whether this process's writer is installed. */
export function writerInstalled(): boolean {
  return state !== undefined;
}

/** The writer's mode, or `undefined` when none is installed. */
export function writerMode(): WriterMode | undefined {
  return state?.mode;
}

/**
 * A manifest loaded: its declared values are unioned in (a known secret stays masked), its
 * not-secret list joins the intersection, and the sets are rebuilt from the environment.
 */
/**
 * #729 PR-3 correction 3 (H-10): what a read of the manifest at `path` found — `resolved`, or
 * `unknown` with `load_failed` when it could not be read, parsed or resolved. The writer's receipt
 * and sets carry the weakest standing noted, so a manifest that exists is never `no_manifest`.
 */
export function noteDeclaredStanding(path: string, standing: DeclaredStanding): void {
  if (state === undefined) return;
  state.standings.set(path, standing);
  state.sets.clear();
  sendDelta({ kind: 'standing', payload: { path, standing } });
}

export function addDeclaredDisclosure(
  declared: Readonly<Record<string, string>>,
  notSecret: readonly string[] | undefined,
): void {
  if (state === undefined) return;
  for (const [name, value] of Object.entries(declared)) state.declared.set(name, value);
  state.notSecretLists.push(notSecret);
  state.sets.clear();
  sendDelta({
    kind: 'declared',
    payload: { declared: { ...declared }, notSecret: notSecret ?? null },
  });
}

/**
 * The CLI's disclosure provider for the MCP server it launches (`realm mcp`, `realm serve`; M-3): the
 * writer's set for the agent. D-11 (F11): its declared MEMBERS are the process-wide union (every
 * manifest this process has read); its declared STATE and CAUSE are the project's own — the run's
 * recorded manifest, else its workflow's — read without running project code
 * (`readRunManifest`), when first asked for. With nothing to read, the process's own standing.
 */
export async function cliDisclosureProvider(
  definition?: WorkflowDefinition,
  run?: RunRecord,
): Promise<DisclosureSet> {
  if (state === undefined) throw new Error('the CLI writer is not installed');
  if (definition === undefined && run === undefined) return setFor('agent');
  const manifest = await readRunManifest(definition, run);
  warnManifestNotSecretUnset(manifest.path, manifest.notSecret);
  // Union this manifest's declared values (a Map: idempotent) and, once per manifest, its list.
  addDeclaredValues(
    manifest.declared,
    manifest.document !== undefined &&
      manifest.path !== undefined &&
      !state.unioned.has(manifest.path)
      ? (manifest.notSecret ?? [])
      : undefined,
  );
  if (manifest.path !== undefined && manifest.document !== undefined) {
    state.unioned.add(manifest.path);
  }
  return withDeclaredStanding(setFor('agent'), {
    declared: manifest.declaredState,
    ...(manifest.declaredCause !== undefined ? { declaredCause: manifest.declaredCause } : {}),
  });
}

/**
 * Declared values a read command or a listener learned (a run's manifest read without the loader;
 * a webhook's secret): unioned into the declared part. `manifestNotSecret` is given only when a
 * manifest was read (its list, or `[]`), and joins the intersection then.
 */
export function addDeclaredValues(
  declared: Readonly<Record<string, string>>,
  manifestNotSecret?: readonly string[],
): void {
  if (state === undefined) return;
  let changed = false;
  for (const [name, value] of Object.entries(declared)) {
    if (state.declared.get(name) !== value) {
      state.declared.set(name, value);
      changed = true;
    }
  }
  if (manifestNotSecret !== undefined) {
    state.notSecretLists.push(manifestNotSecret);
    changed = true;
  }
  // The sets are rebuilt only when the declared part changed (a provider asks once per reply).
  if (!changed) return;
  state.sets.clear();
  sendDelta({
    kind: 'values',
    payload: { declared: { ...declared }, manifestNotSecret: manifestNotSecret ?? null },
  });
}

/** The audience this process's stdout is shown to (`log` for `realm mcp`'s diverted writes), or
 *  `undefined` when no writer runs. */
export function stdoutAudience(): DisclosureAudience | undefined {
  if (state === undefined) return undefined;
  const audience = audienceOf('stdout');
  return audience === 'off' ? 'log' : audience;
}

/** The set the writer uses for `audience` (a read command's receipt, the agent's provider feed). */
export function writerSetFor(audience: DisclosureAudience): DisclosureSet | undefined {
  return state === undefined ? undefined : setFor(audience);
}

/**
 * `realm mcp`'s channel: a stream that writes through the ORIGINAL stdout write, so the JSON-RPC
 * messages leave as the MCP door's serializer built them. `process.stdout` when no writer runs.
 */
export function channelStdout(): Writable {
  if (state === undefined) return process.stdout;
  const write = state.original.stdout;
  return new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      write.call(process.stdout, chunk, callback as never);
    },
  });
}

// ─── The hook ───────────────────────────────────────────────────────────────────────────────────

/** The mode a command runs in, from its name and options. */
export function writerModeOf(command: Command): WriterMode {
  const name = command.name();
  if (name === 'listen') return 'broadcast';
  // `realm mcp --check` starts no server: its stdout is an ordinary stream, not the channel (#627 W).
  if (name === 'mcp')
    return (command.opts() as { check?: unknown }).check === true ? 'default' : 'mcp';
  if (name === 'agent') {
    const opts = command.opts() as { spawnedByListen?: unknown; logMode?: unknown };
    if (opts.spawnedByListen === true || opts.logMode === true) return 'broadcast';
  }
  return 'default';
}

/** The `preAction` hook every exported command carries (L-1): installs the writer for the command
 *  that runs. */
export function writerHook(_thisCommand: Command, actionCommand: Command): void {
  // D6: the command's full name, its parents' names first (`realm run drain`).
  const names: string[] = [];
  for (let c: Command | null = actionCommand; c !== null; c = c.parent) names.unshift(c.name());
  runningCommand = names.join(' ');
  installWriter(writerModeOf(actionCommand));
}

/** Attaches {@link writerHook} to every command object in `lists`, nested ones included (m-c). */
export function attachWriterHook(lists: readonly (readonly Command[])[]): void {
  const seen = new Set<Command>();
  const visit = (command: Command): void => {
    if (seen.has(command)) return;
    seen.add(command);
    command.hook('preAction', writerHook);
    for (const sub of command.commands) visit(sub);
  };
  for (const list of lists) for (const command of list) visit(command);
}

// ─── Test seams ─────────────────────────────────────────────────────────────────────────────────

/** For tests in this package: the span a command would carry, and the writer's own pass. */
export const writerTestSeams = {
  span,
  /** The text a line's mask reads (the abandon echo, #729 PR-3): the spans as placeholder runs. */
  maskInput(text: string): string | undefined {
    return maskInput(text)?.input;
  },
  /** What the writer would show of `text` on stdout (identity when no writer runs): in-process
   *  tests that spy on `console.*` read composed text, spans included. */
  visible(text: string): string {
    return passForStdout(text);
  },
  /** U1: the text a stream holds back (masked), left held. */
  carry(stream: 'stdout' | 'stderr'): string {
    return state === undefined ? '' : state.carry[stream].chunk.peek();
  },
  /** #947: the pipe rule the writer's install applies, on the streams given. */
  blockPipes,
  reset(): void {
    if (state === undefined) return;
    flush('stdout', 'reset');
    flush('stderr', 'reset');
    process.stdout.write = state.original.stdout as typeof process.stdout.write;
    process.stderr.write = state.original.stderr as typeof process.stderr.write;
    process.off('uncaughtException', fatal);
    process.off('unhandledRejection', fatal);
    process.off('exit', onExit);
    state = undefined;
    deprecationWriterInstalled(false);
  },
};
