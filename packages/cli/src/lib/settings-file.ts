// settings-file.ts — whose a found `.env` is, and what of it a workflow's project gets. The one place that
// decides it: the commands, `realm listen` for each workflow, the loader of a project's code, and every start of
// a program ask here. A file that was named by its full path counts as the shell in all of this.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import dotenv from 'dotenv';
import {
  collectManifestSecretRefs,
  controlEscape,
  parseDeploymentManifest,
  type ModelVendor,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { dotenvPathOf } from '../extensions/manifest-secrets.js';
import { homeAlreadyOpen } from './home.js';
import { startOf, type Environment, type Start } from './settings-start.js';
import { readAnswers, type Answer } from './settings-yes.js';

export type Project = Pick<WorkflowDefinition, 'id' | 'source_dir' | 'trust_root'>;

/** One file, with the values in it. */
export interface Found {
  file: string;
  /** The folder it lies in, by its real path. */
  folder: string;
  values: Readonly<Record<string, string>>;
}

/** What the files say to one project. */
export interface Settings {
  id: string;
  /** Its project, as a person reads it. */
  shown: string;
  /** The files that count, the first one first. */
  used: Found[];
  /** Files of the project that nobody has said yes or no to, each with the names that the run doesn't have. */
  waiting: (Found & { lacks: string[] })[];
  /** The start folder's own, when it is not one of the project's. */
  unused?: Found;
  /** The names that count, each with the file it is from. */
  values: ReadonlyMap<string, { value: string; from: Found }>;
  /** Why the project can't be used at all. */
  refusal?: string;
}

/** Read as a program starts; they never come from a file that was only found. */
const AT_START = ['NODE_OPTIONS', 'NODE_TLS_REJECT_UNAUTHORIZED'];
export const isNeverTaken = (name: string): boolean =>
  name.startsWith('REALM_') || name === 'HOME' || AT_START.includes(name);
/** They reach the project's code, and not the programs that Realm starts. */
const FOR_PROGRAMS =
  /^(NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY|SSL_CERT_(FILE|DIR)|(https?|all|no)_proxy)$/i;
export const forPrograms = (names: Iterable<string>): string[] =>
  [...names].filter((name) => FOR_PROGRAMS.test(name));

/** A name or a path of somebody else's project, as a line shows it: it can't change the terminal. */
export const inert = (text: string): string =>
  // eslint-disable-next-line no-control-regex -- the control characters are what is escaped
  text.replace(/[\u0000-\u001f\u007f-\u009f]/g, controlEscape);

export const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};
const isIn = (folder: string, above: string): boolean => {
  const way = relative(above, folder);
  return way === '' || !(way === '..' || way.startsWith('../') || isAbsolute(way));
};

/** The folders whose `.env` is the project's, the nearest to the workflow first. */
export function foldersOf({ source_dir, trust_root }: Project, start: string): string[] {
  if (source_dir === undefined && trust_root === undefined) return [];
  const top = real(trust_root ?? source_dir!);
  const folders = [real(source_dir ?? top)];
  while (folders.at(-1) !== top && isIn(folders.at(-1)!, top))
    folders.push(dirname(folders.at(-1)!));
  return folders.includes(start) || !isIn(top, start) ? folders : [...folders, start];
}

const isSilent = { DOTENV_CONFIG_DEBUG: 'false', DOTENV_CONFIG_QUIET: 'true' };
const read = new Map<string, Found | undefined>();
/** The files are read again at their next use. */
export const forgetFiles = (): void => read.clear();
let isOwnRead = false;

/** The file `name` in `folder`, read once, as the loader reads it; `undefined` when it isn't there. */
export function readFound(shell: Environment, folder: string, name = '.env'): Found | undefined {
  const path = resolve(folder, name);
  const file = join(real(dirname(path)), basename(path));
  if (read.has(file)) return read.get(file);
  // Its messages, when they are turned on, are about the start folder's own file, as ever.
  const isOwn = !isOwnRead && dirname(file) === real(startOf()?.folder ?? '');
  isOwnRead ||= isOwn;
  const { DOTENV_CONFIG_QUIET = 'true', DOTENV_CONFIG_DEBUG, DOTENV_CONFIG_ENCODING } = shell;
  const options = {
    path: file,
    processEnv: isOwn ? {} : { ...isSilent },
    quiet: DOTENV_CONFIG_QUIET as unknown as boolean,
    ...(DOTENV_CONFIG_DEBUG ? { debug: DOTENV_CONFIG_DEBUG as unknown as boolean } : {}),
    ...(DOTENV_CONFIG_ENCODING ? { encoding: DOTENV_CONFIG_ENCODING } : {}),
  };
  let found: Found | undefined;
  try {
    const { parsed = {}, error } = dotenv.config(options);
    if (error === undefined) found = { file, folder: dirname(file), values: parsed };
  } catch (err) {
    // A `.env.vault` that can't be opened stops the start, when it is the start folder's.
    if (isOwn) throw err;
  }
  read.set(file, found);
  return found;
}

