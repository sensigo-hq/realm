// workflow-version.ts — the one name of a workflow text: the hash the registry stores a version under,
// a run names the text it was created from by, and a history entry the text it was made with.
import { createHash } from 'node:crypto';
import type { RunRecord } from '../types/run-record.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import { WorkflowError } from '../types/workflow-error.js';

/** A workflow text with its hash. */
export interface WorkflowVersion {
  readonly hash: string;
  readonly text: string;
}

/** A workflow text's hash: the lowercase hex sha256 of its UTF-8 bytes. `realm db check` recomputes it. */
export function workflowVersionHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * A definition's text and hash: its JSON, keys in their own order. Worked out on every call and never
 * kept, so a definition changed after a first call has another hash.
 */
export function workflowVersionOf(definition: WorkflowDefinition): WorkflowVersion {
  const text = JSON.stringify(definition);
  return { hash: workflowVersionHash(text), text };
}

/**
 * The text a create was given (`CreateRunOptions.definition`), or `undefined` when it was given none.
 * A definition of another workflow than the run's is refused; a store calls this before it reads or
 * writes anything. A definition whose `id` is not text (a file that says `id: 5`, which runs with a
 * warning) counts as none given: the registry holds no text without an id that is text, so the run is
 * created without a `definition`.
 */
export function createdFrom(options: {
  readonly workflowId: string;
  readonly definition?: WorkflowDefinition;
}): WorkflowVersion | undefined {
  const { workflowId, definition } = options;
  if (definition === undefined) return undefined;
  if (definition.id !== workflowId) {
    throw new WorkflowError(
      `The \`definition\` given is workflow '${String(definition.id)}', but the run is of workflow ` +
        `'${workflowId}'. No run was created.`,
      {
        code: 'VALIDATION_OPTION_INVALID',
        category: 'VALIDATION',
        agentAction: 'report_to_user',
        retryable: false,
      },
    );
  }
  return typeof definition.id === 'string' ? workflowVersionOf(definition) : undefined;
}

/** A new run's `definition`, for the text it was created from; nothing for a run created without one. */
export function runDefinitionOf(
  version: WorkflowVersion | undefined,
): Required<Pick<RunRecord, 'definition'>> | Record<string, never> {
  return version === undefined ? {} : { definition: { hash: version.hash, origin: 'start' } };
}
