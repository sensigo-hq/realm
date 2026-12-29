// The files a workflow lists under `workflow_context`: read when a run is started and kept with it, so
// a question, a prompt and a step all have the text of that moment.
import { isUtf8 } from 'node:buffer';
import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { persistsField } from '../store/store-fidelity.js';
import type { CreateRunOptions, RunStore } from '../store/store-interface.js';
import type { StepDefinition, WorkflowDefinition } from '../types/workflow-definition.js';
import type { RunRecord, WorkflowContextSnapshot } from '../types/run-record.js';
import { WorkflowError } from '../types/workflow-error.js';
import { neverWords } from '../workflow/path-reasons.js';
import {
  lookAtProgramOf,
  listedFilesKeeperOf,
  type KeepListedFiles,
} from '../extensions/project-code.js';
import type { ExtensionRegistry } from '../extensions/registry.js';
import { lookAtPrograms } from './programs.js';
import {
  contextTextsOf,
  entriesHandedTo,
  inputPathsOf,
  isTextThere,
  withNewTexts,
} from './input-map.js';
import {
  findListed,
  isCopyThere,
  keptPlaceOf,
  NO_COPY,
  noCopy,
  overLimit,
  readListed,
  textAsListed,
  type FoundFiles,
  type ListedFiles,
} from './listed-files.js';
import { inOneGo, inTurns, type InParts } from './in-turns.js';
import type { Snapshot } from './snapshot.js';

type Texts = Record<string, WorkflowContextSnapshot>;

/**
 * How a workflow uses one of its entries: `text`, in a prompt or a question, or handed to a step;
 * `place`: a step is handed where the run's copy is.
 */
export function usesOf(
  { steps }: WorkflowDefinition,
  name: string,
): { text: boolean; place: boolean } {
  const all = Object.values(steps);
  const entry = name.replace(/\W/g, '\\$&');
  const inTemplate = new RegExp(`workflow\\.context\\.${entry}(\\.raw)?(?![\\w.])`);
  const shown = all.some(({ prompt, gate }) => inTemplate.test(`${prompt} ${gate?.message}`));
  const isHanded = (as: 'raw' | 'path') =>
    all.some((step) => entriesHandedTo(step, as).includes(name));
  return { text: shown || isHanded('raw'), place: isHanded('path') };
}

const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The workflow's `workflow_context` files, or those of `names`, as they are now. One whose place a step
 * is handed has the name of its copy, which is not made here.
 */
function* readTexts(
  definition: WorkflowDefinition,
  loaded_at: string,
  names?: readonly string[],
): InParts<Texts> {
  const texts: Texts = {};
  const found = new Map<string, FoundFiles>();
  for (const [name, { source }] of Object.entries(definition.workflow_context ?? {})) {
    if (source.path === undefined || names?.includes(name) === false) continue;
    texts[name] = { source_path: source.path, content: '', content_hash: '', loaded_at };
    if (!usesOf(definition, name).place) continue;
    try {
      found.set(name, yield* findListed(source.path));
    } catch (err) {
      texts[name].error = wordsOf(err);
    }
  }
  const tooBig = overLimit(found);
  for (const [name, text] of Object.entries(texts)) {
    if (text.error !== undefined) continue;
    const files = found.get(name);
    try {
      if (files !== undefined && tooBig !== undefined) throw tooBig;
      if (files !== undefined) text.kept = (yield* readListed(files)).name;
      if (files === undefined || usesOf(definition, name).text) {
        const read = readFileSync(text.source_path);
        text.content = read.toString('utf-8');
        text.content_hash = crypto.createHash('sha256').update(text.content).digest('hex');
        if (!isUtf8(read)) text.not_text = true;
        // The copy is made of this same reading: a letter is approved and sent.
        else if (files !== undefined) text.kept = textAsListed(text).name;
      }
    } catch (err) {
      const { source_path } = text;
      texts[name] = { source_path, content: '', content_hash: '', loaded_at, error: wordsOf(err) };
    }
  }
  return texts;
}