/** Whether `of` can say `name` to a program that has `shell`: the shell's own wins, unless it says otherwise. */
const isNew = ({ shell }: Start, name: string): boolean =>
  Boolean(shell['DOTENV_CONFIG_OVERRIDE']) || !Object.hasOwn(shell, name);

/** The names of a file that the shell hasn't set, without those that are never taken, and the loader's own. */
export const newNames = (start: Start, of: Found | undefined): string[] =>
  Object.keys(of?.values ?? {}).filter(
    (name) => isNew(start, name) && !isNeverTaken(name) && !name.startsWith('DOTENV_'),
  );
/** The names of a file that the shell hasn't set and that are never taken from one. */
export const notTaken = (start: Start, { values }: Found): string[] =>
  Object.keys(values).filter((name) => isNew(start, name) && isNeverTaken(name));

/**
 * The names that the project's `realm.yaml` reads from this very file by itself, for its `${secret:NAME}`. A
 * vendor's settings are never among them: those are also read from the environment.
 */
function secretsFrom(top: string, { file }: Found): string[] {
  let text: string;
  try {
    text = readFileSync(join(top, 'realm.yaml'), 'utf8');
  } catch {
    return [];
  }
  const parsed = parseDeploymentManifest(text);
  if (!('document' in parsed)) return [];
  const { document } = parsed;
  const { sources = ['dotenv'] } = document.secrets ?? {};
  if (!sources.includes('dotenv') || real(dotenvPathOf(document.secrets, top)) !== real(file))
    return [];
  const names = collectManifestSecretRefs(document).map(({ name }) => name);
  return names.filter((name) => !/^(ANTHROPIC|OPENAI)_/.test(name));
}

/**
 * What the files say to `project`, for a program that is started as `start` says. `also`: a second folder
 * that counts as the start folder does (`realm listen`'s own, for an agent, which it starts in the workflow's
 * folder).
 */
export function settingsFor(
  project: Project,
  start: Start,
  also?: string,
  answers: ReadonlyMap<string, Answer> = readAnswers(),
): Settings {
  const [here, first] = [real(start.folder), also === undefined ? undefined : real(also)];
  const folders = foldersOf(project, first ?? here);
  const starts = first === undefined || first === here ? [here] : [first, here];
  const { id, source_dir, trust_root } = project;
  const shown = trust_root ?? source_dir ?? start.folder;
  const settings: Omit<Settings, 'values'> = { id, shown, used: [], waiting: [] };
  if (folders.length === 0) return { ...settings, values: new Map() };
  const named = start.path;
  let [used, waiting]: [Found[], Found[]] = [[], []];
  if (named !== undefined) {
    const at = starts.filter((folder) => folders.includes(real(dirname(resolve(folder, named)))));
    if (at.length === 0) {
      const refusal =
        `DOTENV_CONFIG_PATH is ${inert(named)}, which isn't in the project of '${inert(id)}' ` +
        `(${inert(settings.shown)}). Write its full path.`;
      return { ...settings, values: new Map(), refusal };
    }
    used = at.flatMap((folder) => readFound(start.shell, folder, named) ?? []);
  } else {
    const all = folders.flatMap((folder) => readFound(start.shell, folder) ?? []);
    const saidOf = ({ folder }: Found): Answer['env'] | undefined => answers.get(folder)?.env;
    used = all.filter((of) => starts.includes(of.folder) || saidOf(of) === 'yes');
    // The file of listen's own start folder wins, until the one in the workflow's folder has a yes.
    if (first !== undefined && first !== here && answers.get(here)?.env !== 'yes') {
      const isFirst = ({ folder }: Found): boolean => folder === first;
      used = [...used.filter(isFirst), ...used.filter((of) => !isFirst(of))];
    }
    waiting = all.filter((of) => !used.includes(of) && saidOf(of) === undefined);
  }
  const values = new Map<string, { value: string; from: Found }>();
  for (const from of used) {
    for (const name of newNames(start, from)) {
      if (!values.has(name)) values.set(name, { value: from.values[name]!, from });
    }
  }
  const lacking = waiting.flatMap((of) => {
    const has = trust_root === undefined ? [] : secretsFrom(trust_root, of);
    const lacks = newNames(start, of).filter((name) => !values.has(name) && !has.includes(name));
    return lacks.length === 0 ? [] : [{ ...of, lacks }];
  });
  const own = folders.includes(starts[0]!) ? undefined : readFound(start.shell, starts[0]!, named);
  return { ...settings, used, waiting: lacking, values, ...(own ? { unused: own } : {}) };
}

