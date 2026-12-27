// docs-828-u3ai.test.ts — #828 unit 3a-i (prompt feat-828-u3a-code-source-words.md rev 2.2, Words 2–4):
// every new sentence about inspect's `Code:` line and `; code:` clause, pinned word for word where a
// person reads it, each beside the cells that execute it: core's engine/code-source-words-828.test.ts
// (every phrase) and this package's commands/inspect-code-source-828.test.ts (the lines on real
// runs). The page's quoted lines are also checked against core's composer itself, so the page cannot
// quote words the composer no longer writes. (a) red when the page no longer holds the sentence word
// for word, or quotes a phrase the composer does not write; (b) prints the sentence or the phrase.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeSourcePhrase } from '@sensigo/realm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const READING = 'docs/reference/cli/realm-run-reading.md';
const flat = (t: string): string => t.replace(/\s+/g, ' ');
const text = (page: string): string => flat(readFileSync(join(ROOT, page), 'utf8'));

function claim(page: string, sentence: string): void {
  expect(text(page), `${page} no longer says: ${sentence}`).toContain(flat(sentence));
}

describe('#828 unit 3a-i — the words', () => {
  it('realm-run-reading.md: the Code row (Words 2), and the composer writes the lines it quotes', () => {
    // Executed by: check 1 (every phrase) and check 2 (no line for Realm's own code, the corpus);
    // the "when" and the same-version sentence: correction 1's cells 1–3 and the corpus cell.
    claim(
      READING,
      "| `Code` | The attempt ran code that is not Realm's own, ran Realm's catalog code in place of a built-in, found nothing registered, failed before any code was chosen, or its record of the code cannot be read; or the attempt's record does not say which code ran, its step runs a handler or an adapter, and the run's version of its workflow can be read (for a run held to none, the registered workflow, while it has the same version number) | Which code ran the attempt: the project's module with its entry file's fingerprint; the module passed by --extensions-module; code the host states came from; code a program registered, with its code text's fingerprint, or (its code text could not be read); or Realm's catalog adapter configured by the project. A project module whose files could not be hashed says so. Each ends `, in place of Realm's built-in <kind> '<name>'` when it replaced one. `Code: nothing was registered as <kind> '<name>'` and `Code: none: the attempt failed before any code was chosen` say no code ran. `Code: not recorded — …` marks an entry written before Realm recorded it, or by a store that did not keep it, and `Code: recorded in a form this version of Realm cannot read` an entry whose record of its code is in a form this Realm cannot read (a newer Realm's, or a damaged one). For a run held to no version, it can also appear under an entry of a step that ran no code, when the workflow registered now has the run's version number but is not the copy the run used, for example after its file was changed and registered again under the same number. Realm's own code that replaced nothing prints no line. A program's code is fingerprinted by its text as loaded, so a class whose code reads `import.meta.url` gets a different fingerprint in each folder it is loaded from when the loader writes the file's address into its text, as jiti does for TypeScript. The line is Realm's record of which code it chose; it is not a proof that this code ran. Added after version 0.50.0. |",
    );
    // The page's placeholders `<kind>` and `<name>`, given to the composer as the record's words.
    const kind = '<kind>' as 'handler';
    const quoted = {
      notRegistered: codeSourcePhrase({
        source: { absent: 'not_registered', kind, name: '<name>' },
      }),
      notLookedUp: codeSourcePhrase({ source: { absent: 'not_looked_up', kind } }),
      unreadable: codeSourcePhrase({ absent_cause: 'unreadable' }),
      predates: codeSourcePhrase({ absent_cause: 'predates_code_source' }),
      suffix: codeSourcePhrase({
        source: {
          kind,
          name: '<name>',
          from: { source: 'host_registered', absent: 'code_text_unavailable' },
          replaces_built_in: true,
        },
      }),
    };
    const page = text(READING);
    // (a) red when the composer's words for a quoted line change and the page does not follow;
    //     (b) prints which quoted lines the page holds.
    expect({
      notRegistered: page.includes(`\`Code: ${quoted.notRegistered}\``),
      notLookedUp: page.includes(`\`Code: ${quoted.notLookedUp}\``),
      unreadable: page.includes(`\`Code: ${quoted.unreadable}\``),
      predates: quoted.predates?.startsWith('not recorded — ') === true,
      suffix: quoted.suffix?.endsWith(", in place of Realm's built-in <kind> '<name>'") === true,
    }).toEqual({
      notRegistered: true,
      notLookedUp: true,
      unreadable: true,
      predates: true,
      suffix: true,
    });
  });

  it('realm-run-reading.md: the Failed: paragraph (Words 3)', () => {
    // Executed by: check 2's words-arm, absent-words-arm and resume cells.
    claim(
      READING,
      "the attempt, and the error's message, with `; code: <which code>` before the message when the entry would print a Code line under Evidence — `fetch:",
    );
    claim(
      READING,
      'A run written by Realm 0.50.0 or earlier shows the message and `(words not recorded: written by Realm 0.50.0 or earlier)`, then the `; code:` clause when there is one.',
    );
  });

  it('CHANGELOG.md: the new line and 2c’s changed clause (Words 4)', () => {
    claim(
      'CHANGELOG.md',
      "- `realm run inspect` shows which code ran each attempt: a line when the code is not Realm's own or replaced a built-in, when nothing was registered, and \"not recorded\" on an entry written before Realm recorded it, while its workflow is registered at the run's version; a failed step's line under `Failed:` names it too (#828).",
    );
    claim(
      'CHANGELOG.md',
      "`realm run export`, `get_run_state` and a library reply's `evidence` entries carry it (#828).",
    );
  });
});
