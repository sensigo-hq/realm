// settings-in.ts — brings a project's `.env` into this program, and says what of it isn't used. Every load of a
// project's code comes through `bringIn`; `realm agent`, which needs its model keys before, calls it first.
import { createInterface } from 'node:readline/promises';
import { realmHomePath, shellWord } from '@sensigo/realm';
import { existsSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { dirname, join } from 'node:path';
import {
  exitProcess,
  forgetSets,
  noteLoadedEnvironment,
  writerCtx,
  writerSynced,
} from '../output/writer.js';
import { openCliHome } from './home.js';
import {
  enter,
  foldersOf,
  forPrograms,
  hideValuesOf,
  inert,
  isEntered,
  newNames,
  notTaken,
  projectFor,
  readFound,
  real,
  settingsFor,
  SettingsRefusal,
  withSettings,
  type For,
  type Found,
  type Project,
  type Settings,
} from './settings-file.js';
import { startOf, type Environment, type Start } from './settings-start.js';
import { canAnswer, readAnswers, writeAnswers } from './settings-yes.js';

export const listed = (names: readonly string[], max = names.length): string => {
  const [shown, more] = [names.slice(0, max), names.length - max];
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
};
/** In a server's reply: there the writer's marks mean nothing. */
let isReply = false;
const command = (text: string): string => (isReply ? text : writerCtx().cmd(text));
export const path = (of: string): string => command(inert(of));
/** A line that names a file of these: the path is shown whole, also under the home folder. */
export const withPaths = (line: string, settings: Settings | undefined): string =>
  (settings?.used ?? []).reduce((text, { file }) => text.replaceAll(inert(file), path(file)), line);
/** Why the file that the shell names can't count: both paths are shown whole. */
export const refusalOf = ({ refusal = '', shown }: Settings, { path: named = '' }: Start): string =>
  refusal
    .replace(` ${inert(named)},`, () => ` ${path(named)},`)
    .replace(inert(shown), () => path(shown));
export const pathOf = ({ file }: Found): string => path(file);
/** `lead` and the command for these folders; nothing when a folder's name can't be shown as it is. */
export function trustCommand(lead: string, files: readonly Found[], option = ''): string {
  const folders = files.map(({ folder }) => folder);
  if (folders.some((folder) => inert(folder) !== folder)) return '';
  return `${lead}${command(`realm trust ${option}${folders.map(shellWord).join(' ')}`)}`;
}

/** The names in each file that the run doesn't have, for a person who is asked about them. */
const filesWithNames = ({ waiting }: Settings): string =>
  listed(
    waiting.map(
      ({ file, lacks }) =>
        `${path(file)} (${lacks.length > 5 ? listed(lacks, 5) : lacks.join(', ')})`,
    ),
  );

/** What a person should know of these files before the run goes on, each once. */
export function settingsLines(settings: Settings, start: Start): string[] {
  const { used, unused, waiting } = settings;
  const lines: string[] = [];
  for (const of of used) {
    const names = notTaken(start, of);
    if (names.length > 0) {
      lines.push(
        `Not taken from ${path(of.file)}: ${names.join(', ')}. ` +
          "Set them in the shell, or in the service's settings.",
      );
    }
  }
  if (unused !== undefined && newNames(start, unused).length > 0) lines.push(notUsedLine(settings));
  if (waiting.length > 0) {
    lines.push(
      `Not used: ${filesWithNames(settings)}, because Realm wasn't started in ` +
        (waiting.length === 1
          ? `its folder.${trustCommand(' To use it from anywhere, in a terminal: ', waiting)}`
          : `their folders.${trustCommand(' To use them from anywhere, in a terminal: ', waiting)}`),
    );
  }
  return [...lines, ...forProgramsLine(settings)];
}
const [told, logged] = [new Set<string>(), new Set<string>()];
/** Whether `line` wasn't said there before of this project, whichever of its workflows it named. */
function isNewIn(said: Set<string>, line: string, { id }: Settings): boolean {
  const its = line.replace(`'${inert(id)}'`, '');
  return !said.has(its) && said.add(its) !== undefined;
}
/** The same for a server's reply that starts or goes on with a run: each line once, for a project. */
export async function noticesFor(definition: Project, projectDir?: string): Promise<string[]> {
  const settings = await bringIn(definition, { projectDir, many: true });
  if (settings === undefined) return [];
  isReply = true;
  const lines = settingsLines(settings, startOf()!);
  isReply = false;
  // A reply hides the path of the home folder, and then nobody could type the command.
  const home = `${dirname(realmHomePath())}/`;
  return lines
    .map((line) => line.replaceAll(`'${home}`, "~/'").replaceAll(home, '~/'))
    .filter((line) => isNewIn(told, line, settings));
}

/** W5: the start folder's file belongs to no project that runs. */
export const notUsedLine = ({ id, shown, unused }: Settings): string =>
  `Not used: ${path(unused!.file)}. Realm reads the .env of the project that runs, ` +
  `'${inert(id)}' in ${path(shown)}.`;

/** W9: they reach the project's code only. */
const forProgramsLine = (settings: Settings): string[] => {
  const files = new Map<string, string[]>();
  for (const name of forPrograms(settings.values.keys())) {
    const { file } = settings.values.get(name)!.from;
    files.set(file, [...(files.get(file) ?? []), name]);
  }
  return [...files].map(
    ([file, names]) =>
      `${listed(names)} of ${path(file)} ${names.length === 1 ? 'reaches' : 'reach'} the project's own ` +
      `code, but not the programs that Realm starts. For those, set ${names.length === 1 ? 'it' : 'them'} ` +
      "in the shell, or in the service's settings.",
  );
};

/** Asks a person about the files that wait, and keeps the answer; Ctrl+C ends the program. */
export async function askAbout(settings: Settings): Promise<'yes' | 'no'> {
  const { waiting, id } = settings;
  const question =
    `'${inert(id)}' has settings in ${filesWithNames(settings)}. ` +
    `Use them wherever you start it? (y/N) `;
  const answer = await askYes(question);
  writeAnswers(
    waiting.map(({ folder }) => folder),
    answer,
  );
  if (answer === 'no') console.log(`Not used.${trustCommand(' To change that: ', waiting)}`);
  return answer;
}
export async function askYes(
  question: string,
  stopped = 'Nothing was started.',
): Promise<'yes' | 'no'> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl-Z, and `fg` brings the question back (as at `realm workflow run`'s own questions).
  terminal.on('SIGTSTP', () => {
    // With its input paused nothing else keeps the program here until it goes on.
    const hold = setInterval(() => undefined, 1000);
    process.once('SIGCONT', () => {
      clearInterval(hold);
      process.stdin.setRawMode(true);
      terminal.resume();
      terminal.prompt(true);
    });
    terminal.pause();
    process.stdin.setRawMode(false);
    process.kill(process.pid, 'SIGTSTP');
  });
  try {
    return /^y(es)?$/i.test((await terminal.question(question)).trim()) ? 'yes' : 'no';
  } catch (err) {
    if ((err as { code?: string }).code !== 'ABORT_ERR') throw err;
    console.log(`\n${stopped}`);
    return exitProcess(128 + osConstants.signals.SIGINT);
  } finally {
    terminal.close();
  }
}
export const isAtTerminal = (): boolean =>
  process.stdin.isTTY === true && process.stdout.isTTY === true;

/** What this command does about the files: nothing is said by default. */
let door: 'silent' | 'says' | 'asks' = 'silent';
export const setSettingsDoor = (to: typeof door): void => void (door = to);

/** What the files say to each project, and the answers that it was decided with. */
const known = new Map<string, { answers: string; settings: Promise<Settings> }>();

/**
 * Brings the project's values in, before anything of it is read or run, and returns what its files say.
 * `undefined`: a file was named by its full path, or this program isn't realm; there is nothing to do.
 * A program that goes on for long (`many`) reads the answers again each time, so a yes counts at once.
 */
export async function bringIn(definition: Project, of: For = {}): Promise<Settings | undefined> {
  const start = startOf();
  if (start === undefined) return undefined;
  const { id, source_dir, trust_root } = definition;
  const key = JSON.stringify([id, source_dir, trust_root ?? of.projectDir]);
  const answers = of.many === true ? JSON.stringify([...readAnswers()]) : '';
  let has = known.get(key);
  if (has === undefined || (of.many === true && has.answers !== answers)) {
    has = { answers, settings: decide(definition, of, start) };
    known.set(key, has);
  }
  const settings = await has.settings;
  if (settings.refusal !== undefined) throw new SettingsRefusal(settings.refusal);
  return settings;
}

async function decide(definition: Project, of: For, start: Start): Promise<Settings> {
  const project = await projectFor(definition, of);
  let settings = settingsFor(project, start, of.also);
  if (settings.refusal !== undefined) return { ...settings, refusal: refusalOf(settings, start) };
  // Before anything is said: a value must be hidden in the first line that could hold it.
  hideValuesOf(...settings.used, settings.unused);
  forgetSets();
  if (settings.waiting.length > 0 && door === 'asks' && isAtTerminal() && canAnswer()) {
    await askAbout(settings);
    settings = settingsFor(project, start, of.also);
    hideValuesOf(...settings.used);
  }
  for (const line of door === 'silent' ? [] : settingsLines(settings, start))
    if (of.many !== true || isNewIn(logged, line, settings)) console.warn(line);
  if (of.many !== true) enter(settings);
  forgetSets();
  noteLoadedEnvironment();
  await writerSynced();
  return settings;
}

/**
 * Whether a project's code runs in this program. The first project whose code is loaded gives the program its
 * values; the code of one with others never sees them, and runs in a program of its own.
 */
export async function runsHere(settings: Settings | undefined): Promise<boolean> {
  if (settings === undefined) return true;
  if (!enter(settings)) return isEntered(settings);
  noteLoadedEnvironment();
  await writerSynced();
  return true;
}
/** The environment of a project's code, wherever that runs. */
export const environmentFor = (settings: Settings | undefined): Environment =>
  settings === undefined || isEntered(settings)
    ? process.env
    : withSettings(startOf()!.shell, settings);

/** W6: a name of Realm's own in a found file. */
export function ownSettingsRefusal(names: readonly string[], { file }: Found): string {
  const one = names.length === 1;
  return (
    `${listed(names)} ${one ? 'is' : 'are'} set in ${path(file)}. Realm doesn't take its own settings ` +
    `from a .env that it finds. Set ${one ? 'it' : 'them'} in the shell or in the service's settings.`
  );
}
export const ownNames = (start: Start, of: Found): string[] =>
  notTaken(start, of).filter((name) => name.startsWith('REALM_'));

/**
 * Why a server can't start in this folder: its `.env` belongs to a project of this home and holds a setting
 * of Realm's own, or (`realm serve`) it belongs to none. `project`: the folder that a workflow without one gets.
 */
export async function serverRefusal(
  project: string | undefined,
  isServe: boolean,
): Promise<string | undefined> {
  const start = startOf();
  const file = start && readFound(start.shell, start.folder, start.path);
  if (start === undefined || file === undefined) return undefined;
  hideValuesOf(file);
  forgetSets();
  const own = ownNames(start, file);
  if (own.length === 0 && (!isServe || newNames(start, file).length === 0)) return undefined;
  const all = existsSync(join(realmHomePath(), 'realm.db'))
    ? await (await openCliHome()).workflowStore.list()
    : [];
  const here = real(start.folder);
  const isOf = (of: Project): boolean => foldersOf(of, here).includes(here);
  const itself = { id: '', ...(project !== undefined ? { trust_root: project } : {}) };
  const isProjects = all.some((of) => isOf(of.trust_root === undefined ? itself : of));
  const isOnlyProject = all.length === 0 && isOf(itself);
  if (isProjects || isOnlyProject) {
    return own.length === 0 ? undefined : `${ownSettingsRefusal(own, file)} Nothing was started.`;
  }
  if (!isServe || all.length === 0) return undefined;
  return (
    `Not used: ${path(file.file)}. Realm reads the .env of the project that runs, and no registered ` +
    'workflow is of this folder. Name it by its full path (DOTENV_CONFIG_PATH), or start Realm in ' +
    'another folder, or register its workflow first. Nothing was started.'
  );
}