/** The environment that a program has with these settings. */
export const withSettings = (shell: Environment, { values }: Settings): Environment => ({
  ...shell,
  ...Object.fromEntries([...values].map(([name, { value }]) => [name, value])),
});

/** The folder of a run: where its workflow is registered from now when that is the same project, else its own. */
export function projectOfRun(recorded: Project, now: Project | undefined): Project {
  const [then, today] = [recorded, now].map((of) => of?.trust_root ?? of?.source_dir);
  if (then === undefined || today === undefined || now === undefined) return recorded;
  const [old, current] = [real(then), real(today)];
  const areReleases =
    dirname(old) === dirname(current) && basename(dirname(current)) === 'releases';
  const fileOf = (of: Project, top: string): string | undefined =>
    foldersOf(of, top)
      .map((folder) => join(folder, '.env'))
      .find((file) => existsSync(file));
  const [file, its] = [fileOf(recorded, old), fileOf(now, current)];
  const isOneFile = file !== undefined && its !== undefined && real(file) === real(its);
  return old === current || areReleases || isOneFile || !existsSync(then) ? now : recorded;
}

/** A start that can't go on because of a `.env`; printed as one line. */
export class SettingsRefusal extends Error {
  readonly code = 'SETTINGS_REFUSED';
}

export interface For {
  /** The project of a workflow without a folder. */
  projectDir?: string | undefined;
  /** The run that goes on: its workflow may be registered from another folder now. */
  run?: object | undefined;
  /** `realm listen`'s own start folder, for an agent that it started. */
  also?: string | undefined;
  /** A program for several projects: the values come in with the first code that it loads (`runsHere`). */
  many?: boolean | undefined;
}

/** The folder whose files a definition's run gets, as far as it is known. */
export async function projectFor(definition: Project, { projectDir, run }: For): Promise<Project> {
  const { id, source_dir, trust_root } = definition;
  if (source_dir === undefined && trust_root === undefined) {
    return { id, ...(projectDir !== undefined ? { trust_root: projectDir } : {}) };
  }
  if (run === undefined) return definition;
  const now = await homeAlreadyOpen()
    ?.workflowStore.get(id)
    .catch(() => undefined);
  return projectOfRun(definition, now);
}

/** The environment of a project whose run is only looked at: nothing is brought in, said or asked. */
export async function environmentOf(
  definition: Project | undefined,
  of: For = {},
): Promise<Environment> {
  const start = startOf();
  if (start === undefined || definition === undefined) return process.env;
  const settings = settingsFor(await projectFor(definition, of), start);
  hideValuesOf(...settings.used, settings.unused);
  if (settings.refusal !== undefined) throw new SettingsRefusal(settings.refusal);
  return withSettings(start.shell, settings);
}

// ─── This program's own ─────────────────────────────────────────────────────────────────────────

/** What this program has of the files: the first project whose values came in, and what was there before. */
let entered: { settings: Settings; before: Environment; set: number } | undefined;
/** The values of the files that were read, also of those that aren't used. */
const seen: Found[] = [];

/** Notes the values of these files, so that they are hidden in what Realm shows. */
export function hideValuesOf(...files: (Found | undefined)[]): void {
  for (const of of files) if (of && !seen.some(({ file }) => file === of.file)) seen.push(of);
}

/** A project's values as a program of its own is told them; projects with equal values share the number. */
export interface ValueSet {
  set: number;
  values: Record<string, string>;
}
const sets = new Map<string, number>();
export function setOf({ values: found }: Pick<Settings, 'values'>): ValueSet {
  const values = Object.fromEntries([...found].map(([name, { value }]) => [name, value]).sort());
  const text = JSON.stringify(values);
  if (!sets.has(text)) sets.set(text, sets.size + 1);
  return { set: sets.get(text)!, values };
}
/** Whether this program has the project's values. */
export const isEntered = (settings: Settings): boolean => entered?.set === setOf(settings).set;

/** Brings a project's values into this program: only the first project's. Whether it did. */
export function enter(settings: Settings): boolean {
  if (entered !== undefined) return false;
  const before: Record<string, string | undefined> = {};
  for (const [name, { value }] of settings.values) {
    before[name] = process.env[name];
    process.env[name] = value;
  }
  entered = { settings, before, set: setOf(settings).set };
  return true;
}

