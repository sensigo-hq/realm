// docs-828-u3aii.test.ts — #828 unit 3a-ii (prompt feat-828-u3a-ii-run-state-code-source.md rev 2.3,
// Words 1, 2, 4, 5 and 6): every new sentence about `get_run_state`'s `code_source`, pinned word for
// word where a person reads it, each beside the cells that execute it: the CLI's
// commands/run-state-code-source-828.test.ts (checks 1–6, on real runs over `realm mcp`) and this
// package's tools/run-state-code-source-withheld-828.test.ts (check 7). Words 3 (the failure-text row)
// is pinned and executed by failure-text-iv-b1.test.ts's `failures[].message` cell, which holds every
// key beside the message equal under `hidden` and `shown`. (a) red when the page no longer holds the
// sentence word for word; (b) prints the sentence.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const RUN_STATE = 'docs/reference/mcp/run-state-and-health.md';
const flat = (t: string): string => t.replace(/\s+/g, ' ');
const text = (page: string): string => flat(readFileSync(join(ROOT, page), 'utf8'));

function claim(page: string, sentence: string): void {
  expect(text(page), `${page} no longer says: ${sentence}`).toContain(flat(sentence));
}

describe('#828 unit 3a-ii — the words', () => {
  it('run-state-and-health.md: the attempts row (Words 1)', () => {
    // Executed by: check 1 (`{ "source": … }`, the module's form with `replaces_built_in`); checks 3,
    // 4 and 5 (`{ "absent_cause": … }`: `definition_unavailable` for another version and for a run
    // whose workflow no home holds, `predates_code_source`, `not_a_code_step`); check 3's same-number
    // cell (a workflow registered again under the run's version counts as the run's own).
    claim(
      RUN_STATE,
      '| `code_source` | Which code Realm chose for the attempt: `{ "source": … }`, the [`StepCodeSource`](../library/read-a-runs-record.md#stepcodesource) its evidence entry records (its `kind` and `name`, `from` (where the code came from), and `replaces_built_in` when it replaced one of Realm\'s built-ins; or `absent` when no code was chosen). When the entry does not record it, `{ "absent_cause": … }` says why, as [`codeSourceOf`](../library/read-a-runs-record.md#codesourceof) reads it. `definition_unavailable` there means the run\'s own version of its workflow could not be read: the version registered now is another, or no workflow could be read. A workflow registered again under the same version number counts as the run\'s own. Added after version 0.50.0. |',
    );
  });

  it('run-state-and-health.md: the failures row (Words 2)', () => {
    // Executed by: check 2 (a failure with its entry carries its last attempt's member; the
    // `entry_not_found` arm carries none) and check 4 (the same with and without include_steps).
    claim(
      RUN_STATE,
      'Each one that has its evidence entry also carries `code_source`, as an attempt does (added after version 0.50.0).',
    );
  });

  it('run-state-and-health.md: the consumer row (Words 4)', () => {
    // The lists are open in the published schema: run-state-schema.test.ts (b) and (c).
    claim(
      RUN_STATE,
      "| A code source's `kind`, `from.source` or `via` | Treat the code as not Realm's own. |",
    );
  });

  it('run-state-and-health.md: the schema section (Words 5)', () => {
    // Executed by: check 7 (`replaces_built_in` arrives as `‹boolean›`, and the reply fits).
    claim(
      RUN_STATE,
      "When Realm withholds values (the receipt's `values` is `withheld`), a number or true/false inside `steps`, a failure's `code_source` or a failed drive's cost (`drive_failure_costs[].cost`) can arrive as its shape, a string such as `‹number›`; the schema allows it.",
    );
  });

  it('CHANGELOG.md: the new line and 2c’s changed clause (Words 6)', () => {
    // Executed by: checks 1 and 2 (the attempts and the failures carry it) and checks 3–5 (why not).
    claim(
      'CHANGELOG.md',
      "- `get_run_state`'s attempts and failures carry `code_source` (beta): which code Realm chose for the attempt, or why the record does not say (#828).",
    );
    claim(
      'CHANGELOG.md',
      "`realm run export` and a library reply's `evidence` entries carry it; `get_run_state` carries it, and the other MCP replies show it in a warning line in a later release (#828).",
    );
  });
});
