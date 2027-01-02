// kept-node.ts — the Node a run began on, kept in Realm's home beside the copies of project code: one
// folder for each version, platform and processor, `<home>/node/22.23.3-linux-x64/`, made whole and never
// changed. Its `node` starts it. A run names the major only, so a newer patch reaches open runs.
import { execFile } from 'node:child_process';
import { readdirSync, realpathSync } from 'node:fs';
import {
  chmod,
  constants,
  copyFile,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { keepsItsCode, type RunRecord } from '@sensigo/realm';
import { compareNames, markUsed } from './old-copies.js';
import { startEnvironment } from '../lib/settings-file.js';

/** Asks a Node something. A file that the person preloads could print a line of its own into the answer. */
const ask = async (node: string, ...args: string[]): Promise<string> => {
  const { NODE_OPTIONS: _, ...env } = startEnvironment();
  return (await promisify(execFile)(node, args, { env, timeout: 30_000 })).stdout;
};
const VERSION = process.versions.node;
const PLACE = `${process.platform}-${process.arch}`;
const majorOf = (version: string): string => version.split('.')[0]!;
/** The major version of the Node this program runs on: `24`. */
export const NODE_HERE = majorOf(VERSION);
/** The major version of the Node a run goes on with, when that is not the one this program runs on. */
export function otherNodeOf(
  run: Pick<RunRecord, 'project_code' | 'definition'>,
): string | undefined {
  const node = run.project_code?.kept === true ? run.project_code.node : undefined;
  return keepsItsCode(run) && node !== NODE_HERE ? node : undefined;
}

const built = process.config.variables as Record<string, unknown>;
/**
 * Debian's and Ubuntu's own Node reads part of its JavaScript from `/usr/share` as it starts, so a copy
 * lasts only as long as the original. It lists what it has built in, and `undici` is in every other one.
 */
const readsItsOwnCode =
  Array.isArray(built['node_builtin_shareable_builtins']) &&
  !built['node_builtin_shareable_builtins'].includes('deps/undici/undici.js');
/** Homebrew's, Fedora's: a small program, and the libraries it is made of. */
const isOfParts = Object.entries(built).some(
  ([name, is]) => name.startsWith('node_shared') && (is === true || is === 'true'),
);

/** The versions of that major that are kept, the newest first, by the names of their folders. */
function keptVersions(home: string, major: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(home, 'node'));
  } catch {
    return [];
  }
  return names
    .filter((name) => /^\d/.test(name) && name.endsWith(`-${PLACE}`) && majorOf(name) === major)
    .sort((a, b) => compareNames(b, a));
}

/** What starts the kept Node of that major; `undefined` when there is none. */
export function keptNode(home: string, major: string): string | undefined {
  const [newest] = keptVersions(home, major);
  return newest === undefined ? undefined : join(home, 'node', newest, 'node');
}

/** Whether a run can name this program's Node, as far as that is known without making the copy. */
export const canKeepNode = (home: string): boolean =>
  !readsItsOwnCode || keptNode(home, NODE_HERE) !== undefined;

/** The copy being made in each home, which other runs that start here meanwhile wait for; and one that
 *  could not be made, so that this program doesn't try again at each start. */
const making = new Map<string, Promise<boolean>>();
/**
 * Keeps the Node this program runs on, unless that or a newer patch of it is there, and marks it as
 * used. Answers its major, also when this one can't be kept and another patch of it is there. Else
 * `undefined`, which never stops a run from starting.
 */
export async function keepNode(home: string): Promise<string | undefined> {
  const mark = (version: string | undefined): boolean =>
    version !== undefined && markUsed(join(home, 'node', version, 'node'));
  const [newest] = keptVersions(home, NODE_HERE);
  const isOlder = newest === undefined || compareNames(newest, `${VERSION}-${PLACE}`) < 0;
  if (!isOlder && mark(newest)) return NODE_HERE;
  if (!making.has(home) && !readsItsOwnCode)
    making.set(
      home,
      make(join(home, 'node')).then((isMade) => {
        if (isMade) making.delete(home);
        return isMade;
      }),
    );
  return (await making.get(home)) === true || mark(newest) ? NODE_HERE : undefined;
}

/** Makes the copy beside its place, starts it once, and gives it its name. */
async function make(store: string): Promise<boolean> {
  const place = join(store, `${VERSION}-${PLACE}`);
  const beside = join(store, `.${VERSION}-${PLACE}.${process.pid}`);
  try {
    await mkdir(beside, { recursive: true, mode: 0o700 });
    if (isOfParts) await copyParts(beside);
    const program = join(beside, isOfParts ? 'node.bin' : 'node');
    await copyFile(process.execPath, program, constants.COPYFILE_FICLONE);
    await chmod(program, 0o500);
    // Another one was installed there since this program began.
    if ((await ask(join(beside, 'node'), '--version')).trim() !== process.version) return false;
    // Another program that was first has made the same.
    await rename(beside, place).catch(() => {});
    return markUsed(join(place, 'node'));
  } catch {
    return false;
  } finally {
    await rm(beside, { recursive: true, force: true }).catch(() => {});
  }
}

const LIBRARIES = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH';
/** The system's own, which a program can't bring along. */
const isSystems = (library: string): boolean =>
  process.platform === 'darwin'
    ? /^\/(usr\/lib|System)\//.test(library)
    : /^(ld-|linux-|lib(c|m|dl|rt|pthread|util|resolv)\.so)/.test(basename(library));

/**
 * Copies the libraries this Node is made of, under each name they are asked for by, and writes `node`: a
 * script that starts the program with them. The path to them goes to no program that the code starts, and
 * `process.execPath` is the script, so that a `fork` finds them too.
 */
async function copyParts(to: string): Promise<void> {
  // A Node of its own says so: this one has loaded the project's packages too.
  const parts = await ask(
    process.execPath,
    '-p',
    'process.report.excludeNetwork = true; JSON.stringify(process.report.getReport().sharedObjects)',
  );
  const itself = realpathSync(process.execPath);
  for (const library of JSON.parse(parts) as string[]) {
    if (!library.startsWith('/') || isSystems(library)) continue;
    const file = await realpath(library);
    if (file === itself) continue;
    await copyFile(file, join(to, basename(file)), constants.COPYFILE_FICLONE);
    await chmod(join(to, basename(file)), 0o500);
    for (const name of await readdir(dirname(library))) {
      if (name === basename(file)) continue;
      const names = await realpath(join(dirname(library), name)).catch(() => undefined);
      if (names === file) await symlink(basename(file), join(to, name));
    }
  }
  await writeFile(
    join(to, 'start.cjs'),
    `const all = process.env.${LIBRARIES} ?? '';
if (all === __dirname) delete process.env.${LIBRARIES};
else if (all.startsWith(__dirname + ':')) process.env.${LIBRARIES} = all.slice(__dirname.length + 1);
process.execPath = require('node:path').join(__dirname, 'node');
process.execArgv = process.execArgv.filter((arg, i, args) => arg !== __filename && args[i + 1] !== __filename);
`,
    { mode: 0o400 },
  );
  await writeFile(
    join(to, 'node'),
    `#!/bin/sh
parts="\${0%/*}"
export ${LIBRARIES}="$parts\${${LIBRARIES}:+:$${LIBRARIES}}"
exec "$parts/node.bin" --require "$parts/start.cjs" "$@"
`,
    { mode: 0o500 },
  );
}
