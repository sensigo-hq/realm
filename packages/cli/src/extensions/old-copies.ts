// old-copies.ts — removes the copies of project code, and of files that a workflow lists, that no run
// needs any more: `<home>/code/<name>/`,
// and the contents in `<home>/code/files/` that no copy links to; and the kept Nodes, `<home>/node/`. When
// in doubt, nothing is removed: a run whose code is gone is refused.
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { chmod, lstat, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pendingCleanupWay, RESUMABLE_PHASES } from '@sensigo/realm';
import type { RunWithKeptCode } from '@sensigo/realm-store-sqlite';
import { homeAlreadyOpen, type CliHome } from '../lib/home.js';
import { writerCtx } from '../output/writer.js';
import { sha256 } from './project-code.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const COPY = /^[0-9a-f]{64}$/;
/** A copy that a program is making (`keepCopy`). */
const IN_THE_MAKING = /^\.[0-9a-f]{64}\.\d+$/;
/** A copy that a program has taken out of its place, to remove it. */
const TAKEN = /^\.([0-9a-f]{64})\.(\d+)\.taken$/;
/** Its time is the last removal's; it holds the process id of a program that is still at it. */
const TURN = '.last-removal';
/** The Mac's Finder leaves this in any folder a person opens. */
const FINDER = '.DS_Store';

export interface Removed {
  /** Copies of project code, and those of files that a workflow lists. */
  copies: number;
  listed: number;
  /** What the disk gets back. */
  bytes: number;
  nodes: RemovedNode[];
}
export interface RemovedNode {
  /** Its major version, or the whole one when a newer one of that major stays. */
  version: string;
  bytes: number;
}

/** The removal this program is at, if any. */
let going: Promise<Removed> | undefined;

/**
 * For a run that is being started: at most once a day for all programs together, and never waited for.
 * It begins a moment later: the start is answered by then, and its program has the home open, whose runs
 * say which copies are needed. In a program that has not, nothing is removed.
 */
export function removeOldCopiesDaily(): void {
  if (going !== undefined || isPlanned) return;
  isPlanned = true;
  setTimeout(() => {
    isPlanned = false;
    const home = homeAlreadyOpen();
    if (home !== undefined) void removeOldCopies(home, true);
  }, 100);
}
let isPlanned = false;

/** Removes every copy that no run needs. Never throws: why it could not is one line in the log. */
export async function removeOldCopies(home: CliHome, daily = false): Promise<Removed> {
  await going;
  going = removal(home, daily).catch((err: unknown) => {
    const why = (err instanceof Error ? err.message : String(err)).replace(/\.$/, '');
    console.warn(`[realm] Old copies of project code were not removed this time: ${why}.`);
    return { copies: 0, listed: 0, bytes: 0, nodes: [] };
  });
  return going.finally(() => (going = undefined));
}

async function removal(home: CliHome, daily: boolean): Promise<Removed> {
  const removed: Removed = { copies: 0, listed: 0, bytes: 0, nodes: [] };
  const store = join(realpathSync(home.path), 'code');
  const nodes = join(realpathSync(home.path), 'node');
  if (!existsSync(store)) return removed;
  const turn = join(store, TURN);
  if (daily && !isDue(turn)) return removed;
  const names = readdirSync(store);
  const taken = names.filter((name) => {
    const pid = Number(TAKEN.exec(name)?.[2]);
    return pid === process.pid || (pid > 0 && !isRunning(pid));
  });
  const copies = names.filter((name) => COPY.test(name));
  const old = copies.filter((name) => isOld(join(store, name)));
  const oldNodes = await removableNodes(nodes);
  if (old.length === 0 && taken.length === 0 && oldNodes.length === 0) return removed;
  writeFileSync(turn, String(process.pid), { mode: 0o600 });
  try {
    const known = (name: string): boolean =>
      ['files', TURN, FINDER].includes(name) ||
      [COPY, IN_THE_MAKING, TAKEN].some((kind) => kind.test(name));
    const stranger = names.find((name) => !known(name));
    if (stranger !== undefined)
      throw new Error(`'${stranger}' in its folder 'code' is not Realm's`);
    if (copies.some((name) => unusedFor(join(store, name)) < 0))
      throw new Error('a copy was last used at a time that is still to come');
    // A program was stopped at it. With its `code.json` the copy is whole, and judged again.
    for (const name of taken) {
      const [, copy] = TAKEN.exec(name)!;
      const isWhole = existsSync(join(store, name, 'code.json')) && !existsSync(join(store, copy!));
      if (isWhole) renameSync(join(store, name), join(store, copy!));
      else removed.bytes += await removeCopy(join(store, name));
      if (isWhole && isOld(join(store, copy!))) old.push(copy!);
    }
    const runs = (await home.runsWithKeptCode()).filter(isNeededBy);
    const needed = new Set(runs.flatMap((run) => [run.code, ...(run.files ?? [])]));
    const neededNodes = new Set(runs.map((run) => run.node));
    // A Python stays with the last environment that uses it, and goes after it.
    const pythonsOf = new Map<string, string[]>();
    for (const name of readdirSync(store).filter((name) => COPY.test(name)))
      pythonsOf.set(name, await pythonsIn(join(store, name)));
    const isUsed = (python: string): boolean =>
      [...pythonsOf].some(
        ([copy, pythons]) => pythons.includes(python) && existsSync(join(store, copy)),
      );
    const uses = (copy: string): number => pythonsOf.get(copy)?.length ?? 0;
    old.sort((a, b) => uses(b) - uses(a));
    for (const name of old) {
      if (needed.has(name) || isUsed(name)) continue;
      const said = JSON.parse(await readFile(join(store, name, 'code.json'), 'utf8')) as CopySays;
      if (await holdsAnothersFile(store, name, said)) continue;
      const away = takeAway(store, name);
      if (away === undefined) continue;
      removed.bytes += await removeCopy(away);
      removed[said.listed === undefined ? 'copies' : 'listed'] += 1;
    }
    for (const { name, version } of oldNodes) {
      if (neededNodes.has(version)) continue;
      const away = takeAway(nodes, name, 'node');
      if (away === undefined) continue;
      const bytes = await removeCopy(away);
      removed.nodes.push({ version, bytes });
    }
    for (const name of await readdir(join(store, 'files'))) {
      const content = join(store, 'files', name);
      const s = await stat(content).catch(() => undefined);
      // One that is new can be another program's, which has not linked it yet.
      if (s === undefined || s.nlink > 1 || age(s.mtimeMs) <= DAY_MS) continue;
      await rm(content, { force: true });
      removed.bytes += s.size;
    }
    return removed;
  } finally {
    writeFileSync(turn, '');
  }
}

