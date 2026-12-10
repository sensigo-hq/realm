// field-types-651l.test.ts — #651, unit 651-L, at the doors a person uses (Amendment 1: check 4 and
// check 7's words). Core's workflow/field-types-651l.test.ts holds every finding's words, fields and
// line; this file holds what validate, register and `validate --registered` print and how they exit,
// and the sentences the docs and the changelog say about it, each beside what executes it. The two
// code-count sentences keep their five pins (validate-input-map-paths, -params-map, -template-check,
// -template-paths and -when-paths).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCommand } from './validate.js';
import { registerCommand } from './register.js';
import { VERSION } from '@sensigo/realm';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** A workflow whose `name` is a number and whose auto step says `idempotent: "yes"`. */
const MISTYPED = [
  'id: ft',
  'name: 5',
  'version: 1',
  'steps:',
  '  a:',
  '    description: A.',
  '    execution: auto',
  '    handler: check_quotes',
  '    idempotent: "yes"',
  '',
].join('\n');
const NAME = "⚠ 'name' must be a string, not a number (line 2); from 0.52.0 Realm refuses this.";
const IDEMPOTENT =
  "⚠ Step 'a': 'idempotent' must be true or false, not a string (step at line 5); from 0.52.0 Realm refuses this.";

describe('651-L at the doors: validate, --strict, register, --registered', () => {
  let h: TempHome & { readonly root: string };
  let originalHome: string | undefined;
  let dir: string;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errSpy: ReturnType<typeof vi.spyOn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    h = await makeTempHome();
    originalHome = process.env['HOME'];
    process.env['HOME'] = h.root;
    dir = mkdtempSync(join(tmpdir(), 'realm-651l-'));
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((): never => {
      throw new Error('process.exit');
    }) as never);
  });

  afterEach(async () => {
    if (originalHome === undefined) delete process.env['HOME'];
    else process.env['HOME'] = originalHome;
    vi.restoreAllMocks();
    await h.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  function write(yaml: string): string {
    const path = join(dir, 'workflow.yaml');
    writeFileSync(path, yaml, 'utf8');
    return path;
  }
  const lines = (spy: ReturnType<typeof vi.spyOn>): string[] =>
    spy.mock.calls.map((c: unknown[]) => String(c[0]));
  async function exitOf(run: () => Promise<unknown>): Promise<number> {
    try {
      await run();
    } catch (err) {
      if (!(err instanceof Error) || err.message !== 'process.exit') throw err;
    }
    const call = exitSpy.mock.calls.at(-1);
    return call === undefined ? 0 : Number(call[0] ?? 0);
  }
  function clear(): void {
    warnSpy.mockClear();
    logSpy.mockClear();
    errSpy.mockClear();
    exitSpy.mockClear();
  }

  it('item 4: validate prints both lines and accepts the file (exit 0)', async () => {
    const code = await exitOf(() =>
      validateCommand.parseAsync([write(MISTYPED)], { from: 'user' }),
    );
    expect({ code, warnings: lines(warnSpy), errors: lines(errSpy), log: lines(logSpy) }).toEqual({
      code: 0,
      warnings: [NAME, IDEMPOTENT],
      errors: [],
      log: ['Valid: ft v1 (1 step)'],
    });
  });

  it('check 4: validate --strict refuses it (exit 1), and --json names the code and the key', async () => {
    const path = write(MISTYPED);
    const code = await exitOf(() =>
      validateCommand.parseAsync([path, '--strict'], { from: 'user' }),
    );
    const human = { code, warnings: lines(warnSpy), log: lines(logSpy) };
    clear();
    const jsonCode = await exitOf(() =>
      validateCommand.parseAsync([path, '--strict', '--json'], { from: 'user' }),
    );
    const out = JSON.parse(lines(logSpy).join('\n')) as {
      strict: unknown;
      diagnostics: Array<{ code: string; key?: string }>;
    };
    // A warning-class code under --strict: validate's own --strict line, not the default policy's
    // escalation line (that one lists codes that are errors by default; this one becomes one in
    // 0.52.0). The machine form carries the code and the key.
    expect({
      human,
      json: {
        code: jsonCode,
        strict: out.strict,
        diagnostics: out.diagnostics.map((d) => [d.code, d.key]),
      },
    }).toEqual({
      human: {
        code: 1,
        warnings: [NAME, IDEMPOTENT],
        log: ['Valid: ft v1 (1 step) — 2 warnings; failing due to --strict'],
      },
      json: {
        code: 1,
        strict: { requested: true, failed: true },
        diagnostics: [
          ['FIELD_TYPE_MISMATCH', 'name'],
          ['FIELD_TYPE_MISMATCH', 'idempotent'],
        ],
      },
    });
  });

  it('item 4: register prints both lines and registers the file; --registered prints them with no line', async () => {
    const code = await exitOf(() =>
      registerCommand.parseAsync([write(MISTYPED)], { from: 'user' }),
    );
    const registered = { code, warnings: lines(warnSpy), registered: lines(logSpy).at(-1) };
    clear();
    const audit = await exitOf(() =>
      validateCommand.parseAsync(['--registered', 'ft'], { from: 'user' }),
    );
    // Check 6(d), verify-first as the prompt asked: the stored copy is read as JSON text, and no
    // line from it is cited (validate.ts says so); the copy stays Valid. CP-3b piece 1: the record
    // line follows the verdict (a copy with warnings passes).
    expect({
      registered,
      audit: {
        code: audit,
        warnings: lines(warnSpy),
        verdict: lines(logSpy).at(-2),
        record: lines(logSpy).at(-1),
      },
    }).toEqual({
      registered: {
        code: 0,
        warnings: [NAME, IDEMPOTENT],
        registered: 'Registered: ft v1 (1 step)',
      },
      audit: {
        code: 0,
        warnings: [
          "⚠ 'name' must be a string, not a number; from 0.52.0 Realm refuses this.",
          "⚠ Step 'a': 'idempotent' must be true or false, not a string; from 0.52.0 Realm refuses this.",
        ],
        verdict: 'Valid: ft v1 (1 step)',
        record: `Recorded for this copy: passes realm ${VERSION}'s rules.`,
      },
    });
  });
});

