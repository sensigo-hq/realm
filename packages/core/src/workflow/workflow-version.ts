// workflow-version.ts — the one name of a workflow text: the hash the registry stores a version under,
// a run names the text it is held to by, and a history entry the text it was made with.
import { createHash } from 'node:crypto';
import type { RunRecord } from '../types/run-record.js';
import type { SettlementDelta } from '../types/settlement.js';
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
 * The command that brings `run` to its workflow's newest version, or `undefined` for a run that takes
 * the newest anyway. `read` is the definition the caller judges the run by: another text than the one
 * the run names means the store does not have that one.
 */
export function moveCommandOf(
  run: Pick<RunRecord, 'id' | 'definition'>,
  read: WorkflowDefinition,
): string | undefined {
  const held = heldVersionHash(run);
  return held !== undefined && workflowVersionOf(read).hash === held
    ? `realm run move ${run.id} --force`
    : undefined;
}

/**
 * The hash of the version a run stays on, or `undefined` for a run that stays on none: one without a
 * `definition`, and one that follows the newest version (`open_runs: follow`). Whether the store has
 * that text is the reader's to ask.
 */
export function heldVersionHash(run: Pick<RunRecord, 'definition'>): string | undefined {
  return run.definition?.follows === true ? undefined : run.definition?.hash;
}

/** What a workflow's text says of its runs, read once: when a run starts or is first held. */
const followsOf = (definition: WorkflowDefinition): { follows: true } | Record<string, never> =>
  definition.open_runs === 'follow' ? { follows: true } : {};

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
}): (WorkflowVersion & { readonly follows?: true }) | undefined {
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
  return typeof definition.id === 'string'
    ? { ...workflowVersionOf(definition), ...followsOf(definition) }
    : undefined;
}

/**
 * What a claim or a settlement writes with its change so that a run stays on one version of its
 * workflow, or `undefined` when there is nothing to write. A store calls it inside its lock, after its
 * one reading (`at`) and before `findEligibleSteps` or `applySettlement`, with the run as stored and
 * the definition the call brought.
 *
 * A held run (its `definition` names a text the store has) takes that text only: another is refused
 * with `STATE_WORKFLOW_VERSION_MISMATCH`, and the store writes nothing. The definition is hashed as it
 * was passed, so a copy a program changed is another text. A run that is not held is held from this
 * write on: the store writes the returned `definition` with the change, and keeps `version`'s text if
 * it keeps texts. A definition of another workflow than the run's, or one whose `id` is not text,
 * holds nothing.
 *
 * A run that follows the newest version (`definition.follows`) takes any, and nothing is written.
 *
 * `change` is the kind of the settlement (a claim has none). `move_run` is the one that may bring
 * another version than the run is held to: the run is held to that one from this write on.
 *
 * `hasText` says whether the store has the text a run names. A store that keeps no texts leaves it out,
 * and every run with a `definition` is held. Added after version 0.51.0.
 * @public
 */
export function holdWorkflowVersion(
  run: Pick<RunRecord, 'id' | 'workflow_id' | 'definition'>,
  definition: WorkflowDefinition | undefined,
  options: {
    readonly at: Date;
    readonly hasText?: (hash: string) => boolean;
    readonly change?: SettlementDelta['kind'];
  },
):
  | {
      readonly hash: string;
      readonly text: string;
      readonly definition: NonNullable<RunRecord['definition']>;
    }
  | undefined {
  if (definition === undefined || run.definition?.follows === true) return undefined;
  const version = workflowVersionOf(definition);
  const held = run.definition;
  if (held !== undefined && (options.hasText?.(held.hash) ?? true)) {
    if (held.hash === version.hash) return undefined;
    if (options.change !== 'move_run')
      throw new WorkflowError(
        `Run ${run.id} is held to one version of workflow '${run.workflow_id}', and this call brought ` +
          "another one. Nothing was written. A program reads the run's own version with getWorkflowForRun.",
        {
          code: 'STATE_WORKFLOW_VERSION_MISMATCH',
          category: 'STATE',
          agentAction: 'report_to_user',
          retryable: false,
          details: { runId: run.id, held: held.hash, brought: version.hash },
        },
      );
  }
  // The registry keeps a text under its own `id`, so one of another workflow could not be read back.
  if (typeof definition.id !== 'string' || definition.id !== run.workflow_id) return undefined;
  return {
    ...version,
    // The text the run already names, brought by a program: only the text was missing here.
    definition:
      held?.hash === version.hash
        ? held
        : {
            hash: version.hash,
            origin: options.change === 'move_run' ? 'move' : 'first_use',
            at: options.at.toISOString(),
            ...(options.change === 'move_run' ? {} : followsOf(definition)),
          },
  };
}

/** A new run's `definition`, for the text it was created from; nothing for a run created without one. */
export function runDefinitionOf(
  version: ReturnType<typeof createdFrom>,
): Required<Pick<RunRecord, 'definition'>> | Record<string, never> {
  if (version === undefined) return {};
  const follows = version.follows === true ? { follows: true as const } : {};
  return { definition: { hash: version.hash, origin: 'start', ...follows } };
}
