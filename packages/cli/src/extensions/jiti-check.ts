// jiti-check.ts — does what `old-code-files.ts` promises hold with this project's jiti? jiti loads a
// project's TypeScript and is the project's own package, so its version is not Realm's to choose; one
// that looks for files another way could run a file that came later, and nobody would know. Before it
// loads old code it loads small files of Realm's own: a made-up project and its copy.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { KeptCode } from './keep-project-code.js';
import { importModuleNamespace } from './load-project-extensions.js';
import { inStep, seeCodeOf, whileLoading } from './old-code-files.js';
import { sha256 } from './project-code.js';
import { jitiDoesNotFit } from './run-code.js';

/** The ways code asks for a file whose name it worked out. Each gets files of its own. */
const WAYS = [
  'import(join(project, name))',
  "import('./' + name)",
  'Promise.resolve().then(() => require(join(project, name)))',
  "Promise.resolve().then(() => require('./' + name))",
];
const says = (what: string): string => `const it: string = '${what}';\nexport const says = it;\n`;
const entry = (project: string): string => `import { readdirSync } from 'node:fs';
import { join } from 'node:path';
const project: string = ${JSON.stringify(project)};
const ways = [${WAYS.map((w) => `(name: string): Promise<any> => ${w}`).join(', ')}];
const all = (folder: string) => Promise.all(ways.map((way, i) =>
  way(folder + '/' + i + '.ts').then((m) => m.says, (e) => String(e?.message ?? e))));
export const loaded = Promise.all([all('later-load'), all('changed-load')]);
export const step = async () => {
  const [later, changed, listed] = [await all('later'), await all('changed'), await all('listed')];
  readdirSync(join(project, 'listed'));
  return { later, changed, listed, again: await all('listed') };
};
`;

type ToTry = Pick<KeptCode, 'copy' | 'own' | 'files' | 'imported'> & {
  /** Every file by its place, with its text; `undefined`: it is not to be there. */
  texts: Map<string, string | undefined>;
};
/** The files, which another Realm's never mix with, in a folder of `caches`; `tryJiti` writes them. */
export function filesToTry(caches: string): ToTry {
  const home = join(caches, `jiti-check-${sha256(entry('')).slice(0, 16)}`);
  const [project, copy] = [join(home, 'project'), join(home, 'copy')];
  const texts: ToTry['texts'] = new Map([
    [join(copy + project, 'entry.ts'), entry(project)],
    [join(copy + project, 'listed/gone.ts'), says('then')],
    [join(project, 'listed/gone.ts'), undefined],
  ]);
  const files: ToTry['files'] = [];
  WAYS.forEach((_, i) => {
    for (const folder of ['later', 'later-load'])
      texts.set(join(project, folder, `${i}.ts`), says('today'));
    for (const folder of ['changed', 'changed-load', 'listed']) {
      const path = join(project, folder, `${i}.ts`);
      texts.set(path, says(folder === 'listed' ? 'then' : 'today'));
      texts.set(copy + path, says('then'));
      files.push({ path, sha: sha256(says('then')) });
    }
  });
  return { copy, own: [project], files, imported: [], texts };
}

/** Writes what is missing or different; a whole file at a time, for another program may be reading. */
function write({ texts }: ToTry): void {
  for (const [path, text] of texts) {
    let now: string | undefined;
    try {
      now = readFileSync(path, 'utf8');
    } catch {
      // not there
    }
    if (now === text) continue;
    if (text === undefined) {
      rmSync(path);
      continue;
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.${process.pid}`, text);
    renameSync(`${path}.${process.pid}`, path);
  }
}

let trial: Promise<void> | undefined;
/** Throws when the jiti that loads the kept file at `path` doesn't fit. A copy holds one: tried once. */
export function tryJiti(path: string, files: ToTry): Promise<void> {
  let jiti: string;
  try {
    jiti = createRequire(path).resolve('jiti');
  } catch {
    return Promise.resolve(); // none: loading says so
  }
  if (trial === undefined) {
    write(files);
    seeCodeOf(files);
    trial = holds(files, path).then((fits) => {
      if (!fits) throw jitiDoesNotFit(versionOf(jiti), undefined);
    });
  }
  return trial;
}

function versionOf(jiti: string): string {
  const folder = jiti.slice(0, jiti.lastIndexOf('/jiti/'));
  const { version } = JSON.parse(readFileSync(join(folder, 'jiti/package.json'), 'utf8')) as {
    version: string;
  };
  return version;
}

async function holds({ copy, own }: ToTry, path: string): Promise<boolean> {
  const project = own[0]!;
  const every = (got: string[], fits: (said: string, i: number) => boolean): boolean =>
    got.length === WAYS.length && got.every(fits);
  const warnings = new Set<string>();
  const warned = (folder: string, i: number, how: string): boolean =>
    [...warnings].some((w) => w.startsWith(`'${join(project, folder, `${i}.ts`)}' ${how}`));
  try {
    const { namespace } = await whileLoading(undefined, () =>
      importModuleNamespace(join(copy + project, 'entry.ts'), "Realm's own files", path),
    );
    // jiti 1 gives the exports under `default`.
    const { loaded, step } = { ...namespace, ...(namespace['default'] as object) } as unknown as {
      loaded: Promise<[string[], string[]]>;
      step: () => Promise<Record<'later' | 'changed' | 'listed' | 'again', string[]>>;
    };
    const [later, changed] = await loaded;
    const got = await inStep(undefined, warnings, step);
    return (
      every(later, (s) => s.includes('came after this run began')) &&
      every(changed, (s) => s === 'then') &&
      every(got.later, (s, i) => s.includes('came after') && warned('later', i, 'came after')) &&
      every(got.changed, (s, i) => s === 'then' && warned('changed', i, 'has changed')) &&
      every(got.listed, (s) => s === 'then') &&
      every(got.again, (s) => s.includes('is gone since this run began'))
    );
  } catch {
    return false; // it could not even load them
  }
}