/**
 * Has the copies made that `texts` name, or marks them as used. An entry whose copy can't be made is
 * given back without it, and with why.
 */
export async function keepCopies(texts: Texts, keep: KeepListedFiles | undefined): Promise<Texts> {
  const kept: Texts = {};
  for (const [name, text] of Object.entries(texts)) {
    const why = text.kept !== undefined ? await makeCopy(text, keep) : undefined;
    const { kept: _, ...without } = text;
    kept[name] = why === undefined ? text : { ...without, error: why };
  }
  return kept;
}

function* readNow(path: string): InParts<ListedFiles> {
  return yield* readListed(yield* findListed(path));
}

/**
 * Makes the copy `entry` names, from the text beside it or from today's files, whichever is the same;
 * answers with why it can't.
 */
async function makeCopy(
  entry: WorkflowContextSnapshot,
  keep: KeepListedFiles | undefined,
): Promise<string | undefined> {
  try {
    if (keep === undefined) throw noCopy("this program can't keep files with a run");
    const own = textAsListed(entry);
    const files = own.name === entry.kept ? own : await inTurns(readNow(entry.source_path));
    if (files.name !== entry.kept) throw noCopy('it was changed while it was read');
    await keep(files);
    return undefined;
  } catch (err) {
    return wordsOf(err);
  }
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
  return inTurns(readTexts(definition, loadedAtInstant.toISOString(), names));
}

/** What a step is handed of the listed files, in the order its `input_map` has it. */
const handedTo = (step: StepDefinition | undefined) =>
  (['raw', 'path'] as const).flatMap((as) =>
    entriesHandedTo(step, as).map((name) => ({ name, as })),
  );

const isProgram = ({ workflow_context }: WorkflowDefinition, name: string): boolean =>
  workflow_context?.[name]?.source.program !== undefined;

/** One sentence for each text or copy that `steps` are handed and `texts` cannot give. */
export function missingTexts(
  definition: WorkflowDefinition,
  texts: Texts,
  steps: readonly string[] = Object.keys(definition.steps),
): string[] {
  return steps.flatMap((step) =>
    handedTo(definition.steps[step]).flatMap(({ name, as }) => {
      if (isProgram(definition, name)) return [];
      const why = whyMissing(name, as, Object.hasOwn(texts, name) ? texts[name] : undefined);
      const what = as === 'raw' ? 'text' : 'place';
      return why === undefined
        ? []
        : [`Step '${step}' is handed the ${what} of '${name}' (workflow_context), but ${why}`];
    }),
  );
}

function whyMissing(
  name: string,
  as: 'raw' | 'path',
  text: WorkflowContextSnapshot | undefined,
): string | undefined {
  if (text === undefined) return 'the workflow lists no such entry';
  const { error, not_text, source_path, kept } = text;
  if (error?.startsWith('ENOENT'))
    return `there is no such file${as === 'path' ? ' or folder' : ''}: ${source_path}`;
  if (error?.startsWith('EISDIR'))
    return as === 'path'
      ? `it is also used as text, in a prompt, a question or with '.raw', and it is a folder: ${source_path}`
      : `it is a folder, which has no text: ${source_path}. Hand over its place: workflow.context.${name}.path`;
  if (error?.startsWith(NO_COPY)) return error;
  if (error !== undefined) return `it can't be read: ${source_path} (${error})`;
  if (as === 'path') return kept === undefined ? 'the run has no copy of it' : undefined;
  if (isTextThere(text)) return undefined;
  return not_text === true
    ? `its file is not text in UTF-8: ${source_path} (save a letter as UTF-8; a PDF or an ` +
        `image can't be handed over as text)`
    : "the run has only a copy of it, which is no longer in Realm's folder";
}

const cannotRead = (missing: readonly string[], then: string): WorkflowError =>
  new WorkflowError(`${missing.join('. ')}. ${then}`, {
    code: 'RESOURCE_FETCH_FAILED',
    category: 'RESOURCE',
    agentAction: 'report_to_user',
    retryable: false,
  });

