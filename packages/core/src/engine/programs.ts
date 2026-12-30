// programs.ts — the programs of the machine that a workflow lists (`source: { program: … }`): what each
// look at one adds to a run's record, and what Realm says when one isn't there or isn't the one the run
// began with. It only informs. The look itself is the `realm` program's (`ProgramLook`).
import { isAbsolute } from 'node:path';
import type { ProgramSeen, RunRecord, WorkflowContextSnapshot } from '../types/run-record.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { dayWords, momentWords, timeWords } from '../utils/moment-words.js';
import { contextTextsOf } from './input-map.js';
import { resumeWay } from './pending.js';

/**
 * The only words with which Realm starts a program to ask its version. Any other word could make it do
 * something else: `node --eval=…` runs code.
 */
export const VERSION_WORDS: readonly string[] = ['--version', '-version', 'version', '-V', '-v'];

/** How a workflow names a program: by a name that is looked for in `PATH`, or by its full path. */
export interface ListedProgram {
  program: string;
  /** The one of `VERSION_WORDS` that the program answers. Without it Realm never starts the program. */
  version?: string;
}
/**
 * Finds a program and says what is there. `known` is what the run has of it: a file seen before is not
 * asked for its version again. Never throws.
 */
export type LookAtProgram = (
  listed: ListedProgram,
  known: readonly ProgramSeen[],
) => Promise<Omit<ProgramSeen, 'at'>>;

/** The programs a workflow lists, by entry name. */
export const programsOf = ({
  workflow_context,
}: WorkflowDefinition): Array<[string, ListedProgram]> =>
  Object.entries(workflow_context ?? {}).flatMap(([name, { source }]) =>
    source.program !== undefined ? [[name, source] as [string, ListedProgram]] : [],
  );

/** Whether two looks found another file, or one of them none. The same file elsewhere is no change. */
const differs = (a: ProgramSeen, b: ProgramSeen): boolean =>
  (a.path === undefined) !== (b.path === undefined) ||
  (a.sha !== undefined && b.sha !== undefined && a.sha !== b.sha);

/**
 * Looks at each program that `definition` lists, and answers with the entries of `run` that this
 * changes: one it has not seen yet, and one that is another file now, or is gone, or is back.
 */
export async function lookAtPrograms(
  definition: WorkflowDefinition,
  run: Parameters<typeof contextTextsOf>[0],
  look: LookAtProgram,
  at: Date,
): Promise<Record<string, WorkflowContextSnapshot>> {
  const changed: Record<string, WorkflowContextSnapshot> = {};
  for (const [name, listed] of programsOf(definition)) {
    const had = contextTextsOf(run)?.[name]?.program;
    const seen = had?.name === listed.program ? had.seen : [];
    const now = { at: at.toISOString(), ...(await look(listed, seen)) };
    if (seen.length > 0 && !differs(seen.at(-1)!, now)) continue;
    changed[name] = {
      source_path: now.path ?? listed.program,
      content: '',
      content_hash: '',
      loaded_at: now.at,
      program: { name: listed.program, seen: [...seen, now] },
    };
  }
  return changed;
}

/** The folders in which a program is looked for by its name. */
export const programFolders = (): string[] => [
  ...new Set((process.env['PATH'] ?? '').split(':').filter(isAbsolute)),
];

export function notFoundWords(program: string): string {
  if (isAbsolute(program)) return `${program} is not there.`;
  const folders = programFolders();
  const more = folders.length > 6 ? ` and ${folders.length - 6} more` : '';
  return `${program} was not found from here (looked in ${folders.slice(0, 6).join(', ')}${more}).`;
}

/** What is said of a program by its looks, the last of which is today's; `undefined` when nothing is. */
function stateWords(name: string, seen: readonly ProgramSeen[], opening = ''): string | undefined {
  const now = seen.at(-1)!;
  if (now.path === undefined) return notFoundWords(name);
  const began = seen.find(({ path }) => path !== undefined)!;
  if (!differs(began, now)) return undefined;
  const [when, since] = [new Date(began.at), new Date(now.since!)];
  const isMoved = now.path !== began.path;
  // A file that is older than the last look at another one didn't come that day: a link leads to it now.
  const other = seen.filter(({ path, sha }) => path !== undefined && sha !== now.sha).at(-1)!;
  const isOlder = since < new Date(other.at);
  const isSameDay = !isMoved && !isOlder && dayWords(when) === dayWords(since);
  const versions =
    began.version === undefined || now.version === undefined
      ? ''
      : began.version === now.version
        ? ` (it still calls itself ${now.version})`
        : ` (${began.version} then, ${now.version} now)`;
  return (
    `${opening}${name} is not the one this run ${seen[0] === began ? 'began with' : 'first found'} on ` +
    `${isSameDay ? momentWords(began.at) : dayWords(when)}: ` +
    (isMoved
      ? `that was ${began.path}, this is ${now.path}`
      : isOlder
        ? 'it was replaced since'
        : `it was replaced ${isSameDay ? `at ${timeWords(since)}` : `on ${dayWords(since)}`}`) +
    `${versions}.`
  );
}

/**
 * The lines on the programs that `definition` lists, by what `run` has of them. `before`: only of those
 * that `run` has seen something new of since. `opening` stands before a line on another file.
 */
export function programLines(
  definition: WorkflowDefinition,
  run: Parameters<typeof contextTextsOf>[0],
  { before, opening }: { before?: Parameters<typeof contextTextsOf>[0]; opening?: string } = {},
): string[] {
  const [texts, had] = [contextTextsOf(run), before && contextTextsOf(before)];
  return programsOf(definition).flatMap(([name]) => {
    const { name: program, seen = [] } = texts?.[name]?.program ?? {};
    if (program === undefined || had?.[name]?.program?.seen.length === seen.length) return [];
    return stateWords(program, seen, opening) ?? [];
  });
}

/** The lines on programs at the start of `run`: only what isn't there. */
export const missingProgramLines = (
  definition: WorkflowDefinition,
  run: Parameters<typeof contextTextsOf>[0],
): string[] =>
  programsOf(definition).flatMap(([name, { program }]) => {
    const seen = contextTextsOf(run)?.[name]?.program?.seen;
    return seen?.length === 1 && seen[0]!.path === undefined ? [notFoundWords(program)] : [];
  });

/**
 * The lines on programs for a run that somebody looks at: `run` with today's look, which is not written.
 * None on a run that can't go on.
 */
export async function programLinesNow(
  definition: WorkflowDefinition,
  run: RunRecord,
  look: LookAtProgram,
  at: Date,
): Promise<string[]> {
  if (programsOf(definition).length === 0) return [];
  if (run.terminal_state && resumeWay(run, definition) === undefined) return [];
  const now = await lookAtPrograms(definition, run, look, at);
  const texts = { ...contextTextsOf(run), ...now };
  return programLines(
    definition,
    { workflow_context_snapshots: texts },
    { opening: 'From here, ' },
  );
}
