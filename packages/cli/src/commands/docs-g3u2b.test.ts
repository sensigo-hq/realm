// docs-g3u2b.test.ts — gap 3 (memory across runs), unit 2b, check 10: every new sentence about the
// SQLite store keeping memory, pinned word for word where a person reads it, beside the cells that
// execute it: store-sqlite's memory-rows-g3u2b.test.ts (rows written with their entries, in one
// transaction, kept through a purge, never rewritten), this package's memory-import-g3u2b.test.ts (an
// import skips an entry past its keep time, or one forgotten) and migrate-memory-g3u2b.test.ts (the
// step back's three loss sentences, executed through the built CLI). The guide's captures are pinned
// live by db-migrate-r1/r2. Source comments are read with their comment markers taken out.
//
// Each assertion: (a) red when the page no longer holds the sentence word for word; (b) prints the
// page and the sentence.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

describe('gap 3 (2b), check 10 — the words', () => {
  it('CHANGELOG.md: the new entry, the upgrade step, and 2a\'s entry without its "No store" sentence', () => {
    for (const sentence of [
      '- The SQLite store keeps memory: a remembered entry gets one row when it is written, in the same transaction, and keeps it when its run is purged (an import skips an entry already past its keep time, or one forgotten). `realm db migrate --to 2` drops the memory tables with the callback tables and says what each loses.',
      '`realm db migrate --to 2` steps a version-3 file back and drops the callback tables, the memory tables and the reservations.',
      '`MemoryRow`. A step whose key part is over 1 KB remembers nothing',
    ])
      claim('CHANGELOG.md', sentence);
  });

  it("realm-db.md: the step back's memory sentences, and the range of schema version 3 (ride-along)", () => {
    for (const sentence of [
      "It also drops the memory tables (`memory`, `memory_forgotten`, `memory_horizons`), which hold what steps remembered for later runs and the record of what was forgotten, and its line adds `The memory tables were dropped: <n> remembered value(s) that later runs could recall are no longer in the file. The runs' own evidence is kept. Migrating forward again starts memory empty.` (or `The memory tables were dropped; they held no remembered value.`) and `<m> record(s) of what was forgotten are no longer in the file: an import made after this can bring a forgotten customer's memory back.` (or `They held no record of what was forgotten.`), where `<n>` counts the rows of `memory` and `<m>` the rows of `memory_forgotten` and `memory_horizons` together. Every run is kept, and the copy made first keeps the dropped rows.",
      'It is `>=0.51.0 <0.52.0` for schema version 3',
    ])
      claim('docs/reference/cli/realm-db.md', sentence);
  });

  it('upgrade.md: what version 3 adds, and what its step back drops', () => {
    for (const sentence of [
      'never stored as plain text. It also adds the memory tables: `memory`, what steps remember for later runs, and `memory_forgotten` and `memory_horizons`, the record of what was forgotten.',
      'counted together, and the copy made first keeps them. It also drops the memory tables; the same line says how many remembered values and records of what was forgotten they held and, when they held a remembered value, that migrating forward again starts memory empty.',
    ])
      claim('docs/guides/upgrade.md', sentence);
  });

  it("environment-and-files.md: the store's memory tables, and what a purge leaves", () => {
    for (const sentence of [
      'never stored as plain text; `memory`, what steps remembered for later runs, and `memory_forgotten` and `memory_horizons`, the record of what was forgotten;',
      "The signing keys in `callback_keys` belong to no run and stay. The run's rows in `memory` stay too: memory outlives the runs, a step's key text (a customer's email, say) and value included.",
    ])
      claim('docs/reference/environment-and-files.md', sentence);
  });

  it("core-library.md: the run store's memory member names the store that keeps one", () => {
    claim(
      'docs/reference/core-library.md',
      "Realm's SQLite store keeps one, and so does `InMemoryStore` unless it is built with `memory: null`. Added after version 0.50.0.",
    );
  });

  it('the source: the ladder file, the port, the importer, and the SQLite memory store', () => {
    claim(
      'packages/core/src/store/store-schema-versions.ts',
      "A schema change folds into the newest version while that version is in no release, and the first change after a release opens the next version: its whole schema (the version before's statements, then the new ones) and the statements that move a file to it from the version before. #597 D1c-1 adds version 2: the `outbound` table. Callback B1a and gap 3 unit 2b add version 3: the `callbacks` and `callback_keys` tables, and the memory tables (`memory`, `memory_forgotten`, `memory_horizons`).",
    );
    claim(
      'packages/core/src/store/store-interface.ts',
      "The SQLite store keeps one, and so does `InMemoryStore` unless it is built with `memory: null`; the store kit's memory laws check it. A step with `recall` reads it, and fails (`ENGINE_MEMORY_UNAVAILABLE`) on a store that keeps none.",
    );
    claim(
      'packages/core/src/store/memory-store.ts',
      "The SQLite store implements the port (gap 3 unit 2b), as does the testing package's `InMemoryStore` (unit 3), and the store kit's memory laws check it (units 2c and 3). A step with `recall:` reads the rows (`engine/recall.ts`).",
    );
    claim(
      'packages/cli/src/commands/run-import-core.ts',
      "It reads the store's clock once per file, so an entry already past its keep time is not imported as memory; it caches nothing between files and prints nothing.",
    );
    for (const sentence of [
      "Core's memory store on a SQLite home (see the module comment): the run store's `memory`.",
      "Run `runId`'s memory rows, in `seq` order, read with no reading: `[]` for a run that remembered nothing or that no run has the id of. A purged run's rows are still here: memory outlives runs.",
    ])
      claim('packages/store-sqlite/src/memory-store.ts', sentence);
  });
});
