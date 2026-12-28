// old-code-files.ts — which code files old code sees, in its own process only. While the code is being
// loaded, a folder of the project shows the code files the run began with; to a step it shows today's,
// which may be the run's own. A code file that came later is never run.
//
// How it holds: `place` decides where a file is run from, and the resolve hook (on Node 22 also
// `Module._resolveFilename`, which Node does not document) asks it for every file. The project's
// TypeScript loader looks with `fs.statSync` before it asks Node, so that asks it too.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs, { type Dirent, type PathLike, type Stats, type StatSyncOptions } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KeptCode } from './keep-project-code.js';
import { CODE, isInstalled, sha256 } from './project-code.js';

/** What the code is doing: loading, or a step. Everything either one starts counts as it. */
interface Work {
  /** The run it is for, when that is known. */
  run: string | undefined;
  step?: {
    warnings: Set<string>;
    /** The project's folders it listed, with the kept code files that are gone from them today. */
    listed: Array<{ folder: string; deep: boolean; gone: string[] }>;
  };
}
const working = new AsyncLocalStorage<Work>();
export const whileLoading = <T>(run: string | undefined, load: () => T): T =>
  working.run({ run }, load);
/** Runs a step's code; what the step is to be told of its files is added to `warnings`. */
export const inStep = <T>(run: string | undefined, warnings: Set<string>, does: () => T): T =>
  working.run({ run, step: { warnings, listed: [] } }, does);

interface Code {
  copy: string;
  own: string[];
  /** The hash of each kept file as it was, by its place in the project. */
  shas: Map<string, string>;
  /** The files that another one imports by their name; a copy made before 0.52.0 does not say. */
  imported: Set<string> | undefined;
}
/** The project's code, and before it Realm's own files, once a TypeScript loader is tried on them. */
const codes: Code[] = [];

/** The copy that holds `path`. */
export const copyOf = (path: string | undefined): string | undefined =>
  codes.find(({ copy }) => path?.startsWith(copy + '/'))?.copy;
/** Where a file is in the project, given its path there or in the copy. */
export const inProject = (path: string): string => path.slice(copyOf(path)?.length ?? 0);
/** The code whose author's own folder `path` is in, and not in a package installed there. */
const ownerOf = (path: string): Code | undefined =>
  isInstalled(path + '/')
    ? undefined
    : codes.find(({ own }) => own.some((o) => (path + '/').startsWith(o + '/')));

const { statSync, realpathSync, existsSync, readFileSync } = fs;
const list = (dir: string): Dirent[] => readdirSync(dir, { withFileTypes: true });
/** What a path leads to; `undefined` when that is gone, or cannot be reached. */
const seen = (path: string): Stats | undefined => {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
};
const isFile = (path: string): boolean => seen(path)?.isFile() === true;
/** Its real path; as it is when it is gone. */
const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

// ─── Loading a file ─────────────────────────────────────────────────────────────────────────────

/** What `require` holds of the kept files, set aside so that it asks for them again. */
const setAside = new Map<string, NodeJS.Module>();
const held = createRequire(import.meta.url).cache;

/**
 * Where the code file found at `at` is run from. `asked` is the path the code asked for, in the project;
 * `missing` the code Node gives a module it cannot find. Throws when the file is not to be run.
 */
export function place(at: string, asked: string | undefined, missing: string): string {
  const path = inProject(real(at));
  const names = [asked, path]
    .filter((p) => p !== undefined)
    .filter((p) => ownerOf(p) !== undefined);
  if (!CODE.test(path) || isInstalled(path) || names.length === 0) return at;
  const { copy, shas, imported } = ownerOf(names[0]!)!;
  const { run, step } = working.getStore() ?? {};
  const waysOut =
    `Ways out: realm run move ${run ?? '<run>'} (today's code), 'open_runs: follow' in the ` +
    `workflow file, or writing such files outside the project's folder.`;
  const kept = copy + path;
  if (!existsSync(kept)) {
    const why = `'${names.find(isFile) ?? path}' came after this run began`;
    step?.warnings.add(`${why} and was not used. ${waysOut}`);
    const rest = 'and this run keeps the code it began with, so the file was not run';
    throw Object.assign(new Error(`${why}, ${rest}. ${waysOut}`), { code: missing });
  }
  if (step !== undefined) {
    const folder = real(dirname(asked ?? path));
    const gone = step.listed
      .filter((l) => folder === l.folder || (l.deep && folder.startsWith(l.folder + '/')))
      .flatMap((l) => l.gone);
    if (gone.length > 0) {
      const why = `'${[...new Set(gone)].join("', '")}' is gone since this run began`;
      step.warnings.add(`${why}, so '${path}' was not used. ${waysOut}`);
      const rest = `and the code may count on it, so '${path}' was not run`;
      throw new Error(`${why}, ${rest}. ${waysOut}`);
    }
    // A name written in the code means the file beside it, as it was; a name that a step worked out
    // may mean a file that a step wrote.
    const today = names.find(isFile);
    if (
      today !== undefined &&
      imported?.has(path) === false &&
      sha256(readFileSync(today)) !== shas.get(path)
    )
      step.warnings.add(
        `'${today}' has changed since this run began; this step used the file from then.`,
      );
  }
  const module = setAside.get(kept);
  if (module !== undefined) held[kept] ??= module;
  return kept;
}

// ─── Listing a folder ───────────────────────────────────────────────────────────────────────────

