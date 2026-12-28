// code-change.ts — a run's project code beside today's: which files differ, what Realm says of it, and
// what `realm run move` does: which code the run gets, or why it can't have today's. Nothing is written
// here.
import { relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  deriveRunPhase,
  keepsItsCode,
  withFullStop,
  type OldCodeWords,
  type RunProjectCode,
  type RunRecord,
} from '@sensigo/realm';
import type { WorkflowDefinition } from '@sensigo/realm';
import { codeKeptWords } from '../lib/run-version.js';
import { writerCtx } from '../output/writer.js';
import { isNeededBy } from './old-copies.js';
import { keptCodeNamed, projectCodeNow, type KeptCode } from './keep-project-code.js';
import { packageOf, type ProjectCode } from './project-code.js';

export interface CodeChange {
  /** The lines of the preview. */
  lines: string[];
  /** What the run names from then on; absent: its code stays as it is. */
  brings?: { to?: RunProjectCode };
  /** Today's code: the move makes its copy first. */
  code?: ProjectCode;
  /** The run keeps a copy, and that is today's code. */
  isTodays?: true;
  /** Why the run can't have today's code: it keeps a good copy, which is not given up for nothing. */
  refused?: string;
}

export const cannotKeep = (why: string): string =>
  `Today's code of the project can't be kept: ${withFullStop(why)} The run keeps the code it has, ` +
  'and nothing was changed.';

/** Judges the code of runs that move to `target`; a project's code of today is worked out once. */
export function codeChanges(
  target: WorkflowDefinition,
): (run: RunRecord, isOnTarget: boolean) => Promise<CodeChange> {
  const todays = new Map<string, ReturnType<typeof projectCodeNow>>();
  return async (run, isOnTarget) => {
    const began = run.project_code;
    // On the version already, and without a copy, it uses the folder's code as it is.
    if (isOnTarget && began?.kept !== true) return { lines: [] };
    const kept = began?.kept === true ? keptCodeNamed(began.hash) : undefined;
    const folder = target.trust_root ?? kept?.root;
    if (folder === undefined) return { lines: [] };
    if (!todays.has(folder)) todays.set(folder, projectCodeNow(target, folder, false));
    const { code, said, why } = await todays.get(folder)!;
    if (isDeepStrictEqual(said, began))
      return { lines: [], ...(began?.kept === true ? { isTodays: true } : {}) };
    const brings = said !== undefined ? { to: said } : {};
    const change = { brings, ...(code !== undefined ? { code } : {}) };
    if (began?.kept !== true) return { lines: [], ...change };
    if (why !== undefined) return { lines: [], refused: cannotKeep(why) };
    const lines =
      kept === undefined
        ? [
            "  Its old code is no longer in Realm's folder, so the files can't be compared. It goes on with today's.",
          ]
        : said?.kept === false
          ? [
              "  Today's code is over the limit (50,000 files or 500 MB), so no copy is kept: from now on this run uses the code in the folder on that day.",
            ]
          : differences(run, kept, code);
    return { lines, ...change };
  };
}

interface Differences {
  /** Files, by their paths from the project's folder. */
  changed: string[];
  new: string[];
  gone: string[];
  packages: string[];
}

/** What of today's code differs from the copy's. */
function whatDiffers(kept: KeptCode, now: ProjectCode | undefined): Differences {
  const parts = (
    root: string,
    files: Iterable<readonly [string, string]>,
    links: Iterable<readonly [string, string]>,
    uses: unknown,
  ): Map<string, string> =>
    new Map([
      ...[...files].map(([path, sha]) => [relative(root, path), sha] as const),
      ...[...links].map(([link, to]) => [relative(root, link), relative(root, to)] as const),
      ['realm.yaml', JSON.stringify(uses)] as const,
    ]);
  const before = parts(
    kept.root,
    kept.files.map(({ path, sha }) => [path, sha]),
    kept.links,
    kept.uses,
  );
  const after = parts(now?.root ?? kept.root, now?.files ?? [], now?.links ?? [], now?.uses ?? {});
  const differ = [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path))
    .sort();
  const own = differ.filter((path) => !path.includes('node_modules/'));
  const packages = differ
    .filter((path) => path.includes('node_modules/'))
    .map((path) => packageOf(path.slice(path.lastIndexOf('node_modules/') + 13)));
  return {
    changed: own.filter((path) => before.has(path) && after.has(path)),
    new: own.filter((path) => !before.has(path)),
    gone: own.filter((path) => !after.has(path)),
    packages: [...new Set(packages)].sort(),
  };
}

/** The differences as the preview of a move lists them. */
function differences(run: RunRecord, kept: KeptCode, now: ProjectCode | undefined): string[] {
  const lines = Object.entries(whatDiffers(kept, now)).flatMap(
    ([title, names]: [string, string[]]) => {
      const more = names.length > 10 ? ` and ${names.length - 10} more` : '';
      return names.length > 0 ? [`    ${title}: ${names.slice(0, 10).join(', ')}${more}`] : [];
    },
  );
  const opening = `  Its code was kept on ${codeKeptWords(run)}. Today's is`;
  return lines.length === 0
    ? [`${opening} the same, in ${now?.root ?? kept.root}.`]
    : [`${opening} different:`, ...lines];
}

