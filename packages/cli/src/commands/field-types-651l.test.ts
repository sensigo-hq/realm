// field-types-651l.test.ts — #651 at the doors a person uses. 0.51.0 warned about a value of the
// wrong type; 0.52.0 refuses it. Core's workflow/field-types-651l.test.ts holds every finding's words,
// fields and line; this file holds what validate, register and `validate --registered` print and how
// they exit (watch.test.ts holds watch's), and the sentences the docs and the changelog say about it, each beside what executes it. The two
// code-count sentences keep their five pins (validate-input-map-paths, -params-map, -template-check,
// -template-paths and -when-paths).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCommand } from './validate.js';
import { registerCommand } from './register.js';
import { CURRENT_WORKFLOW_SCHEMA_VERSION, VERSION } from '@sensigo/realm';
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
const NAME = "⚠ 'name' must be a string, not a number (line 2)";
const IDEMPOTENT = "⚠ Step 'a': 'idempotent' must be true or false, not a string (step at line 5)";

describe('#651 at the doors: validate, --strict, register, --registered', () => {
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

  const REFUSED =
    "Invalid: 2 warnings, 2 escalated to an error by policy: FIELD_TYPE_MISMATCH 'name', FIELD_TYPE_MISMATCH 'idempotent'";
  /** `--json`'s verdict, the parts this change touches. */
  function verdict(): Record<string, unknown> {
    const out = JSON.parse(lines(logSpy).join('\n')) as {
      valid: boolean;
      errors: string[];
      strict: unknown;
      diagnostics: Array<{ code: string; key?: string; severity: string }>;
    };
    return {
      valid: out.valid,
      errors: out.errors,
      strict: out.strict,
      diagnostics: out.diagnostics.map((d) => [d.code, d.key, d.severity]),
    };
  }
  const DIAGNOSTICS = [
    ['FIELD_TYPE_MISMATCH', 'name', 'error'],
    ['FIELD_TYPE_MISMATCH', 'idempotent', 'error'],
  ];

  // Each cell below: (1) red when the code goes back to a warning (the file is then accepted);
  // (2) prints the exit code and the lines.
  it.each([
    ['validate', [] as string[], false],
    ['validate --strict: the default policy refuses first', ['--strict'], true],
  ])(
    '%s refuses the file: both lines, then the line naming both keys',
    async (_, flags, strict) => {
      const path = write(MISTYPED);
      const code = await exitOf(() =>
        validateCommand.parseAsync([path, ...flags], { from: 'user' }),
      );
      const human = {
        code,
        warnings: lines(warnSpy),
        errors: lines(errSpy),
        log: lines(logSpy),
      };
      clear();
      const jsonCode = await exitOf(() =>
        validateCommand.parseAsync([path, ...flags, '--json'], { from: 'user' }),
      );
      expect({ human, json: { code: jsonCode, ...verdict() } }).toEqual({
        human: { code: 1, warnings: [NAME, IDEMPOTENT], errors: [REFUSED], log: [] },
        json: {
          code: 1,
          valid: false,
          errors: [REFUSED],
          strict: { requested: strict, failed: false },
          diagnostics: DIAGNOSTICS,
        },
      });
    },
  );

  it('register refuses it with the same lines, and stores nothing', async () => {
    const code = await exitOf(() =>
      registerCommand.parseAsync([write(MISTYPED)], { from: 'user' }),
    );
    expect({
      code,
      warnings: lines(warnSpy),
      errors: lines(errSpy),
      log: lines(logSpy),
      stored: (await h.home.workflowStore.list()).map((w) => w.id),
    }).toEqual({
      code: 1,
      warnings: [NAME, IDEMPOTENT],
      // The second is register's own catch around the stubbed exit.
      errors: [REFUSED, 'Error: process.exit'],
      log: [],
      stored: [],
    });
  });

  it('validate --registered reports a copy stored earlier as failing, and records it', async () => {
    // Written through the store: `register` refuses such a file now, and 0.51.0 stored it.
    await h.home.workflowStore.register({
      id: 'ft',
      name: 5,
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { a: { description: 'A.', execution: 'agent', depends_on: [] } },
    } as never);
    const line =
      "Invalid: 1 warning, 1 escalated to an error by policy: FIELD_TYPE_MISMATCH 'name'";
    const code = await exitOf(() =>
      validateCommand.parseAsync(['--registered', 'ft'], { from: 'user' }),
    );
    const human = {
      code,
      warnings: lines(warnSpy),
      errors: lines(errSpy),
      record: lines(logSpy).at(-1),
    };
    clear();
    const jsonCode = await exitOf(() =>
      validateCommand.parseAsync(['--registered', 'ft', '--json'], { from: 'user' }),
    );
    // A stored copy is read as JSON text, so its line names no line of a file.
    expect({ human, json: { code: jsonCode, ...verdict() } }).toEqual({
      human: {
        code: 1,
        warnings: ["⚠ 'name' must be a string, not a number"],
        errors: [line],
        // The second clause is this copy's: written through the store, it names no project folder.
        record: `Recorded for this copy: fails realm ${VERSION}'s rules (1 finding above; 1 check cannot run for this copy); it keeps running as registered until you register it again.`,
      },
      json: {
        code: 1,
        valid: false,
        errors: [line],
        strict: { requested: false, failed: false },
        diagnostics: [['FIELD_TYPE_MISMATCH', 'name', 'error']],
      },
    });
  });

  it('gate.owner: beside the refusal of a block no trust opens, and alone on a block it does', async () => {
    const gated = (trust: string): string =>
      `id: ft\nname: Ft\nversion: 1\nsteps:\n  a:\n    description: A.\n    execution: auto\n    handler: check_quotes\n${trust}    gate:\n      owner: 5\n`;
    const OWNER = "⚠ Step 'a': 'gate.owner' must be a string, not a number (step at line 5)";
    const got: Record<string, unknown> = {};
    for (const [name, trust] of [
      ['refused block', ''],
      ['live block', '    trust: human_confirmed\n'],
    ] as const) {
      const path = write(gated(trust));
      const code = await exitOf(() => validateCommand.parseAsync([path], { from: 'user' }));
      const human = { code, warnings: lines(warnSpy), errors: lines(errSpy) };
      clear();
      await exitOf(() => validateCommand.parseAsync([path, '--json'], { from: 'user' }));
      got[name] = { ...human, json: verdict() };
      clear();
    }
    const diagnostics = [['FIELD_TYPE_MISMATCH', 'gate.owner', 'error']];
    const strict = { requested: false, failed: false };
    const byPolicy =
      "Invalid: 1 warning, 1 escalated to an error by policy: FIELD_TYPE_MISMATCH 'gate.owner'";
    // (1) also red when the finding is left out on a refused block (0.51.0's exclusion).
    expect(got).toEqual({
      'refused block': {
        code: 1,
        warnings: [OWNER],
        errors: [
          expect.stringMatching(/^Invalid workflow: Step 'a': .*the 'gate:' block is refused/),
        ],
        json: {
          valid: false,
          errors: [expect.stringContaining("the 'gate:' block is refused")],
          strict,
          diagnostics,
        },
      },
      'live block': {
        code: 1,
        warnings: [OWNER],
        errors: [byPolicy],
        json: { valid: false, errors: [byPolicy], strict, diagnostics },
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
      '| `FIELD_TYPE_MISMATCH` | Error | In most fields, a value is not the type its reference page gives it: a number where a string is documented, a string where true or false is; or a tool server has no `command`, or a `transport` other than `stdio`. Added after version 0.50.0. |',
    );
  });

  it('loader-diagnostics.md and compatibility.md: the two schema sentences', () => {
    // Executed by: core's check 1 'id' cell (`id: 5` is an error) and the schema's (d) cells, both refusing it.
    claim(
      'docs/reference/workflow/loader-diagnostics.md',
      "For a value's type it follows the field's documented type. The loader refuses most of the same values: an `id` written as a number is refused by both. In some fields it still accepts a value the schema refuses, such as a `gate.choices` that is not a list.",
    );
    claim(
      'docs/reference/compatibility.md',
      "a value's type follows the field's documented type; in most fields a value of another type gets a warning from 0.51.0 and is refused from 0.52.0.",
    );
  });

  it('CHANGELOG.md: the two lines of 0.52.0', () => {
    // Executed by: the doors above, and the schema's own cells in core.
    claim(
      'CHANGELOG.md',
      '**2. A value whose type is not the one its reference page gives it (`id: 5`, `idempotent: "yes"`), a tool server without `command` or with a `transport` other than `stdio`, is now refused by `realm workflow validate`, `register` and `watch`, as 0.51.0\'s warning said.** The line names the field, the type, what the file has and the line where the file has one. Most fields are checked; some, such as `gate.choices`, are not yet. Write the documented type (`id: "5"`) and register the file again. A copy registered before keeps running; `realm workflow validate --registered <id>` reports it as failing.',
    );
    claim(
      'CHANGELOG.md',
      "- `workflow.schema.json` now requires a tool server's `command` and allows only `stdio` as its `transport`, as the loader does.",
    );
  });

  it("CHANGELOG.md: 0.51.0's Upgrading item and the library line", () => {
    claim(
      'CHANGELOG.md',
      '**9. A value whose type is not the one its reference page gives it (`id: 5`, `idempotent: "yes"`), a tool server without `command` or with a `transport` other than `stdio`, now gets a warning that names the line and the release that will refuse it, 0.52.0.** Write the documented type — quote a number meant as text (`id: "5"`).',
    );
    claim('CHANGELOG.md', '- In the library, `WarningCode` gains `FIELD_TYPE_MISMATCH`.');
  });
});
