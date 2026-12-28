// The files a workflow lists under `workflow_context`: read when a run is started and kept with it, so
// a question, a prompt and a step all have the text of that moment.
import { isUtf8 } from 'node:buffer';
import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { persistsField } from '../store/store-fidelity.js';
import type { CreateRunOptions, RunStore } from '../store/store-interface.js';
import type { WorkflowDefinition } from '../types/workflow-definition.js';
import type { RunRecord, WorkflowContextSnapshot } from '../types/run-record.js';
import { WorkflowError } from '../types/workflow-error.js';
import { neverWords } from '../workflow/path-reasons.js';
import {
  contextTextsOf,
  inputPathsOf,
  isTextThere,
  textsHandedTo,
  withNewTexts,
} from './input-map.js';
import type { Snapshot } from './snapshot.js';

type Texts = Record<string, WorkflowContextSnapshot>;

/** The workflow's `workflow_context` files, or those of `names`, as they are now. */
function readTexts(
  definition: WorkflowDefinition,
  loaded_at: string,
  names?: readonly string[],
): Texts {
  const texts: Texts = {};
  for (const [name, { source }] of Object.entries(definition.workflow_context ?? {})) {
    if (names !== undefined && !names.includes(name)) continue;
    const text = { source_path: source.path, content: '', content_hash: '', loaded_at };
    try {
      const read = readFileSync(source.path);
      text.content = read.toString('utf-8');
      text.content_hash = crypto.createHash('sha256').update(text.content).digest('hex');
      texts[name] = isUtf8(read) ? text : { ...text, not_text: true };
    } catch (err) {
      texts[name] = { ...text, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return texts;
}

/**
 * Reads the workflow's `workflow_context` entries, or those of `names`. Returns a map of entry name →
 * snapshot. If a file cannot be read, the snapshot records the error and has an empty string as content.
 */
export async function loadWorkflowContext(
  definition: WorkflowDefinition,
  // #715 (b) (A.9): `loaded_at` is an EVENT instant on the store's clock, read by the caller when the
  // files are loaded (the write that records the snapshots folds nothing: `update` stamps its own).
  loadedAtInstant: Date,
  names?: readonly string[],
): Promise<Texts> {
  return readTexts(definition, loadedAtInstant.toISOString(), names);
}

/** One sentence for each text that `steps` hand to their code and `texts` cannot give. */
export function missingTexts(
  definition: WorkflowDefinition,
  texts: Texts,
  steps: readonly string[] = Object.keys(definition.steps),
): string[] {
  return steps.flatMap((step) =>
    textsHandedTo(definition.steps[step]).flatMap((name) => {
      const says = (why: string): string[] => [
        `Step '${step}' is handed the text of '${name}' (workflow_context), but ${why}`,
      ];
      const text = Object.hasOwn(texts, name) ? texts[name] : undefined;
      if (text === undefined) return says('the workflow lists no such entry');
      const { error, not_text, source_path } = text;
      if (error?.startsWith('ENOENT')) return says(`there is no such file: ${source_path}`);
      if (error !== undefined) return says(`it can't be read: ${source_path} (${error})`);
      return not_text === true
        ? says(
            `its file is not text in UTF-8: ${source_path} (save a letter as UTF-8; a PDF or an ` +
              `image can't be handed over as text)`,
          )
        : [];
    }),
  );
}

const cannotRead = (missing: readonly string[], then: string): WorkflowError =>
  new WorkflowError(`${missing.join('. ')}. ${then}`, {
    code: 'RESOURCE_FETCH_FAILED',
    category: 'RESOURCE',
    agentAction: 'report_to_user',
    retryable: false,
  });

/**
 * Refuses a workflow file with a step that is handed a text that is not there, or that names one
 * without `.raw` and so would be handed nothing: one `Invalid workflow:` error, one entry for each. `validate --registered` calls it too, with the paths the copy was
 * registered with.
 * @throws WorkflowError (`VALIDATION_WORKFLOW_SCHEMA`) naming every step, entry and file.
 */
export function checkInputTexts(definition: WorkflowDefinition): void {
  const needed = Object.values(definition.steps).flatMap(textsHandedTo);
  const listed = definition.workflow_context ?? {};
  const notRaw = Object.entries(definition.steps).flatMap(([step, def]) =>
    inputPathsOf(def).flatMap(([key, path]) => {
      const name = /^workflow\.context\.(.+)$/.exec(path)?.[1];
      if (name === undefined || name.endsWith('.raw')) return [];
      const cause = Object.hasOwn(listed, name)
        ? ({ rule: 'context_not_raw', fix: `${path}.raw` } as const)
        : ({ rule: 'no_context_entry', name } as const);
      return neverWords(`Step '${step}': input_map '${key}'`, path, cause, 'input_map').text;
    }),
  );
  const errors = [...notRaw, ...missingTexts(definition, readTexts(definition, '', needed))];
  if (errors.length === 0) return;
  throw new WorkflowError(`Invalid workflow: ${errors.join('; ')}`, {
    errors,
    code: 'VALIDATION_WORKFLOW_SCHEMA',
    category: 'VALIDATION',
    agentAction: 'report_to_user',
    retryable: false,
  });
}

/**
 * The part of a create's options that holds the workflow's texts, read now: `workflowContext`, and
 * `refuseNew` when a step is handed one that is not there. Nothing for a workflow that lists no file.
 */
export async function workflowContextToStart(
  store: Pick<RunStore, 'clock' | 'persistedRunRecordFields'>,
  definition: WorkflowDefinition,
): Promise<Pick<CreateRunOptions, 'workflowContext' | 'refuseNew'>> {
  const texts = await loadWorkflowContext(definition, store.clock.now());
  const missing = missingTexts(definition, texts);
  return {
    ...(Object.keys(texts).length > 0 && persistsField(store, 'workflow_context_snapshots')
      ? { workflowContext: texts }
      : {}),
    ...(missing.length > 0 ? { refuseNew: cannotRead(missing, 'No run was created.') } : {}),
  };
}

/**
 * Reads the files `definition` lists and `run` has not read: a run started by an earlier Realm or on a
 * store that keeps no texts, and one whose workflow lists more files than the version it began with.
 * Also a text that `steps` are handed and that could not be read before. What the run has already stays.
 */
export async function readNewTexts(
  definition: WorkflowDefinition,
  run: RunRecord,
  steps: readonly string[],
  at: Date,
): Promise<Texts> {
  const texts = contextTextsOf(run) ?? {};
  const needed = steps.flatMap((step) => textsHandedTo(definition.steps[step]));
  const names = Object.keys(definition.workflow_context ?? {}).filter(
    (name) => !Object.hasOwn(texts, name) || (needed.includes(name) && !isTextThere(texts[name])),
  );
  return names.length === 0 ? {} : loadWorkflowContext(definition, at, names);
}

/**
 * Reads what `run` has not read yet and keeps it. On a store that has no place for it, only the answer
 * has it. When another program read a file at the same moment, its text is the one the run has.
 * `step`: the step about to run, refused here, with nothing written, when a text it is handed is not
 * there.
 */
export async function keepNewTexts(
  store: RunStore,
  definition: WorkflowDefinition,
  snap: Snapshot,
  step?: string,
): Promise<Snapshot> {
  const steps = step === undefined ? [] : [step];
  for (;;) {
    const { record: run } = snap;
    if (run.terminal_state) return snap;
    const now = withNewTexts(run, await readNewTexts(definition, run, steps, store.clock.now()));
    const missing = missingTexts(definition, contextTextsOf(now) ?? {}, steps);
    if (missing.length > 0) {
      throw cannotRead(missing, `Nothing was run. Run ${run.id} can go on when the file is there.`);
    }
    if (now === run) return snap;
    const { workflow_context_snapshots: began } = run;
    const field = began === undefined ? 'workflow_context_snapshots' : 'workflow_context_added';
    if (!persistsField(store, field)) return { ...snap, record: now };
    try {
      return await store.update(now);
    } catch (err) {
      if (!(err instanceof WorkflowError) || err.code !== 'STATE_SNAPSHOT_MISMATCH') throw err;
      snap = await store.get(run.id);
    }
  }
}
