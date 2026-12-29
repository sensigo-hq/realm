// terminal-writer-census.test.ts — issue #367 (part 2): the source-text census of every place a
// run's `terminal_state` is written, and of every suppression of the seal-writer lint rules.
//
// WHY A CENSUS AND NOT JUST THE LINT RULES. The rules see one object literal at a time. They
// cannot see the two architectures the engine actually uses — the `applyTerminalPostconditions`
// chokepoint (two-stage by design) and the conditional-spread stamp — so those sites are
// suppressed with reasons. A suppression that nobody counts is a hole, so this guard pins the
// COUNT per file: a ninth writer appearing inside the suppressed chokepoint file still fails here,
// even though the linter is silent about it.
//
// It is fail-closed in both directions. A new hit in an unmapped file fails; a mapped count that
// drops fails too, because a writer disappearing silently is how coverage rots.
//
// ---------------------------------------------------------------------------
// WHICH VERIFICATION TASKS TRUST WHICH HASH (issue #367 part 2, the class sweep)
//
// Turbo caches every task. A task that READS files outside its own hash universe can therefore be
// served a cached green while the thing it checks has changed. That hole was found twice, one
// instance at a time, so here is the whole enumeration — every test that resolves above its own
// directory, classified. The rule for adding a row: if your guard reads something, say where that
// something lives in the hash.
//
// | reader                                   | reads                        | why it is safe                                    |
// |------------------------------------------|------------------------------|---------------------------------------------------|
// | purge-guard / store-fs-guard / list      | all four packages' src       | COVERED TRANSITIVELY: cli's test depends on cli's  |
// | capability-warn-enumeration (all in cli) |                              | build, which depends on ^build, so a change in any |
// |                                          |                              | dependency's src re-hashes cli's test. Executed:   |
// |                                          |                              | edit core/src ⇒ cli test "0 cached, 5 total".      |
// | THIS census (cli)                        | all four packages' src       | same chain …                                      |
// |                                          | + root `scripts/**/*.mjs`    | … EXCEPT root scripts/, which no package hashes —  |
// |                                          |                              | now in `globalDependencies`. Executed as a real    |
// |                                          |                              | hole first: a writer added to a script served a    |
// |                                          |                              | cached green.                                      |
// | the `lint` task                          | root `eslint.config.ts`      | the task's hash never saw it — a mutated rule      |
// |                                          |                              | served "FULL TURBO" green. Now in                  |
// |                                          |                              | `globalDependencies`.                              |
// | settlement.test.ts (in CORE)             | core/src/engine +            | CLOSED (build integrity). It was the one cold row: |
// |                                          | mcp-server/src               | core's test hashed only core's build, so an        |
// |                                          |                              | mcp-server change did not re-hash it. Every test   |
// |                                          |                              | task now depends on all four package builds        |
// |                                          |                              | (turbo.json), whose hashes flow into it. Executed: |
// |                                          |                              | an mcp-server src edit changes core's test hash on |
// |                                          |                              | this tree and leaves it unchanged on the tree      |
// |                                          |                              | before.                                            |
// | every package's build                    | root `tsconfig.base.json`    | no build task's hash saw it — a compiler-option    |
// |                                          |                              | change was served the old build. Now in            |
// |                                          |                              | `globalDependencies`.                              |
// | every package's test run                 | root `vitest.config.mts`     | no test task's hash saw it. Now in                 |
// |                                          |                              | `globalDependencies`.                              |
// | own-package readers (provider-conformance| their own package's src      | covered by that package's own hash, by definition. |
// | agent-manifest-gate, claim-liveness,     | or its own dist              |                                                    |
// | json-trace-buffer-store-lock-guard,      |                              |                                                    |
// | read-only-no-extensions, github-adapter, |                              |                                                    |
// | validate-extensions,                     |                              |                                                    |
// | validate-orphan-manifest,                |                              |                                                    |
// | listen-extensions-child, server.entry)   |                              |                                                    |
//
// Nothing reads `examples/`, `docs/`, or a root config at runtime — the two apparent hits are
// string assertions about a docs PATH inside generated content, not file reads (verified).
// ---------------------------------------------------------------------------
// HOME: the cli package on purpose. Turbo hashes a package's own sources, so a core-side guard
// would go stale-green locally whenever core changed without cli changing. cli depends on all
// three sibling packages, so its test task invalidates on any of their src edits.
import { describe, it, expect } from 'vitest';
import {
  readdirSync,
  readFileSync,
  statSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

// packages/cli/src/commands → the monorepo root.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const SCANNED_PACKAGES = ['core', 'cli', 'mcp-server', 'testing', 'store-sqlite'];

/**
 * Any quoting form, bracketed or not, and an assignment that is not a comparison.
 *
 * `=(?!=)` is deliberate: the naive `[:=]` form matches `===` comparisons and floods the census
 * with reads. The optional `[` / `]` are deliberate too — without them a `]` sits between the
 * quote and the `:` or `=`, so `{['terminal_state']: true}` and `o['terminal_state'] = true` slid
 * past this token entirely. The lint rules do catch both, but inside the five files where those
 * rules are suppressed by authorization they were invisible to BOTH source-text layers, leaving
 * only the store boundary to catch them at runtime. Closed here.
 */
const TOKEN = /\[?['"`]?terminal_state['"`]?\]?\s*(:|=(?!=))/;

/** A suppression of the seal-writer rules, in any of eslint's disable spellings. */
const DISABLE = /eslint-disable(?:-next-line|-line)?\s+[^\n]*no-restricted-syntax/;

/** What a `terminal_state` hit IS. A file may hold several kinds; the map lists all of them. */
type HitClass =
  | 'writer-stamped' // a real terminal write, stamped in the same literal or via a chokepoint
  | 'stripper-false' // `terminal_state: false` — a resume/strip write, which never carries a seal
  | 'type-decl' // an interface/type field declaration
  | 'echo' // an envelope echoing a stored value; reaches no store
  | 'fixture-input' // a published contract fixture constructing a shape to drive a law
  | 'string-literal' // the token inside a message or a test name
  | 'guard-self' // this guard's own source
  | 'class-row'; // #729 PR-3: a disclosure class-table row naming the field (`'fact'`); reaches no store

interface CensusEntry {
  count: number;
  classes: HitClass[];
  reason: string;
  /** Authorized `eslint-disable` of the seal-writer rules in this file, with its reason. */
  suppression?: string;
}

/**
 * THE MAP. Every count here was recomputed from the tree, not inherited: 84 raw hits strip to 68
 * once comments are removed, across 13 files (14 since #616 PR-0 added the fenced TCK run source).
 */
const EXPECTED: Record<string, CensusEntry> = {
  'packages/cli/src/agent/run-attach.ts': {
    count: 1,
    classes: ['stripper-false'],
    reason: 'The retry path flips the run live again and strips the seal in the same write.',
    // #729 PR-3 correction 1 (F26): the drive path's PLAIN.cmd rule shares `no-restricted-syntax`.
    suppression:
      "`terminalRunRefusal`'s `realm run drain` command: an Error's message, returned to a caller that may keep it (runAgent is a library API), so no span mark; no seal on it.",
  },
  'packages/core/src/engine/apply-resume.ts': {
    count: 1,
    classes: ['stripper-false'],
    reason: 'Resume: the seal fact leaves in the write that makes the run live.',
  },
  'packages/core/src/engine/eligibility.ts': {
    // #616 PR-1a unit 2b: +1, the phase fingerprint's corpus table (`RUN_PHASE_CORPUS_AXES`).
    count: 2,
    classes: ['writer-stamped', 'fixture-input'],
    reason:
      "`sealRunLevel` — the one chokepoint for the four run-level bypass writers; and the phase fingerprint corpus table, which lists the field's values (`terminal_state: [false, true]`) to build records for `deriveRunPhase` and reaches no store.",
  },
  'packages/core/src/engine/execution-loop.ts': {
    // #715 (b), C.1: 12 → 4, and the buildFinalizedSeal disable went with that function — the
    // legacy (no-`settleStep`) blocks held the other 8 writes, and every buildFinalizedSeal call.
    count: 4,
    classes: ['writer-stamped', 'stripper-false'],
    reason:
      "`executeGuardStep`'s drafts: 3 stamped terminal writes, 1 non-terminal fork that carries no seal.",
  },
  'packages/core/src/engine/settlement.ts': {
    count: 9,
    classes: ['writer-stamped'],
    reason:
      'The nine settlement arms. Each builds a draft; `applyTerminalPostconditions` applies the ' +
      'seal. THIS COUNT IS THE POINT: the file is lint-suppressed, so a tenth writer that ' +
      'bypasses the chokepoint is caught here and nowhere else in the source layer.',
    suppression:
      'Per-file: the layer stamps through the applyTerminalPostconditions chokepoint, which is ' +
      'two-stage by design and invisible to a same-object rule.',
  },
  'packages/core/src/store/json-file-store.ts': {
    count: 1,
    classes: ['writer-stamped'],
    reason: 'The create branch mints a fresh, non-terminal run record.',
  },
  // #616 PR-2c c3: the scan's facts row declares the field.
  'packages/core/src/store/store-interface.ts': {
    count: 1,
    classes: ['type-decl'],
    reason: "The `RunRow.terminal_state` field declaration (a scan's facts row).",
  },
  // #729 PR-3 (L-2): the drive path's command-template rule shares `no-restricted-syntax` with the
  // seal rules; these files write no terminal state, and each disable names its prose line.
  'packages/cli/src/agent/prompt-cache.ts': {
    count: 0,
    classes: [],
    reason: '#729 PR-3: no terminal write; the entry authorizes its two prose disables.',
    suppression: 'Two prose lines that name `realm listen --prompt-cache` (L-2); no seal on them.',
  },
  'packages/cli/src/agent/model-look.ts': {
    count: 0,
    classes: [],
    reason: 'The look at a run’s models: no terminal write; the entry authorizes its one disable.',
    suppression:
      'The move command that a kept refusal names, without marks; its printers mark it (L-2). No seal on it.',
  },
  'packages/cli/src/agent/providers/llm-provider.ts': {
    count: 0,
    classes: [],
    reason: '#729 PR-3: no terminal write; the entry authorizes its one prose disable.',
    suppression: 'One message that names the program `realm agent` (L-2); no seal on it.',
  },
  // Gap 2 (ii-b3): the drive's closing line after a failed step shares `no-restricted-syntax`.
  'packages/cli/src/agent/run-agent.ts': {
    count: 0,
    classes: [],
    reason: 'Gap 2 (ii-b3): no terminal write; the entry authorizes its one prose disable.',
    suppression: 'One message that names the program `realm agent` (L-2); no seal on it.',
  },
  // Q1 (#592) unit c: the startup mark's two prose sentences share `no-restricted-syntax`.
  'packages/cli/src/agent/startup-failure.ts': {
    count: 0,
    classes: [],
    reason: 'Q1 (#592) unit c: no terminal write; the entry authorizes its two prose disables.',
    suppression:
      "Two prose lines (L-2): the `written` sentence naming `realm run list --stuck`, and listen's message naming the program `realm agent`; no seal on them.",
  },
  'packages/cli/src/commands/listen.ts': {
    count: 0,
    classes: [],
    reason: '#729 PR-3: no terminal write; the entry authorizes its one prose disable.',
    suppression:
      "The listener's startup line naming `realm listen` and its address (L-2); no seal on it.",
  },
  'packages/cli/src/commands/agent.ts': {
    count: 0,
    classes: [],
    reason:
      '#729 PR-3 correction 3: no terminal write; the entry authorizes its one context disable.',
    suppression:
      "The writer's context handed to `resolveRunAttach` for the ended-run refusal (H-8''), thrown before the run is claimed and printed only by the command's own catch; no seal on it.",
  },
  'packages/cli/src/commands/ways-renderer.ts': {
    count: 0,
    classes: [],
    reason: '#729 PR-3: no terminal write; the entry authorizes its one context disable.',
    suppression:
      "`writerHost`'s own body, the print sites' helper called only inside print calls (L-2); no seal on it.",
  },
  'packages/core/src/utils/disclosure-tables.ts': {
    count: 1,
    classes: ['class-row'],
    reason:
      "#729 PR-3: `RUN_RECORD_TABLE`'s row classing the field as a fact — a table, not a write.",
  },
  'packages/core/src/types/run-record.ts': {
    count: 1,
    classes: ['type-decl'],
    reason: 'The `RunRecord.terminal_state` field declaration itself.',
  },
  'packages/mcp-server/src/tools/abandon-run.ts': {
    count: 3,
    classes: ['type-decl', 'echo', 'class-row'],
    reason:
      "The response type field, the envelope echo of the stored value, and the summary's class-table row (#729 PR-3).",
    suppression: 'Inline at the echo: an envelope shape, not a writer — it reaches no store.',
  },
  'packages/mcp-server/src/tools/get-run-state.ts': {
    count: 3,
    classes: ['type-decl', 'echo', 'class-row'],
    reason:
      "The response type field, the envelope echo of the stored value, and the summary's class-table row (#729 PR-3).",
    suppression: 'Inline at the echo: an envelope shape, not a writer — it reaches no store.',
  },
  'packages/mcp-server/src/tools/run-state-schema.ts': {
    count: 1,
    classes: ['type-decl'],
    reason:
      "Q1 (#592) d2a: the published schema's ok arm describing the reply's field (`z.boolean()`) — a schema, not a write.",
    suppression:
      'Inline at the ok arm: a description of the reply, not a writer — it reaches no store.',
  },
  'packages/testing/src/runner/test-runner.ts': {
    count: 1,
    classes: ['stripper-false'],
    reason: 'The simulated resume in the fixture runner strips the seal as it goes live.',
  },
  'packages/testing/src/store/in-memory-store.ts': {
    count: 2,
    classes: ['writer-stamped', 'echo'],
    reason:
      "The create branch mints a fresh, non-terminal run record; `rowOf` (#616 PR-2c c4-i) maps the record's terminal_state to a scan's facts row, which reaches no store.",
    suppression:
      "A read of the record's field for a scan's row; it reaches no store and carries no seal.",
  },
  // #616 PR-1a unit 12a: the SQLite run store's create, like the two stores above.
  'packages/store-sqlite/src/run-store.ts': {
    count: 1,
    classes: ['writer-stamped'],
    reason: 'The create branch mints a fresh, non-terminal run record.',
  },
  // #616 PR-1a unit 15a: the key holder's read of the stored column.
  'packages/store-sqlite/src/run-rows.ts': {
    count: 1,
    classes: ['echo'],
    reason:
      "`findKeyHolder` maps the stored terminal_state column (0/1) to a boolean for core's key-holder pick; it reaches no store.",
    suppression:
      'A read of the stored column for the key holder; it reaches no store and carries no seal.',
  },
  // #616 PR-2c c3: the scan's read of the stored column, and its filter's SQL term.
  'packages/store-sqlite/src/run-scan.ts': {
    count: 2,
    classes: ['echo', 'string-literal'],
    reason:
      "`runRow` maps the stored terminal_state column (0/1) to a boolean for a scan's facts row, and the `terminal` filter's SQL term names the column; neither reaches a store.",
    suppression:
      "A read of the stored column for a scan's row; it reaches no store and carries no seal.",
  },
  'packages/testing/src/store/run-store-fidelity-contract.ts': {
    count: 3,
    classes: ['fixture-input'],
    reason:
      'SEALED_BY_ROUNDTRIP seals a run properly to prove the arm survives a round trip; ' +
      "CREATE_REPORTS_CREATED (#616 PR-1a unit 16a) ends a holder run (the #558 PR-C supersede journey), so a keyed 'rerun' has a run to supersede; " +
      "`endRun` (#616 PR-2c c4-i) ends a run with SEALED_BY_ROUNDTRIP's write, so SCAN_FILTERS_HOLD's terminal and phase filters have an ended run to select.",
  },
  'packages/testing/src/store/store-clock-contract.ts': {
    count: 1,
    classes: ['fixture-input'],
    reason:
      'The store-clock TCK (issue #715 (a)) ends a holder run (the #558 PR-C supersede journey), so ' +
      'a superseding keyed create has a holder.',
  },
  'packages/testing/src/store/fence-run-source.ts': {
    count: 2,
    classes: ['fixture-input'],
    reason:
      "The fenced trace-buffer TCK's run source (issue #616 PR-0): `fenceTestRun` builds the live " +
      'and the sealed-terminal fixture runs the FENCE_DATA law evaluates predicates against — read ' +
      'by the store under test through its run reader, never written to any run store.',
  },
  'packages/testing/src/store/settlement-contract.ts': {
    count: 46,
    classes: ['fixture-input', 'string-literal'],
    reason:
      'The published settlement TCK: fixtures constructing the shapes its laws drive, plus law ' +
      'names and assertion messages that mention the field. 36 → 46 across issue #367 parts 3 and 4: the ' +
      'stampSeal laws share one terminal fixture helper, and each SEAL_REWRITE_REFUSED direction ' +
      'seals its own record before testing what may be done to it — the adjudication directions ' +
      'added three more.',
    suppression:
      'Inline at the SEAL_FRESH_WRITE_REFUSED fixture: that violation IS the law — the case ' +
      'exists to prove the store refuses an unstamped fresh seal.',
  },
};

// ---------------------------------------------------------------------------
// The scanner — exported over an injectable root so the self-cells can plant shapes in a scratch
// directory instead of in the live tree.
// ---------------------------------------------------------------------------

export interface ScanResult {
  /** repo-relative path → the line numbers that matched, comments already stripped. */
  hits: Record<string, number[]>;
  /** repo-relative path → true when the file suppresses the seal-writer rules. */
  suppressions: Record<string, true>;
}

/** Blanks out comment text while preserving line structure — the guards-1-6 precedent. */
function stripComments(source: string): string[] {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''));
}

function walk(dir: string, accept: (name: string) => boolean, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, accept, out);
    else if (accept(entry)) out.push(full);
  }
  return out;
}