/**
 * The code a run keeps, beside its project's of today: `files`, what differs, empty when that is not
 * known (the copy is gone, or today's code is over the limit); absent when nothing does. `undefined` when
 * today's can't be read, or no folder is known.
 */
export async function keptBesideTodays(
  run: Pick<RunRecord, 'project_code'>,
  definition: WorkflowDefinition,
  projectDir?: string,
): Promise<{ isGone: boolean; files?: string[] } | undefined> {
  const began = run.project_code;
  const kept = began?.kept === true ? keptCodeNamed(began.hash) : undefined;
  const { code, said, why } = await projectCodeNow(definition, projectDir ?? kept?.root, false);
  if (why !== undefined || said === undefined) return undefined;
  const isGone = kept === undefined;
  if (isDeepStrictEqual(said, began)) return { isGone };
  if (kept === undefined || code === undefined) return { isGone, files: [] };
  const files = Object.values(whatDiffers(kept, code)).flat();
  return { isGone, ...(files.length > 0 ? { files } : {}) };
}

/** What registering a workflow says of its project's code, and which of its runs keep older code. */
export async function codeAtRegistering(definition: WorkflowDefinition): Promise<{
  lines: string[];
  isOnOldCode?: (run: Pick<RunRecord, 'project_code' | 'definition'>) => boolean;
}> {
  const { code, said, why, tooBig } = await projectCodeNow(definition, undefined, false, true);
  if (said === undefined || why !== undefined) return { lines: [] };
  const lines: string[] = [];
  if (tooBig !== undefined && definition.open_runs !== 'follow') {
    const { limit, most } = tooBig;
    const where =
      most === undefined
        ? ''
        : most.ofAll
          ? ` (the biggest folder: ${most.folder})`
          : ` (most of what was counted is in ${most.folder})`;
    lines.push(
      `The code of ${definition.id} is not kept: it is over the limit of ${limit}${where}. Its open runs ` +
        `will use the code in the folder on that day.`,
    );
  }
  const places = code?.namedAsItRuns.map((p) => `${relative(code.root, p.file)}:${p.line}`) ?? [];
  if (places.length > 0 && definition.open_runs !== 'follow') {
    lines.push(
      `Loads files whose names are only known while it runs${filesWords(places)}. Files in the project's ` +
        `folder are kept with a run; one outside it is used as it is on that day.`,
    );
  }
  const older = new Map<string, boolean>();
  const isOnOldCode = (run: Pick<RunRecord, 'project_code' | 'definition'>): boolean => {
    const began = run.project_code;
    if (began?.kept !== true || !keepsItsCode(run) || began.hash === code?.name) return false;
    const known = older.get(began.hash);
    if (known !== undefined) return known;
    const kept = keptCodeNamed(began.hash);
    const isOlder =
      kept === undefined ||
      code === undefined ||
      Object.values(whatDiffers(kept, code)).flat().length > 0;
    older.set(began.hash, isOlder);
    return isOlder;
  };
  return { lines, isOnOldCode };
}

/** The `Code:` line of `realm run inspect`; `undefined` for a run that names no code of its own. */
export async function runCodeLine(
  run: RunRecord,
  definition: WorkflowDefinition | undefined,
): Promise<string | undefined> {
  const began = run.project_code;
  if (began === undefined || run.definition?.follows === true) return undefined;
  const canGoOn = isNeededBy({ ...run, run_phase: deriveRunPhase(run) });
  if (!began.kept) {
    const why =
      began.why === 'too_big'
        ? 'over the limit of 50,000 files or 500 MB'
        : 'it could not be copied';
    return `Code: not kept (${why}): it ${canGoOn ? 'uses' : 'used'} the project's code of the day.`;
  }
  const when = codeKeptWords(run);
  if (!canGoOn) return `Code: the project's code of ${when}.`;
  const beside = definition && (await keptBesideTodays(run, definition));
  const isGone = keptCodeNamed(began.hash) === undefined;
  const now =
    beside === undefined || (isGone && beside.files === undefined)
      ? ''
      : beside.files === undefined
        ? " The project's code is still the same."
        : (isGone ? '' : ` The project's code has changed since${filesWords(beside.files)}.`) +
          ` ${writerCtx().cmd(`realm run move ${run.id}`)} shows what it would change.`;
  return `Code: kept on ${when}${isGone ? ", and no longer in Realm's folder" : ''}.${now}`;
}

/** Up to three of the files that differ: `: pay.ts, bank.ts, tax.ts and 4 more`. */
export const filesWords = (files: string[], quote = ''): string =>
  files.length === 0
    ? ''
    : `: ${files
        .slice(0, 3)
        .map((f) => quote + f + quote)
        .join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;

/** The one maker of what is said when a run goes on with code that the project has changed since. */
export const oldCodeWords =
  (projectDir?: string): OldCodeWords =>
  async (run, definition, inDoor) => {
    const beside = await keptBesideTodays(run, definition, projectDir);
    if (beside?.files === undefined) return undefined;
    const kept = `kept on ${codeKeptWords(run)}`;
    return (
      (beside.isGone
        ? `The code this run ${kept} is no longer in Realm's folder.`
        : `This run uses the code ${kept}. The project's code has changed since${filesWords(beside.files, '`')}.`) +
      ` To use today's${inDoor(`realm run move ${run.id} --force`)}`
    );
  };
