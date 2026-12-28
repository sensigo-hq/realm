// replaced-built-ins.ts — #828 unit 3b: which steps' code replaced one of Realm's built-ins during one
// call, read from the run's record (design (B)), and the one `warnings` line per such step.
//
// The list is judged on the record, never gathered while the steps run: the entries the run gained
// in the call's window (from the call's own first read to the record the reply is judged on) whose
// code source says `replaces_built_in: true`, whoever wrote them. Evidence is only appended during a
// call (R8), so the window is a position in the record's `evidence`.
import type { EvidenceSnapshot, RunRecord } from '../types/run-record.js';
import type { StepCodeSource } from '../types/code-source.js';
import { codeSourceOf } from './code-source.js';
import { codeSourcePhrase } from './code-source-words.js';
import { evidenceToday } from './step-name.js';

/** One step whose code replaced a built-in: the step, the built-in's kind and its name. */
export interface ReplacedBuiltIn {
  step: string;
  kind: StepCodeSource['kind'];
  name: string;
}

/** The step, kind and name `entry` says replaced a built-in, or `undefined`. Keyed on the recorded
 *  flag, as `codeSourceOf` reads it — never on whether a phrase is returned (Realm's catalog code
 *  and project code under a name no built-in has get a phrase too). */
function replacedBy(entry: EvidenceSnapshot): ReplacedBuiltIn | undefined {
  const read = codeSourceOf(entry, undefined);
  if (!('source' in read)) return undefined;
  const { source } = read;
  if ('absent' in source || source.replaces_built_in !== true) return undefined;
  return { step: entry.step_id, kind: source.kind, name: source.name };
}

const sameStep = (a: ReplacedBuiltIn, b: ReplacedBuiltIn): boolean =>
  a.step === b.step && a.kind === b.kind && a.name === b.name;

/**
 * The steps whose code replaced a built-in among `evidence` from index `from` on: one per step, kind
 * and name, in the order of their first entry. A finalizer's entry counts like an attempt's.
 */
export function replacedBuiltInsOf(
  evidence: readonly EvidenceSnapshot[],
  from: number,
): ReplacedBuiltIn[] {
  const list: ReplacedBuiltIn[] = [];
  for (const entry of evidence.slice(from)) {
    const replaced = replacedBy(entry);
    if (replaced !== undefined && !list.some((r) => sameStep(r, replaced))) list.push(replaced);
  }
  return list;
}

/** What opens the line for `step`: the one place its words start, for the composer and the picker. */
const lineOpening = (step: string): string => `Step '${step}' was served by `;

/**
 * One `warnings` line per member of `list`, in its order: `Step '<step>' was served by <phrase>.`,
 * where `<phrase>` is `codeSourcePhrase` of the latest entry of `run` that says that step's code
 * replaced that built-in. A member with no such entry, or whose phrase is empty, gets no line.
 */
export function replacedBuiltInLines(
  run: Pick<RunRecord, 'evidence' | 'moves'>,
  list: readonly ReplacedBuiltIn[],
): string[] {
  return list.flatMap((member) => {
    const entry = evidenceToday(run)
      .filter((e) => {
        const replaced = replacedBy(e);
        return replaced !== undefined && sameStep(replaced, member);
      })
      .at(-1);
    const phrase =
      entry !== undefined ? codeSourcePhrase(codeSourceOf(entry, undefined)) : undefined;
    return phrase === undefined ? [] : [`${lineOpening(member.step)}${phrase}.`];
  });
}

/**
 * The lines of `warnings` that `replacedBuiltInLines` composed for `list`, in their order: for a
 * composer that rebuilds a reply and carries only these lines (start_run's capability-block
 * hand-back, the held-back reply).
 */
export function replacedBuiltInLinesIn(
  warnings: readonly string[],
  list: readonly ReplacedBuiltIn[] | undefined,
): string[] {
  if (list === undefined || list.length === 0) return [];
  return warnings.filter(
    (line) => line.endsWith('.') && list.some((r) => line.startsWith(lineOpening(r.step))),
  );
}

/**
 * Two calls' lists as one: one entry per step, kind and name, `first`'s entries first. For a tool call
 * that runs two engine calls (a question shown as a form, then its answer).
 */
export function joinReplacedBuiltIns(
  first: readonly ReplacedBuiltIn[] | undefined,
  second: readonly ReplacedBuiltIn[] | undefined,
): ReplacedBuiltIn[] {
  const joined: ReplacedBuiltIn[] = [...(first ?? [])];
  for (const r of second ?? []) if (!joined.some((j) => sameStep(j, r))) joined.push(r);
  return joined;
}
