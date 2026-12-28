// remembered-lines.ts — gap 3, unit 1b-ii (Words 3): the line `realm agent`, `realm workflow run` and
// `realm run respond` print when a step with `remember:` succeeds or takes an answer but keeps
// nothing. One rule for the three: each entry that is new since the command's first read of the run
// (its position in `evidence`) is judged once, by core's one reader of the stamp.
import {
  controlEscape,
  rememberedNothingLineOf,
  type RunRecord,
  type WorkflowDefinition,
  evidenceToday,
} from '@sensigo/realm';

/** A stored word with every control character written as an escape (as inspect's `warnLine`). */
function escaped(word: string): string {
  // eslint-disable-next-line no-control-regex -- the control characters are what is escaped
  return word.replace(/[\u0000-\u001f\u007f-\u009f]/g, controlEscape);
}

/** A record's entries, or none when it holds no list. */
function entriesOf(record: RunRecord): readonly unknown[] {
  const evidence: unknown = evidenceToday(record);
  return Array.isArray(evidence) ? evidence : [];
}

/**
 * A reader of the records one command reads: given each in turn, it returns the lines for the
 * entries past those it has seen. The first record it is given (or `firstRead`) is the command's
 * first read: its entries count as seen, so it returns no line, and each later entry prints once.
 */
export function rememberedNothingLines(
  definition: Pick<WorkflowDefinition, 'steps'>,
  firstRead?: RunRecord,
): (record: RunRecord) => string[] {
  let seen = firstRead !== undefined ? entriesOf(firstRead).length : undefined;
  return (record) => {
    const entries = entriesOf(record);
    if (seen === undefined) {
      seen = entries.length;
      return [];
    }
    const lines: string[] = [];
    for (let i = seen; i < entries.length; i += 1) {
      const line = rememberedNothingLineOf(entries[i], definition, escaped);
      if (line !== undefined) lines.push(line);
    }
    seen = Math.max(seen, entries.length);
    return lines;
  };
}
