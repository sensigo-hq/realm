// validate-record-cp3b.test.ts — CP-3b: the verdict record beside each registered copy, as the CLI
// writes it, on a real SQLite home. Check 3, the one predicate: `register` and `watch` record a
// `pass` by this Realm's version after their acceptance, once per distinct judgment; a refused file
// stores nothing and records nothing; `listen` and `agent --register` store a copy and record
// nothing. Check 4, `validate --registered <id>`: a whole judgment is recorded (`pass`, or `fail` with
// `--json`'s own `errors[]` as its findings), a judgment that is not whole is not (a recorded path
// gone, the extensions not loadable, `--extensions-module` given), a `create_workflow` copy is
// recorded with the checks it cannot run named, a copy it cannot read gets no row, and a member that
// throws costs one line on standard error and never the exit code.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  VERSION,
  type RecordedWorkflowCheck,
} from '@sensigo/realm';
import { registerCommand } from './register.js';
import { validateCommand } from './validate.js';
import { watchWorkflow } from './watch.js';
import { prepareListenWorkflows, type WorkflowEntry } from './listen.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

/** Another minor's version string, derived from this build's (never a literal). */
function otherMinor(): string {
  const [major, minor] = VERSION.split('.').map(Number) as [number, number];
  return `${major}.${minor > 0 ? minor - 1 : minor + 1}.0`;
}

let root: string;
let tree: string;
let h: TempHome;
let originalHome: string | undefined;
/** Every console line, in the order printed, with its stream. */
let lines: Array<{ stream: 'out' | 'err'; text: string }>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'realm-cp3b-home-'));
  tree = mkdtempSync(join(tmpdir(), 'realm-cp3b-tree-'));
  mkdirSync(join(tree, 'wf'), { recursive: true });
  h = await makeTempHome({ home: join(root, '.realm') });
  originalHome = process.env['HOME'];
  process.env['HOME'] = root;
  lines = [];
  const capture =
    (stream: 'out' | 'err') =>
    (...args: unknown[]): void => {
      for (const text of String(args[0]).split('\n')) lines.push({ stream, text });
    };
  vi.spyOn(console, 'log').mockImplementation(capture('out'));
  vi.spyOn(console, 'warn').mockImplementation(capture('err'));
  vi.spyOn(console, 'error').mockImplementation(capture('err'));
  exitSpy = vi.spyOn(process, 'exit').mockImplementation(((): never => {
    throw new Error('process.exit');
  }) as never);
});