/** What an entry is; a link counts as what it leads to. */
function kindOf(e: Dirent, at: string): 'code' | 'folder' | undefined {
  if (e.name === 'node_modules' || e.name === '.git') return undefined;
  const what = e.isSymbolicLink() ? seen(at) : e;
  if (what?.isDirectory() === true) return 'folder';
  const path = e.isSymbolicLink() ? real(at) : at;
  return what?.isFile() === true && CODE.test(path) && !isInstalled(inProject(path))
    ? 'code'
    : undefined;
}
/** The code files of a folder, and of the folders in it when `deep`. */
function* codeIn(dir: string, deep: boolean, been = new Set<string>()): Generator<string> {
  if (been.has(real(dir))) return;
  been.add(real(dir));
  let entries: Dirent[] = [];
  try {
    entries = list(dir);
  } catch {
    // Gone, or a folder that may not be entered: it holds no code that could be loaded.
  }
  for (const e of entries) {
    const at = join(dir, e.name);
    const kind = kindOf(e, at);
    if (kind === 'code') yield at;
    else if (kind === 'folder' && deep) yield* codeIn(at, deep, been);
  }
}
/** Today's entries of an own folder, but its code files, and the folders that hold any, are the copy's. */
function thenAndToday(dir: string, { copy }: Code): Dirent[] {
  const isCode = (at: string) => (e: Dirent) => {
    const kind = kindOf(e, join(at, e.name));
    return kind === 'folder' ? !codeIn(join(at, e.name), true).next().done : kind === 'code';
  };
  const then = existsSync(copy + dir) ? list(copy + dir).filter(isCode(copy + dir)) : [];
  const names = new Set(then.map((e) => e.name));
  let today: Dirent[] = [];
  try {
    today = list(dir);
  } catch (err) {
    if (then.length === 0) throw err;
  }
  const others = today.filter((e) => !names.has(e.name) && !isCode(dir)(e));
  return [...then, ...others].sort((a, b) => (a.name < b.name ? -1 : 1));
}

type Options = { withFileTypes?: boolean; recursive?: boolean; encoding?: string };
/** What code that is being loaded sees in a folder; `undefined`: what is there, as Node lists it. */
function listing(path: unknown, options: unknown, promised = false): unknown[] | undefined {
  const work = working.getStore();
  const given = path instanceof URL ? fileURLToPath(path) : String(path);
  const dir = real(resolve(given));
  const code = ownerOf(dir);
  if (work === undefined || code === undefined) return undefined;
  const { withFileTypes, recursive, encoding } = (options ?? {}) as Options;
  const deep = recursive === true;
  if (work.step !== undefined) {
    const files = [...codeIn(code.copy + dir, deep)];
    const gone = files.map(inProject).filter((f) => !existsSync(f));
    work.step.listed.push({ folder: dir, deep, gone });
    // `require` hands out a file it holds without asking; `place` has to be asked, and puts it back.
    for (const at of gone.length > 0 ? files.map(real) : [])
      if (held[at] !== undefined) {
        setAside.set(at, held[at]);
        delete held[at];
      }
    return undefined;
  }
  if (encoding === 'buffer') return undefined;
  const out: unknown[] = [];
  const below = [''];
  // In Node's own order, which decides when two files define the same step.
  for (let at; (at = promised ? below.pop() : below.shift()) !== undefined;) {
    const folder = real(join(dir, at));
    const owner = ownerOf(folder);
    for (const e of owner !== undefined ? thenAndToday(folder, owner) : list(folder)) {
      const name = join(at, e.name);
      const parentPath = at === '' ? given : join(given, at);
      Object.assign(e, { parentPath }, 'path' in e ? { path: parentPath } : {});
      out.push(withFileTypes === true ? e : name);
      const isLinked = e.isSymbolicLink() && !(promised && withFileTypes === true);
      if (deep && (e.isDirectory() || (isLinked && kindOf(e, join(folder, e.name)) === 'folder')))
        below.push(name);
    }
  }
  return out;
}

const { readdirSync, readdir } = fs;
const promised = fs.promises.readdir;

/** Has the code in `copy` see the files it was kept with. */
export function seeCodeOf({
  copy,
  own,
  files,
  imported,
}: Omit<KeptCode, 'root' | 'uses' | 'links'>): void {
  codes.unshift({
    copy,
    own,
    shas: new Map(files.map(({ path, sha }) => [path, sha])),
    imported: imported && new Set(imported),
  });
  if (codes.length > 1) return; // what follows is there already
  type Done = (err: unknown, entries?: unknown[]) => void;
  Object.assign(fs.promises, {
    readdir: async (path: string, options: object) =>
      listing(path, options, true) ?? promised(path, options),
  });
  Object.assign(fs, {
    readdirSync: (path: string, options: object) =>
      listing(path, options) ?? readdirSync(path, options),
    readdir: (path: string, ...rest: [Done] | [object, Done]) => {
      const done = rest.at(-1) as Done;
      let mine: unknown[] | undefined;
      try {
        mine = listing(path, rest.length > 1 ? rest[0] : undefined);
      } catch (err) {
        return process.nextTick(done, err);
      }
      if (mine !== undefined) process.nextTick(done, null, mine);
      else (readdir as (...given: unknown[]) => void)(path, ...rest);
    },
    // A step's TypeScript loader does not ask Node for a file it finds here. One that is not to be run
    // is not found, so that it does ask, and the refusal reaches the code.
    statSync: (path: PathLike, options?: StatSyncOptions) => {
      const copy = typeof path === 'string' && CODE.test(path) ? copyOf(path) : undefined;
      if (copy !== undefined && isFile(path as string) && working.getStore()?.step !== undefined)
        try {
          place(path as string, inProject(path as string), '');
        } catch {
          return statSync(copy + '/not-to-be-run', options);
        }
      return statSync(path, options);
    },
  });
  syncBuiltinESMExports();
}
