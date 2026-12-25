// serve-key-limits-625-u2.test.ts — #625 named keys unit 2b: `realm serve key add`'s limit options
// (`--read-only`, `--allow <tools>`, `--workflows <ids>`), their refusals, and `realm serve key list`'s
// limits words (prompt feat-625-named-keys-u2-limits.md rev 2.1, Behaviour 1 and 6, Words 5, check 7).
// Through the built `realm` with a fresh HOME, as a person runs it: the exit code, both streams and
// the key file. The names are fictional. Beside each assertion: (1) the break that turns it red;
// (2) what it prints when it fails (never a key's text).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serveKeysPath } from '../lib/serve-keys.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', '..', 'dist', 'index.js');
const BUDGET = 120_000;
const TOOLS_LINE =
  'list_workflows, get_workflow_protocol, start_run, start_run_batch, execute_step, advance_run, submit_human_response, get_run_state, get_workflow_schema, abandon_run, create_workflow, append_trace';

let root: string;
let home: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'realm-nk2-cmd-'));
  home = join(root, '.realm');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Runs the built `realm` with this cell's HOME and nothing else of the environment. */
function realm(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: root,
    env: { PATH: process.env['PATH'] ?? '', HOME: root },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** The key file's SHA-256 (or `absent`), to say whether a command changed it. */
function fileState(): string {
  const path = serveKeysPath(home);
  return existsSync(path)
    ? createHash('sha256').update(readFileSync(path)).digest('hex')
    : 'absent';
}

/** The key file as read: its format and each key's name and limits. */
function file(): { format: number; keys: Array<[string, unknown]> } {
  const parsed = JSON.parse(readFileSync(serveKeysPath(home), 'utf8')) as {
    format: number;
    keys: Array<{ name: string; limits?: unknown }>;
  };
  return { format: parsed.format, keys: parsed.keys.map((k) => [k.name, k.limits ?? null]) };
}

describe('check 7 — key add takes each limit option, and their combinations', () => {
  it(
    'each option and each allowed pair is stored as typed (each item trimmed); a key with none stays format 1',
    () => {
      const exits: Record<string, number | null> = {};
      exits['plain'] = realm('serve', 'key', 'add', 'plain').status;
      const formatWithoutLimits = file().format;
      for (const [name, ...options] of [
        ['dash', '--read-only'],
        ['ci', '--allow', 'start_run, get_run_state'],
        ['inv', '--workflows', 'invoices,refunds'],
        ['ro-inv', '--read-only', '--workflows', 'invoices'],
        ['ci-inv', '--allow', 'start_run,abandon_run', '--workflows', ' invoices '],
      ] as const) {
        exits[name] = realm('serve', 'key', 'add', name, ...options).status;
      }
      // (1) red when an option is not read, an item is not trimmed, or format 2 is written for a
      //     file with no limits; (2) prints each exit, the format and every key's limits.
      expect({ exits, formatWithoutLimits, file: file() }).toStrictEqual({
        exits: { plain: 0, dash: 0, ci: 0, inv: 0, 'ro-inv': 0, 'ci-inv': 0 },
        formatWithoutLimits: 1,
        file: {
          format: 2,
          keys: [
            ['plain', null],
            ['dash', { read_only: true }],
            ['ci', { tools: ['start_run', 'get_run_state'] }],
            ['inv', { workflows: ['invoices', 'refunds'] }],
            ['ro-inv', { read_only: true, workflows: ['invoices'] }],
            ['ci-inv', { tools: ['start_run', 'abandon_run'], workflows: ['invoices'] }],
          ],
        },
      });
    },
    BUDGET,
  );
});

describe("check 7 — key add's refusals (Behaviour 1, Words 5)", () => {
  const NOTHING = 'No key was changed.';
  for (const [label, options, line] of [
    [
      '--read-only with --allow',
      ['--read-only', '--allow', 'get_run_state'],
      `Error: --read-only and --allow cannot be used together. ${NOTHING}`,
    ],
    [
      'a tool realm serve does not offer',
      ['--allow', 'start_run,present_question'],
      `Error: --allow names 'present_question', which is not a tool realm serve offers. ${NOTHING} Its tools: ${TOOLS_LINE}.`,
    ],
    [
      'an unknown name with a control character, printed escaped',
      ['--allow', 'start\u0007run'],
      `Error: --allow names 'start\\u0007run', which is not a tool realm serve offers. ${NOTHING} Its tools: ${TOOLS_LINE}.`,
    ],
    [
      '--allow create_workflow with --workflows',
      ['--allow', 'start_run,create_workflow', '--workflows', 'invoices'],
      `Error: --allow names create_workflow, which a key with --workflows cannot use. ${NOTHING}`,
    ],
    [
      'an empty --allow item',
      ['--allow', 'start_run,,abandon_run'],
      `Error: --allow has an empty item. ${NOTHING}`,
    ],
    ['an empty --allow', ['--allow', ''], `Error: --allow has an empty item. ${NOTHING}`],
    [
      'an empty --workflows item (spaces only)',
      ['--workflows', 'invoices, '],
      `Error: --workflows has an empty item. ${NOTHING}`,
    ],
  ] as const) {
    it(
      `${label}: refused with its line, exit 1, the file unchanged`,
      () => {
        expect(realm('serve', 'key', 'add', 'seed').status).toBe(0);
        const before = fileState();
        const r = realm('serve', 'key', 'add', 'new', ...options);
        // (1) red when this refusal is dropped (the key is made); (2) prints the exit, both
        //     streams and whether the file changed.
        expect({ ...r, unchanged: fileState() === before }).toStrictEqual({
          status: 1,
          stdout: '',
          stderr: `${line}\n`,
          unchanged: true,
        });
      },
      BUDGET,
    );
  }
});

describe("check 7 — key list's limits words (Behaviour 6)", () => {
  it(
    'a key with no limits prints its line unchanged; a limited key appends its limits',
    () => {
      for (const [name, ...options] of [
        ['a-plain'],
        ['b-dash', '--read-only'],
        ['c-ci', '--allow', 'start_run,get_run_state'],
        ['d-inv', '--workflows', 'invoices,refunds'],
        ['e-both', '--allow', 'start_run,get_run_state', '--workflows', 'invoices'],
        ['f-ro-inv', '--read-only', '--workflows', 'invoices'],
        ['g-odd', '--workflows', 'inv\u0007'],
      ] as const) {
        expect(realm('serve', 'key', 'add', name, ...options).status).toBe(0);
      }
      const r = realm('serve', 'key', 'list');
      // (1) red when list drops or rewords the limits, prints them for a key with none, or prints
      //     an operator-typed workflow id raw; (2) prints the exit and every line (instants masked).
      expect({
        status: r.status,
        lines: r.stdout
          .trimEnd()
          .split('\n')
          .map((l) => l.replace(/made \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/, 'made <when>')),
      }).toStrictEqual({
        status: 0,
        lines: [
          'a-plain  made <when>  does not end',
          'b-dash  made <when>  does not end  limits: read-only',
          'c-ci  made <when>  does not end  limits: tools start_run, get_run_state',
          'd-inv  made <when>  does not end  limits: workflows invoices, refunds',
          'e-both  made <when>  does not end  limits: tools start_run, get_run_state; workflows invoices',
          'f-ro-inv  made <when>  does not end  limits: read-only; workflows invoices',
          // Correction 1: an id with anything but ASCII letters, digits, `.`, `_` and `-` is quoted.
          'g-odd  made <when>  does not end  limits: workflows "inv\\u0007"',
        ],
      });
    },
    BUDGET,
  );
});

describe('correction 1 — key list never states a limit a key does not have', () => {
  it(
    'a workflow id that could read as two ids, a second limit or a plain id is quoted, its direction controls written out',
    () => {
      for (const [name, ...options] of [
        ['h-semi', '--workflows', 'invoices; tools start_run'],
        ['i-comma', '--workflows', 'placeholder'],
        ['j-zw', '--workflows', 'invoices\u200b'],
        ['k-rtl', '--workflows', 'inv\u202eoices,pay\u202eroll'],
      ] as const) {
        expect(realm('serve', 'key', 'add', name, ...options).status).toBe(0);
      }
      // `key add` splits on commas, so an id holding `, ` reaches the file only by a hand edit.
      const path = serveKeysPath(home);
      writeFileSync(
        path,
        readFileSync(path, 'utf8').replace('"placeholder"', JSON.stringify('a, b')),
        'utf8',
      );
      const r = realm('serve', 'key', 'list');
      // (1) red when the quoting is removed (each id prints bare), when the escape is the one before
      //     this correction (U+202E prints raw), or when the bare test keeps state between calls;
      //     (2) prints the exit and each line's limits.
      expect({
        status: r.status,
        limits: r.stdout
          .trimEnd()
          .split('\n')
          .map((l) => l.slice(l.indexOf('limits: '))),
      }).toStrictEqual({
        status: 0,
        limits: [
          'limits: workflows "invoices; tools start_run"',
          'limits: workflows "a, b"',
          'limits: workflows "invoices\u200b"',
          'limits: workflows "inv\\u202eoices", "pay\\u202eroll"',
        ],
      });
    },
    BUDGET,
  );

  it(
    "key add's echo of a refused name writes out U+202E",
    () => {
      const r = realm('serve', 'key', 'add', 'bad\u202ename');
      // (1) red when escapedKeyName is the one before this correction (the raw character prints);
      //     (2) prints the exit and both streams.
      expect(r).toStrictEqual({
        status: 1,
        stdout: '',
        stderr:
          "Error: 'bad\\u202ename' is not a key name: use 1 to 64 characters from a-z, 0-9, '.', '_' and '-', starting with a letter or a digit. No key was changed.\n",
      });
    },
    BUDGET,
  );
});

// ---- Watcher W3 (prompt watcher-w3-watch-key.md rev 1): `--watch`, a key that only watches runs ----

const READING = 'list_workflows, get_workflow_protocol, get_run_state, get_workflow_schema';
const W3_NOTHING = 'No key was changed.';
const W3_HELP =
  "the key only watches runs: it may call only the reading tools, and sees each run's shape, never its data";
const R1 = `Error: --watch and --read-only cannot be used together: --watch already allows only the reading tools. ${W3_NOTHING}`;
const R2 = (tool: string): string =>
  `Error: --allow names ${tool}, which a key with --watch cannot use: it may call only the reading tools (${READING}). ${W3_NOTHING}`;

describe('W3 check 1 — --watch reaches the key file, through the real command', () => {
  it(
    '--watch alone, with --workflows and with --allow: stored as limits, format 2; --help lists --watch',
    () => {
      const exits: Record<string, number | null> = {};
      for (const [name, ...options] of [
        ['w', '--watch'],
        ['w-inv', '--watch', '--workflows', 'a,b'],
        ['w-two', '--watch', '--allow', 'get_run_state,list_workflows'],
      ] as const) {
        exits[name] = realm('serve', 'key', 'add', name, ...options).status;
      }
      const help = realm('serve', 'key', 'add', '--help');
      // Commander wraps a long description: the help's text with its whitespace collapsed.
      const helpText = help.stdout.replace(/\s+/g, ' ');
      // (1) red when the option is not registered (commander refuses it: exit 1, nothing stored),
      //     when the flag is not mapped into `limits`, or when the help words change; (2) prints
      //     each exit, the file and whether the help holds the --watch line.
      expect({
        exits,
        file: file(),
        help: help.status,
        helpLine: helpText.includes(`--watch ${W3_HELP}`),
      }).toStrictEqual({
        exits: { w: 0, 'w-inv': 0, 'w-two': 0 },
        file: {
          format: 2,
          keys: [
            ['w', { watch: true }],
            ['w-inv', { watch: true, workflows: ['a', 'b'] }],
            ['w-two', { watch: true, tools: ['get_run_state', 'list_workflows'] }],
          ],
        },
        help: 0,
        helpLine: true,
      });
    },
    BUDGET,
  );

  it(
    'removing another key rewrites a watch entry byte for byte (add and the reader put watch in one place)',
    () => {
      expect(
        realm(
          'serve',
          'key',
          'add',
          'w',
          '--watch',
          '--allow',
          'get_run_state',
          '--workflows',
          'inv',
        ).status,
      ).toBe(0);
      const before = readFileSync(serveKeysPath(home), 'utf8');
      expect(realm('serve', 'key', 'add', 'other').status).toBe(0);
      const removed = realm('serve', 'key', 'remove', 'other').status;
      // (1) red when the reader rebuilds the entry with `watch` in another place than add put it;
      //     (2) prints the exit and whether the text is the same.
      expect({ removed, same: readFileSync(serveKeysPath(home), 'utf8') === before }).toStrictEqual(
        { removed: 0, same: true },
      );
    },
    BUDGET,
  );
});

describe('W3 checks 3, 4 and 5 — the two refusals, and where they stand in the order', () => {
  for (const [label, options, line] of [
    ['check 3, R1: --watch with --read-only', ['--watch', '--read-only'], R1],
    [
      'check 4, R2: --watch with a tool that is not a reading tool, named first as typed',
      ['--watch', '--allow', 'get_run_state,start_run'],
      R2('start_run'),
    ],
    [
      'check 5: --watch --read-only --allow → (a) before R1',
      ['--watch', '--read-only', '--allow', 'get_run_state'],
      `Error: --read-only and --allow cannot be used together. ${W3_NOTHING}`,
    ],
    [
      'check 5: --watch --read-only with an empty --workflows → R1 before (d)',
      ['--watch', '--read-only', '--workflows', ''],
      R1,
    ],
    [
      'check 5: --watch --allow nosuchtool → (e) before R2',
      ['--watch', '--allow', 'nosuchtool'],
      `Error: --allow names 'nosuchtool', which is not a tool realm serve offers. ${W3_NOTHING} Its tools: ${TOOLS_LINE}.`,
    ],
    [
      'check 5: --watch --allow create_workflow --workflows x → R2 before (g)',
      ['--watch', '--allow', 'create_workflow', '--workflows', 'x'],
      R2('create_workflow'),
    ],
  ] as const) {
    it(
      `${label}: refused with its line, exit 1, the file unchanged`,
      () => {
        expect(realm('serve', 'key', 'add', 'seed').status).toBe(0);
        const before = fileState();
        const r = realm('serve', 'key', 'add', 'new', ...options);
        // (1) red when this refusal is dropped (another refusal prints, or the key is made) or moved
        //     in the order; (2) prints the exit, both streams and whether the file changed.
        expect({ ...r, unchanged: fileState() === before }).toStrictEqual({
          status: 1,
          stdout: '',
          stderr: `${line}\n`,
          unchanged: true,
        });
      },
      BUDGET,
    );
  }
});

describe("W3 check 7 — key list's watch words", () => {
  it(
    'a watch key alone, and one with tools and workflows: watch-only first',
    () => {
      for (const [name, ...options] of [
        ['w-alone', '--watch'],
        ['w-all', '--watch', '--allow', 'get_run_state', '--workflows', 'invoices'],
      ] as const) {
        expect(realm('serve', 'key', 'add', name, ...options).status).toBe(0);
      }
      const r = realm('serve', 'key', 'list');
      // (1) red when the part is missing, reworded or not first; (2) prints the exit and each
      //     line's limits.
      expect({
        status: r.status,
        limits: r.stdout
          .trimEnd()
          .split('\n')
          .map((l) => l.slice(l.indexOf('limits: '))),
      }).toStrictEqual({
        status: 0,
        limits: [
          'limits: watch-only (run values hidden); tools get_run_state; workflows invoices',
          'limits: watch-only (run values hidden)',
        ],
      });
    },
    BUDGET,
  );
});

describe('W3 — the words, where each is shown (D1–D4, D3b, C1)', () => {
  const ROOT = join(HERE, '..', '..', '..', '..');
  const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
  const PAGE = 'docs/reference/cli/realm-mcp-and-serve.md';
  const SENTENCES: Array<[string, string, string]> = [
    [
      'D1, the synopsis',
      PAGE,
      '`realm serve key add <name> [--expires <when>] [--watch] [--read-only \\| --allow <tools>] [--workflows <ids>]`',
    ],
    [
      'D1, the last sentence',
      PAGE,
      "`--watch`, `--read-only`, `--allow` and `--workflows` limit what the key may do: see [A key's limits](#a-keys-limits).",
    ],
    [
      'D2',
      PAGE,
      '`limits: read-only`, `limits: watch-only (run values hidden)`, `limits: tools <a>, <b>`, `limits: workflows <x>, <y>`, or several of these joined by `; ` (`limits: tools start_run, get_run_state; workflows invoices`).',
    ],
    [
      'D3',
      PAGE,
      "- `--watch`: the key only watches runs, for a dashboard or a teammate who checks progress. It may call only the reading tools. Every reply it gets shows each run's shape and none of its data: the run's ids, status and times, each step's attempts, times and costs, and each failure's kind and code stay readable. The run's parameters, a gate's preview of a step's output, a failure's words and the prompt fingerprints show only as their type and size (a list or an object as one shape), the approval question reads `withheld (this key only watches runs)`, and the reply's receipt says `values_cause: watch_key`. The workflows themselves, as `list_workflows` and `get_workflow_protocol` show them, stay readable. With `--allow`, it takes reading tools only; with `--workflows`, it watches only those workflows' runs.",
    ],
    [
      'D3b',
      PAGE,
      '`--read-only` and `--allow` cannot be used together, nor can `--watch` and `--read-only`; beside `--watch`, `--allow` takes reading tools only; and `--allow create_workflow` cannot be used with `--workflows`.',
    ],
    [
      'D4',
      PAGE,
      "- `Key '<name>' may not call <tool>: it only watches runs, so it may call only the reading tools (list_workflows, get_workflow_protocol, get_run_state, get_workflow_schema). Ask the server's operator for a key that allows it.`",
    ],
    [
      'C1',
      'CHANGELOG.md',
      "- **`realm serve key add` takes `--watch`: a key for a dashboard or a teammate that only watches runs.** It may call only the reading tools, and each reply shows the run's shape (ids, status, times, each step's attempts, times and costs, each failure's kind and code), never its data. Beside it, `--allow` takes reading tools only and `--workflows` narrows it to those workflows' runs; `realm serve key list` shows it as `watch-only (run values hidden)`. See [A key's limits](docs/reference/cli/realm-mcp-and-serve.md#a-keys-limits).",
    ],
  ];
  for (const [label, path, sentence] of SENTENCES) {
    it(`${label}: ${path}`, () => {
      // (1) red when the sentence is changed or dropped; (2) prints the label and a boolean.
      expect({ [label]: read(path).includes(sentence) }).toStrictEqual({ [label]: true });
    });
  }
});