/** Red when the page no longer holds the sentence word for word (whitespace aside). */
function claim(page: string, sentence: string): void {
  const flat = (t: string): string => t.replace(/\s+/g, ' ');
  expect(
    flat(readFileSync(join(ROOT, page), 'utf8')),
    `${page} no longer says: ${sentence}`,
  ).toContain(flat(sentence));
}

describe('651-L, check 7 — the words', () => {
  it("loader-diagnostics.md: the code's row", () => {
    // Executed by: core's field-types-651l.test.ts (every shape, the severity) and the doors above.
    claim(
      'docs/reference/workflow/loader-diagnostics.md',
      "| `FIELD_TYPE_MISMATCH` | Warning | A field's value is not the type its reference page gives it: a number where a string is documented, a string where true or false is; a tool server without `command`, or with a `transport` other than `stdio`. From 0.52.0 an error. Added after version 0.50.0. |",
    );
  });

  it('loader-diagnostics.md and compatibility.md: the two rewritten schema sentences', () => {
    // Executed by: core's check 1 'id' cell (`id: 5` loads with its warning) and B's schema cell (e).
    claim(
      'docs/reference/workflow/loader-diagnostics.md',
      "For a value's type it follows the field's documented type, which Realm warns about in this release and refuses from 0.52.0: an `id` written as a number loads today with a warning and fails the schema.",
    );
    claim(
      'docs/reference/compatibility.md',
      "a value's type follows the field's documented type; a value of another type gets a warning from 0.51.0 and is refused from 0.52.0.",
    );
  });

  it('CHANGELOG.md: the Upgrading item and the library line', () => {
    claim(
      'CHANGELOG.md',
      '**8. A value whose type is not the one its reference page gives it (`id: 5`, `idempotent: "yes"`), a tool server without `command` or with a `transport` other than `stdio`, now gets a warning that names the line and the release that will refuse it, 0.52.0.** Write the documented type — quote a number meant as text (`id: "5"`).',
    );
    claim('CHANGELOG.md', '- In the library, `WarningCode` gains `FIELD_TYPE_MISMATCH`.');
  });
});