/**
 * Refuses a workflow file with a step that is handed a text or a copy that can't be had, or that names an
 * entry without `.raw` or `.path` and so would be handed nothing. One `Invalid workflow:` error, one entry
 * for each.
 * `validate --registered` calls it too, with the paths the copy was registered with.
 * @throws WorkflowError (`VALIDATION_WORKFLOW_SCHEMA`) naming every step, entry and file.
 */
export function checkInputTexts(definition: WorkflowDefinition): void {
  const needed = Object.values(definition.steps)
    .flatMap(handedTo)
    .map(({ name }) => name);
  const listed = definition.workflow_context ?? {};
  const unclear = Object.entries(definition.steps).flatMap(([step, def]) =>
    inputPathsOf(def).flatMap(([key, path]) => {
      const name = /^workflow\.context\.(.+)$/.exec(path)?.[1];
      const [, program] = /^(.+?)(?:\.(?:raw|path))?$/.exec(name ?? '') ?? [];
      if (program !== undefined && isProgram(definition, program)) {
        const isOne = { rule: 'is_a_program', name: program } as const;
        return neverWords(`Step '${step}': input_map '${key}'`, path, isOne, 'input_map').text;
      }
      if (name === undefined || /.\.(raw|path)$/.test(name)) return [];
      const cause = Object.hasOwn(listed, name)
        ? ({ rule: 'context_not_raw', fix: `${path}.raw` } as const)
        : ({ rule: 'no_context_entry', name } as const);
      return neverWords(`Step '${step}': input_map '${key}'`, path, cause, 'input_map').text;
    }),
  );
  const texts = inOneGo(readTexts(definition, '', needed));
  const errors = [...unclear, ...missingTexts(definition, texts)];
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
 * The part of a create's options that holds the workflow's texts, read now, its copies made:
 * `workflowContext`, and `refuseNew` when a step is handed one that is not there. Nothing for a workflow
 * that lists no file.
 */
export async function workflowContextToStart(
  store: Pick<RunStore, 'clock' | 'persistedRunRecordFields'>,
  definition: WorkflowDefinition,
  registry: ExtensionRegistry | undefined,
): Promise<Pick<CreateRunOptions, 'workflowContext' | 'refuseNew'>> {
  const isKept = persistsField(store, 'workflow_context_snapshots');
  const texts = await keepCopies(
    await loadWorkflowContext(definition, store.clock.now()),
    isKept ? listedFilesKeeperOf(registry) : undefined,
  );
  const missing = missingTexts(definition, texts);
  const look = isKept && missing.length === 0 ? lookAtProgramOf(registry) : undefined;
  if (look) Object.assign(texts, await lookAtPrograms(definition, {}, look, store.clock.now()));
  return {
    ...(Object.keys(texts).length > 0 && isKept ? { workflowContext: texts } : {}),
    ...(missing.length > 0 ? { refuseNew: cannotRead(missing, 'No run was created.') } : {}),
  };
}

/**
 * Reads the files `definition` lists and `run` has not read: a run started by an earlier Realm or on a
 * store that keeps no texts, and one whose workflow lists more files than the version it began with.
 * Also what `steps` are handed and could not be read before. What the run has already stays: when this
 * version uses the text of an entry of which the run has a copy, or the other way round, it is made of
 * what the run has. The copies are the caller's to make (`keepCopies`).
 */
export async function readNewTexts(
  definition: WorkflowDefinition,
  run: RunRecord,
  steps: readonly string[],
  at: Date,
): Promise<Texts> {
  const texts = contextTextsOf(run) ?? {};
  const fromOwn: Texts = {};
  const needed = steps.flatMap((step) => handedTo(definition.steps[step]).map(({ name }) => name));
  const names = Object.keys(definition.workflow_context ?? {}).filter((name) => {
    const has = Object.hasOwn(texts, name) ? texts[name]! : undefined;
    if (has === undefined || has.program !== undefined) return true;
    const { text, place } = usesOf(definition, name);
    if (place && has.kept === undefined && isTextThere(has))
      fromOwn[name] = { ...has, kept: textAsListed(has).name };
    if (has.kept !== undefined) {
      const own = text && !isTextThere(has) ? textOfCopy(has) : undefined;
      if (own !== undefined) fromOwn[name] = own;
      return false;
    }
    return needed.includes(name) && !isTextThere(has);
  });
  return {
    ...fromOwn,
    ...(names.length > 0 && (await loadWorkflowContext(definition, at, names))),
  };
}

/** `entry` with the text of its copy; `undefined` when that is gone. */
function textOfCopy(entry: WorkflowContextSnapshot): WorkflowContextSnapshot | undefined {
  try {
    const read = readFileSync(keptPlaceOf(entry)!);
    const content = read.toString('utf-8');
    const content_hash = crypto.createHash('sha256').update(content).digest('hex');
    return { ...entry, content, content_hash, ...(isUtf8(read) ? {} : { not_text: true }) };
  } catch {
    return undefined;
  }
}

/**
 * Reads what `run` has not read yet and keeps it. On a store that has no place for it, only the answer
 * has it. When another program read a file at the same moment, its text is the one the run has.
 * `step`: the step about to run, refused here, with nothing written, when a text or a copy it is handed
 * is not there. It looks at the programs the workflow lists too, unless this program only answers a
 * question (`looks`): the one that runs the steps can find others.
 */
export async function keepNewTexts(
  store: RunStore,
  definition: WorkflowDefinition,
  snap: Snapshot,
  registry: ExtensionRegistry | undefined,
  step?: string,
  looks = true,
): Promise<Snapshot> {
  const steps = step === undefined ? [] : [step];
  for (;;) {
    const { record: run } = snap;
    if (run.terminal_state) return snap;
    const { workflow_context_snapshots: began } = run;
    const field = began === undefined ? 'workflow_context_snapshots' : 'workflow_context_added';
    const isKept = persistsField(store, field);
    const keep = isKept ? listedFilesKeeperOf(registry) : undefined;
    const had = contextTextsOf(run) ?? {};
    const read = await keepCopies(
      await readNewTexts(definition, run, steps, store.clock.now()),
      keep,
    );
    const texts = { ...had, ...read };
    const goOn = (text: string): string => `Nothing was run. Run ${run.id} can go on ${text}.`;
    const missing = missingTexts(definition, texts, steps);
    if (missing.length > 0) {
      const isFile = entriesHandedTo(definition.steps[step!], 'path').length === 0;
      throw cannotRead(missing, goOn(isFile ? 'when the file is there' : 'when that is corrected'));
    }
    const lost: Array<{ name: string; why: string }> = [];
    for (const name of steps.flatMap((s) => entriesHandedTo(definition.steps[s], 'path'))) {
      const place = keptPlaceOf(texts[name]!)!;
      if (isCopyThere(texts[name]!) || (await makeCopy(texts[name]!, keep)) === undefined) continue;
      const why = `Step '${step}' is handed the place of '${name}' (workflow_context), but this run's copy of it is no longer in Realm's folder: ${place}`;
      lost.push({ name, why });
    }
    if (lost.length > 0) {
      const take = lost.map(({ name }) => `--take ${name} `).join('');
      throw cannotRead(
        lost.map(({ why }) => why),
        goOn(`with today's: realm run move ${run.id} ${take}--force`),
      );
    }
    // A text the run has is never given up because its copy could not be made.
    const news = Object.entries(read).filter(
      ([name, { error }]) => error === undefined || !isTextThere(had[name]),
    );
    const look = isKept && looks ? lookAtProgramOf(registry) : undefined;
    const programs = look && (await lookAtPrograms(definition, run, look, store.clock.now()));
    const now = withNewTexts(run, { ...Object.fromEntries(news), ...programs });
    if (now === run) return snap;
    if (!isKept) return { ...snap, record: now };
    try {
      return await store.update(now);
    } catch (err) {
      if (!(err instanceof WorkflowError) || err.code !== 'STATE_SNAPSHOT_MISMATCH') throw err;
      snap = await store.get(run.id);
    }
  }
}
