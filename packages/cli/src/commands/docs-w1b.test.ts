// docs-w1b.test.ts — watcher W1b, acceptance 8: each sentence this unit changes, pinned, and the old
// one gone. Sources are read with their whitespace and each doc comment's ` * ` collapsed; pages with
// their whitespace collapsed (prettier pads table cells). W1's two docs rows are pinned word for word
// in mcp-server's step-times-w1.test.ts (cell 7), and the member count's public sentence in
// docs-gap2-i-b.test.ts. What each sentence claims is executed in try-send-times-w1b.test.ts,
// providers/resend-start-w1b.test.ts, core's step-view.test.ts and model-attempts-g2ia.test.ts.
//
// Each cell carries (a) the break that turns it red and (b) what it prints.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const flat = (rel: string): string =>
  readFileSync(join(ROOT, rel), 'utf8')
    .replace(/\n\s*\*(?!\/) ?/g, ' ')
    .replace(/\s+/g, ' ');

/** Which of `sentences` `rel` holds, and which of `gone` it still holds. */
function check(rel: string, sentences: string[], gone: string[] = []) {
  const text = flat(rel);
  return {
    missing: sentences.filter((s) => !text.includes(s)),
    stillThere: gone.filter((s) => text.includes(s)),
  };
}
const CLEAN = { missing: [], stillThere: [] };

describe('watcher W1b — the words (acceptance 8)', () => {
  it("Words 1 and 2: request_start's and ModelAttempt's TSDoc, and sent_at's", () => {
    // (a) red when a sentence is missing or an old one stays; (b) prints which.
    expect(
      check(
        'packages/core/src/types/run-record.ts',
        [
          "ISO, when this request was first sent: a re-send after a refusal keeps the first send's time. A record written by Realm 0.50.0 or earlier, on a step with tools or OpenAI's strict output, may carry the re-send's start.",
          "Numbers, closed words, `null` and the try's send time only: never a text, never usage",
          "When this try was sent: an ISO time in the shape `request_start` is kept in, from the computer's clock.",
        ],
        [
          'ISO, when this request left.',
          'Numbers, closed words and `null` only: never a text, never usage',
        ],
      ),
    ).toEqual(CLEAN);
  });

  it('Words 3: the members count in the public StepMeta member and the snapshot', () => {
    // (a) red when a count stays at eight, or the closed-words clause is the old one; (b) prints
    //     which.
    expect({
      loop: check(
        'packages/core/src/engine/execution-loop.ts',
        [
          "each entry closed to its nine members: numbers, closed words, `null` and the try's send time only.",
        ],
        ['each entry closed to its eight members', 'numbers, closed words and `null` only.'],
      ),
      snapshot: check(
        'packages/core/src/evidence/snapshot.ts',
        ['each entry closed to its nine members'],
        ['each entry closed to its eight members'],
      ),
    }).toEqual({ loop: CLEAN, snapshot: CLEAN });
  });

  it("Words 5: W1's two TSDoc sentences in the step view", () => {
    // (a) red when a sentence is missing or an old one stays; (b) prints which.
    expect(
      check(
        'packages/core/src/engine/step-view.ts',
        [
          "an agent step whose first model request's first send Realm has no time for (an outside agent's answer, a default answer, a first request that got no answer with none of its tries timed, failed tries that are not a list, or a re-send of the first request with no send time); `step_kind_unknown`: no definition is passed, or it does not name the step; `unreadable`: the time the rule names is not text, or a model request's time is not in Realm's shape.",
          "When the attempt started: the earliest of its first model request's `request_start` and the `sent_at` of that request's timed tries, when the entry records either, its failed tries (if any) are a list, and no re-send of that request lacks a send time; else, for a step Realm runs itself (`auto`, `guard`, `finalizer`), the entry's `started_at`. Absent when neither applies or the time is not readable (see `started_at_absent`).",
        ],
        [
          'or one sent again after a refusal);',
          'when the entry records that request and no re-send of it',
          'or one whose tries Realm did not time);',
          'when the entry records that request or the earliest timed try of it;',
        ],
      ),
    ).toEqual(CLEAN);
  });

  it("Words 6: the run record page lists a try's sent_at", () => {
    // (a) red when the member is missing from the page's list; (b) prints which.
    expect(
      check('docs/reference/run-record-and-export.md', [
        "each try's request (`request`, from 0), when it was sent (`sent_at`: an ISO time in the shape `request_start` is kept in, from the computer's clock), what it needs",
      ]),
    ).toEqual(CLEAN);
  });

  it('Words 7: the CHANGELOG line, under [Unreleased] → Added', () => {
    // #871's form: from `[Unreleased]`, else the first release heading, up to the heading of
    // 0.50.0, so a release that renames `[Unreleased]` still finds the line.
    const log = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
    const from = log.includes('## [Unreleased]')
      ? log.indexOf('## [Unreleased]')
      : log.search(/\n## \[\d/);
    const section = log.slice(from, log.indexOf('\n## [0.50.0]'));
    const fromAdded = section.slice(section.indexOf('### Added') + 1);
    const nextHeading = fromAdded.search(/\n### /);
    const added = nextHeading === -1 ? fromAdded : fromAdded.slice(0, nextHeading);
    const line =
      "- Each failed try in `model_attempts` records when it was sent (`sent_at`), and a request re-sent after a refusal keeps its first send's time in `request_start`, so `get_run_state`'s step view shows a retried step's true start. `ModelAttempt` gains `sent_at`.";
    // (a) red when the line is missing, or sits outside `### Added`; (b) prints the section's
    //     Added list.
    expect(added.includes(`\n${line}\n`), added.slice(0, 4000)).toBe(true);
  });
});
