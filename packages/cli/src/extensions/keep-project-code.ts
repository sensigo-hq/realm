// keep-project-code.ts — the copy of a project's code that Realm keeps when a run starts, under the
// name its content gives it: `<home>/code/<name>/`, each file at its own whole path. Each content is
// stored once, in `<home>/code/files/`, and the copies hold hard links to it.
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { init, parse } from 'es-module-lexer';
import { hashOfFile, noCopy, parseDeploymentManifest, realmHomePath } from '@sensigo/realm';
import type { ListedFiles, RunProjectCode, WorkflowDefinition } from '@sensigo/realm';
import { keepNode } from './kept-node.js';
import {
  chmodFolders,
  isRunning,
  markUsed,
  removeOldCopiesDaily,
  removeTree,
} from './old-copies.js';
import {
  CODE,
  findProjectCode,
  isInstalled,
  isModuleRef,
  sha256,
  TooBig,
  TYPESCRIPT,
  type ProjectCode,
  type UseLines,
} from './project-code.js';

/** Finds the project's code, keeps a copy unless there is one, and says which code it is. */
export async function keepProjectCode(
  definition: WorkflowDefinition,
  projectDir: string | undefined,
): Promise<RunProjectCode | undefined> {
  return (await projectCodeNow(definition, projectDir, true)).said;
}

/**
 * The code the workflow's project has now, kept as a copy when `keep` asks for one, and what a run
 * started with it says of it. Neither: the project has no code of its own. Never throws: a run starts
 * without a copy, and `why` is what the disk said. `tooBig`: it is over the limit; with `countOn`, that
 * says which folder holds the most.
 */