/**
 * The kept Nodes that no run was started with for a day, and that no other program can want: a newer
 * patch of the same major is used in the place of an older one. What a stopped program left is removed.
 */
async function removableNodes(store: string): Promise<Array<{ name: string; version: string }>> {
  const names = existsSync(store) ? readdirSync(store) : [];
  for (const name of names) {
    const pid = Number(/^\.\d.*?\.(\d+)(\.taken)?$/.exec(name)?.[1]);
    if (pid > 0 && !isRunning(pid)) await rm(join(store, name), { recursive: true, force: true });
  }
  const kinds = names.flatMap((name) => {
    const [, version, major, place] = /^((\d+)[\d.]+)-(.+)$/.exec(name) ?? [];
    return version === undefined
      ? []
      : [{ name, version, kind: `${major}-${place}`, major: major! }];
  });
  return kinds
    .filter(({ name }) => isOld(join(store, name), 'node'))
    .map(({ name, version, kind, major }) => {
      const isNewest = kinds.every((k) => k.kind !== kind || compareNames(k.name, name) <= 0);
      return { name, version: isNewest ? major : version };
    });
}
/** Names that begin with a version, the lower one first. */
export const compareNames = (a: string, b: string): number =>
  a.localeCompare(b, 'en', { numeric: true });

/** Whether a day has passed since the last removal; one whose program was stopped does not count. */
function isDue(turn: string): boolean {
  const last = statSync(turn, { throwIfNoEntry: false });
  if (last === undefined || Math.abs(age(last.mtimeMs)) > DAY_MS) return true;
  const pid = readFileSync(turn, 'utf8');
  return pid !== '' && !isRunning(Number(pid));
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
  return true;
}

/** How long ago a file was written, by this machine's clock, which gave the file its time. */
const age = (writtenMs: number): number => Date.now() - Math.floor(writtenMs);

/** How long ago a run was last started with a copy, by its mark: the time of `code.json`; a kept Node's
 *  is that of `node`. One without a mark is not judged. */
function unusedFor(copy: string, mark = 'code.json'): number {
  const used = statSync(join(copy, mark), { throwIfNoEntry: false })?.mtimeMs;
  return used === undefined ? 0 : age(used);
}
const isOld = (copy: string, mark?: string): boolean => unusedFor(copy, mark) > DAY_MS;

/**
 * Marks a copy or a kept Node as used now, by the time of the file `mark`; false when it is not there. It looks
 * again after that: a program that removes it may have taken it away just before the mark.
 */
