// two-projects.ts — the warning that one workflow id is used from two folders. A home keeps one copy per
// id, so a second project's `support` replaces the first's without a word, and both save customers
// under the one name. Two parts, kept apart: the comparison (which folder held this id, which uses it
// now) and the sentences. The last registration still wins; nothing here refuses or changes one.
import { realpathSync } from 'node:fs';
import type { WorkflowDefinition, WorkflowRegistrar } from '@sensigo/realm';

type Registry = Pick<WorkflowRegistrar, 'get'>;

/** One id, the folder its registered copy came from, and the other folder that uses it now. */
interface TwoFolders {
  readonly workflowId: string;
  readonly registered: string;
  readonly now: string;
  /** Whether either copy keeps something under the id for later runs. */
  readonly memory: boolean;
}

/** Whether a workflow uses memory. A step with `recall` needs one with `remember`: the loader refuses
 *  a lookup of a memory no step saves. */
export function usesMemory(definition: Pick<WorkflowDefinition, 'steps'>): boolean {
  return Object.values(definition.steps).some((step) => step.remember !== undefined);
}

/** A folder's real path, or `undefined` when it no longer exists. */
function realFolder(folder: string): string | undefined {
  try {
    return realpathSync(folder);
  } catch {
    return undefined;
  }
}

/**
 * The comparison: the registered copy's folder against `definition`'s, by real path. `undefined` when
 * there is nothing to say: no copy under the id, a copy that cannot be read (what a command does about
 * that copy is its own business), a side with no folder (`create_workflow`), the same folder, or an
 * old folder that is gone (the project was moved).
 */
async function twoFoldersOf(
  registry: Registry,
  definition: WorkflowDefinition,
): Promise<TwoFolders | undefined> {
  const now = definition.source_dir;
  if (now === undefined) return undefined;
  try {
    const copy = await registry.get(definition.id);
    const registered = copy.source_dir;
    if (registered === undefined) return undefined;
    const was = realFolder(registered);
    if (was === undefined || was === realFolder(now)) return undefined;
    const memory = usesMemory(copy) || usesMemory(definition);
    return { workflowId: definition.id, registered, now, memory };
  } catch {
    // Whatever the store holds or answers, a comparison never stops the registration or the run.
    return undefined;
  }
}

const SHARED = 'Both share the memory saved under this name. ';
const REMEDY = 'If these are two projects, give one of them another id.';

/**
 * Registers `definition`, and returns the line to print when that took the id over from another
 * folder. The copy is read before the registration and the line returned after it succeeded, so a
 * registration that fails says nothing about folders.
 */
export async function registerNamingTakeover(
  registry: Registry & Pick<WorkflowRegistrar, 'register'>,
  definition: WorkflowDefinition,
): Promise<string | undefined> {
  const two = await twoFoldersOf(registry, definition);
  await registry.register(definition);
  if (two === undefined) return undefined;
  return (
    `⚠ Workflow '${two.workflowId}' was registered from ${two.registered}. It is now registered ` +
    `from ${two.now}, and runs use this copy. ${two.memory ? SHARED : ''}${REMEDY}`
  );
}

/**
 * The line for a run started straight from a file, which registers nothing but keeps its memory under
 * the same id: only for a workflow that uses memory, when the id is registered from another folder.
 */
export async function fileRunSharesMemoryLine(
  registry: Registry,
  definition: WorkflowDefinition,
): Promise<string | undefined> {
  if (!usesMemory(definition)) return undefined;
  const two = await twoFoldersOf(registry, definition);
  if (two === undefined) return undefined;
  return (
    `⚠ Workflow '${two.workflowId}' is registered from ${two.registered}. This run uses the copy in ` +
    `${two.now}. ${SHARED}${REMEDY}`
  );
}
