// run-code.ts — which code the steps of a run run: the project's folder, loaded in this program, or the
// copy the run was started with, in a process of its own, on the Node the run was started with.
import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { WorkflowError } from '@sensigo/realm';
import type { RunProjectCode, RunRecord, WorkflowDefinition } from '@sensigo/realm';
import { realOrSelf } from './extension-identity.js';
import { keptCodeNamed, projectCodeNow, realHome, type KeptCode } from './keep-project-code.js';
import { keptNode, NODE_HERE, otherNodeOf } from './kept-node.js';
import { runsOldCode } from './old-code.js';
import { isNeededBy } from './old-copies.js';
import type { ProjectCode } from './project-code.js';
import type { ValueSet } from '../lib/settings-file.js';

/** What project code is loaded for. With neither `run` nor `starting`: for no run, as `realm.yaml` alone. */
export interface ForRun {
  run?: Pick<
    RunRecord,
    'id' | 'definition' | 'project_code' | 'terminal_state' | 'run_phase' | 'finalizer_ledger'
  >;
  /** A run about to be created: it is started with the code this load finds. */
  starting?: boolean;
  /** Only to say what the run can do: no process is started for it. */
  reading?: boolean;
  /** This program goes on to load code for other runs too. */
  many?: boolean;
  /** What the project's `.env` says; absent when this program has read a file of its own. */
  its?: ValueSet | undefined;
}

/**
 * The name each folder's code had when this program first loaded it; `undefined` when that was not
 * looked at. Node loads a module once, so the folder stays that code in this program, and in those that it
 * starts for the folder's projects.
 */
const firstLoaded = new Map<string, string | undefined>();

/**
 * `kept`: the copy to load; absent: the folder. `said`: what a run being started says of its code.
 * `name`: that of the code loaded, when the run keeps it.
 */
export async function codeForRun(
  definition: WorkflowDefinition,
  projectDir: string | undefined,
  { run, starting = false, many = false, its }: ForRun,
): Promise<{ kept?: KeptCode; said?: RunProjectCode; name?: string }> {
  const root = realOrSelf(resolve(definition.trust_root ?? projectDir ?? '.'));
  // A run that no longer needs its copy runs nothing of it, and the copy may be gone (`old-copies.ts`).
  const isOnTodays = run?.definition?.follows === true || (run !== undefined && !isNeededBy(run));
  const began = isOnTodays ? undefined : run?.project_code;
  const isKept = began?.kept === true;
  if (!starting && !isKept && (firstLoaded.has(root) || !many)) {
    if (!firstLoaded.has(root)) firstLoaded.set(root, undefined);
    return {};
  }
  // Its code runs on that Node also when it hasn't changed: its packages were built for it.
  const node = run === undefined || isOnTodays ? undefined : otherNodeOf(run);
  const { code, said } = await projectCodeNow(definition, projectDir, starting);
  const own = starting && definition.open_runs !== 'follow' ? said : began;
  const name = own?.kept === true ? own.hash : undefined;
  const isLoaded = !firstLoaded.has(root) || firstLoaded.get(root) === name;
  if (name === undefined || (name === code?.name && isLoaded && node === undefined)) {
    if (!firstLoaded.has(root)) firstLoaded.set(root, code?.name);
    return {
      ...(said !== undefined ? { said } : {}),
      ...(name !== undefined ? { name } : {}),
    };
  }
  const found = keptCodeNamed(name);
  const kept = found && { ...found, ...(node !== undefined && { node }) };
  if (kept === undefined || !runsOldCode({ ...kept, ...its })) {
    if (kept?.files.every(({ path }) => existsSync(join(kept.copy, path))) !== true)
      throw codeIsGone(name, root, kept, code, run?.id, node);
    if (node !== undefined && keptNode(realHome(), node) === undefined)
      throw refusedAsGone(
        `${onOtherNode(node)} The Node ${node} that Realm kept for it is no longer in Realm's folder.`,
        `start Realm with Node ${node}, or go on with today's: realm run move ${run!.id}`,
        { project_code_gone: name, node_gone: node },
      );
  }
  return { kept, name, ...(said !== undefined ? { said } : {}) };
}

const onOtherNode = (node: string): string =>
  `This run began on Node ${node}, and Realm runs on Node ${NODE_HERE} here.`;

function codeIsGone(
  name: string,
  root: string,
  kept: KeptCode | undefined,
  code: ProjectCode | undefined,
  run: string | undefined,
  node: string | undefined,
): WorkflowError {
  const gone = `The code this run began with is no longer in Realm's folder (${name.slice(0, 12)})`;
  const details = { project_code_gone: name };
  const move = run !== undefined ? `, or go on with today's: realm run move ${run}` : '';
  if (code?.name === name)
    return node !== undefined
      ? refusedAsGone(
          `${gone}. ${onOtherNode(node)}`,
          `start Realm with Node ${node}${move}`,
          details,
        )
      : refusedAsGone(
          `${gone}, and this program still has older code of the project.`,
          'start this program again',
          details,
        );
  const began = new Map(kept?.files.map(({ path, sha }) => [path, sha]));
  const now = code?.files ?? new Map<string, string>();
  const changed =
    kept === undefined || code === undefined
      ? []
      : [...new Set([...began.keys(), ...now.keys()])].filter((p) => began.get(p) !== now.get(p));
  const more = changed.length > 3 ? ` and ${changed.length - 3} more` : '';
  const named = changed.slice(0, 3).map((path) => `\`${relative(root, path)}\``);
  return refusedAsGone(
    `${gone}, and the project's code has changed since${named.length > 0 ? `: ${named.join(', ')}${more}` : ''}.`,
    "put the project's code back as it was" +
      (node !== undefined ? ` and start Realm with Node ${node}` : '') +
      move,
    details,
  );
}

const refusedAsGone = (
  why: string,
  wayOut: string,
  details: Record<string, string>,
): WorkflowError =>
  new WorkflowError(`${why} Nothing was run and nothing was recorded. To go on, ${wayOut}.`, {
    code: 'RESOURCE_NOT_ACCESSIBLE',
    category: 'RESOURCE',
    agentAction: 'report_to_user',
    retryable: false,
    details,
  });

/**
 * The code a run began with can't be run with the project's own jiti (`jiti-check.ts`): what is said to
 * that run, and with no `run` to one that was about to start in a program that has older code.
 */
export const jitiDoesNotFit = (jiti: string, run: string | undefined): WorkflowError =>
  new WorkflowError(
    run !== undefined
      ? `This run keeps the code it began with, and Realm can't do that with jiti ${jiti}, which this ` +
          `project uses to load TypeScript. Ways out: realm run move ${run} (today's code), or ` +
          `'open_runs: follow' in the workflow file.`
      : `The project's code has changed since this program was started, and Realm can't run the ` +
          `changed code here with jiti ${jiti}, which this project uses to load TypeScript. Start the ` +
          `program again.`,
    {
      code: 'RESOURCE_NOT_ACCESSIBLE',
      category: 'RESOURCE',
      agentAction: 'report_to_user',
      retryable: false,
      details: { project_code_jiti: jiti },
    },
  );

/** The refusal of a run whose code is gone, or can't be run: nothing is recorded for it. */
export const isCodeRefused = (err: unknown): boolean =>
  err instanceof WorkflowError &&
  ('project_code_gone' in err.details || 'project_code_jiti' in err.details);

/** What a command prints when a run's code could not be loaded. */
export const notLoadedLine = (err: unknown): string =>
  (isCodeRefused(err) ? '' : 'Error loading extensions: ') +
  (err instanceof Error ? err.message : String(err));
