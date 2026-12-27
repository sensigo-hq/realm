// #651, unit 651-L: a value whose type is not the one its reference page gives it, and a tool
// server that breaks its table's two promises, get ONE `FIELD_TYPE_MISMATCH` error each, naming
// the field, the expected type, the kind the file has and the line. This door returns the definition
// with the finding, as run, test, agent and listen need; validate, register and watch refuse the
// file on it (the CLI's field-types-651l.test.ts and watch.test.ts).
//
// BASE carries every checked field at its documented type and loads with no finding at all
// (check 2). Each cell of check 1 changes one line of it, so every line number below is BASE's.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowError } from '../types/workflow-error.js';
import type { LoaderWarning } from './diagnostics.js';
import {
  loadWorkflowFromFile,
  loadWorkflowFromFileWithDiagnostics,
  loadWorkflowFromStringWithDiagnostics,
} from './yaml-loader.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
/** CP-3a's planted file: the one tracked-beside-the-corpus file that uses a template. */
const PLANTED = join(HERE, 'fixtures/workflow-schema/template-reference.yaml');

const BASE = `id: field-types
name: Field types
version: 1
description: Every checked field at its documented type.
profiles_dir: profiles
protocol:
  quick_start: Run it.
templates: {}
services:
  svc:
    adapter: http
mcp_servers:
  - id: docs
    transport: stdio
    command: node
steps:
  fetch:
    execution: auto
    description: Fetch it.
    handler: fetch_it
    config: {}
    input_map: { order: run.params.order }
    idempotent: true
  check:
    execution: guard
    description: Check it.
    depends_on: [fetch]
    abort_unless: "fetch.ok == true"
    abort_message: Stopped.
  ask:
    execution: agent
    description: Ask it.
    depends_on: [check]
    instructions: Do it.
    agent_profile: writer
  review:
    execution: auto
    description: Review it.
    depends_on: [ask]
    trust: human_confirmed
    gate:
      owner: ops
      message: Approve?
`;

/** BASE with each `[from, to]` replaced; each `from` must occur exactly once. */
function plant(...changes: ReadonlyArray<readonly [string, string]>): string {
  let text = BASE;
  for (const [from, to] of changes) {
    expect(text.split(from).length - 1, `'${from}' occurs once in BASE`).toBe(1);
    text = text.replace(from, to);
  }
  return text;
}

/** Every finding of the string door, and the refusal when there is one. */
function load(text: string): { warnings: LoaderWarning[]; refusal: string | undefined } {
  try {
    return { warnings: loadWorkflowFromStringWithDiagnostics(text).warnings, refusal: undefined };
  } catch (err) {
    if (!(err instanceof WorkflowError)) throw err;
    return { warnings: [...(err.warnings ?? [])], refusal: err.message };
  }
}

const mismatches = (warnings: readonly LoaderWarning[]): LoaderWarning[] =>
  warnings.filter((w) => w.code === 'FIELD_TYPE_MISMATCH');

/** A position, all four bounds. */
const at = (line: number, column: number, endLine: number, endColumn: number) => ({
  line,
  column,
  endLine,
  endColumn,
});

const ID = { id: 'field-types' };
const top = (key: string, message: string, pos: ReturnType<typeof at>, id = ID) => ({
  code: 'FIELD_TYPE_MISMATCH',
  severity: 'error',
  message,
  scope: 'workflow',
  key,
  ...id,
  ...pos,
});
const step = (name: string, key: string, message: string, pos: ReturnType<typeof at>) => ({
  code: 'FIELD_TYPE_MISMATCH',
  severity: 'error',
  message,
  scope: 'step',
  key,
  ...ID,
  step: name,
  ...pos,
});

const FETCH = at(17, 3, 17, 8);
const CHECK = at(24, 3, 24, 8);
const ASK = at(30, 3, 30, 6);
const REVIEW = at(36, 3, 36, 9);

/**
 * Check 1: one cell per message shape of the prompt's item 2 (22: 9 top-level, 4 tool-server,
 * 9 step), plus the tool server without an id (Amendment 4). Each: the planted change, then the one
 * finding it must give, every field of it.
 */
