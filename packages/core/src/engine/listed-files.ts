// listed-files.ts — what a file or folder that a workflow lists holds, when a step is handed its place
// (`workflow.context.<name>.path`): each file with the hash of its content, the name they give the copy
// that a run keeps, and what no copy is made of. The copy itself is the `realm` program's to make.
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
  type BigIntStats,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { WorkflowContextSnapshot } from '../types/run-record.js';
import { realmHomePath } from '../store/realm-home.js';
import type { InParts } from './in-turns.js';
import {
  CONFIG,
  hasLostItsPython,
  pythonEnvironment,
  type PythonEnvironment,
} from './python-environment.js';

/** What a copy is made of. A path in it begins with the listed file's or folder's own name. */
export interface ListedFiles {
  /** The copy's name: the hash of everything below. */
  name: string;
  /** The listed file's or folder's own name. */
  listed: string;
  /** Each file by its path in the copy: the hash of its content, and where that is. */
  files: Map<string, { sha: string } & ({ from: string } | { text: string })>;
  /** Each link inside the folder, and what it says, from its own place. */
  links: Map<string, string>;
  /** Each Python environment by its path in the copy, with the files of its Python when that is kept too. */
  environments: Map<string, PythonEnvironment & { files?: ListedFiles }>;
}
/** The files before they are read. */
export interface FoundFiles {
  listed: string;
  isFolder: boolean;
  files: Map<string, { from: string; stamp: string }>;
  links: Map<string, string>;
  environments: Map<string, PythonEnvironment>;
  bytes: number;
}

/** Why Realm keeps no copy: a clause that follows "but". */
export const noCopy = (why: string): Error => new Error(`${NO_COPY}${why}`);
export const NO_COPY = 'no copy of it can be kept: ';

/** Python and the Mac's Finder write them as the folder is used: each time would make another copy. */
const LEFT_OUT = ['__pycache__', '.DS_Store'];
const MB = 1 << 20;
/** A heading alone is in many programs; with the key's own text after it, it is a key. */
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(\r?\n|(\\r)?\\n)[ \t]*([A-Za-z0-9+/=]{16}|Proc-Type:)/;
const PACKAGES = /\/(node_modules|site-packages)\//;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const isIn = (folder: string, path: string): boolean => `${path}/`.startsWith(`${folder}/`);

/** Refuses what a file's or folder's own name says that it holds. */
function checkName(path: string, isFolder: boolean): void {
  const name = basename(path);
  if (isFolder && name === '.git')
    throw noCopy(`${path} is the folder in which Git keeps its history`);
  if (!isFolder && /^\.env(\.(?!(example|sample|template|dist)$)|$)/.test(name))
    throw noCopy(`${path} can hold passwords`);
}

/**
 * The files under a listed path. A link to a place inside the folder stays a link, and so does one to
 * nothing; for one that leads out of it, what it leads to is taken, but a Python environment's Python is
 * not. Throws {@link noCopy}, and what the disk says. `isPython`: a Python's own folder, which nobody
 * put anything in.
 */
export function* findListed(path: string, isPython = false): InParts<FoundFiles> {
  const root = realpathSync(path);
  const isFolder = statSync(root).isDirectory();
  const listed = basename(path);
  const environments = new Map<string, PythonEnvironment>();
  const [files, links] = [new Map(), new Map()];
  const found: FoundFiles = { listed, isFolder, files, links, environments, bytes: 0 };
  const add = (from: string, at: string): void => {
    if (!isPython) checkName(from, false);
    const s = lstatSync(from, { bigint: true });
    if (!s.isFile()) return;
    found.files.set(at, { from, stamp: stampOf(s) });
    found.bytes += Number(s.size);
  };
  const enter = function* (folder: string, at: string, inside: readonly string[]): InParts<void> {
    if (!isPython) checkName(folder, true);
    const inIt = readdirSync(folder, { withFileTypes: true });
    if (!isPython && inIt.some((e) => e.name === CONFIG && e.isFile()))
      environments.set(at, pythonEnvironment(folder, join(path, relative(listed, at))));
    for (const e of inIt) {
      yield;
      const from = join(folder, e.name);
      const to = join(at, e.name);
      if (LEFT_OUT.includes(e.name)) continue;
      if (e.isDirectory()) yield* enter(from, to, [...inside, from]);
      else if (e.isFile()) add(from, to);
      else if (e.isSymbolicLink()) yield* follow(from, to, inside);
    }
  };
  /** Notes a link in an environment's `bin/` that leads to another name there or to its Python. */
  const leadsToPython = (link: string, at: string): boolean => {
    const environment = environments.get(dirname(dirname(at)));
    if (environment === undefined || basename(dirname(at)) !== 'bin') return false;
    const { realHome, python, programs } = environment;
    const to = resolve(dirname(link), readlinkSync(link));
    const beside = existsSync(dirname(to)) ? realpathSync(dirname(to)) : undefined;
    if (beside === dirname(link)) {
      links.set(at, basename(to));
      return true;
    }
    const target = existsSync(to) ? realpathSync(to) : undefined;
    // Homebrew's `home` leads to a folder whose programs are links to another one.
    const isIts =
      /^python[\d.]*t?$/.test(basename(at)) ||
      (beside !== undefined && beside === realHome) ||
      (python !== undefined && target !== undefined && isIn(python, target));
    if (!isIts) return false;
    links.set(at, to);
    if (python && target && isIn(python, target)) programs.set(at, relative(python, target));
    return true;
  };
  const follow = function* (link: string, at: string, inside: readonly string[]): InParts<void> {
    if (leadsToPython(link, at)) return;
    let target: string;
    try {
      target = realpathSync(link);
    } catch {
      found.links.set(at, readlinkSync(link));
      return;
    }
    const leadsTo = statSync(target);
    if (!isPython) checkName(link, leadsTo.isDirectory());
    if (isFolder && isIn(root, target))
      found.links.set(at, relative(dirname(at), join(listed, relative(root, target))) || '.');
    else if (!leadsTo.isDirectory()) add(target, at);
    else if (inside.some((folder) => isIn(target, folder)))
      throw noCopy(`the link ${link} leads to a folder around it: ${target}`);
    else yield* enter(target, at, [...inside, target]);
  };
  checkName(path, isFolder);
  if (isFolder) yield* enter(root, listed, [root]);
  else add(root, listed);
  if (!isFolder && found.files.size === 0) throw noCopy(`${path} is not a file or a folder`);
  return found;
}

