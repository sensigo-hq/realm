// project-code.ts — which project code a run is started with, asked once for each run that is created, and
// what is said when that code is older than the project's.
// Core opens no project files: the `realm` program says how, for each registry it builds from a
// project.
import type { CreateRunOptions, RunStore } from '../store/store-interface.js';
import { persistsField } from '../store/store-fidelity.js';
import { deriveRunPhase } from '../engine/eligibility.js';
import { RESUMABLE_PHASES } from '../engine/lifecycle.js';
import { keepsItsCode } from '../types/extension-identity.js';
import type { RunProjectCode, RunRecord } from '../types/run-record.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { entriesHandedTo } from '../engine/input-map.js';
import type { ListedFiles } from '../engine/listed-files.js';
import { programLines, type LookAtProgram } from '../engine/programs.js';
import type { ExtensionRegistry } from './registry.js';

/** Finds the code a workflow's project has now, keeps a copy, and says which one it is. Never throws. */
type KeepProjectCode = (definition: WorkflowDefinition) => Promise<RunProjectCode | undefined>;
const keepers = new WeakMap<ExtensionRegistry, KeepProjectCode>();

/** Says how the code behind `registry` is found and kept. A program's own registry has no keeper. */
export function setProjectCodeKeeper(registry: ExtensionRegistry, keep: KeepProjectCode): void {
  keepers.set(registry, keep);
}

/**
 * Keeps a copy of listed files in Realm's home, unless it is there, and marks it as used. Throws what the
 * disk says. Core only says what the copy is made of.
 */
export type KeepListedFiles = (files: ListedFiles) => Promise<void>;
const filesKeepers = new WeakMap<ExtensionRegistry, KeepListedFiles>();

/** Says how the files a workflow lists are kept. A program's own registry has no keeper. */
export function setListedFilesKeeper(registry: ExtensionRegistry, keep: KeepListedFiles): void {
  filesKeepers.set(registry, keep);
}
export const listedFilesKeeperOf = (
  registry: ExtensionRegistry | undefined,
): KeepListedFiles | undefined => registry && filesKeepers.get(registry);

const programLooks = new WeakMap<ExtensionRegistry, LookAtProgram>();
/** Says how the programs that a workflow lists are looked at. A program's own registry has no look. */
export function setLookAtProgram(registry: ExtensionRegistry, look: LookAtProgram): void {
  programLooks.set(registry, look);
}
export const lookAtProgramOf = (
  registry: ExtensionRegistry | undefined,
): LookAtProgram | undefined => registry && programLooks.get(registry);

/**
 * What a reply says of the programs that the workflow lists: of each that this call found to be another
 * one, or gone; and when one of its steps failed, of each that is not the one the run began with.
 * `before` is the run as the call found it, `after` as it left it.
 */
export function programSentences(
  registry: ExtensionRegistry | undefined,
  definition: WorkflowDefinition,
  before: RunRecord,
  after: RunRecord | undefined,
): string[] {
  if (lookAtProgramOf(registry) === undefined || after === undefined) return [];
  const failed = after.evidence.slice(before.evidence.length).some((e) => e.status === 'error');
  return programLines(definition, after, failed ? {} : { before });
}

/**
 * The part of a create's options that names the project code: `projectCode`, or nothing when the
 * project has none, the registry is a program's own, or the store does not keep the field (then no
 * copy is made either).
 */
export async function projectCodeToStart(
  registry: ExtensionRegistry | undefined,
  store: Pick<RunStore, 'persistedRunRecordFields'>,
  definition: WorkflowDefinition,
): Promise<Pick<CreateRunOptions, 'projectCode'>> {
  if (registry === undefined || !persistsField(store, 'project_code')) return {};
  const projectCode = await keepers.get(registry)?.(definition);
  return projectCode === undefined ? {} : { projectCode };
}

/**
 * Says that the code or the listed files `run` keeps are older than the project's, and names the move;
 * `undefined` when they are not. `inDoor` gives the command in the door's own way, after `To use today's`;
 * `files` are the entries whose copy the step was handed.
 */
export type OldCodeWords = (
  run: RunRecord,
  definition: WorkflowDefinition,
  inDoor: (command: string) => string,
  files: readonly string[],
) => Promise<string | undefined>;
const oldCodeWords = new WeakMap<ExtensionRegistry, OldCodeWords>();

export function setOldCodeWords(registry: ExtensionRegistry, say: OldCodeWords): void {
  oldCodeWords.set(registry, say);
}

/**
 * What a reply says between a step that failed and the ways back: the step ran the older code its run
 * keeps, or was handed the copy of an older script, and would be again. `before` is the run as the call
 * found it, `after` as it left it. Nothing when no step failed on either, when the run can't go on, or when
 * the failure itself names the move.
 */
export async function oldCodeSentence(
  registry: ExtensionRegistry | undefined,
  definition: WorkflowDefinition,
  before: Pick<RunRecord, 'evidence'>,
  after: RunRecord | undefined,
  inDoor: (command: string) => string,
): Promise<string | undefined> {
  if (registry === undefined || after === undefined) return undefined;
  if (after.terminal_state && !RESUMABLE_PHASES.has(deriveRunPhase(after))) return undefined;
  const failed = after.evidence
    .slice(before.evidence.length)
    .filter(({ status, error }) => status === 'error' && !error?.includes('realm run move '));
  const code =
    keepsItsCode(after) &&
    failed.some(
      ({ code_source: s }) => s !== undefined && 'from' in s && s.from.source === 'project',
    );
  const files = failed.flatMap(({ step_id }) => entriesHandedTo(definition.steps[step_id], 'path'));
  if (!code && files.length === 0) return undefined;
  return oldCodeWords.get(registry)?.(after, definition, inDoor, files);
}