const SHAPES: ReadonlyArray<{
  name: string;
  change: ReadonlyArray<readonly [string, string]>;
  finding: Record<string, unknown>;
}> = [
  {
    name: "top: 'id'",
    change: [['id: field-types\n', 'id: 5\n']],
    finding: top(
      'id',
      `'id' must be a string, not a number (line 1)`,
      at(1, 1, 1, 3),
      {} as typeof ID,
    ),
  },
  {
    name: "top: 'name'",
    change: [['name: Field types', 'name: 5']],
    finding: top('name', `'name' must be a string, not a number (line 2)`, at(2, 1, 2, 5)),
  },
  {
    name: "top: 'description'",
    change: [['description: Every checked field at its documented type.', 'description: 5']],
    finding: top(
      'description',
      `'description' must be a string, not a number (line 4)`,
      at(4, 1, 4, 12),
    ),
  },
  {
    name: "top: 'profiles_dir'",
    change: [['profiles_dir: profiles', 'profiles_dir: 5']],
    finding: top(
      'profiles_dir',
      `'profiles_dir' must be a string, not a number (line 5)`,
      at(5, 1, 5, 13),
    ),
  },
  {
    name: "top: 'protocol'",
    change: [['protocol:\n  quick_start: Run it.\n', 'protocol: x\n']],
    finding: top('protocol', `'protocol' must be a map, not a string (line 6)`, at(6, 1, 6, 9)),
  },
  {
    name: "top: 'protocol.quick_start'",
    change: [['quick_start: Run it.', 'quick_start: 5']],
    finding: top(
      'protocol.quick_start',
      `'protocol.quick_start' must be a string, not a number (line 7)`,
      at(7, 3, 7, 14),
    ),
  },
  {
    name: "top: 'templates'",
    change: [['templates: {}', 'templates: x']],
    finding: top('templates', `'templates' must be a map, not a string (line 8)`, at(8, 1, 8, 10)),
  },
  {
    name: "top: 'services'",
    change: [['services:\n  svc:\n    adapter: http\n', 'services: [svc]\n']],
    finding: top('services', `'services' must be a map, not a list (line 9)`, at(9, 1, 9, 9)),
  },
  {
    name: "top: 'services.<name>'",
    change: [['  svc:\n    adapter: http\n', '  svc: ~\n']],
    finding: top(
      'services.svc',
      `'services.svc' must be a map, not empty (line 10)`,
      at(10, 3, 10, 6),
    ),
  },
  {
    name: "tool server: 'transport' not a string",
    change: [['transport: stdio', 'transport: 5']],
    finding: top(
      'mcp_servers.docs.transport',
      `mcp_servers 'docs': 'transport' must be a string, not a number (line 14)`,
      at(14, 5, 14, 14),
    ),
  },
  {
    name: "tool server: 'command' not a string",
    change: [['command: node', 'command: [node]']],
    finding: top(
      'mcp_servers.docs.command',
      `mcp_servers 'docs': 'command' must be a string, not a list (line 15)`,
      at(15, 5, 15, 12),
    ),
  },
  {
    // The entry's line: the entry starts at its first key and ends where its last key ends.
    name: "tool server: missing 'command'",
    change: [['    command: node\n', '']],
    finding: top(
      'mcp_servers.docs.command',
      `mcp_servers 'docs': missing 'command' (line 13)`,
      at(13, 5, 14, 14),
    ),
  },
  {
    name: "tool server: 'transport' not stdio",
    change: [['transport: stdio', 'transport: http']],
    finding: top(
      'mcp_servers.docs.transport',
      `mcp_servers 'docs': 'transport' must be stdio, not 'http' (line 14)`,
      at(14, 5, 14, 14),
    ),
  },
  {
    name: 'tool server without an id (Amendment 4): named by its number, key with brackets',
    change: [['    command: node\n', '    command: node\n  - command: 5\n']],
    finding: top(
      'mcp_servers[2].command',
      `mcp_servers entry 2: 'command' must be a string, not a number (line 16)`,
      at(16, 5, 16, 12),
    ),
  },
  {
    name: "step: 'description'",
    change: [['description: Fetch it.', 'description: 5']],
    finding: step(
      'fetch',
      'description',
      `Step 'fetch': 'description' must be a string, not a number (step at line 17)`,
      FETCH,
    ),
  },
  {
    name: "step: 'abort_message'",
    change: [['abort_message: Stopped.', 'abort_message: 5']],
    finding: step(
      'check',
      'abort_message',
      `Step 'check': 'abort_message' must be a string, not a number (step at line 24)`,
      CHECK,
    ),
  },
  {
    name: "step: 'instructions'",
    change: [['instructions: Do it.', 'instructions: [Do it.]']],
    finding: step(
      'ask',
      'instructions',
      `Step 'ask': 'instructions' must be a string, not a list (step at line 30)`,
      ASK,
    ),
  },
  {
    name: "step: 'agent_profile'",
    change: [['agent_profile: writer', 'agent_profile: 5']],
    finding: step(
      'ask',
      'agent_profile',
      `Step 'ask': 'agent_profile' must be a string, not a number (step at line 30)`,
      ASK,
    ),
  },
  {
    name: "step: 'handler'",
    change: [['handler: fetch_it', 'handler: 5']],
    finding: step(
      'fetch',
      'handler',
      `Step 'fetch': 'handler' must be a string, not a number (step at line 17)`,
      FETCH,
    ),
  },
  {
    name: "step: 'config'",
    change: [['config: {}', 'config: x']],
    finding: step(
      'fetch',
      'config',
      `Step 'fetch': 'config' must be a map, not a string (step at line 17)`,
      FETCH,
    ),
  },
  {
    name: "step: 'idempotent'",
    change: [['idempotent: true', 'idempotent: "yes"']],
    finding: step(
      'fetch',
      'idempotent',
      `Step 'fetch': 'idempotent' must be true or false, not a string (step at line 17)`,
      FETCH,
    ),
  },
  {
    name: "step: 'input_map'",
    change: [['input_map: { order: run.params.order }', 'input_map: x']],
    finding: step(
      'fetch',
      'input_map',
      `Step 'fetch': 'input_map' must be a map, not a string (step at line 17)`,
      FETCH,
    ),
  },
  {
    name: "step: 'gate.owner'",
    change: [['owner: ops', 'owner: 5']],
    finding: step(
      'review',
      'gate.owner',
      `Step 'review': 'gate.owner' must be a string, not a number (step at line 36)`,
      REVIEW,
    ),
  },
];