export function markUsed(mark: string): boolean {
  const now = new Date();
  try {
    utimesSync(mark, now, now);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return existsSync(mark);
}

/** Whether the run can still use its copy: it can go on, or owes a cleanup step. */
export const isNeededBy = (run: Omit<RunWithKeptCode, 'code'>): boolean =>
  !run.terminal_state ||
  run.run_phase === undefined ||
  RESUMABLE_PHASES.has(run.run_phase) ||
  // The time it is given says until when another program holds the step: not asked here.
  pendingCleanupWay(run, new Date(0)) !== undefined;

/** The copies this program has said to hold a file that is not Realm's. */
const told = new Set<string>();

/** What a copy's `code.json` says is in it. */
interface CopySays {
  /** For files that a workflow lists: the file's or folder's own name. */
  listed?: string;
  /** The copies of the Pythons that environments in it use. */
  pythons?: string[];
  files: Array<{ path: string; sha: string; stored?: string }>;
  links: Array<[string, string]>;
}

const pythonsIn = async (copy: string): Promise<string[]> =>
  existsSync(join(copy, 'code.json'))
    ? ((JSON.parse(await readFile(join(copy, 'code.json'), 'utf8')) as CopySays).pythons ?? [])
    : [];

/** Whether a file in the copy is not one that Realm put there, as when a package writes beside itself. */
async function holdsAnothersFile(
  store: string,
  name: string,
  { listed, files, links }: CopySays,
): Promise<boolean> {
  const copy = join(store, name);
  const kept = new Map(files.map(({ path, sha, stored }) => [path, stored ?? sha]));
  const linked = new Set(links.map(([link]) => link));
  for await (const { path, isLink, ino } of filesUnder(copy)) {
    const at = path.slice(copy.length);
    // Python's caches are made with the copy (`makeCaches`).
    if (basename(at) === FINDER || (listed && /\/__pycache__\/[^/]+\.pyc$/.test(at))) continue;
    const sha = kept.get(at);
    const isOurs = isLink
      ? linked.has(at) || basename(at) === '@sensigo'
      : at === '/code.json' ||
        (sha !== undefined &&
          ((await stat(join(store, 'files', sha)).catch(() => undefined))?.ino === ino ||
            sha256(await readFile(path)) === sha));
    if (isOurs) continue;
    if (!told.has(name))
      console.warn(
        `[realm] The copy of ${listed ?? 'project code'} ${name.slice(0, 12)} is no longer needed, but it was not ` +
          `removed: '${at}' in it is not Realm's. Delete ${writerCtx().cmd(copy)} yourself if you don't need that ` +
          `file${listed === undefined ? '' : ' (`chmod -R u+w` first)'}.`,
      );
    told.add(name);
    return true;
  }
  return false;
}

interface Found {
  path: string;
  isLink: boolean;
  ino: number;
  nlink: number;
  size: number;
}
/** Everything under `folder` that is not a folder; a link is not followed. */
async function* filesUnder(folder: string): AsyncGenerator<Found> {
  for (const e of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, e.name);
    if (e.isDirectory()) yield* filesUnder(path);
    else {
      const { ino, nlink, size } = await lstat(path);
      yield { path, isLink: e.isSymbolicLink(), ino, nlink, size };
    }
  }
}

/**
 * Takes the copy out of its place, and puts it back when it was marked as used meanwhile. A program that
 * starts a run marks the copy and then looks again that it is in its place (`keepCopy`): so its mark is
 * seen here, or it finds the copy gone and makes it again. `undefined`: there is nothing to remove.
 */
function takeAway(store: string, name: string, mark?: string): string | undefined {
  const place = join(store, name);
  const away = join(store, `.${name}.${process.pid}.taken`);
  if (!existsSync(place)) return undefined; // another program was first
  renameSync(place, away);
  if (isOld(away, mark)) return away;
  try {
    renameSync(away, place);
  } catch (err) {
    if (!existsSync(place)) throw err;
    return away; // the program that marked it has made it again
  }
  return undefined;
}

/** Removes a copy that was taken away, and says what the disk got back. Its `code.json` goes first:
 *  what is left when this is stopped is not taken for a copy. */
async function removeCopy(away: string): Promise<number> {
  rmSync(join(away, 'code.json'), { force: true });
  let bytes = 0;
  for await (const { nlink, size } of filesUnder(away)) if (nlink === 1) bytes += size;
  // The folder of a listed copy is closed to writing until all in it are opened.
  for (const e of await readdir(away, { withFileTypes: true }))
    if (e.isDirectory() && ((await lstat(join(away, e.name))).mode & 0o200) === 0)
      await openFolders(join(away, e.name));
  await rm(away, { recursive: true, force: true });
  return bytes;
}
async function openFolders(folder: string): Promise<void> {
  for (const e of await readdir(folder, { withFileTypes: true }))
    if (e.isDirectory()) await openFolders(join(folder, e.name));
  await chmod(folder, 0o700);
}

/** Gives `folder` and each folder in it the rights `mode`; those of a link's are left alone. */
export function chmodFolders(folder: string, mode: number): void {
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  for (const name of readdirSync(folder)) chmodFolders(join(folder, name), mode);
  chmodSync(folder, mode);
}
/** Removes a folder that may hold ones that are closed to writing. */
export function removeTree(folder: string): void {
  chmodFolders(folder, 0o700);
  rmSync(folder, { recursive: true, force: true });
}