export function scanTerminalWriters(root: string): ScanResult {
  const files: string[] = [];
  for (const pkg of SCANNED_PACKAGES) {
    files.push(
      ...walk(
        join(root, 'packages', pkg, 'src'),
        (n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && !n.endsWith('.d.ts'),
      ),
    );
  }
  // `scripts/` is in scope and carries NO zero-count entries: coverage there is
  // fail-closed-on-first-hit, because a zero entry would itself trip the staleness cell.
  files.push(...walk(join(root, 'scripts'), (n) => n.endsWith('.mjs')));

  const hits: Record<string, number[]> = {};
  const suppressions: Record<string, true> = {};
  for (const file of files.sort()) {
    const rel = relative(root, file).split(sep).join('/');
    const raw = readFileSync(file, 'utf8');
    if (DISABLE.test(raw)) suppressions[rel] = true;
    const matched = stripComments(raw)
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => TOKEN.test(line))
      .map(([n]) => n);
    if (matched.length > 0) hits[rel] = matched;
  }
  return { hits, suppressions };
}

/** The violations a scan produces against an expected map — each one a sentence, not a code. */
export function censusViolations(
  scan: ScanResult,
  expected: Record<string, CensusEntry>,
): string[] {
  const problems: string[] = [];
  for (const [file, lines] of Object.entries(scan.hits)) {
    const entry = expected[file];
    if (entry === undefined) {
      problems.push(
        `${file}: writes terminal_state at line(s) ${lines.join(', ')} but has NO census entry. ` +
          `Add it to EXPECTED in terminal-writer-census.test.ts with a count, a class and a ` +
          `reason — and make sure the write names its seal arm in the same object literal.`,
      );
      continue;
    }
    if (lines.length !== entry.count) {
      const direction = lines.length > entry.count ? 'MORE' : 'FEWER';
      problems.push(
        `${file}: ${lines.length} terminal_state write(s), census says ${entry.count} — ${direction} ` +
          `than expected. If you added a terminal write, stamp its seal arm in the same literal ` +
          `and raise the count; if you removed one, lower it. Lines: ${lines.join(', ')}.`,
      );
    }
  }
  for (const file of Object.keys(expected)) {
    // #729 PR-3: a ZERO-count entry exists only to authorize a suppression in a file that writes no
    // terminal state (the drive-path lint's prose lines share `no-restricted-syntax` with the seal
    // rules); it needs its `suppression` reason, and the cell below needs its disable in the tree.
    if (expected[file]!.count === 0) {
      if (expected[file]!.suppression === undefined) {
        problems.push(
          `${file}: a zero-count entry authorizes nothing without a \`suppression\` reason. Remove it.`,
        );
      }
      continue;
    }
    if (scan.hits[file] === undefined) {
      problems.push(
        `${file}: census expects ${expected[file]!.count} terminal_state write(s) and the file has ` +
          `none. Remove its entry from EXPECTED if the file is gone or no longer writes.`,
      );
    }
  }
  for (const file of Object.keys(scan.suppressions)) {
    const entry = expected[file];
    if (entry?.suppression === undefined) {
      problems.push(
        `${file}: suppresses the seal-writer lint rules with no authorized reason. Every ` +
          `suppression needs a \`suppression\` reason on its census entry in ` +
          `terminal-writer-census.test.ts — a silent disable is how a writer gap ships.`,
      );
    }
  }
  return problems;
}