export async function projectCodeNow(
  definition: WorkflowDefinition,
  projectDir: string | undefined,
  keep: boolean,
  countOn = false,
): Promise<{ code?: ProjectCode; said?: RunProjectCode; why?: string; tooBig?: TooBig }> {
  const folder = definition.trust_root ?? projectDir;
  if (folder === undefined) return {};
  let why = CHANGING;
  try {
    await init;
    const root = realpathSync(resolve(folder));
    const home = realHome();
    for (let tries = 0; tries < 3; tries++) {
      try {
        const uses = useLines(root);
        const entries = [
          ...Object.values(uses)
            .flatMap((section) => Object.values(section))
            .filter(isModuleRef)
            .map((use) => resolve(root, use.split('#')[0]!)),
          ...[definition.extensions ?? []].flat().map((e) => resolve(definition.source_dir!, e)),
        ];
        if (entries.length === 0) return {};
        const code = findProjectCode(root, uses, entries, home, countOn);
        if (keep && !keepCopy(code, home)) continue;
        // A run that follows the newest version uses today's Node, as it does today's code.
        const node = keep && definition.open_runs !== 'follow' ? await keepNode(home) : undefined;
        if (keep) removeOldCopiesDaily();
        return { code, said: { hash: code.name, kept: true, ...(node !== undefined && { node }) } };
      } catch (err) {
        // A file that was there a moment ago: the folder is being saved.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
  } catch (err) {
    if (err instanceof TooBig) return { said: { kept: false, why: 'too_big' }, tooBig: err };
    why = err instanceof Error ? err.message : String(err);
  }
  return { said: { kept: false, why: 'could_not_copy' }, why };
}
const CHANGING = 'its files changed while they were read';

/**
 * Keeps a copy of `code`, as it was found, unless there is one, and this program's Node with it: `why`
 * the copy was not possible, or the `node` that a run can name.
 */
export async function keepTodays(code: ProjectCode): Promise<{ why?: string; node?: string }> {
  try {
    const home = realHome();
    if (!keepCopy(code, home)) return { why: CHANGING };
    const node = await keepNode(home);
    return node !== undefined ? { node } : {};
  } catch (err) {
    return { why: err instanceof Error ? err.message : String(err) };
  }
}

/** Realm's home at its real path: the copies are found by it, also when the home is behind a link. */
export function realHome(): string {
  const home = realmHomePath();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return realpathSync(home);
}

function useLines(root: string): UseLines {
  const path = join(root, 'realm.yaml');
  if (!existsSync(path)) return {};
  const parsed = parseDeploymentManifest(readFileSync(path, 'utf8'));
  if ('error' in parsed) throw new Error(`'${path}' cannot be read`);
  const uses: UseLines = {};
  for (const section of ['adapters', 'handlers', 'processors'] as const)
    for (const [name, { use }] of Object.entries(parsed.document[section] ?? {}))
      if (use !== undefined) (uses[section] ??= {})[name] = use;
  return uses;
}

/** A copy being made: a file or a link is put at its path in it. */
interface Making {
  /** Puts a file there: `write` makes it from its source, unless its content is stored already. */
  file(at: string, sha: string, write: (to: string) => void): void;
  link(at: string, target: string): void;
}

/**
 * Makes a copy beside its place and renames it when whole. `fill` puts everything in it and answers with
 * what its `code.json` says, or with nothing when a file changed meanwhile: then no copy is made, and the
 * answer is false. `locked`: the folder in it that is closed to writing.
 */
function makeCopy(
  name: string,
  home: string,
  fill: (making: Making) => object | undefined,
  locked?: string,
): boolean {
  const store = join(home, 'code');
  const copy = join(store, name);
  if (markUsed(join(copy, 'code.json'))) return true;
  const contents = join(store, 'files');
  mkdirSync(contents, { recursive: true, mode: 0o700 });
  removeHalfMade(store);
  const making = join(store, `.${name}.${process.pid}`);
  /** Where `path` is in the copy being made; its folder is made too. */
  const place = (path: string): string => {
    mkdirSync(dirname(join(making, path)), { recursive: true, mode: 0o700 });
    return join(making, path);
  };
  const added: string[] = [];
  let done = false;
  try {
    const said = fill({
      file(at, sha, write) {
        const to = place(at);
        const make = (): void => {
          write(to);
          chmodSync(to, 0o555);
        };
        const content = join(contents, sha);
        if (!existsSync(content)) {
          make();
          added.push(content);
          renameSync(to, content);
        }
        try {
          linkSync(content, to);
        } catch {
          make(); // another disk, or too many links to one file
        }
      },
      link: (at, target) => symlinkSync(target, place(at)),
    });
    if (said === undefined) return false;
    writeFileSync(join(making, 'code.json'), JSON.stringify(said), { mode: 0o600 });
    if (locked !== undefined) chmodFolders(join(making, locked), 0o555);
    try {
      renameSync(making, copy);
    } catch (err) {
      if (!existsSync(join(copy, 'code.json'))) throw err; // else another program was first
    }
    return (done = markUsed(join(copy, 'code.json')));
  } finally {
    removeTree(making);
    if (!done)
      for (const at of added)
        if (statSync(at, { throwIfNoEntry: false })?.nlink === 1) rmSync(at, { force: true });
  }
}

/** Keeps a copy of a project's code. False when a file changed meanwhile. */
const keepCopy = (code: ProjectCode, home: string): boolean =>
  makeCopy(code.name, home, ({ file, link }) => {
    const files: Array<{ path: string; sha: string; stored?: string }> = [];
    for (const [path, sha] of code.files) {
      const bytes = readFileSync(path);
      if (sha256(bytes) !== sha) return undefined;
      // An installed package stays as it is: it looks beside itself for its own parts.
      const own = CODE.test(path) && !isInstalled(path);
      const kept = own ? Buffer.from(addressed(bytes.toString('utf8'), path)) : bytes;
      const stored = own ? sha256(kept) : sha;
      file(path, stored, (to) => writeFileSync(to, kept));
      files.push({ path, sha, ...(stored !== sha ? { stored } : {}) });
    }
    for (const [path, target] of code.links) link(path, relative(dirname(path), target) || '.');
    for (const realm of code.realm) link(realm, realm);
    const { root, uses, own, notFollowed, leftOut } = code;
    const links = [...code.links];
    const imported = [...code.imported];
    return { layout: 1, root, uses, files, links, imported, own, notFollowed, leftOut };
  });

/**
 * Keeps a copy of files that a workflow lists, beside those of project code. A step gets its path, so
 * nothing can be written in it, and each file can be started.
 */
export async function keepListedFiles({ name, listed, files, links }: ListedFiles): Promise<void> {
  const isKept = makeCopy(
    name,
    realHome(),
    ({ file, link }) => {
      let isSame = true;
      for (const [at, content] of files)
        file(at, content.sha, (to) => {
          if ('text' in content) return writeFileSync(to, content.text);
          copyFileSync(content.from, to, constants.COPYFILE_FICLONE);
          isSame &&= hashOfFile(to) === content.sha;
        });
      for (const [at, target] of links) link(at, target);
      const list = [...files].map(([at, { sha }]) => ({ path: `/${at}`, sha }));
      const linked = [...links].map(([at, target]) => [`/${at}`, target]);
      return isSame ? { layout: 1, listed, files: list, links: linked } : undefined;
    },
    listed,
  );
  if (!isKept) throw noCopy('it was changed while it was read');
  removeOldCopiesDaily();
}

/** Removes what a program that is gone left half made. */
function removeHalfMade(store: string): void {
  for (const name of readdirSync(store)) {
    const pid = /^\.[0-9a-f]{64}\.(\d+)$/.exec(name)?.[1];
    if (pid !== undefined && !isRunning(Number(pid))) removeTree(join(store, name));
  }
}

/** What a copy's `code.json` says that loading from it needs, and where the copy is. */
export type KeptCode = Pick<ProjectCode, 'root' | 'uses' | 'own'> & {
  copy: string;
  /** The Node it is to run on, when that is not this program's (`old-code.ts`). */
  node?: string;
  files: Array<{ path: string; sha: string }>;
  links: Array<[string, string]>;
  imported?: string[];
};
/** The copy with that name; `undefined` when its folder or its `code.json` is gone. */
export function keptCodeNamed(name: string): KeptCode | undefined {
  const copy = join(realHome(), 'code', name);
  try {
    return { ...(JSON.parse(readFileSync(join(copy, 'code.json'), 'utf8')) as KeptCode), copy };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/**
 * The text of an own file for the copy: the address it sees is the project's, worked out as it runs, so
 * what the code reads and writes beside itself stays where it is. (A linked file has two addresses, by
 * how it is loaded.) `createRequire(import.meta.url)` and `new URL('./x.js', import.meta.url)` mean
 * "load this code from beside me": they keep the copy's.
 */
function addressed(source: string, path: string): string {
  const project = String.raw`.replace(/(?<=^(file:\/\/)?)\/.*\/code\/[0-9a-f]{64}(?=\/)/,"")`;
  const loadsCode = /(createRequire\(\s*|new URL\(\s*(['"`])[^'"`]+\.[cm]?[jt]sx?\2\s*,\s*)$/;
  const typescript = TYPESCRIPT.test(path);
  let text = source;
  let esm = path.endsWith('.mjs');
  let metas: number[] = [];
  const look = (): void => {
    try {
      const [imports, , , syntax] = parse(text);
      esm ||= syntax;
      metas = imports.filter((i) => i.type === 'import-meta').map((i) => i.importStart);
    } catch {
      esm = true;
      metas = [...text.matchAll(/import\.meta\./g)].map((m) => m.index);
    }
  };
  look();
  const beside = esm || typescript ? 'import.meta.url' : 'module.filename';
  text = text.replace(/createRequire\(\s*__filename\s*\)/g, `createRequire(${beside})`);
  if (text !== source) look();
  for (const at of metas.reverse()) {
    const m = /^import\s*\.\s*meta\s*\.\s*(url|filename|dirname)\b/.exec(text.slice(at));
    if (m === null || loadsCode.test(text.slice(0, at))) continue;
    // An older jiti gives no `dirname`.
    text = `${text.slice(0, at)}(${m[0]}?${project})${text.slice(at + m[0].length)}`;
  }
  const uses = /\b__(dirname|filename)\b/.test(text);
  const declares = /\b(const|let|var)\s+(\{[^}]*)?__(dirname|filename)\b/.test(text);
  if ((esm && !typescript) || !uses || declares) return text;
  // CommonJS, or TypeScript: said on the first line, so that line numbers stay. `#!` and
  // "use strict" count only at the very start.
  const bang = /^#!.*\n/.exec(text)?.[0] ?? '';
  const strict = /^(\s|\/\/.*\n|\/\*[^*]*\*+([^/*][^*]*\*+)*\/)*(['"])use strict\3/.test(
    text.slice(bang.length),
  );
  const lines = `__filename=__filename${project};__dirname=__dirname${project};`;
  return bang + (strict ? '"use strict";' : '') + lines + text.slice(bang.length);
}
