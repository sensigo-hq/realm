// code-change.ts — what `realm run move` does with a run's project code: which code the run gets, which
// files differ from the copy it keeps, and why it can't have today's. Nothing is written here.
import { relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { withFullStop, type RunProjectCode, type RunRecord } from '@sensigo/realm';
import type { WorkflowDefinition } from '@sensigo/realm';
import { codeKeptWords } from '../lib/run-version.js';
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

/** Which files of today's code differ from the copy's, by their paths from the project's folder. */
function differences(run: RunRecord, kept: KeptCode, now: ProjectCode | undefined): string[] {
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
  const line = (title: string, names: string[]): string[] => {
    const more = names.length > 10 ? ` and ${names.length - 10} more` : '';
    return names.length > 0 ? [`    ${title}: ${names.slice(0, 10).join(', ')}${more}`] : [];
  };
  const opening = `  Its code was kept on ${codeKeptWords(run)}. Today's is`;
  if (differ.length === 0) return [`${opening} the same, in ${now?.root ?? kept.root}.`];
  return [
    `${opening} different:`,
    ...line(
      'changed',
      own.filter((path) => before.has(path) && after.has(path)),
    ),
    ...line(
      'new',
      own.filter((path) => !before.has(path)),
    ),
    ...line(
      'gone',
      own.filter((path) => !after.has(path)),
    ),
    ...line('packages', [...new Set(packages)].sort()),
  ];
}
