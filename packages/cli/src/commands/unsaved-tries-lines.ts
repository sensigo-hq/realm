// unsaved-tries-lines.ts: what `realm run inspect` says of the tries of an agent step that are not on
// the record (`store.unsavedTries`): which tools each had called, whether each one answered and, under
// `--verbose`, the text of its model requests.
//
// A try's own row can outlive the step it finished, when the program was killed between the step's save
// and the row's removal, and nothing on the record tells it from an earlier try. So the line of a
// finished step never says that these calls are missing from the step's entry.
import {
  formatInstantWords,
  leaseFactOf,
  type RunStore,
  type Snapshot,
  type UnsavedTry,
  evidenceToday,
} from '@sensigo/realm';
import { failureModelTextView, isModelFailureDefault } from '@sensigo/realm/internal';
import { quotedForTerminal } from '../lib/holder-render.js';
import { stripMarks, writerCtx } from '../output/writer.js';
import { modelTextLines } from './model-text-lines.js';

/** A step's or a tool's name: as written, or quoted on one line when it needs an escape. */
function nameText(name: string): string {
  const clean = stripMarks(name);
  const quoted = quotedForTerminal(clean);
  return quoted.slice(1, -1) === clean ? clean : quoted;
}

/** Whether `step` is completed by a later answer: not by the default its failed model call took. */
function finishedLater(read: Snapshot, step: string): boolean {
  const { record } = read;
  if (!record.completed_steps.includes(step)) return false;
  const answers = evidenceToday(record).filter(
    (e) => e.step_id === step && e.kind !== 'gate_response',
  );
  return !isModelFailureDefault(answers.at(-1));
}

/** The try's own line, after its step's name. */
function whatBecameOfIt(read: Snapshot, t: UnsavedTry): string {
  const when = formatInstantWords(t.saved_at, 'past_event', read.at) ?? nameText(t.saved_at);
  const claim = read.record.claims?.[t.step_id];
  if (claim?.lease?.id === t.try_id) {
    const lease = leaseFactOf(read, claim);
    if ('state' in lease && lease.state === 'held') return `: working now, last seen ${when}.`;
    if ('state' in lease && lease.state !== 'not_held')
      return `, last seen ${when}: it can't be told from here whether it still works.`;
  }
  return finishedLater(read, t.step_id)
    ? `, last seen ${when}: an earlier try; the step finished later. Its entry shows the calls of the try that finished.`
    : `, last seen ${when}: did not save its result.`;
}

/**
 * The block for the run in `read`, oldest try first; nothing when the store keeps no tries, or has none
 * of this run. A copy that can't be read is one line.
 */
export async function unsavedTriesLines(
  store: Pick<RunStore, 'unsavedTries'>,
  read: Snapshot,
  verbose: boolean,
): Promise<string[]> {
  if (store.unsavedTries === undefined || store.unsavedTries === null) return [];
  try {
    const tries = await store.unsavedTries.read(read.record.id);
    if (tries.length === 0) return [];
    return [
      'Tries that are not on the record:',
      ...tries.flatMap((t) => [
        `  ${nameText(t.step_id)}${whatBecameOfIt(read, t)}`,
        ...(t.tools.length === 0 ? ['    no tool called'] : []),
        ...t.tools.map(
          (c) =>
            `    ${nameText(c.name)}: ${c.answered ? 'answered' : 'no answer (it may still have run)'}`,
        ),
        ...(verbose ? modelTextLines(failureModelTextView(t), 'try', '    ') : []),
      ]),
    ];
  } catch {
    return [
      `Tries that are not on the record: could not be read. ${writerCtx().cmd('realm db check')} names the damaged row.`,
    ];
  }
}
