// workflow-holder.ts — a workflow id held by a named project. A later Realm (0.53.0) lets a project
// name itself in realm.yaml, and stores that name on the registered copies of its workflows, as
// `project_holder: { name }` at the copy's top level. This version writes no such holder. It keeps one
// it finds, and refuses the id to everyone but the folder the held copy came from, so a project still on
// this version can't take over a named project's workflow, with its open runs and saved memory. The key
// is not `project`: Realm 0.50.0 stored a block of that name typed in a workflow file.
import { realpathSync } from 'node:fs';
import { WorkflowError, type WorkflowDefinition } from '@sensigo/realm';

/** What the rule reads of the definition at hand. */
type AtHand = Pick<WorkflowDefinition, 'id' | 'source_dir'>;

/** A folder's real path, or `undefined` when there is none. */
function realFolder(folder: unknown): string | undefined {
  try {
    return typeof folder === 'string' ? realpathSync(folder) : undefined;
  } catch {
    return undefined;
  }
}

/** The stored copy as an object, read from its text whatever its format; `{}` when it is not one. */
function fieldsOf(stored: unknown): Readonly<Record<string, unknown>> {
  try {
    return (JSON.parse(String(stored)) ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * The rule, for the text of the id's current copy (`undefined` when nothing is registered): returns the
 * stored `project_holder` when a named project holds the id and `definition` comes from the folder that
 * copy came from, `undefined` when nobody holds it, and otherwise throws `STATE_WORKFLOW_HELD`. A
 * `project_holder` that is plain text, or has no text `name`, holds nothing.
 */
export function holderKept(stored: unknown, definition: AtHand): object | undefined {
  const copy = fieldsOf(stored);
  const holder = copy['project_holder'] as { readonly name?: unknown } | null | undefined;
  const name = holder?.name;
  if (typeof name !== 'string') return undefined;
  const registered = realFolder(copy['source_dir']);
  if (registered !== undefined && registered === realFolder(definition.source_dir)) {
    return holder as object;
  }
  // The project's folder, not the workflow's own subfolder of it: that is where its files belong.
  const folder = String(copy['trust_root'] ?? copy['source_dir']);
  throw new WorkflowError(
    `'${definition.id}' belongs to project ${name} (${folder}), which needs a newer Realm. Update ` +
      'Realm in this project, then give it a name in realm.yaml. If this is an older release of ' +
      `${name}, put its files in ${folder}.`,
    {
      code: 'STATE_WORKFLOW_HELD',
      category: 'STATE',
      agentAction: 'report_to_user',
      retryable: false,
      details: { workflowId: definition.id, project: name, folder },
    },
  );
}

/**
 * The text `register` stores: the definition, with the holder the current copy already has. A
 * `project_holder` that comes with the definition is never stored: typed in a workflow file, it would
 * make the workflow look held.
 */
export function textToStore(definition: WorkflowDefinition, stored: unknown): string {
  const holder = holderKept(stored, definition);
  const { project_holder: _typed, ...own } = definition as WorkflowDefinition & {
    project_holder?: unknown;
  };
  return JSON.stringify(holder === undefined ? own : { ...own, project_holder: holder });
}
