// changelog-lookup-guard.test.ts — a test that finds its CHANGELOG line only under
// `## [Unreleased]` goes red on the release commit, which renames that heading. It happened at
// 0.50.0 (sixteen tests) and again in 0.51.0's rehearsal (ten).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The three tests about the open section itself: with nothing unreleased they have nothing to find. */
const ABOUT_THE_OPEN_SECTION = [
  'cli/src/inventory/kept-surface-changelog.test.ts',
  'cli/src/release-command-names-616.test.ts',
  'core/src/inventory/api-report.test.ts',
];

/** A search for that heading (`indexOf` and its kin), with the `?` or `:` before it when it has one. */
const LOOKUP =
  /([?:]\s*)?\b\w+\.(?:indexOf|search|split|match|startsWith)\(\s*['"`/](?:\\n|\^)?## \\?\[Unreleased/g;

describe('tests that read the CHANGELOG', () => {
  it('none looks its line up under `## [Unreleased]` alone', () => {
    const alone = readdirSync(PACKAGES, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) =>
        readdirSync(join(PACKAGES, d.name, 'src'), { recursive: true, encoding: 'utf8' })
          .filter((f) => f.endsWith('.test.ts'))
          .map((f) => `${d.name}/src/${f}`),
      )
      .filter((file) =>
        // A lookup that is one arm of a `? :` chooses between two headings.
        [...readFileSync(join(PACKAGES, file), 'utf8').matchAll(LOOKUP)].some((m) => !m[1]),
      )
      .sort();
    // (a) red when a test takes `[Unreleased]`'s place in the file and has no other heading to turn
    //     to; (b) prints its path. The list is compared whole, so a pattern that finds nothing is
    //     red too.
    expect(
      alone,
      "The release renames `## [Unreleased]`. Read every section above the last release instead: changelogAbove(text, '<last release>') in packages/cli/src/test-support/changelog.ts; in another package, slice from the first '\\n## [' to that release's heading.",
    ).toEqual(ABOUT_THE_OPEN_SECTION);
  });
});
