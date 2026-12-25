// docs-828-u3b.test.ts — #828 unit 3b (prompt feat-828-u3b-replies-say-replacement.md rev 2.1, Words
// 2, 3 and 4): every new sentence about the replies' `replaced_built_ins`, pinned word for word where a
// person reads it, each beside the cells that execute it: the CLI's
// commands/replaced-built-ins-828.test.ts (checks 1–7, on real runs over the built `realm`) and core's
// engine/replaced-built-ins-828.test.ts (check 8 and check 3's library cells). Words 1, the line
// itself, is asserted word for word by every one of those cells (`lineOf`, `hostLine`). Words 3 is
// read where a library user reads it: the published type declarations (the generated library pages
// print declarations without their comments). (a) red when the page no longer holds the sentence word
// for word; (b) prints the sentence.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const TOOLS = 'docs/reference/mcp/tools.md';
const flat = (t: string): string => t.replace(/\s+/g, ' ');
/** A file's text with each comment line's leading `*` dropped, then its spaces made one. */
const text = (page: string): string =>
  flat(readFileSync(join(ROOT, page), 'utf8').replace(/\n\s*\* ?/g, '\n'));

function claim(page: string, sentence: string): void {
  expect(text(page), `${page} no longer says: ${sentence}`).toContain(flat(sentence));
}

describe('#828 unit 3b — the words', () => {
  it('tools.md: the reply field row (Words 2)', () => {
    // Executed by: check 1 (execute_step), check 3 (start_run, advance_run, submit_human_response,
    // the error reply and confirm_required), check 4 (the form path, which present_question answers
    // through) and check 2 (absent with no replacement); "Each also has a line" by the same cells'
    // `lines`; "kind" by check 1's entry.
    claim(
      TOOLS,
      "| `replaced_built_ins` | When a step's code replaced one of Realm's built-ins during the call | One entry per such step: its `step`, the `kind` (`handler` or `adapter`) and the built-in's `name`. Each also has a line in `warnings`. From `execute_step`, `start_run`, `advance_run`, `submit_human_response` and `present_question` (added after version 0.50.0). |",
    );
  });

  it("the library's type declarations: the reply's member and drainFinalizers' (Words 3)", () => {
    // Executed by: core's check 8 and check 3 cells ("once per step, kind and name": two attempts
    // give one entry), check 2 ("absent when there is none"); drainFinalizers' by check 6's four
    // cells.
    claim(
      'packages/core/dist/types/response-envelope.d.ts',
      "Each step whose code replaced one of Realm's built-ins during the call, once per step, kind and name; absent when there is none. Each also has a line in `warnings`.",
    );
    claim(
      'packages/core/dist/engine/execution-loop.d.ts',
      'The same, for the finalizers this drain ran.',
    );
  });

  it('CHANGELOG.md: the new line (Words 4)', () => {
    // Executed by: checks 1–5 (the five tools' replies), check 8 and check 3's core cells (the
    // library's reply), check 6 (drainFinalizers' list; `realm run drain` and the timer print the
    // line) and check 3's `realm run advance` cell.
    claim(
      'CHANGELOG.md',
      "- Every reply of `execute_step`, `start_run`, `advance_run`, `submit_human_response` and `present_question`, and the library's reply to the same calls (`EngineReply`), now says when a step's code replaced one of Realm's built-ins during the call: one `warnings` line per step and the new `replaced_built_ins` list. `drainFinalizers` returns the same list for the finalizers it ran, and `realm run advance`, `realm run drain` and the question-expiry timer print the line. (#828)",
    );
  });
});
