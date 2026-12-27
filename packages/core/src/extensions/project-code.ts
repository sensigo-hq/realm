// project-code.ts — which project code a run is started with, asked once for each run that is created.
// Core opens no project files: the `realm` program says how, for each registry it builds from a
// project.
import type { CreateRunOptions, RunStore } from '../store/store-interface.js';
import { persistsField } from '../store/store-fidelity.js';
import type { RunProjectCode } from '../types/run-record.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import type { ExtensionRegistry } from './registry.js';

/** Finds the code a workflow's project has now, keeps a copy, and says which one it is. Never throws. */
type KeepProjectCode = (definition: WorkflowDefinition) => Promise<RunProjectCode | undefined>;
const keepers = new WeakMap<ExtensionRegistry, KeepProjectCode>();

/** Says how the code behind `registry` is found and kept. A program's own registry has no keeper. */
export function setProjectCodeKeeper(registry: ExtensionRegistry, keep: KeepProjectCode): void {
  keepers.set(registry, keep);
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