describe('#367 — the terminal-writer census', () => {
  it('the tree matches the census exactly, in both directions', () => {
    expect(censusViolations(scanTerminalWriters(REPO_ROOT), EXPECTED)).toEqual([]);
  });

  it('every authorized suppression is actually present in the tree', () => {
    // The other direction of the disable-policing: a `suppression` reason left behind after the
    // disable was removed is a stale licence, and the next author reads it as permission.
    const scan = scanTerminalWriters(REPO_ROOT);
    const claimed = Object.entries(EXPECTED)
      .filter(([, e]) => e.suppression !== undefined)
      .map(([f]) => f);
    for (const file of claimed) expect(scan.suppressions[file]).toBe(true);
    // #729 PR-3: +4 (the drive-path lint's disables). Correction 1 (F26): +1, run-attach.ts's
    // PLAIN.cmd disable. Correction 3 (H-8''): +1, agent.ts's context disable. #715 (b): -1, the
    // buildFinalizedSeal disable in execution-loop.ts (the function was deleted with the legacy path).
    // #616 PR-1a unit 15a: +1, run-rows.ts's key-holder read.
    // #616 PR-2c c3: +1, run-scan.ts's facts-row read. c4-i: +1, in-memory-store.ts's facts-row read.
    // Q1 (#592) unit c: +1, startup-failure.ts's two prose disables.
    // Q1 (#592) d2a: +1, run-state-schema.ts's ok arm (a schema, not a write).
    // Gap 2 (ii-b3): +1, run-agent.ts's one prose disable (the closing line after a failed step).
    // The look at a run's models: +1, model-look.ts's move command.
    expect(claimed).toHaveLength(17);
  });

  it("turbo.json globalDependencies matches the sweep table's join-list", () => {
    // A text pin is weak, but it makes a silent removal red something. Every entry is here
    // because each was EXECUTED as a real cache hole: without them, a mutated lint rule and a new
    // writer in `scripts/` both served cached greens, and a compiler-option change in
    // `tsconfig.base.json` was served the old build. If a row in the table above moves into the
    // join-list, it moves here too — that is what stops the table drifting from the config.
    const turbo = JSON.parse(readFileSync(join(REPO_ROOT, 'turbo.json'), 'utf8')) as {
      globalDependencies?: string[];
    };
    expect(turbo.globalDependencies).toEqual([
      'eslint.config.ts',
      'scripts/**/*.mjs',
      'tsconfig.base.json',
      'vitest.config.mts',
    ]);
  });

  // #729 PR-3: +3 class-table rows (disclosure-tables.ts, abandon-run.ts, get-run-state.ts).
  // #715 (a): +1 (store-clock-contract.ts, the store-clock TCK's holder run), in a new file.
  // #715 (b): -8 (execution-loop.ts's legacy blocks and buildFinalizedSeal, deleted).
  // #616 PR-1a unit 2b: +1 (eligibility.ts, the phase fingerprint's corpus table), in a mapped file.
  // #616 PR-1a unit 12a: +1 (run-store.ts, the create branch), in a new file.
  // #616 PR-1a unit 15a: +1 (run-rows.ts, the key holder's read of the stored column), in a new file.
  // #616 PR-1a unit 16a: +1 (run-store-fidelity-contract.ts, CREATE_REPORTS_CREATED's holder run), in
  // a mapped file.
  // #616 PR-2c c3: +3 (store-interface.ts, the facts row's field; run-scan.ts, the row's read and the
  // filter's SQL term), in two new files.
  // #616 PR-2c c4-i: +2 (in-memory-store.ts, the facts row's read; run-store-fidelity-contract.ts,
  // `endRun`), in two mapped files.
  // Q1 (#592) d2a: +1 (run-state-schema.ts, the published schema's ok arm), in a new file.
  // `realm run move`: +1 (settlement.ts, a moved run with nothing left to do), in a mapped file.
  it('the post-strip total is 87 across 21 files — the figure the map is built from', () => {
    const scan = scanTerminalWriters(REPO_ROOT);
    const total = Object.values(scan.hits).reduce((n, l) => n + l.length, 0);
    expect(total).toBe(87);
    expect(Object.keys(scan.hits)).toHaveLength(21);
  });
});