afterEach(async () => {
  if (originalHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = originalHome;
  await h.cleanup();
  rmSync(root, { recursive: true, force: true });
  rmSync(tree, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const texts = (): string[] => lines.map((l) => l.text);
const stderr = (): string[] => lines.filter((l) => l.stream === 'err').map((l) => l.text);
/** The one `--json` document a command printed. */
const parseJson = (): Record<string, unknown> => {
  const out = lines.filter((l) => l.stream === 'out').map((l) => l.text);
  return JSON.parse(out.join('\n')) as Record<string, unknown>;
};
/** The rows on record for the current copy of `id`, oldest first, as [realm, verdict, findings, not_run]. */
async function rowsOf(id: string): Promise<unknown[]> {
  const listed = (await h.home.workflowStore.listChecks()).get(id) ?? [];
  return listed.map((c: RecordedWorkflowCheck) => [c.realm, c.verdict, c.findings, c.not_run]);
}
/** The exit code a command asked for; undefined when it returned. */
const exitCode = (): unknown => exitSpy.mock.calls[0]?.[0];
/** Runs a command whose action may call process.exit (mocked to throw). */
async function settle(run: Promise<unknown>): Promise<void> {
  await run.catch((err: unknown) => {
    if ((err as Error).message !== 'process.exit') throw err;
  });
}
function reset(): void {
  lines.length = 0;
  exitSpy.mockClear();
}

// ---- check 3: register and watch record; listen and agent --register do not ----

const WF = (id: string, extra = ''): string =>
  `id: ${id}\nname: ${id}\nversion: 1\nsteps:\n  a:\n    description: a\n    execution: auto\n${extra}`;

function wfFile(name: string, text: string): string {
  const dir = join(tree, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'workflow.yaml'), text, 'utf8');
  return dir;
}

const register = (args: string[]): Promise<void> =>
  settle(registerCommand.parseAsync(args, { from: 'user' }));

describe('CP-3b check 3 — the predicate: who records, and when', () => {
  it('register: a new file → one pass row by this version; the same file again → still one; after a row by another minor is the newest → a second row by this version', async () => {
    const dir = wfFile('r1', WF('reg-wf'));
    await register([dir]);
    const first = await rowsOf('reg-wf');
    await register([dir]);
    const second = await rowsOf('reg-wf');
    await h.home.workflowStore.recordCheck('reg-wf', {
      realm: otherMinor(),
      verdict: 'pass',
      findings: [],
      not_run: [],
    });
    await register([dir]);
    // (1) red when register records nothing, records a duplicate of the newest row, or does not
    //     record again once another minor's row is the newest; (2) prints the rows at each point
    //     and the exit.
    expect({ first, second, third: await rowsOf('reg-wf'), exit: exitCode() }).toEqual({
      first: [[VERSION, 'pass', [], []]],
      second: [[VERSION, 'pass', [], []]],
      third: [
        [VERSION, 'pass', [], []],
        [otherMinor(), 'pass', [], []],
        [VERSION, 'pass', [], []],
      ],
      exit: undefined,
    });
  });

  it('register: a file the loader refuses, one refused by policy, and a --strict refusal store nothing and record nothing', async () => {
    const refused = wfFile('r2', WF('refused-wf', '    gate:\n      choices: [approve, reject]\n'));
    const escalated = wfFile('r3', WF('escalated-wf', '    bogus_key: 1\n'));
    const strict = wfFile(
      'r4',
      WF(
        'strict-wf',
        '    timeout_seconds: 5\n    retry:\n      max_attempts: 3\n      backoff: fixed\n      base_delay_ms: 10\n      bogus_retry_key: 1\n',
      ),
    );
    const exits: unknown[] = [];
    for (const args of [[refused], [escalated], [strict, '--strict']]) {
      reset();
      await register(args);
      exits.push(exitCode());
    }
    const listed = await h.home.workflowStore.listChecks();
    const stored = (await h.home.workflowStore.list()).map((d) => d.id);
    // (1) red when a refusal stores the copy or records a row; (2) prints the exits, the stored ids
    //     and the listing's size.
    expect({ exits, stored, listed: listed.size }).toEqual({
      exits: [1, 1, 1],
      stored: [],
      listed: 0,
    });
  });

  it('watch: the start registers the file and records the same pass row through the same helper', async () => {
    const dir = wfFile('w1', WF('watch-wf'));
    const controller = new AbortController();
    const watching = watchWorkflow(
      join(dir, 'workflow.yaml'),
      h.home.workflowStore,
      controller.signal,
    );
    for (let i = 0; i < 100 && !texts().some((t) => t.includes('Registered: watch-wf')); i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    controller.abort();
    await watching;
    // (1) red when watch stores the copy without recording; (2) prints the rows.
    expect(await rowsOf('watch-wf')).toEqual([[VERSION, 'pass', [], []]]);
  });

  it('register when the record member throws: the copy stored, the Registered line as today, the record-failure line on standard error, exit unchanged', async () => {
    vi.spyOn(h.home.workflowStore, 'recordCheck').mockRejectedValue(
      new Error('database is locked.'),
    );
    await register([wfFile('r5', WF('busy-wf'))]);
    // (1) red when the failure stops the command (an exit, or the Registered line lost), goes to
    //     standard output, or the copy is not stored; (2) prints each.
    expect({
      stored: (await h.home.workflowStore.get('busy-wf')).id,
      registered: texts().includes('Registered: busy-wf v1 (1 step)'),
      onStderr: stderr().includes(
        'Could not record this check beside the copy: database is locked. Nothing else changes.',
      ),
      exit: exitCode(),
    }).toEqual({ stored: 'busy-wf', registered: true, onStderr: true, exit: undefined });
  });

  it('listen at start stores the routed copy and records nothing', async () => {
    const def = {
      id: 'listen-wf',
      name: 'listen-wf',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { a: { description: 'a', execution: 'auto' } },
    };
    const routes = new Map<string, WorkflowEntry>([
      [
        '/listen-wf',
        {
          path: '/listen-wf',
          definition: def as never,
          trigger: { type: 'webhook', auth: { mode: 'none' } },
          workflowDir: tree,
        },
      ],
    ]);
    const silent = { info() {}, warn() {}, error() {}, debug() {} };
    const loader = (async () => ({
      registry: {},
      manifest: { modules: [], adapters: [], handlers: [], processors: [] },
    })) as never;
    await prepareListenWorkflows(
      routes,
      { workflowStore: h.home.workflowStore, logger: silent as never },
      loader,
    );
    // (1) red when listen's start records a row (its loader is lenient); (2) prints the stored id
    //     and the rows.
    expect({
      stored: (await h.home.workflowStore.get('listen-wf')).id,
      rows: await rowsOf('listen-wf'),
    }).toEqual({ stored: 'listen-wf', rows: [] });
  });

  it('nothing else records: the only callers of the record are register, watch, validate and the helper; listen, agent --register and create_workflow store copies without it', () => {
    // `listen` and `agent --register` (run-agent.ts) store a copy through `registerNamingTakeover`
    // (two-projects.ts, which calls the store's `register`), and MCP's `create_workflow` through
    // `register` itself; `register` writes no row (the store test "register alone writes no row").
    // This scan pins that no other source file reaches the record, and lists every file that stores
    // a copy without it.
    const here = dirname(fileURLToPath(import.meta.url));
    const roots = [resolve(here, '..'), resolve(here, '../../../mcp-server/src')];
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? sources(join(dir, e.name))
          : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !dir.includes('test-support')
            ? [join(dir, e.name)]
            : [],
      );
    const all = roots.flatMap((r) => sources(r).map((f) => ({ f, at: r })));
    const named = (pattern: RegExp): string[] =>
      all
        .filter(({ f }) => pattern.test(readFileSync(f, 'utf8')))
        .map(({ f, at }) => `${at.includes('mcp-server') ? 'mcp:' : 'cli:'}${relative(at, f)}`)
        .sort();
    // (1) red when another file calls the record (a new writer), when one of the four stops
    //     calling it, or when a file stores a copy without recording and is not listed here; (2)
    //     prints both lists.
    expect({
      // A call in any form: `recordCheck(`, `recordCheck?.(`, `recordCheck!(`.
      record: named(/\b(recordCheck|recordAcceptance|recordJudgment)\s*(\?\.|!)?\s*\(/),
      storesWithoutRecord: named(
        /\.register\(definition\)|workflowStore\.register\(|\bregisterNamingTakeover\s*\(/,
      ).filter((f) => !/register\.ts$|watch\.ts$/.test(f)),
    }).toEqual({
      record: [
        'cli:commands/register.ts',
        'cli:commands/validate.ts',
        'cli:commands/watch.ts',
        'cli:lib/workflow-check-record.ts',
      ],
      storesWithoutRecord: [
        'cli:agent/run-agent.ts',
        'cli:commands/listen.ts',
        'cli:lib/two-projects.ts',
        'mcp:tools/create-workflow.ts',
      ],
    });
  });
});

// ---- check 4: validate --registered ----

/** A copy registered from `<tree>/wf` (trust root = itself), through the registry's `register()`. */
async function planted(over: Record<string, unknown> = {}, withProfile = false): Promise<void> {
  await h.home.workflowStore.register({
    id: 'stored-wf',
    name: 'Stored WF',
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    origin: 'human',
    source_dir: join(tree, 'wf'),
    trust_root: join(tree, 'wf'),
    steps: {
      a: withProfile
        ? { description: 'a', execution: 'agent', agent_profile: 'reviewer' }
        : { description: 'a', execution: 'agent' },
    },
    ...over,
  } as never);
}
const validate = (args: string[] = [], id = 'stored-wf'): Promise<void> =>
  settle(validateCommand.parseAsync(['--registered', id, ...args], { from: 'user' }));

const RECORDED_PASS = `Recorded for this copy: passes realm ${VERSION}'s rules.`;

describe('CP-3b check 4 — validate --registered records a whole judgment', () => {
  it('a copy that passes: a pass row, and the Recorded line right after the verdict, before the cache lines; --json carries the row', async () => {
    await planted();
    await validate();
    const out = texts();
    const valid = out.findIndex((t) => t.startsWith('Valid: stored-wf'));
    const human = { rows: await rowsOf('stored-wf'), next: out[valid + 1], exit: exitCode() };
    reset();
    await validate(['--json']);
    const j = parseJson();
    // (1) red when the row is missing, the line is missing, moved or names another version, or the
    //     --json document lacks the row; (2) prints the rows, the line after the verdict, the exit
    //     and the --json check.
    expect({
      ...human,
      check: { ...(j['check'] as object), checked_at: '<t>' },
      skipped: j['check_skipped'],
    }).toEqual({
      rows: [[VERSION, 'pass', [], []]],
      next: RECORDED_PASS,
      exit: undefined,
      check: { realm: VERSION, verdict: 'pass', findings: [], not_run: [], checked_at: '<t>' },
      skipped: undefined,
    });
  });

  it('a copy the loader refuses (a gate on a step that never gates) and one refused by policy (an unknown step key): fail rows whose findings are --json errors[], not_run empty, the line, exit 1', async () => {
    const results: Record<string, unknown> = {};
    const shapes: Record<string, Record<string, unknown>> = {
      gate: { description: 'a', execution: 'auto', gate: { choices: ['approve', 'reject'] } },
      unknownKey: { description: 'a', execution: 'agent', bogus_key: 1 },
    };
    for (const [name, step] of Object.entries(shapes)) {
      await h.home.workflowStore.register({
        id: `fail-${name}`,
        name: 'Fails',
        version: 1,
        schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
        origin: 'human',
        source_dir: join(tree, 'wf'),
        trust_root: join(tree, 'wf'),
        steps: { a: step },
      } as never);
      reset();
      await validate([], `fail-${name}`);
      const line = texts().find((t) => t.startsWith('Recorded for this copy:'));
      const humanExit = exitCode();
      reset();
      await validate(['--json'], `fail-${name}`);
      const j = parseJson();
      const rows = (await h.home.workflowStore.listChecks()).get(`fail-${name}`) ?? [];
      results[name] = {
        rows: rows.length,
        findingsAreErrors: JSON.stringify(rows[0]?.findings) === JSON.stringify(j['errors']),
        verdict: rows[0]?.verdict,
        notRun: rows[0]?.not_run,
        jsonCheckIsTheRow: JSON.stringify(j['check']) === JSON.stringify(rows[0]),
        line,
        exits: [humanExit, exitCode()],
      };
    }
    const failLine = (n: number): string =>
      `Recorded for this copy: fails realm ${VERSION}'s rules (${n} finding above); it keeps running as registered until you register it again.`;
    // (1) red when a refusal is not recorded, its findings differ from errors[] (the message
    //     instead of the lines, or the escalated warning instead of the escalation line), its
    //     not_run is not empty, the line names another version, or the exit changes; (2) prints
    //     each copy's result.
    expect(results).toEqual({
      gate: {
        rows: 1,
        findingsAreErrors: true,
        verdict: 'fail',
        notRun: [],
        jsonCheckIsTheRow: true,
        line: failLine(1),
        exits: [1, 1],
      },
      unknownKey: {
        rows: 1,
        findingsAreErrors: true,
        verdict: 'fail',
        notRun: [],
        jsonCheckIsTheRow: true,
        line: failLine(1),
        exits: [1, 1],
      },
    });
  });

  it('--strict with a warning: a pass row (warnings are not the verdict), exit 1 by --strict', async () => {
    await planted({
      steps: {
        a: {
          description: 'a',
          execution: 'auto',
          timeout_seconds: 5,
          retry: { max_attempts: 3, backoff: 'fixed', base_delay_ms: 10, bogus_retry_key: 1 },
        },
      },
    });
    await validate(['--strict']);
    // (1) red when a warning is recorded as a fail, or --strict's exit is lost; (2) prints the rows,
    //     the line and the exit.
    expect({
      rows: await rowsOf('stored-wf'),
      line: texts().find((t) => t.startsWith('Recorded for this copy:')),
      exit: exitCode(),
    }).toEqual({ rows: [[VERSION, 'pass', [], []]], line: RECORDED_PASS, exit: 1 });
  });

  it('a recorded path gone: no row, the Not recorded line, the verdict and exit as today; --json check null, path_gone', async () => {
    await planted({}, true);
    rmSync(tree, { recursive: true, force: true });
    await validate();
    const human = {
      valid: texts().some((t) => t.startsWith('Valid: stored-wf')),
      line: texts().find((t) => t.startsWith('Not recorded for this copy:')),
      exit: exitCode(),
    };
    reset();
    await validate(['--json']);
    const j = parseJson();
    // (1) red when a judgment missing a check whose path is gone is recorded, or the line or the
    //     word is wrong; (2) prints the verdict, line, exit, rows and the --json pair.
    expect({
      ...human,
      rows: await rowsOf('stored-wf'),
      json: [j['check'], j['check_skipped']],
    }).toEqual({
      valid: true,
      line: 'Not recorded for this copy: 2 checks did not run.',
      exit: undefined,
      rows: [],
      json: [null, 'path_gone'],
    });
  });

  it('a create_workflow copy (origin agent, no paths): recorded, not_run naming both checks, the line qualified', async () => {
    await planted({ origin: 'agent', source_dir: undefined, trust_root: undefined }, true);
    await validate();
    // (1) red when a copy that never recorded a path is treated as a gone path (no row), or its
    //     not_run is empty; (2) prints the rows and the line.
    expect({
      rows: await rowsOf('stored-wf'),
      line: texts().find((t) => t.startsWith('Recorded for this copy:')),
    }).toEqual({
      rows: [[VERSION, 'pass', [], ['agent_profile_resolution', 'project_extensions']]],
      line: `Recorded for this copy: passes realm ${VERSION}'s rules (2 checks cannot run for this copy).`,
    });
  });

  it('a create_workflow copy the loader refuses: a fail row with not_run empty (the loader stopped first), the line without a checks qualifier', async () => {
    await planted({
      origin: 'agent',
      source_dir: undefined,
      trust_root: undefined,
      steps: { a: { description: 'a', execution: 'auto', gate: { choices: ['approve', 'no'] } } },
    });
    await validate();
    const rows = (await h.home.workflowStore.listChecks()).get('stored-wf') ?? [];
    // (1) red when a refused copy's row names checks that never got the chance to run, or the line
    //     carries a checks qualifier; (2) prints the row's verdict and not_run, the line and exit.
    expect({
      row: rows.map((c) => [c.verdict, c.not_run]),
      line: texts().find((t) => t.startsWith('Recorded for this copy:')),
      exit: exitCode(),
    }).toEqual({
      row: [['fail', []]],
      line: `Recorded for this copy: fails realm ${VERSION}'s rules (1 finding above); it keeps running as registered until you register it again.`,
      exit: 1,
    });
  });

  it('--extensions-module given, and extensions that cannot load: no row, the line, --json the word', async () => {
    writeFileSync(join(tree, 'ext.mjs'), 'export default { handlers: {} };\n', 'utf8');
    await planted();
    await validate(['--extensions-module', join(tree, 'ext.mjs')]);
    const overridden = {
      valid: texts().some((t) => t.startsWith('Valid: stored-wf')),
      line: texts().find((t) => t.startsWith('Not recorded for this copy:')),
      exit: exitCode(),
    };
    reset();
    await validate(['--json', '--extensions-module', join(tree, 'ext.mjs')]);
    const overriddenJson = parseJson()['check_skipped'];
    reset();
    writeFileSync(join(tree, 'wf', 'realm.yaml'), 'version: 1\nadapters: [\n', 'utf8');
    await validate();
    const failed = {
      error: texts().some((t) => t.startsWith('Error loading extensions:')),
      line: texts().find((t) => t.startsWith('Not recorded for this copy:')),
      exit: exitCode(),
    };
    reset();
    await validate(['--json']);
    const failedJson = parseJson()['check_skipped'];
    // (1) red when either judgment is recorded, or its line or word is wrong; (2) prints both
    //     results and the rows.
    expect({
      overridden,
      overriddenJson,
      failed,
      failedJson,
      rows: await rowsOf('stored-wf'),
    }).toEqual({
      overridden: {
        valid: true,
        line: "Not recorded for this copy: --extensions-module replaced the workflow's extensions.",
        exit: undefined,
      },
      overriddenJson: 'extensions_overridden',
      failed: {
        error: true,
        line: 'Not recorded for this copy: its extensions could not be loaded.',
        exit: 1,
      },
      failedJson: 'extensions_failed',
      rows: [],
    });
  });

  it('a legacy and a newer copy: today’s output, no row and no record line; --json has no check', async () => {
    await h.home.workflowStore.register({ id: 'legacy-wf', name: 'Legacy', version: 2 } as never);
    await h.home.workflowStore.register({
      id: 'newer-wf',
      name: 'Newer',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION + 1,
      steps: { a: { description: 'a', execution: 'agent' } },
    } as never);
    const results: Record<string, unknown> = {};
    for (const id of ['legacy-wf', 'newer-wf']) {
      reset();
      await validate([], id);
      const human = {
        exit: exitCode(),
        recordLine: texts().some((t) => /^(Not r|R)ecorded for this copy:/.test(t)),
      };
      reset();
      await validate(['--json'], id);
      const printed = lines.some((l) => l.stream === 'out');
      const json = printed ? parseJson() : {};
      results[id] = {
        ...human,
        json: printed ? json['valid'] : 'nothing printed',
        jsonHasCheck: 'check' in json,
        rows: await rowsOf(id),
      };
    }
    // (1) red when an unreadable copy gets a row or a record line; (2) prints each copy's result.
    expect(results).toEqual({
      'legacy-wf': { exit: 1, recordLine: false, json: false, jsonHasCheck: false, rows: [] },
      'newer-wf': { exit: 1, recordLine: false, json: false, jsonHasCheck: false, rows: [] },
    });
  });

  it('a member that throws: the verdict, the record-failure line on standard error, the exit code of the verdict alone; --json check null, store_error', async () => {
    await planted();
    await h.home.workflowStore.register({
      id: 'fail-wf',
      name: 'Fails',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { a: { description: 'a', execution: 'agent', bogus_key: 1 } },
    } as never);
    vi.spyOn(h.home.workflowStore, 'recordCheck').mockRejectedValue(
      new Error('database is locked.'),
    );
    const FAILURE =
      'Could not record this check beside the copy: database is locked. Nothing else changes.';
    await validate();
    const passing = {
      valid: texts().some((t) => t.startsWith('Valid: stored-wf')),
      onStderr: stderr().includes(FAILURE),
      exit: exitCode(),
    };
    reset();
    await validate([], 'fail-wf');
    const failing = { onStderr: stderr().includes(FAILURE), exit: exitCode() };
    reset();
    await validate(['--json']);
    const j = parseJson();
    // (1) red when the failure changes the exit code (either way), is printed on standard output or
    //     not at all, or --json misses the word; (2) prints each result.
    expect({
      passing,
      failing,
      json: { valid: j['valid'], check: j['check'], skipped: j['check_skipped'], exit: exitCode() },
    }).toEqual({
      passing: { valid: true, onStderr: true, exit: undefined },
      failing: { onStderr: true, exit: 1 },
      json: { valid: true, check: null, skipped: 'store_error', exit: undefined },
    });
  });
});