describe('651-L: FIELD_TYPE_MISMATCH', () => {
  it('check 2: BASE, every checked field at its documented type, loads with no warning', () => {
    expect(load(BASE)).toEqual({ warnings: [], refusal: undefined });
  });

  it('check 1 counts 22 message shapes, plus the tool server without an id', () => {
    expect(SHAPES.length).toBe(23);
  });

  it.each(SHAPES)('check 1, $name: one finding, every field, and the file loads', (c) => {
    const { warnings, refusal } = load(plant(...c.change));
    expect(refusal).toBeUndefined();
    expect(mismatches(warnings)).toEqual([c.finding]);
    // The one renderer prints it, so the message carries no prefix of its own.
    expect(String(c.finding['message'])).not.toMatch(/^⚠/);
  });

  // Item 3: `null` is "empty" for every member: present, and not the documented type.
  it.each([
    ['id: field-types\n', 'id: ~\n', "'id' must be a string, not empty (line 1)"],
    ['name: Field types', 'name: ~', "'name' must be a string, not empty (line 2)"],
    [
      'description: Every checked field at its documented type.',
      'description: ~',
      "'description' must be a string, not empty (line 4)",
    ],
    ['profiles_dir: profiles', 'profiles_dir: ~', "'profiles_dir' must be a string, not empty"],
    ['protocol:\n  quick_start: Run it.\n', 'protocol: ~\n', "'protocol' must be a map, not empty"],
    [
      'quick_start: Run it.',
      'quick_start: ~',
      "'protocol.quick_start' must be a string, not empty",
    ],
    ['templates: {}', 'templates: ~', "'templates' must be a map, not empty (line 8)"],
    [
      'services:\n  svc:\n    adapter: http\n',
      'services: ~\n',
      "'services' must be a map, not empty",
    ],
    ['transport: stdio', 'transport: ~', "'transport' must be a string, not empty (line 14)"],
    ['command: node', 'command: ~', "'command' must be a string, not empty (line 15)"],
    ['description: Fetch it.', 'description: ~', "'description' must be a string, not empty"],
    ['abort_message: Stopped.', 'abort_message: ~', "'abort_message' must be a string, not empty"],
    ['instructions: Do it.', 'instructions: ~', "'instructions' must be a string, not empty"],
    ['agent_profile: writer', 'agent_profile: ~', "'agent_profile' must be a string, not empty"],
    ['handler: fetch_it', 'handler: ~', "'handler' must be a string, not empty"],
    ['config: {}', 'config: ~', "'config' must be a map, not empty"],
    ['idempotent: true', 'idempotent: ~', "'idempotent' must be true or false, not empty"],
    [
      'input_map: { order: run.params.order }',
      'input_map: ~',
      "'input_map' must be a map, not empty",
    ],
    ['owner: ops', 'owner: ~', "'gate.owner' must be a string, not empty"],
  ] as const)('item 3: %s → null gives one finding saying "empty"', (from, to, says) => {
    const found = mismatches(load(plant([from, to])).warnings);
    expect(found.map((w) => w.message)).toEqual([expect.stringContaining(says)]);
  });

  it('item 3: a date is "a date"', () => {
    const found = mismatches(load(plant(['name: Field types', 'name: 2026-12-02'])).warnings);
    expect(found.map((w) => w.message)).toEqual([`'name' must be a string, not a date (line 2)`]);
  });

  it("item 3: a child of a mistyped parent is not checked — 'protocol: x' gives one finding", () => {
    // `gate: 5` is the loader's own refusal ("'gate' must be an object"), and nothing about owner.
    const gate = load(plant(['gate:\n      owner: ops\n      message: Approve?\n', 'gate: 5\n']));
    expect(gate.refusal).toContain("Step 'review': 'gate' must be an object");
    expect(mismatches(gate.warnings)).toEqual([]);
    const services = load(plant(['services:\n  svc:\n    adapter: http\n', 'services: [~]\n']));
    expect(mismatches(services.warnings).map((w) => w.key)).toEqual(['services']);
  });

  it('item 3: a top-level finding rides the refusal for a missing required field', () => {
    const { warnings, refusal } = load(
      plant(['id: field-types\n', 'id: 5\n'], ['version: 1\n', '']),
    );
    expect(refusal).toContain("Missing required field: 'version'");
    expect(mismatches(warnings).map((w) => w.message)).toEqual([
      `'id' must be a string, not a number (line 1)`,
    ]);
  });

  it('item 3: a tool-server entry that is not a map, and a list that is not one, are left alone', () => {
    const scalar = load(plant(['    command: node\n', '    command: node\n  - plain\n']));
    expect(mismatches(scalar.warnings)).toEqual([]);
    const notList = load(
      plant([
        'mcp_servers:\n  - id: docs\n    transport: stdio\n    command: node\n',
        'mcp_servers: x\n',
      ]),
    );
    expect(mismatches(notList.warnings)).toEqual([]);
  });

  // Amendment 2: where the step's kind prohibits the key, the registry's refusal is the one finding.
  it.each([
    [
      'idempotent on an agent step',
      'instructions: Do it.',
      'instructions: Do it.\n    idempotent: "yes"',
      "'idempotent' is only valid on execution: auto steps",
    ],
    [
      'abort_message on an auto step',
      'handler: fetch_it',
      'handler: fetch_it\n    abort_message: 5',
      "'abort_message' is only valid on execution: guard steps",
    ],
    [
      'agent_profile on an auto step',
      'handler: fetch_it',
      'handler: fetch_it\n    agent_profile: 5',
      "'agent_profile' is only valid on execution: agent steps",
    ],
    [
      'handler on a guard step',
      'abort_message: Stopped.',
      'abort_message: Stopped.\n    handler: 5',
      "Step 'check': 'handler'",
    ],
    [
      'input_map on an agent step',
      'instructions: Do it.',
      'instructions: Do it.\n    input_map: x',
      "Step 'ask': 'input_map'",
    ],
  ] as const)('Amendment 2: %s → the registry refusal only', (_, from, to, refusalSays) => {
    const { warnings, refusal } = load(plant([from, to]));
    expect(refusal).toContain(refusalSays);
    expect(mismatches(warnings)).toEqual([]);
  });

  // An error rides the block's refusal, as every error of a refused block does (its warnings do
  // not). With the trust, this finding is the only one: SHAPES' 'gate.owner' cell.
  it.each([
    ['no trust on an auto step', '    trust: human_confirmed\n', "the 'gate:' block is refused"],
    [
      'a gate on a guard step',
      '    execution: auto\n    description: Review it.\n    depends_on: [ask]\n    trust: human_confirmed\n',
      "'gate' is not valid on execution: guard",
    ],
  ] as const)('a refused gate block (%s) gets its gate.owner error too', (kind, from, says) => {
    const { warnings, refusal } = load(
      plant(
        [
          from,
          kind.startsWith('no trust')
            ? ''
            : '    execution: guard\n    description: Review it.\n    depends_on: [ask]\n    abort_unless: "ask.ok == true"\n',
        ],
        ['owner: ops', 'owner: 5'],
      ),
    );
    // (1) red when the finding is left out on a refused block, or the refusal goes; (2) prints both.
    expect(refusal).toContain(says);
    expect(mismatches(warnings).map((w) => [w.key, w.severity, w.message])).toEqual([
      [
        'gate.owner',
        'error',
        "Step 'review': 'gate.owner' must be a string, not a number (step at line 36)",
      ],
    ]);
  });

  it("a gated step's non-text instructions keep their one TEMPLATED_FIELD_NOT_TEXT finding", () => {
    const { warnings } = load(
      plant(['    trust: human_confirmed\n', '    trust: human_confirmed\n    instructions: 5\n']),
    );
    expect(warnings.map((w) => w.code)).toEqual(['TEMPLATED_FIELD_NOT_TEXT']);
  });

  it('check 6(c): a mistype inside a used template has no line clause and no position', () => {
    const text = plant(
      [
        'templates: {}',
        'templates:\n  t:\n    steps:\n      run: { description: d, execution: auto, handler: 5 }',
      ],
      ['  check:\n', '  use_it: { use_template: t, prefix: tp }\n  check:\n'],
    );
    const found = mismatches(load(text).warnings);
    expect(found).toEqual([
      {
        code: 'FIELD_TYPE_MISMATCH',
        severity: 'error',
        message: `Step 'tp_run': 'handler' must be a string, not a number`,
        scope: 'step',
        key: 'handler',
        ...ID,
        step: 'tp_run',
      },
    ]);
  });

  it('item 3: the steps of a template no step uses are not checked (#648)', () => {
    const text = plant([
      'templates: {}',
      'templates:\n  t:\n    steps:\n      run: { description: d, execution: auto, handler: 5 }',
    ]);
    expect(mismatches(load(text).warnings)).toEqual([]);
  });
});

