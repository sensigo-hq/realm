// project-code.ts — which files are a project's code, and the name their content gives them. Only
// what the code imports is opened here, never what it reads: a path in the code can lead to a
// customer's data or to Realm's own runs.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'es-module-lexer';

export const CODE = /\.[cm]?[jt]sx?$/;
export const TYPESCRIPT = /\.[cm]?tsx?$/;
/** What one file may bring in by its name: code, data in JSON, a machine-built part. */
const IMPORTABLE = /\.([cm]?[jt]sx?|json|node)$/;
/** Files that only tests and settings are made of: what they alone import is not the code's. */
const TEST_OR_SETTINGS = /(^|\/)(tests?|__tests__)\/|\.(test|spec|config)\.[cm]?[jt]sx?$/;
const MAX_FILES = 50_000;
const MAX_BYTES = 500_000_000;
/** How long the files of a project over the limit are counted, to say which folder holds the most. */
const COUNTING_MS = 2_000;
/** More than Realm keeps a copy of; which folder holds the most is there when it was asked for. */
export class TooBig extends Error {
  constructor(
    readonly limit: '50,000 files' | '500 MB',
    readonly most?: { folder: string; ofAll: boolean },
  ) {
    super();
  }
}

/** `use:` disambiguation — contains `/` or a module file extension → module ref. */
export function isModuleRef(use: string): boolean {
  const beforeHash = use.split('#')[0]!;
  return beforeHash.includes('/') || /\.(js|mjs|cjs|ts|mts|cts)$/.test(beforeHash);
}

/** The lines of `realm.yaml` that say which function a step runs, by section and name. */
export type UseLines = Record<string, Record<string, string>>;
interface Place {
  file: string;
  line: number;
  text: string;
}
export interface ProjectCode {
  /** The hash of everything below that decides what the code does. */
  name: string;
  root: string;
  uses: UseLines;
  /** Each file at its real path, with the hash of its content. */
  files: Map<string, string>;
  links: Map<string, string>;
  /** The files that another one, or `realm.yaml`, imports by their name. */
  imported: Set<string>;
  /** The project's folder, and each folder of its author's own that is linked in. */
  own: string[];
  /** Where Realm's own packages are found: never kept, always today's. */
  realm: Set<string>;
  /** What was not followed: a file that is not found, or one of {@link ProjectCode.namedAsItRuns}. */
  notFollowed: Place[];
  /** Where a file is loaded whose name is only known while the code runs. */
  namedAsItRuns: Place[];
  /** Packages that only tests and settings import. */
  leftOut: string[];
}

export const sha256 = (bytes: Buffer | string): string =>
  createHash('sha256').update(bytes).digest('hex');
export const isInstalled = (path: string): boolean => path.includes('/node_modules/');
const isIn = (folder: string, path: string): boolean => (path + '/').startsWith(folder + '/');
/** The system's own answer: Node's is many times slower on a project of thousands of files. */
const realpathOf = realpathSync.native;
const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

type Import = { spec?: string; line: number; text: string };
/** A file as this process last read it; an unchanged one is not read again. */
const seen = new Map<string, { stamp: string; sha: string; imports: Import[] }>();
function read(path: string, stamp: string): { sha: string; imports: Import[] } {
  const held = seen.get(path);
  if (held?.stamp === stamp) return held;
  const bytes = readFileSync(path);
  const own = CODE.test(path) && !isInstalled(path);
  const found = {
    stamp,
    sha: sha256(bytes),
    imports: own ? importsOf(bytes.toString('utf8')) : [],
  };
  seen.set(path, found);
  return found;
}

