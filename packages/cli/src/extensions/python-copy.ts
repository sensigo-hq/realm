// python-copy.ts — what the copy of a Python environment needs to work from its own place: its commands
// and links lead to the copy and to the kept Python, and Python's caches are made before it is closed.
import { spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  noCopy,
  shellWord,
  versionOfPython,
  type ListedFiles,
  type PythonEnvironment,
} from '@sensigo/realm';
import { writerCtx } from '../output/writer.js';
import { sha256 } from './project-code.js';
import { startEnvironment } from '../lib/settings-file.js';

/** What the copy of `environments` at `copy` has in place of the project's own. */
export function environmentsInCopy(
  environments: ListedFiles['environments'],
  copy: string,
): {
  /** The text a file has there; `undefined` when it is the same. */
  textOf(at: string, from: string, sha: string): Buffer | undefined;
  /** Where a link leads there; `undefined` when it is the same. */
  linkOf(at: string): string | undefined;
  /** The names of the Pythons' copies. */
  pythons: string[];
} {
  const all = new Map(
    [...environments].map(([at, one]) => {
      const kept = one.files && join(dirname(copy), one.files.name, one.files.listed);
      return [at, { ...one, kept, place: join(copy, at) }];
    }),
  );
  return {
    pythons: [...new Set([...environments.values()].flatMap(({ files }) => files?.name ?? []))],
    linkOf(at) {
      const { kept, programs } = all.get(dirname(dirname(at))) ?? {};
      const program = programs?.get(at);
      return kept !== undefined && program !== undefined ? join(kept, program) : undefined;
    },
    textOf(at, from, sha) {
      const config = basename(at) === 'pyvenv.cfg' ? all.get(dirname(at)) : undefined;
      const one = config ?? (basename(dirname(at)) === 'bin' && all.get(dirname(dirname(at))));
      if (!one) return undefined;
      const read = readFileSync(from);
      if (sha256(read) !== sha) throw noCopy('it was changed while it was read');
      if (read.subarray(0, 4096).includes(0)) return undefined; // a program
      const { addresses, place, kept, home, python } = one;
      let text = read.toString('latin1');
      const lead = (from: string[], to: string): void => {
        const names = from.map(bytes).sort((a, b) => b.length - a.length);
        const any = names.map((name) => name.replace(/[^\w]/g, '\\$&')).join('|');
        // Not `/srv/shop/.venv2`, which is another folder.
        text = text.replace(new RegExp(`(?<![\\w.-])(${any})(?![\\w.-])`, 'g'), () => bytes(to));
      };
      lead(addresses, place);
      if (config && kept !== undefined) lead([dirname(home), python!], kept);
      return Buffer.from(text, 'latin1');
    },
  };
}
const bytes = (text: string): string => Buffer.from(text).toString('latin1');

/**
 * Has Python make its caches in `<folder>/lib`: the copy is closed to writing, so a script that uses pandas
 * would take seconds to start each time. The Python itself is started, without `site`: the environment's
 * own link would run lines of the packages' `.pth` files. What it can't do is left out: a script works
 * without caches.
 */
export async function makeCaches(folder: string, program: string): Promise<void> {
  if (!existsSync(join(folder, program)) || !existsSync(join(folder, 'lib'))) return;
  const python = realpathSync(join(folder, program));
  const args = '-I -S -B -m compileall -q -j 0 --invalidation-mode unchecked-hash'.split(' ');
  await new Promise<void>((done) => {
    const { PATH } = startEnvironment();
    const child = spawn(python, [...args, join(folder, 'lib')], {
      stdio: 'ignore',
      env: PATH !== undefined ? { PATH } : {},
      timeout: 10 * 60_000,
    });
    child.on('error', () => done()).on('close', () => done());
  });
}

/** What `register` says of the environment at `at`: `line` is about its Python, in the list of what is kept. */
export function environmentWords(
  at: string,
  { addresses, home, realHome, version, python }: PythonEnvironment,
): { line: string; more: string[] } {
  const [listed, folder] = [addresses[0]!, addresses.at(-1)!];
  const project = dirname(listed);
  const hasLock = existsSync(join(project, 'uv.lock'));
  const { cmd } = writerCtx();
  const inProject = project === process.cwd() ? '' : ` --project ${shellWord(short(project))}`;
  const more: string[] = [];
  if (python === undefined) {
    const program = programOf(folder, home, version);
    const uses = `Python itself is not kept: ${at} uses`;
    // Without the version, uv takes the newest one that the project allows.
    const managed = `--managed-python${version !== undefined ? ` --python ${version}` : ''}`;
    more.push(
      (realHome !== undefined && existsSync(program)
        ? `${uses} this machine's ${version ?? 'own'} (${realpathSync(program)}), and an open run uses it as it is that day.`
        : `${uses} ${program}, which is not there.`) +
        ' To keep it too: ' +
        (hasLock
          ? cmd(`uv sync ${managed}${inProject}`)
          : `${cmd(`uv venv --clear ${managed} ${shellWord(short(listed))}`)}, then install your packages again`),
    );
  }
  const linked = linkedIn(folder).map(({ name, from }) => `${name} (${from})`);
  if (linked.length > 0)
    more.push(
      `Linked into ${at}, so an open run uses today's: ${linked.join(', ')}.` +
        (hasLock ? ` To keep it too: ${cmd(`uv sync --no-editable${inProject}`)}` : ''),
    );
  const whole =
    python !== undefined ? ` ${versionOfPython(python) ?? version ?? ''}`.trimEnd() : '';
  return { line: python !== undefined ? ` with its Python${whole}` : '', more };
}

/** The path as it is typed here, when it is under this folder. */
const short = (path: string): string => {
  const from = relative(process.cwd(), path);
  return from.startsWith('..') ? path : from;
};

/** The program that an environment's `bin/python` leads to, outside its `bin/`. */
function programOf(folder: string, home: string, version = '3'): string {
  // Which of the three leads out of `bin/` is the name that the environment was made by.
  for (const name of ['python', 'python3', `python${version}`]) {
    const link = join(folder, 'bin', name);
    if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() !== true) continue;
    const to = resolve(dirname(link), readlinkSync(link));
    if (dirname(to) !== dirname(link)) return to;
  }
  return home;
}

/** The packages that an environment has as a link to their own folder (`pip install -e`). */
function linkedIn(folder: string): Array<{ name: string; from: string }> {
  if (!existsSync(join(folder, 'lib'))) return [];
  const libraries = readdirSync(join(folder, 'lib')).map((name) =>
    join(folder, 'lib', name, 'site-packages'),
  );
  return libraries.filter(existsSync).flatMap((packages) =>
    readdirSync(packages).flatMap((info) => {
      const name = /^(.+)-[^-]+\.dist-info$/.exec(info)?.[1];
      const file = join(packages, info, 'direct_url.json');
      if (name === undefined || !existsSync(file)) return [];
      const said = JSON.parse(readFileSync(file, 'utf8')) as {
        url: string;
        dir_info?: { editable?: boolean };
      };
      return said.dir_info?.editable === true ? [{ name, from: fileURLToPath(said.url) }] : [];
    }),
  );
}
