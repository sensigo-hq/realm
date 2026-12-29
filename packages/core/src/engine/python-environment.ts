// python-environment.ts — a Python environment among the files that a workflow lists: a folder with a
// `pyvenv.cfg`, such as a project's `.venv`. Which Python it uses, and whether that is a portable one, a
// folder that works from any place and so can be kept too. Only files are read; no Python is started.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export interface PythonEnvironment {
  /** Its folder, as it is listed and by its real path: its commands name one of them. */
  addresses: string[];
  /** The folder that its `pyvenv.cfg` names for its Python; the real path only when it is there. */
  home: string;
  realHome?: string;
  /** Major and minor version of the Python it was made for. */
  version?: string;
  /** The folder of its Python, by its real path, when that is a portable one. */
  python?: string;
  /** Each link in its `bin/` that leads into `python`, and where to in there. */
  programs: Map<string, string>;
}

export const CONFIG = 'pyvenv.cfg';
const homeOf = (config: string): string | undefined => /^home\s*=\s*(.+?)\s*$/m.exec(config)?.[1];

/** The environment in the real path `folder`, which is listed as `listed`. */
export function pythonEnvironment(folder: string, listed: string): PythonEnvironment {
  const config = readFileSync(join(folder, CONFIG), 'utf8');
  const home = homeOf(config) ?? '';
  const version = /^version(?:_info)?\s*=\s*(\d+\.\d+)/m.exec(config)?.[1];
  const environment: PythonEnvironment = {
    addresses: [...new Set([listed, folder])],
    home,
    ...(version !== undefined ? { version } : {}),
    programs: new Map(),
  };
  if (!existsSync(home)) return environment;
  // uv puts a link in between, which it leads to another version later.
  const realHome = realpathSync(home);
  const python = dirname(realHome);
  const isWhole = basename(realHome) === 'bin' && isPortable(python);
  return { ...environment, realHome, ...(isWhole ? { python } : {}) };
}

/** Whether it is a build that works from any place (python-build-standalone, what uv installs). */
function isPortable(python: string): boolean {
  return filesOfLibrary(python, 'lib').some(
    (file) =>
      basename(file).startsWith('_sysconfigdata') &&
      /PYTHON_BUILD_STANDALONE['"]: 1\b/.test(readFileSync(file, 'utf8')),
  );
}
/** The files directly in `<python>/<part>/python3*`. */
const filesOfLibrary = (python: string, part: string): string[] =>
  existsSync(join(python, part))
    ? readdirSync(join(python, part))
        .filter((name) => name.startsWith('python3'))
        .flatMap((name) => {
          const folder = join(python, part, name);
          return readdirSync(folder, { withFileTypes: true })
            .filter((e) => e.isFile())
            .map((e) => join(folder, e.name));
        })
    : [];

/** The whole version of a portable Python: `pyvenv.cfg` keeps an earlier one after an upgrade. */
export function versionOfPython(python: string): string | undefined {
  const header = filesOfLibrary(python, 'include').find((f) => basename(f) === 'patchlevel.h');
  if (header === undefined) return undefined;
  return /PY_VERSION\s+"([^"]+)"/.exec(readFileSync(header, 'utf8'))?.[1];
}

/** Whether the copy of an environment at `place` uses a kept Python that is no longer there. */
export function hasLostItsPython(place: string): boolean {
  const config = join(place, CONFIG);
  const home = existsSync(config) ? homeOf(readFileSync(config, 'utf8')) : undefined;
  return home !== undefined && /\/code\/[0-9a-f]{64}\//.test(home) && !existsSync(home);
}
