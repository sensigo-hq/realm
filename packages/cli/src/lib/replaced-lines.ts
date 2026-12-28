// replaced-lines.ts — #828 unit 3c: the line `realm agent` and `realm workflow run` print for each new
// entry of the run whose code replaced one of Realm's built-ins. One rule for both, as
// `rememberedNothingLines` has: each entry new since the command's first read of the run (its
// position in `evidence`) is judged once. The words are core's one composer's
// (`replacedBuiltInLines`), and one line is never printed twice by one command.
import {
  replacedBuiltInLines,
  replacedBuiltInsOf,
  type RunRecord,
  evidenceToday,
} from '@sensigo/realm';

/**
 * A reader of the records one command reads: given each in turn, it returns the lines for the
 * entries past those it has seen. The first record it is given (or `firstRead`) is the command's
 * first read: its entries count as seen, so it returns no line.
 */
export function replacedBuiltInReader(firstRead?: RunRecord): (record: RunRecord) => string[] {
  const entriesOf = (record: RunRecord): RunRecord['evidence'] =>
    Array.isArray(record.evidence) ? evidenceToday(record) : [];
  let seen = firstRead !== undefined ? entriesOf(firstRead).length : undefined;
  const said = new Set<string>();
  return (record) => {
    const entries = entriesOf(record);
    if (seen === undefined) {
      seen = entries.length;
      return [];
    }
    const lines: string[] = [];
    for (let i = seen; i < entries.length; i += 1) {
      const one = { evidence: [entries[i]!] };
      for (const line of replacedBuiltInLines(one, replacedBuiltInsOf(one.evidence, 0))) {
        if (said.has(line)) continue;
        said.add(line);
        lines.push(line);
      }
    }
    seen = Math.max(seen, entries.length);
    return lines;
  };
}
