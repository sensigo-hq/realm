// docs-g3u2c.test.ts — gap 3 (memory across runs), unit 2c, check 10: every new sentence about the
// store kit's memory laws, pinned word for word where a person reads it, beside the cells that
// execute it: the testing package's memory-laws-g3u2c.test.ts (the laws pass a store that keeps the
// rows core derives and fail six that keep them wrong; the import law's skip without `save`),
// in-memory-store.test.ts (every memory case skipped for a store with no memory) and store-sqlite's
// contract-fidelity-616.test.ts (Realm's own store runs every law). The counts on the two reference
// pages are pinned by running the contract (the testing package's docs-pages-625.test.ts). Source
// comments are read with their comment markers taken out.
//
// Each assertion: (a) red when the page no longer holds the sentence word for word; (b) prints the
// page and the sentence.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_STORE_FIDELITY_LAWS } from '@sensigo/realm-testing';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** A page's text with every run of whitespace as one space (a source file: comment markers out). */
function flat(page: string): string {
  const text = readFileSync(join(ROOT, page), 'utf8');
  const prose = page.endsWith('.ts')
    ? text.replace(/^\s*(?:\/\/|\/\*\*|\*\/|\*)[ \t]?/gm, '')
    : text;
  return prose.replace(/\s+/g, ' ');
}

function claim(page: string, sentence: string): void {
  expect(flat(page), `${page} no longer says: ${sentence}`).toContain(
    sentence.replace(/\s+/g, ' '),
  );
}

const TESTING = 'docs/reference/testing-package.md';
const CONTRACT = 'packages/testing/src/store/run-store-fidelity-contract.ts';

describe('gap 3 (2c), check 10 — the words', () => {
  it('testing-package.md: the adapter row, the four law rows and the skipped clause', () => {
    for (const sentence of [
      "| `save` | A function that writes one whole run as the store's import does, given the importer's reading `now`, for `MEMORY_IMPORT_SKIPS_EXPIRED`. Leave it out for a store that does not import runs: that law's cases are then registered as skipped. |",
      "| `MEMORY_ROW_PER_STAMP` | A store that keeps memory (`RunStore.memory`) writes exactly one row for each evidence entry that remembered something, even two that share a memory and key, the row core's `memoryRowsOf` derives, and none for an entry that remembered nothing; through `update` and through a settle. A gated step's row names the supplier of the entry its question opened on, and a later write adds only its own rows. Each row names, in `saved_by`, the workflow whose run saved it. `rowsOfRun` gives `[]` for a run the store never held. A store with no `memory` gets the law's cases as skipped. Added after version 0.50.0. |",
      "| `MEMORY_OUTLIVES_PURGE` | A store that keeps memory and deletes runs keeps a purged run's memory rows, read by run and by key: memory outlives the runs. Skipped for a store with no `memory`, or one that never deletes a run. Added after version 0.50.0. |",
      "| `MEMORY_IMPORT_SKIPS_EXPIRED` | A store that keeps memory, given an import's reading (the adapter's `save` with `now`), writes no row for an entry whose keep time had ended by then, and one for every other remembered entry. Without `now`, every remembered entry gets its row. Skipped for a store with no `memory`, or an adapter with no `save`. Added after version 0.50.0. |",
      "| `MEMORY_READ_BY_KEY` | A store that keeps memory answers `rowsForKey` with the rows of one workflow, memory and key hash whose `at` is at or after the window's start and whose `expires_at` is after the caller's `now`, leaving out the run it names: newest first, equal times by run id then entry, and at most `limit`. A row left out as past its time stays stored. A store with no `memory` gets the law's cases as skipped. Added after version 0.50.0. |",
      "(it never deletes a run, so the purge laws' cases are skipped, and this run gives the contract no `save`, so the memory import law's cases are skipped).",
    ])
      claim(TESTING, sentence);
    // (a) red when a row names a law the contract does not export; (b) prints the list.
    expect(RUN_STORE_FIDELITY_LAWS).toEqual(
      expect.arrayContaining([
        'MEMORY_ROW_PER_STAMP',
        'MEMORY_OUTLIVES_PURGE',
        'MEMORY_IMPORT_SKIPS_EXPIRED',
        'MEMORY_READ_BY_KEY',
      ]),
    );
  });

  it("the contract's header paragraph and the adapter's save field", () => {
    for (const sentence of [
      'Gap 3, unit 2c, adds three laws for a store that keeps memory (`RunStore.memory`): `MEMORY_ROW_PER_STAMP`, `MEMORY_OUTLIVES_PURGE` and `MEMORY_IMPORT_SKIPS_EXPIRED`. Their cases are skipped for a store with no `memory`.',
      "Writes one whole run as the store's import does, given the importer's reading `now` (gap 3, unit 2c), for `MEMORY_IMPORT_SKIPS_EXPIRED`. Leave it out for a store that does not import runs: that law's cases are then registered as skipped.",
    ])
      claim(CONTRACT, sentence);
  });

  it('CHANGELOG.md: the entry', () => {
    claim(
      'CHANGELOG.md',
      "- The store kit's `runStoreFidelityContract` gains three laws for a store that keeps memory (`RunStore.memory`): `MEMORY_ROW_PER_STAMP` (one row per remembered entry, the row core derives), `MEMORY_OUTLIVES_PURGE` (a purged run's rows stay) and `MEMORY_IMPORT_SKIPS_EXPIRED` (an import given its reading writes no row for an entry whose keep time had ended by then). A store with no memory gets them as skipped cases. Its adapter takes `save`, the store's import, for the last law.",
    );
  });
});