const stampOf = (s: BigIntStats): string => `${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs}`;
/** The hash of the file that `path` leads to; an unchanged one is not read again. */
export function* hashOnce(path: string): InParts<string> {
  return (yield* read(realpathSync(path), stampOf(statSync(path, { bigint: true })))).sha;
}

/** A file as this process last read it; an unchanged one is not read again. */
const seen = new Map<string, { stamp: string; sha: string; is?: string }>();
/** The hash of a file's content, and what its content says that it is, when that is never kept. */
function* read(path: string, stamp: string): InParts<{ sha: string; is?: string }> {
  const held = seen.get(path);
  if (held?.stamp === stamp) return held;
  let is: string | undefined;
  const sha = yield* hashOfFile(path, (start) => {
    if (PACKAGES.test(path)) return; // packages bring keys for their tests, and tables
    if (start.startsWith('SQLite format 3\0')) is = 'is a SQLite database';
    else if (start.length < MB && PRIVATE_KEY.test(start)) is = 'holds a private key';
  });
  const found = { stamp, sha, ...(is !== undefined ? { is } : {}) };
  seen.set(path, found);
  return found;
}

/** The hash of a file's content, read in parts; `look` gets the first MB, one character for each byte. */
export function* hashOfFile(path: string, look?: (start: string) => void): InParts<string> {
  const hash = createHash('sha256');
  const part = Buffer.allocUnsafe(MB);
  const file = openSync(path, 'r');
  try {
    for (let at = 0, n; (n = readSync(file, part)) > 0; at += n) {
      hash.update(part.subarray(0, n));
      if (at === 0) look?.(part.toString('latin1', 0, n));
      yield;
    }
  } finally {
    closeSync(file);
  }
  return hash.digest('hex');
}

/** Reads what {@link findListed} found. Throws {@link noCopy}, and what the disk says. */
export function* readListed(found: FoundFiles, isPython = false): InParts<ListedFiles> {
  const { listed, files, links } = found;
  const contents: ListedFiles['files'] = new Map();
  for (const [at, { from, stamp }] of files) {
    const { sha, is } = yield* read(from, stamp);
    yield;
    if (is !== undefined && !isPython) throw noCopy(`${from} ${is}`);
    contents.set(at, { sha, from });
  }
  const environments: ListedFiles['environments'] = new Map();
  for (const [at, one] of found.environments) {
    const python = one.python && (yield* readListed(yield* findListed(one.python, true), true));
    environments.set(at, { ...one, ...(python ? { files: python } : {}) });
  }
  return named(listed, contents, links, environments);
}

/** The copy of a file whose text a run has. */
export const textAsListed = ({ source_path, content }: WorkflowContextSnapshot): ListedFiles => {
  const listed = basename(source_path);
  return named(listed, new Map([[listed, { sha: sha256(content), text: content }]]), new Map());
};

function named(
  listed: string,
  files: ListedFiles['files'],
  links: ListedFiles['links'],
  environments: ListedFiles['environments'] = new Map(),
): ListedFiles {
  const shas = [...files].map(([at, { sha }]) => [at, sha]);
  const parts = [shas, [...links]].map((part) => part.sort(([a], [b]) => (a! < b! ? -1 : 1)));
  // Nothing in an environment changes when its Python is upgraded, and it is another one.
  const pythons = [...environments].flatMap(([at, one]) =>
    one.files ? [[at, one.files.name]] : [],
  );
  const all = [listed, parts, ...(pythons.length > 0 ? [pythons.sort()] : [])];
  return { name: sha256(JSON.stringify(all)), listed, files, links, environments };
}

const LIMIT = 2_000_000_000;
/** Says that the files of `found` are too much to keep together, and which entry is the biggest. */
export function overLimit(found: ReadonlyMap<string, FoundFiles>): Error | undefined {
  const entries = [...found].sort(([, a], [, b]) => b.bytes - a.bytes);
  const bytes = entries.reduce((sum, [, files]) => sum + files.bytes, 0);
  if (bytes <= LIMIT) return undefined;
  const [name, biggest] = entries[0]!;
  const gb = (n: number): string => `${(n / 1e9).toFixed(1)} GB`;
  return noCopy(
    entries.length === 1
      ? `it is ${gb(bytes)}, over the limit of 2 GB`
      : `the workflow's listed files are ${gb(bytes)} together, over the limit of 2 GB, and the ` +
          `biggest is '${name}' (${gb(biggest.bytes)})`,
  );
}

/** Where the copy that `entry` names is: the file or folder itself, under its own name. */
export const keptPlaceOf = ({ kept, source_path }: WorkflowContextSnapshot): string | undefined =>
  kept === undefined ? undefined : join(realmHomePath(), 'code', kept, basename(source_path));
/** Whether that copy is there, and the Python that a listed environment uses with it. */
export function isCopyThere(entry: WorkflowContextSnapshot): boolean {
  const place = keptPlaceOf(entry)!;
  return existsSync(place) && !hasLostItsPython(place);
}