// ---------------------------------------------------------------------------
// Self-cells — the guard's own instrument, exercised on a scratch tree. A guard nobody has seen
// FAIL is a guard nobody knows works.
// ---------------------------------------------------------------------------

describe('#367 — the census guard catches what it claims to', () => {
  /** Builds a throwaway tree and hands it to `fn`, then removes it. */
  function withScratchTree(files: Record<string, string>, fn: (root: string) => void): void {
    const root = join(tmpdir(), `realm-census-${Math.random().toString(36).slice(2)}`);
    try {
      for (const [rel, content] of Object.entries(files)) {
        const full = join(root, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
      fn(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('a planted UNSTAMPED writer in an unmapped file is caught, and the message names it', () => {
    withScratchTree(
      { 'packages/core/src/engine/sneaky.ts': 'export const x = { terminal_state: true };\n' },
      (root) => {
        const problems = censusViolations(scanTerminalWriters(root), {});
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('packages/core/src/engine/sneaky.ts');
        expect(problems[0]).toContain('NO census entry');
        expect(problems[0]).toContain('names its seal arm in the same object literal'); // the fix path
      },
    );
  });

  it('drift UP is caught — an extra write in a mapped file', () => {
    withScratchTree(
      {
        'packages/core/src/engine/a.ts':
          'const a = { terminal_state: true };\nconst b = { terminal_state: true };\n',
      },
      (root) => {
        const problems = censusViolations(scanTerminalWriters(root), {
          'packages/core/src/engine/a.ts': { count: 1, classes: ['writer-stamped'], reason: 'x' },
        });
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('MORE than expected');
        expect(problems[0]).toContain('packages/core/src/engine/a.ts');
        expect(problems[0]).toContain('raise the count');
      },
    );
  });

  it('drift DOWN is caught — a write that quietly disappeared', () => {
    withScratchTree(
      { 'packages/core/src/engine/a.ts': 'const a = { terminal_state: true };\n' },
      (root) => {
        const problems = censusViolations(scanTerminalWriters(root), {
          'packages/core/src/engine/a.ts': { count: 2, classes: ['writer-stamped'], reason: 'x' },
        });
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('FEWER than expected');
        expect(problems[0]).toContain('lower it');
      },
    );
  });

  it('a file that vanished entirely is caught', () => {
    withScratchTree({ 'packages/core/src/engine/a.ts': 'export const x = 1;\n' }, (root) => {
      const problems = censusViolations(scanTerminalWriters(root), {
        'packages/core/src/engine/gone.ts': { count: 1, classes: ['writer-stamped'], reason: 'x' },
      });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('packages/core/src/engine/gone.ts');
      expect(problems[0]).toContain('no longer writes');
    });
  });

  it('an UNREASONED suppression is caught, and the message says what is missing', () => {
    withScratchTree(
      {
        'packages/core/src/engine/a.ts':
          '/* eslint-disable no-restricted-syntax */\nconst a = { terminal_state: true };\n',
      },
      (root) => {
        const problems = censusViolations(scanTerminalWriters(root), {
          'packages/core/src/engine/a.ts': { count: 1, classes: ['writer-stamped'], reason: 'x' },
        });
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('no authorized reason');
        expect(problems[0]).toContain('a silent disable is how a writer gap ships');
      },
    );
  });

  it('a REASONED suppression passes', () => {
    withScratchTree(
      {
        'packages/core/src/engine/a.ts':
          '// eslint-disable-next-line no-restricted-syntax -- reason\nconst a = { terminal_state: true };\n',
      },
      (root) => {
        expect(
          censusViolations(scanTerminalWriters(root), {
            'packages/core/src/engine/a.ts': {
              count: 1,
              classes: ['writer-stamped'],
              reason: 'x',
              suppression: 'because',
            },
          }),
        ).toEqual([]);
      },
    );
  });

  it('POSITIVE HALF: the token matches every plain quoting form, and never a comparison', () => {
    withScratchTree(
      {
        'packages/core/src/engine/forms.ts':
          [
            'const a = { terminal_state: true };', // 1 bare
            "const b = { 'terminal_state': true };", // 2 single-quoted
            'const c = { "terminal_state": true };', // 3 double-quoted
            'o.terminal_state = true;', // 4 dot assignment
            'if (o.terminal_state === true) { void 0; }', // NOT a hit — a comparison, not a write
            'if (o.terminal_state == true) { void 0; }', // NOT a hit — likewise
          ].join('\n') + '\n',
      },
      (root) => {
        expect(scanTerminalWriters(root).hits['packages/core/src/engine/forms.ts']).toEqual([
          1, 2, 3, 4,
        ]);
      },
    );
  });

  it('BRACKET forms are caught too — the seam that used to reach only the store boundary', () => {
    // These forms slid past the earlier token, and inside the five lint-suppressed files that made
    // them invisible to BOTH source-text layers. The census sees them now, so a bracket-form write
    // is caught wherever it is written.
    withScratchTree(
      {
        'packages/core/src/engine/computed.ts':
          "const a = { ['terminal_state']: true };\no['terminal_state'] = true;\n",
      },
      (root) => {
        expect(scanTerminalWriters(root).hits['packages/core/src/engine/computed.ts']).toEqual([
          1, 2,
        ]);
      },
    );
  });

  it('only truly DYNAMIC name construction escapes both instruments', () => {
    // The honest floor, pinned so nobody reads the widening as total. A name assembled at runtime
    // is not a token any regex can see, and no AST selector can resolve it either — the store
    // boundary is the observer for that one, at runtime.
    withScratchTree(
      {
        'packages/core/src/engine/dynamic.ts':
          "const k = 'terminal_' + 'state';\nconst a = { [k]: true };\n",
      },
      (root) => {
        expect(
          scanTerminalWriters(root).hits['packages/core/src/engine/dynamic.ts'],
        ).toBeUndefined();
      },
    );
  });

  it('COMMENTS are stripped — a commented write is not a write', () => {
    withScratchTree(
      {
        'packages/core/src/engine/c.ts':
          [
            '// const a = { terminal_state: true };',
            '/* const b = { terminal_state: true }; */',
            'const c = { terminal_state: true };',
          ].join('\n') + '\n',
      },
      (root) => {
        expect(scanTerminalWriters(root).hits['packages/core/src/engine/c.ts']).toEqual([3]);
      },
    );
  });

  it('SELF-SCAN: this guard file is excluded, or its own EXPECTED map would be a census entry', () => {
    // The scanner skips `*.test.ts`, and this file is one. Asserted rather than assumed: the map
    // above mentions the token dozens of times, so a scoping slip would make the guard fail on
    // itself and read as tree drift.
    const scan = scanTerminalWriters(REPO_ROOT);
    expect(scan.hits['packages/cli/src/commands/terminal-writer-census.test.ts']).toBeUndefined();
  });

  it('scripts/ is scanned, fail-closed on the first hit', () => {
    withScratchTree({ 'scripts/thing.mjs': 'const a = { terminal_state: true };\n' }, (root) => {
      const problems = censusViolations(scanTerminalWriters(root), {});
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('scripts/thing.mjs');
    });
  });
});