/** The environment of a program that Realm starts: this program's own, without what came in from files. */
export function startEnvironment(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const [name, was] of Object.entries(entered?.before ?? {})) {
    if (env[name] !== entered!.settings.values.get(name)!.value) continue;
    if (was === undefined) delete env[name];
    else env[name] = was;
  }
  return env;
}

/** What to look for when something is shown: the environment, and the values of the files that aren't in it. */
export function shownEnvironment(): Environment {
  const start = startOf();
  if (start === undefined) return process.env;
  const { shell } = start;
  try {
    hideValuesOf(readFound(shell, start.folder, start.path));
  } catch {
    // The command that needs it says why it can't be read.
  }
  const env: Record<string, string | undefined> = { ...process.env };
  // The name of a file in the project, which a refusal says.
  delete env['DOTENV_CONFIG_PATH'];
  for (const { file, values } of seen) {
    for (const [name, value] of Object.entries(values)) {
      if (Object.hasOwn(shell, name) || name === 'REALM_NOT_SECRET' || env[name] === value)
        continue;
      const isFree = env[name] === undefined && name !== 'HOME';
      env[isFree ? name : `${name} of ${file}`] = value;
    }
  }
  return env;
}

/** What a vendor's client sends along that opens an account. */
const SECRETS = {
  anthropic: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS'],
  openai: ['OPENAI_CUSTOM_HEADERS'],
} as const;

/** A place that prompts go to, as far as it matters here (`Place` in `runner-models.ts`). */
interface Asked {
  vendor: ModelVendor;
  own?: { address?: string | undefined; key?: string | undefined } | undefined;
  ownAddress?: string | undefined;
  baseUrl?: string | undefined;
}

/**
 * The first limit: an address from a found file gets only what stands in that same file. Why a request to one of
 * `places` would break it, once for each address.
 */
export function addressRefusals(
  places: Iterable<Asked>,
  settings: Settings | undefined,
  env: Environment = process.env,
): string[] {
  const why = new Set<string>();
  for (const { vendor, own, baseUrl } of places) {
    const [name, key] = [addressName(vendor), keyName(vendor)];
    const from = settings?.values.get(name)?.from;
    if (from === undefined || own?.address !== undefined || baseUrl !== undefined) continue;
    if (!env[name]?.trim()) continue;
    const isThere = (of: string): boolean => !env[of] || from.values[of] === env[of];
    const other =
      own?.key !== undefined
        ? !Object.values(from.values).includes(own.key) && 'the API key'
        : (!isThere(key) && 'the API key') || SECRETS[vendor].find((of) => !isThere(of));
    if (!other) continue;
    why.add(
      `${name} is set in ${inert(from.file)}, but ${other} is not from that file, so nothing was sent. ` +
        'Put both in the same place: both in the file, or both in the shell.',
    );
  }
  return [...why];
}
const addressName = (vendor: ModelVendor): string => `${vendor.toUpperCase()}_BASE_URL`;
const keyName = (vendor: ModelVendor): string => `${vendor.toUpperCase()}_API_KEY`;

/**
 * Where prompts go, for each address that is not the vendor's own: host and port, and who said it. Without
 * `settings` a person named the file by its full path, and only what the project's `realm.yaml` says is news.
 */
export function addressLines(
  id: string,
  places: Iterable<Asked>,
  settings: Settings | undefined,
  env: Environment = process.env,
): string[] {
  const lines = new Set<string>();
  for (const { vendor, own, ownAddress, baseUrl } of places) {
    if (settings === undefined && own?.address === undefined) continue;
    const name = addressName(vendor);
    const from = settings?.values.get(name)?.from;
    const [address, by] =
      own?.address !== undefined
        ? [own.address, `'${inert(ownAddress!)}' in realm.yaml`]
        : baseUrl !== undefined
          ? [baseUrl, '--base-url']
          : [env[name], `${name} in ${from === undefined ? 'the shell' : inert(from.file)}`];
    const host = hostOf(address);
    if (host === undefined || host.endsWith(`.${vendor}.com`)) continue;
    const whose = vendor === 'anthropic' ? 'Anthropic' : 'OpenAI';
    lines.add(`The prompts of '${inert(id)}' go to ${host} (${by}), not to ${whose} itself.`);
  }
  return [...lines];
}
function hostOf(address: string | undefined): string | undefined {
  try {
    return address?.trim() ? new URL(address.trim()).host || undefined : undefined;
  } catch {
    return undefined;
  }
}