describe('651-L: an existing cite inside a list entry gains its exact line', () => {
  it('SCHEMA_STRICT_ADVISORY on a keyword inside an anyOf entry cites that keyword, in the message and the position', () => {
    const text = `id: w
name: W
version: 1
steps:
  a:
    description: d
    execution: agent
    input_schema:
      type: object
      properties:
        x:
          anyOf:
            - type: [string, number]
            - type: boolean
`;
    const advisory = loadWorkflowFromStringWithDiagnostics(text).warnings.filter(
      (w) => w.code === 'SCHEMA_STRICT_ADVISORY',
    );
    // Before 651-L the list entry had no position, so both fell back to 'input_schema' (line 8).
    expect(
      advisory.map((w) => [
        w.message.endsWith('(line 13)'),
        w.line,
        w.column,
        w.endLine,
        w.endColumn,
      ]),
    ).toEqual([[true, 13, 15, 13, 19]]);
  });
});

describe('651-L: the file door', () => {
  let dir: string | undefined;
  afterEach(() => {
    vi.restoreAllMocks();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  /** BASE's text written as a workflow file, with the agent step's profile beside it. */
  function fileOf(text: string): string {
    dir = mkdtempSync(join(tmpdir(), 'realm-651l-'));
    mkdirSync(join(dir, 'profiles'));
    writeFileSync(join(dir, 'profiles', 'writer.md'), 'You write.\n');
    writeFileSync(join(dir, 'workflow.yaml'), text);
    return join(dir, 'workflow.yaml');
  }

  it('check 5: loadWorkflowFromFile returns the definition and prints the line on stderr', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const definition = loadWorkflowFromFile(fileOf(plant(['name: Field types', 'name: 5'])));
    expect(definition.id).toBe('field-types');
    expect(warn.mock.calls.map((c) => c[0])).toContain(
      `⚠ 'name' must be a string, not a number (line 2)`,
    );
  });

  it("check 5: 'profiles_dir: 5' loads with its finding and reads profiles from the default folder", () => {
    const { definition, warnings } = loadWorkflowFromFileWithDiagnostics(
      fileOf(plant(['profiles_dir: profiles', 'profiles_dir: 5'])),
    );
    expect(mismatches(warnings).map((w) => w.message)).toEqual([
      `'profiles_dir' must be a string, not a number (line 5)`,
    ]);
    expect(Object.keys(definition.resolved_profiles ?? {})).toEqual(['writer']);
  });

  it("item 3: 'agent_profile: 5' gives its finding, then the profile lookup refuses as before, the finding beside it", () => {
    let caught: unknown;
    try {
      loadWorkflowFromFileWithDiagnostics(
        fileOf(plant(['agent_profile: writer', 'agent_profile: 5'])),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WorkflowError);
    expect((caught as WorkflowError).message).toContain("agent_profile '5' not found");
    expect(mismatches((caught as WorkflowError).warnings ?? []).map((w) => w.key)).toEqual([
      'agent_profile',
    ]);
  });
});

describe('651-L check 3: no tracked workflow file has a mistyped value', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /** Every tracked `*workflow.yaml` (the CLI's 0.49.0 corpus among them), and CP-3a's planted file. */
  function corpus(): string[] {
    const listed = spawnSync('git', ['ls-files', '-z', '--', '*workflow.yaml'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
    const files = listed.stdout
      .split('\0')
      .filter((f) => f !== '')
      .map((f) => join(ROOT, f));
    return [...files, PLANTED];
  }

  const shown = (w: LoaderWarning): string => `${w.severity}: ${w.message}`;
  /** Each file's findings: the load's own, or the refusal's attached ones, and which. */
  function sweep(files: readonly string[]): { file: string; how: string; found: string[] }[] {
    return files.map((path) => {
      const file = relative(ROOT, path);
      try {
        const { warnings } = loadWorkflowFromFileWithDiagnostics(path);
        return { file, how: 'loads', found: mismatches(warnings).map(shown) };
      } catch (err) {
        if (!(err instanceof WorkflowError)) throw err;
        return {
          file,
          how: `refused: ${err.message.slice(0, 80)}`,
          found: mismatches(err.warnings ?? []).map(shown),
        };
      }
    });
  }

  it('every tracked workflow file and the planted file: zero FIELD_TYPE_MISMATCH', () => {
    const files = corpus();
    const rows = sweep(files);
    // The instrument accounts for its input: at least the 43 tracked files of 8e98f076 (9 of them
    // the 0.49.0 corpus) and the planted file. All load but one, the upgrade story's old file, which
    // the loader refuses at the end of the parse (its collected errors), after every step was
    // walked, so its attached findings are complete.
    expect({
      files: rows.length >= 44,
      corpus049: rows.filter((r) => r.file.includes('corpus/0.49.0/')).length >= 9,
      planted: rows.at(-1)?.file,
      refused: rows.filter((r) => r.how !== 'loads').map((r) => `${r.file}: ${r.how}`),
      warned: rows.filter((r) => r.found.length > 0),
    }).toEqual({
      files: true,
      corpus049: true,
      planted: relative(ROOT, PLANTED),
      refused: [
        "packages/cli/src/commands/fixtures/upgrade-story/intake/workflow.yaml: refused: Invalid workflow: Step 'summarise': 'input_schema' is refused by realm's validat",
      ],
      warned: [],
    });
    // A budget of its own: the cell starts `git ls-files` (the spawn-budget guard's rule).
  }, 30_000);

  it('the same sweep over a copy with `id: 5` planted finds exactly that one', () => {
    dir = mkdtempSync(join(tmpdir(), 'realm-651l-sweep-'));
    const copy = join(dir, 'workflow.yaml');
    writeFileSync(copy, plant(['id: field-types\n', 'id: 5\n']));
    const rows = sweep([copy]);
    expect(rows.flatMap((r) => r.found)).toEqual([
      `error: 'id' must be a string, not a number (line 1)`,
    ]);
  });
});
