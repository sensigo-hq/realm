// program-lines.ts — what the terminal says of the programs that a workflow lists, by the records that a
// command holds one after another: each change is said once, by the command whose look found it.
import { programLines, type RunRecord, type WorkflowDefinition } from '@sensigo/realm';

export interface ProgramReader {
  /** The lines on what `record` has seen since the last one. The first record gives none. */
  news(record: RunRecord): string[];
  /** All that holds now: a step has just failed. */
  afterFailure(record: RunRecord): string[];
}

export function programReader(definition: WorkflowDefinition, first?: RunRecord): ProgramReader {
  let last = first;
  const read = (record: RunRecord, before?: RunRecord): string[] => {
    last = record;
    return programLines(definition, record, before ? { before } : {}).map((line) => `⚠ ${line}`);
  };
  return {
    news: (record) => {
      if (last !== undefined) return read(record, last);
      last = record;
      return [];
    },
    afterFailure: (record) => read(record),
  };
}