/** Every import and `require` of a file's text; one without `spec` is only known while it runs. */
function importsOf(text: string): Import[] {
  const out: Import[] = [];
  const add = (from: number, to: number, spec?: string): void => {
    const line = text.slice(0, from).split('\n').length;
    out.push({ ...(spec !== undefined ? { spec } : {}), line, text: text.slice(from, to) });
  };
  try {
    for (const i of parse(text)[0]) {
      if (i.type === 'import-meta' || ('typeOnly' in i && i.typeOnly)) continue;
      const known = typeof i.specifier === 'string' && !('glob' in i && i.glob);
      add(i.importStart, i.importEnd, known ? i.specifier! : undefined);
    }
  } catch (err) {
    out.push({ line: 1, text: err instanceof Error ? err.message : String(err) });
  }
  for (const m of text.matchAll(/\brequire(?:\.resolve)?\(\s*(?:(['"])([^'"]+)\1\s*\))?/g))
    add(m.index, m.index + m[0].length, m[2]);
  return out;
}

/** Node's own answer to what `spec` means in the file `from`. */
function askNode(from: string, spec: string): string | undefined {
  try {
    return createRequire(from).resolve(spec);
  } catch {
    return undefined;
  }
}
/** The file that `spec`, a path, means in the file `from`: as TypeScript's loader finds it, or Node. */
function fileOf(from: string, spec: string): string | undefined {
  const path = spec.startsWith('file:') ? fileURLToPath(spec) : resolve(dirname(from), spec);
  const asTs = path.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
  const endings = [
    '.ts',
    '.tsx',
    '.mts',
    '.cts',
    '.jsx',
    '.mjs',
    '.cjs',
    '/index.ts',
    '/index.tsx',
  ];
  const known = [path, asTs, `${asTs}x`, ...endings.map((e) => path + e)].find(isFile);
  return known ?? askNode(from, path);
}

/**
 * Today's code of the project at `root` (a real path): the code files of its folder and what they
 * import. `entries` are the files its steps are loaded from; `home` is Realm's, never entered.
 * Throws {@link TooBig}, and what the disk says of a file that cannot be read; with `countOn`, over the
 * limit it first counts the sizes of the other files.
 */
export function findProjectCode(
  root: string,
  uses: UseLines,
  entries: readonly string[],
  home: string,
  countOn = false,
): ProjectCode {
  const stamps = new Map<string, string>();
  let bytes = 0;
  let over: { limit: TooBig['limit']; since: number } | undefined;
  const tooBig = (limit: TooBig['limit'], ofAll: boolean): TooBig => {
    const folder = countOn ? biggestFolder(root, stamps, limit) : undefined;
    return new TooBig(limit, folder === undefined ? undefined : { folder, ofAll });
  };
  const take = (path: string): void => {
    if (stamps.has(path)) return;
    const s = statSync(path, { bigint: true });
    stamps.set(path, `${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs}`);
    bytes += Number(s.size);
    if (stamps.size <= MAX_FILES && bytes <= MAX_BYTES) return;
    const now = performance.now();
    over ??= { limit: stamps.size > MAX_FILES ? '50,000 files' : '500 MB', since: now };
    if (!countOn || now - over.since > COUNTING_MS) throw tooBig(over.limit, false);
  };

  const links = new Map<string, string>();
  const own: string[] = [];
  const roots: Array<{ path: string; test: boolean }> = [];
  const walked = new Set<string>();
  /** Takes the code files under `at`, in the author's own folder `top`. */
  const walk = (top: string, at: string): void => {
    if (walked.has(at) || isIn(home, at)) return;
    walked.add(at);
    if (at === top) own.push(top);
    let entriesOf;
    try {
      entriesOf = readdirSync(at, { withFileTypes: true });
    } catch (err) {
      // A folder Realm may not enter (a database's, often) holds no code it could load either.
      if ((err as NodeJS.ErrnoException).code === 'EACCES') return;
      throw err;
    }
    for (const e of entriesOf) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const named = `${at}/${e.name}`;
      let path = named;
      if (e.isDirectory()) walk(top, path);
      let file = e.isFile();
      if (e.isSymbolicLink() && existsSync(path)) {
        const real = realpathOf(path);
        file = isFile(real);
        if (isInstalled(real) || isIn(home, real)) continue;
        links.set(path, real);
        if (!file) walk(real, real);
        path = real;
      }
      if (!file || !(CODE.test(path) || path.endsWith('/package.json'))) continue;
      take(path);
      roots.push({ path, test: TEST_OR_SETTINGS.test(relative(top, named)) });
    }
  };

  /** The packages kept, by their real folder and by each place they were found at. */
  const packages = new Set<string>();
  const realm = new Set<string>();
  const whole = (folder: string): void => {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      if (e.isDirectory()) whole(`${folder}/${e.name}`);
      else if (e.isFile()) take(`${folder}/${e.name}`);
    }
  };
  /** The folder where code in `from` finds the package `name`, as Node looks for it. */
  const located = new Map<string, string | undefined>();
  const locate = (from: string, name: string): string | undefined => {
    const at = `${from}/node_modules/${name}`;
    if (!located.has(at)) {
      const up = dirname(from);
      const here = existsSync(`${at}/package.json`);
      located.set(at, here ? at : up === from ? undefined : locate(up, name));
    }
    return located.get(at);
  };
  const keepPackage = (from: string, name: string): boolean => {
    const at = locate(from, name);
    if (at === undefined) return false;
    if (packages.has(at)) return true;
    packages.add(at);
    if (name.startsWith('@sensigo/')) {
      realm.add(dirname(at));
      return true;
    }
    const real = realpathOf(at);
    if (real !== at) links.set(at, real);
    if (real !== at && packages.has(real)) return true;
    packages.add(real);
    if (isInstalled(real)) whole(real);
    else {
      // The author's own, linked in: its folder can hold anything, so only its code is taken.
      const from = roots.length;
      walk(real, real);
      for (const r of roots.slice(from)) if (!r.test) follow(r.path);
    }
    // What Prisma generated for the project, which no package.json names.
    const generated = join(real, '../../.prisma/client');
    if (name === '@prisma/client' && existsSync(generated)) whole(generated);
    const pkg = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')) as Needs;
    for (const kind of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const)
      for (const n of Object.keys(pkg[kind] ?? {})) keepPackage(real, n);
    return true;
  };

  const notFollowed: Place[] = [];
  const namedAsItRuns: Place[] = [];
  const followed = new Set<string>();
  const imported = new Set<string>();
  const follow = (file: string): void => {
    if (over !== undefined || followed.has(file) || !CODE.test(file)) return;
    followed.add(file);
    // Node looks for what a linked file imports from the file's real place, TypeScript's loader from
    // the link's: what is found from either is taken.
    const places = [file];
    for (const [link, target] of links)
      if (isIn(target, file)) places.push(link + file.slice(target.length));
    for (const { spec, line, text } of read(file, stamps.get(file)!).imports)
      if (spec === undefined || places.filter((from) => bring(from, spec)).length === 0) {
        notFollowed.push({ file, line, text });
        // The rest is not found, or a file that could not be taken apart.
        if (spec === undefined && /^(import|require)/.test(text))
          namedAsItRuns.push({ file, line, text });
      }
  };
  /** Takes what `spec` means in the file `from`; false when that is not found. */
  const bring = (from: string, spec: string): boolean => {
    if (isBuiltin(spec)) return true;
    if (spec.startsWith('#')) {
      const at = askNode(from, spec);
      if (at === undefined) return false;
      spec = isInstalled(at) ? at.slice(at.lastIndexOf('/node_modules/') + 14) : at;
    }
    if (!/^(\.|\/|file:)/.test(spec)) return keepPackage(dirname(from), packageOf(spec));
    const beside = resolve(dirname(from), spec);
    const at = stamps.has(beside) ? beside : fileOf(from, spec);
    if (at === undefined || !IMPORTABLE.test(at)) return false;
    const real = stamps.has(at) ? at : realpathOf(at);
    if (real !== at) links.set(at, real);
    if (isInstalled(real)) {
      const [, folder, rest] = /^(.*)\/node_modules\/(.*)$/.exec(real)!;
      return keepPackage(folder!, packageOf(rest!));
    }
    take(real);
    imported.add(real);
    follow(real);
    return true;
  };

  walk(root, root);
  for (const e of entries) bring(join(root, 'realm.yaml'), e);
  for (const r of [...roots]) if (!r.test) follow(r.path);
  const manifest = join(root, 'package.json');
  if (isFile(manifest))
    for (const n of Object.keys(
      (JSON.parse(readFileSync(manifest, 'utf8')) as Needs).dependencies ?? {},
    ))
      keepPackage(root, n);
  if ([...stamps.keys()].some((f) => TYPESCRIPT.test(f) && !isInstalled(f)))
    keepPackage(root, 'jiti');
  keepPackage(root, '@sensigo/realm');

  // Node reads the nearest package.json above a file to know what kind of code it is: for a file from
  // outside the folder, or a linked one, that can be one nothing else takes.
  const folders = [...stamps.keys()].filter((f) => CODE.test(f) && !isInstalled(f)).map(dirname);
  for (let d of new Set(folders)) {
    while (d !== dirname(d) && !isFile(join(d, 'package.json'))) d = dirname(d);
    if (isFile(join(d, 'package.json'))) take(join(d, 'package.json'));
  }

  if (over !== undefined) throw tooBig(over.limit, true);

  const leftOut = new Set<string>();
  for (const { path } of roots.filter((r) => CODE.test(r.path) && !followed.has(r.path)))
    for (const { spec } of read(path, stamps.get(path)!).imports) {
      if (spec === undefined || isBuiltin(spec) || /^(\.|\/|file:|#|@sensigo\/)/.test(spec))
        continue;
      const at = locate(dirname(path), packageOf(spec));
      if (at !== undefined && !packages.has(realpathOf(at))) leftOut.add(packageOf(spec));
    }

  // A link counts when it leads to something kept, and when no folder above it is a link itself.
  const holds = new Set<string>();
  for (const f of stamps.keys()) for (let d = f; !holds.has(d); d = dirname(d)) holds.add(d);
  const isBehind = (path: string): boolean =>
    path !== dirname(path) && (links.has(dirname(path)) || isBehind(dirname(path)));
  for (const [link, target] of links) if (!holds.has(target) || isBehind(link)) links.delete(link);

  const sorted = <T>(m: Iterable<[string, T]>): Array<[string, T]> =>
    [...m].sort(([a], [b]) => (a < b ? -1 : 1));
  const files = new Map(sorted(stamps).map(([path, stamp]) => [path, read(path, stamp).sha]));
  const name = sha256(JSON.stringify([root, [...files], sorted(links), uses]));
  const ownKept = own.filter((o) => holds.has(o));
  return {
    name,
    root,
    uses,
    files,
    links,
    imported,
    own: ownKept,
    realm,
    notFollowed,
    namedAsItRuns,
    leftOut: [...leftOut].sort(),
  };
}

/** The folder that holds most of what the limit counts, by its path from the project's folder. */
function biggestFolder(
  root: string,
  stamps: Map<string, string>,
  limit: TooBig['limit'],
): string | undefined {
  const sizes = new Map<string, number>();
  let all = 0;
  for (const [path, stamp] of stamps) {
    const size = limit === '500 MB' ? Number(stamp.split(' ')[1]) : 1;
    all += size;
    for (let d = dirname(path); !isIn(d, root); d = dirname(d))
      sizes.set(d, (sizes.get(d) ?? 0) + size);
  }
  const folders = [...sizes].sort(([p, a], [q, b]) => b - a || p.length - q.length);
  // Those with more than half of it lie inside one another: the innermost says the most.
  const [folder] = folders.filter(([, size]) => size > all / 2).at(-1) ?? folders[0] ?? [];
  return folder === undefined ? undefined : relative(root, folder);
}

type Needs = Partial<
  Record<'dependencies' | 'optionalDependencies' | 'peerDependencies', Record<string, string>>
>;
/** `a/b/c` → `a`; `@a/b/c` → `@a/b`. */
export const packageOf = (spec: string): string =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/');
