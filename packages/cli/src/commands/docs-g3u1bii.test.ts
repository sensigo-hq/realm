// docs-g3u1bii.test.ts — gap 3, unit 1b-ii, check 9: every new sentence that says what the views and
// the drivers show about `remember:`, pinned word for word where a person reads it, each beside the
// cells that execute it: core's engine/remembered-view-g3u1bii.test.ts (the view, checks 1–5),
// mcp-server's tools/get-run-state-remembered-g3u1bii.test.ts (the wire, check 6), this package's
// commands/inspect-remembered-g3u1bii.test.ts (inspect, check 7), agent/remembered-agent-g3u1bii and
// commands/remembered-drivers-g3u1bii (the three commands' line, check 8). (a) red when the page no
// longer holds the sentence word for word; (b) prints the sentence.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

function claim(page: string, sentence: string): void {
  const flat = (t: string): string => t.replace(/\s+/g, ' ');
  expect(
    flat(readFileSync(join(ROOT, page), 'utf8')),
    `${page} no longer says: ${sentence}`,
  ).toContain(flat(sentence));
}

const RUN_STATE = 'docs/reference/mcp/run-state-and-health.md';
const FIELDS = 'docs/reference/workflow/step-fields.md';
const CHANGELOG = 'CHANGELOG.md';

/** Words 4 to 6, each sentence as the prompt writes it. */
const VIEW_ROW_REMEMBERED =
  "| `remembered` | On a successful attempt of an ungated step with `remember`, or on a gated step's answer: what it remembered (`as`, `key`, `expires_at`), or why it remembered nothing (`as`, `not_remembered`, `key_name`). The value it kept is in the run's export, not here. Added after version 0.50.0. |";
const VIEW_ROW_ABSENT =
  '| `remembered_absent` | Why such an attempt or answer has no `remembered`: `settled_by_expiry` (its question expired and took its default), `not_recorded` (its entry was written without it), `unreadable` (it could not be read). Added after version 0.50.0. |';
const FIELDS_PARAGRAPH =
  "`get_run_state`'s step view and `realm run inspect` show what each step remembered, under which key and until when, or why it remembered nothing. `realm agent`, `realm workflow run` and `realm run respond` print a line, with the reason, when a step with `remember` succeeds or takes an answer but keeps nothing.";
const CHANGELOG_BULLET =
  "- `get_run_state`'s step view and `realm run inspect` show what a step remembered, or why not (`remembered` and `remembered_absent` on an attempt and an answer). `realm agent`, `realm workflow run` and `realm run respond` print a line, with the reason, when a step with `remember` succeeds or takes an answer but keeps nothing.";

/** The page's text with each table row's cell padding taken out, so a row reads as written. */
function rows(page: string): string {
  return readFileSync(join(ROOT, page), 'utf8')
    .split('\n')
    .map((l) => (l.startsWith('|') ? l.replace(/ {2,}\|/g, ' |') : l))
    .join('\n');
}

describe('gap 3 (1b-ii), check 9 — the words', () => {
  it("run-state-and-health.md: the step view's two rows (Words 4)", () => {
    // Executed by checks 1–6 (the fields and their words on the wire).
    const text = rows(RUN_STATE);
    expect(text, 'the remembered row').toContain(VIEW_ROW_REMEMBERED);
    expect(text, 'the remembered_absent row').toContain(VIEW_ROW_ABSENT);
    // The two rows sit beside the attempt's other fields, before `answers`.
    expect(text.indexOf(VIEW_ROW_ABSENT)).toBeLessThan(text.indexOf('| `answers` |'));
    expect(text.indexOf(VIEW_ROW_REMEMBERED)).toBeGreaterThan(text.indexOf('| `driven_by` |'));
  });

  it('step-fields.md: the paragraph after the name rule (Words 5)', () => {
    // Executed by checks 6, 7 and 8.
    claim(
      FIELDS,
      "A name (`as`, and each part of `key`) is letters, digits and underscores, starts with a letter, and is at most 64 characters. See [The run record](../run-record-and-export.md) for the entry's `remembered`.\n\n" +
        FIELDS_PARAGRAPH,
    );
  });

  it('CHANGELOG.md: the bullet under [Unreleased] ### Added (Words 6)', () => {
    // Executed by checks 1–8.
    const text = readFileSync(join(ROOT, CHANGELOG), 'utf8');
    const unreleased = text.slice(
      text.indexOf('## [Unreleased]'),
      text.indexOf('\n## [', text.indexOf('## [Unreleased]') + 1),
    );
    const added = unreleased.slice(
      unreleased.indexOf('### Added'),
      unreleased.indexOf('### Changed'),
    );
    expect(added).toContain(CHANGELOG_BULLET);
  });
});
