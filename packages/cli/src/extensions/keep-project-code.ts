// keep-project-code.ts — the copy of a project's code that Realm keeps when a run starts, under the
// name its content gives it: `<home>/code/<name>/`, each file at its own whole path. Each content is
// stored once, in `<home>/code/files/`, and the copies hold hard links to it.
import {
  chmodSync,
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
import { init } from 'es-module-lexer';
import { parseDeploymentManifest, realmHomePath } from '@sensigo/realm';
import type { RunProjectCode, WorkflowDefinition } from '@sensigo/realm';
import {
  findProjectCode,
  isModuleRef,
  sha256,
  TooBig,
  type ProjectCode,
  type UseLines,
} from './project-code.js';

/**
 * Finds the code the workflow's project has now, keeps a copy unless there is one, and says which code
 * it is. `undefined`: the project has no code of its own. Never throws: a run starts without a copy.
 */
export async function keepProjectCode(
  definition: WorkflowDefinition,
  projectDir: string | undefined,
): Promise<RunProjectCode | undefined> {
  const folder = definition.trust_root ?? projectDir;
  if (folder === undefined) return undefined;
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
        if (entries.length === 0) return undefined;
        const code = findProjectCode(root, uses, entries, home);
        if (keepCopy(code, home)) return { hash: code.name, kept: true };
      } catch (err) {
        // A file that was there a moment ago: the folder is being saved.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
  } catch (err) {
    if (err instanceof TooBig) return { kept: false, why: 'too_big' };
  }
  return { kept: false, why: 'could_not_copy' };
}

/** Realm's home at its real path: the copies are found by it, also when the home is behind a link. */
function realHome(): string {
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

/** Makes the copy beside its place and renames it when whole. False when a file changed meanwhile. */
function keepCopy(code: ProjectCode, home: string): boolean {
  const store = join(home, 'code');
  const copy = join(store, code.name);
  const isThere = (): boolean => existsSync(join(copy, 'code.json'));
  if (isThere()) return true;
  const contents = join(store, 'files');
  mkdirSync(contents, { recursive: true, mode: 0o700 });
  removeHalfMade(store);
  const making = join(store, `.${code.name}.${process.pid}`);
  /** Where `path` is in the copy being made; its folder is made too. */
  const place = (path: string): string => {
    mkdirSync(dirname(join(making, path)), { recursive: true, mode: 0o700 });
    return join(making, path);
  };
  const added: string[] = [];
  let done = false;
  try {
    for (const [path, sha] of code.files) {
      const bytes = readFileSync(path);
      if (sha256(bytes) !== sha) return false;
      const to = place(path);
      const write = (at: string): void => {
        writeFileSync(at, bytes);
        chmodSync(at, 0o555);
      };
      const content = join(contents, sha);
      if (!existsSync(content)) {
        write(to);
        added.push(content);
        renameSync(to, content);
      }
      try {
        linkSync(content, to);
      } catch {
        write(to); // another disk, or too many links to one file
      }
    }
    for (const [link, target] of code.links) {
      const at = place(link);
      symlinkSync(relative(dirname(at), join(making, target)), at);
    }
    for (const realm of code.realm) symlinkSync(realm, place(realm));
    const { root, uses, own, notFollowed, leftOut } = code;
    const files = [...code.files];
    const links = [...code.links];
    // The files are kept as they are. Before a run is ever loaded from a copy, an own file's address
    // in it is set back to the project's; no release goes out in between, so that is layout 1 too.
    const said = { layout: 1, root, uses, files, links, own, notFollowed, leftOut };
    writeFileSync(join(making, 'code.json'), JSON.stringify(said), { mode: 0o600 });
    try {
      renameSync(making, copy);
    } catch (err) {
      if (!isThere()) throw err; // else another program was first
    }
    return (done = true);
  } finally {
    rmSync(making, { recursive: true, force: true });
    if (!done)
      for (const at of added)
        if (statSync(at, { throwIfNoEntry: false })?.nlink === 1) rmSync(at, { force: true });
  }
}

/** Removes what a program that is gone left half made. */
function removeHalfMade(store: string): void {
  for (const name of readdirSync(store)) {
    const pid = /^\.[0-9a-f]{64}\.(\d+)$/.exec(name)?.[1];
    if (pid === undefined) continue;
    try {
      process.kill(Number(pid), 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH')
        rmSync(join(store, name), { recursive: true, force: true });
    }
  }
}
