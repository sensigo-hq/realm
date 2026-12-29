// option-value-guard.test.ts — issue #920, C-1: a word that starts with `-` is refused as the value of
// `--model` on `validate`, `register`, `watch`, `agent` and `listen`. Cells 1–5 run the BUILT `realm`
// (tests run after the build) in a scratch HOME and working folder, with PATH, HOME and
// REALM_NO_NUDGE only; cell 6 parses a command in this process. Each assertion names (a) the change
// that turns it red and (b) what it prints: the command, its exit code and the first line of its
// standard error, scratch paths written `<dir>` — never an environment value.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_WORKFLOW_SCHEMA_VERSION, executeStep, type RunStore } from '@sensigo/realm';
import type { WorkflowDefinition } from '@sensigo/realm';
import { attachOptionValueGuard, looksLikeFlag } from './option-value-guard.js';
import { makeTempHome, type TempHome, runIds } from '../test-support/temp-home.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_CLI = join(HERE, '..', '..', 'dist', 'index.js');
const REGISTRY_SOURCE = join(HERE, '..', 'commands-registry.ts');
const ROOT = join(HERE, '..', '..', '..', '..');
const flat = (t: string): string => t.replace(/\s+/g, ' ');
const read = (page: string): string => readFileSync(join(ROOT, page), 'utf8');
/** (a) red when the page no longer holds the text word for word; (b) prints the page and the text. */
function claim(page: string, text: string): void {
  expect(flat(read(page)).includes(flat(text)), `${page} no longer says: ${text}`).toBe(true);
}
/** The CHANGELOG's `[Unreleased]` section (#871's form). */
function unreleased(): string {
  const text = read('CHANGELOG.md');
  // #871's form: `[Unreleased]` until a release renames it, then the first section (the release's).
  const start = text.includes('## [Unreleased]')
    ? text.indexOf('## [Unreleased]')
    : text.indexOf('\n## [') + 1;
  return text.slice(start, text.indexOf('\n## [0.48.0]'));
}

let h: TempHome & { readonly root: string };
let home = '';
let base = '';
beforeEach(async () => {
  h = await makeTempHome();
  home = h.root;
  base = mkdtempSync(join(tmpdir(), 'realm-920-'));
});
afterEach(async () => {
  await h.cleanup();
  rmSync(base, { recursive: true, force: true });
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  /** The command, its exit code and the first line of standard error, scratch paths as `<dir>`. */
  shown: string;
}

/** Runs the built `realm`. A command that would keep running (watch, listen) is killed after
 *  `timeoutMs`: a timeout is a red, never a hang. Standard input is ignored. */
function realm(args: string[], timeoutMs = 20_000): Run {
  const r = spawnSync(process.execPath, [DIST_CLI, ...args], {
    cwd: base,
    env: { PATH: process.env['PATH'] ?? '', HOME: home, REALM_NO_NUDGE: '1' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  const first = (r.stderr ?? '').split('\n')[0] ?? '';
  const hide = (t: string): string => t.split(base).join('<dir>').split(home).join('<home>');
  return {
    code: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    shown: `realm ${hide(args.join(' '))} → exit ${String(r.status)}${r.signal ? ` (${r.signal})` : ''}: ${hide(first)}`,
  };
}

/** A project folder holding one workflow whose only agent step has an unknown `retry` key, `jitter`
 *  (it warns: UNKNOWN_RETRY_KEY). Gap 2, unit (i-b): `retry` itself is read on an agent step now. */
function retryProject(): string {
  const dir = join(base, 'proj');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}\n');
  writeFileSync(
    join(dir, 'workflow.yaml'),
    'id: retried\nname: retried\nversion: 1\nsteps:\n  retried:\n    description: a step\n    execution: agent\n    prompt: Do it.\n    retry: { max_attempts: 3, jitter: 1 }\n',
  );
  return dir;
}

/** A project folder holding one workflow with a webhook trigger, for `realm listen`. */
function triggerProject(): string {
  const dir = join(base, 'hook');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}\n');
  writeFileSync(
    join(dir, 'workflow.yaml'),
    'id: hooked\nname: hooked\nversion: 1\nparams_schema:\n  type: object\n  additionalProperties: false\n  properties:\n    subject: { type: string }\ntrigger:\n  type: webhook\n  path: /hook\n  auth:\n    mode: shared_secret\n    header: X-Webhook-Token\n    secret_from: HOOK_TOKEN\n  params_map:\n    subject: body.subject\nsteps:\n  a:\n    description: say hello\n    execution: agent\n    prompt: say hello\n',
  );
  return dir;
}

const firstLineFor = (word: string, flags = '--model <id>'): string =>
  `error: option '${flags}' argument is ambiguous: '${word}' looks like a flag.`;
const SECOND_LINE =
  "Did you forget to specify the option argument for '--model'? To specify an option argument starting with a dash use '--model=-XYZ'.";

describe('#920 C-1 — `--model` refuses a word that starts with `-` (the built realm)', () => {
  it('1. the --strict contrast: --strict alone fails; --model --strict is refused (it used to pass); --model=--strict is a model id', () => {
    // (a) red when the guard is removed (the second run exits 0 and prints `Valid:`), when the equals
    // spelling is refused, or when the contrast run stops failing; (b) prints each run.
    const dir = retryProject();
    const alone = realm(['workflow', 'validate', dir, '--strict']);
    const typo = realm([
      'workflow',
      'validate',
      dir,
      '--provider',
      'anthropic',
      '--model',
      '--strict',
    ]);
    const equals = realm([
      'workflow',
      'validate',
      dir,
      '--provider',
      'anthropic',
      '--model=--strict',
    ]);
    const shown = [alone, typo, equals].map((r) => r.shown).join(' | ');
    expect(
      {
        alone: [alone.code, alone.stdout.split('\n')[0]?.endsWith('failing due to --strict')],
        typo: [typo.code, typo.stdout, typo.stderr.split('\n').slice(0, 2)],
        equals: [equals.code, equals.stdout.startsWith('Valid:')],
      },
      shown,
    ).toEqual({
      alone: [1, true],
      typo: [1, '', [firstLineFor('--strict'), SECOND_LINE]],
      equals: [0, true],
    });
  }, 25_000);

  it('2. the word: --json, --, -x and --help are refused; a lone -, a model id and --model=-x are accepted', () => {
    // (a) red when the flag-like test is dropped (`-` and the model id are refused), the adjacency
    // test is dropped (`--model=-x` is refused), or a word that starts with `-` is accepted; (b)
    // prints each run.
    const dir = retryProject();
    const v = ['workflow', 'validate', dir, '--provider', 'anthropic'];
    const refused = ['--json', '--', '-x', '--help'].map((w) => realm([...v, '--model', w]));
    const accepted = [
      realm([...v, '--model', '-']),
      realm([...v, '--model', 'claude-sonnet-5-5']),
      realm([...v, '--model=-x']),
    ];
    const shown = [...refused, ...accepted].map((r) => r.shown).join(' | ');
    expect(
      {
        refused: refused.map((r) => [r.code, r.stdout, r.stderr.split('\n')[0]]),
        accepted: accepted.map((r) => [r.code, r.stdout.startsWith('Valid:')]),
      },
      shown,
    ).toEqual({
      refused: ['--json', '--', '-x', '--help'].map((w) => [1, '', firstLineFor(w)]),
      accepted: [
        [0, true],
        [0, true],
        [0, true],
      ],
    });
    expect(looksLikeFlag('-'), "a lone '-'").toBe(false);
  }, 30_000);

  it('3. each of the five commands refuses `--model <a flag of its own>` and does nothing', async () => {
    // (a) red when any one of the five is left out of the guarded table (that command then runs: it
    // registers, watches, starts a run or a server, or fails with another message); (b) prints each.
    const dir = retryProject();
    const hook = triggerProject();
    const register = realm([
      'workflow',
      'register',
      dir,
      '--provider',
      'anthropic',
      '--model',
      '--strict',
    ]);
    const watch = realm(
      ['workflow', 'watch', dir, '--provider', 'anthropic', '--model', '--json'],
      8_000,
    );
    const agent = realm([
      'agent',
      '--workflow',
      join(dir, 'workflow.yaml'),
      '--provider',
      'anthropic',
      '--model',
      '--register',
    ]);
    const listen = realm(
      ['listen', hook, '--port', '0', '--model', '--provider', 'anthropic'],
      8_000,
    );
    const runs = { register, watch, agent, listen };
    const shown = Object.values(runs)
      .map((r) => r.shown)
      .join(' | ');
    const registered = (await h.home.workflowStore.list()).map((w) => w.id);
    const runFiles = await runIds(h.home.runStore);
    expect(
      {
        codes: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, r.code])),
        stdout: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, r.stdout])),
        first: Object.fromEntries(
          Object.entries(runs).map(([k, r]) => [k, r.stderr.split('\n')[0]]),
        ),
        registered,
        runFiles,
        listening:
          listen.stdout.includes('realm listen on') || listen.stderr.includes('realm listen on'),
      },
      shown,
    ).toEqual({
      codes: { register: 1, watch: 1, agent: 1, listen: 1 },
      stdout: { register: '', watch: '', agent: '', listen: '' },
      first: {
        register: firstLineFor('--strict'),
        watch: firstLineFor('--json'),
        agent: firstLineFor('--register', '--model <model>'),
        listen: firstLineFor('--provider', '--model <model>'),
      },
      registered: [],
      runFiles: [],
      listening: false,
    });
  }, 30_000);

  it('4. the options that already refuse keep their own messages', () => {
    // (a) red when the guard is applied to every option (each line becomes the guard's); (b) prints
    // each run.
    const dir = retryProject();
    const runs = [
      realm(['workflow', 'validate', dir, '--floor', '--json']),
      realm(['workflow', 'validate', dir, '--provider', '--json']),
      realm(['run', 'list', '--status', '-x']),
    ];
    expect(
      runs.map((r) => [r.code, r.stderr.split('\n')[0]]),
      runs.map((r) => r.shown).join(' | '),
    ).toEqual([
      [1, "Error: --floor must be a whole number of tokens, 1 or more (got '--json')."],
      [
        1,
        "error: option '--provider <name>' argument '--json' is invalid. --provider must be openai or anthropic.",
      ],
      [1, expect.stringContaining("Invalid --status value '-x'")],
    ]);
  }, 25_000);

  it('5. the echo stops at the first `=`: a swallowed --api-key=<secret> prints only --api-key', () => {
    // (a) red when the whole word is echoed; (b) prints the run. `sk-abc12345678` is a fake
    // secret-shaped string the message must not echo; the cell's text masks its first occurrence only.
    const dir = retryProject();
    const r = realm([
      'workflow',
      'validate',
      dir,
      '--provider',
      'anthropic',
      '--model',
      '--api-key=sk-abc12345678',
    ]);
    expect(
      { code: r.code, first: r.stderr.split('\n')[0], echoed: r.stderr.includes('sk-abc12345678') },
      r.shown.replace('sk-abc12345678', '<secret>'),
    ).toEqual({ code: 1, first: firstLineFor('--api-key'), echoed: false });
  }, 20_000);
});

describe('#920 C-1 — the hook in this process', () => {
  /** A leaf named `validate` with `--model` and `--strict`, the guard attached, then a later hook. */
  function leaf(): { command: Command; later: string[] } {
    const later: string[] = [];
    const command = new Command('validate')
      .option('--model <id>', 'the model id')
      .option('--strict', 'fail on a warning')
      .action(() => {});
    attachOptionValueGuard([[command]]);
    command.hook('preAction', () => {
      later.push('ran');
    });
    command.exitOverride();
    command.configureOutput({ writeErr: () => {}, writeOut: () => {} });
    return { command, later };
  }

  it('6. a refusal is a CommanderError (code commander.error, exit 1, the message); a hook added after the guard runs only on an accepted value', async () => {
    // (a) red when the later hook runs on a refusal (the guard is not the first hook), or the refusal
    // is not Commander's error; (b) prints the caught error and the later hook's runs.
    const refused = leaf();
    let caught: unknown;
    await refused.command
      .parseAsync(['--model', '--strict'], { from: 'user' })
      .catch((err: unknown) => {
        caught = err;
      });
    const e = caught as CommanderError | undefined;
    const shown = `caught ${String(e?.code)} ${String(e?.exitCode)}: ${String(e?.message)}; later ${refused.later.join(',')}`;
    expect(
      {
        isCommander: caught instanceof CommanderError,
        code: e?.code,
        exitCode: e?.exitCode,
        message: e?.message,
        later: refused.later,
      },
      shown,
    ).toEqual({
      isCommander: true,
      code: 'commander.error',
      exitCode: 1,
      message: `${firstLineFor('--strict')}\n${SECOND_LINE}`,
      later: [],
    });
    const accepted = leaf();
    await accepted.command.parseAsync(['--model', 'claude-sonnet-5-5'], { from: 'user' });
    expect(accepted.later, 'the later hook on an accepted value').toEqual(['ran']);
  });

  it('6b. in the registry the guard is attached before the writer (a source-order pin: Commander has no public list of hooks)', () => {
    // (a) red when the two attach lines are swapped; (b) prints both line numbers.
    const lines = readFileSync(REGISTRY_SOURCE, 'utf8').split('\n');
    const guard = lines.findIndex((l) => l.startsWith('attachOptionValueGuard('));
    const writer = lines.findIndex((l) => l.startsWith('attachWriterHook('));
    expect(
      guard >= 0 && writer >= 0 && guard < writer,
      `attachOptionValueGuard( at line ${guard + 1}, attachWriterHook( at line ${writer + 1}`,
    ).toBe(true);
  });
});

describe('#920 C-1 — the pages say what the guard does', () => {
  it('7. realm-workflow.md, realm-agent.md, realm-listen.md and the CHANGELOG, word for word; the old --model sentence is gone', () => {
    // (a) red when a page loses a new sentence or keeps the old one; (b) prints the page and the text.
    const WORKFLOW = 'docs/reference/cli/realm-workflow.md';
    claim(
      WORKFLOW,
      '`--model` refuses a value that starts with `-`, except a lone `-`: `--provider anthropic --model --json` and `--model --strict` print the message below on standard error, exit 1 and print nothing on standard output; write `--model=--json` to mean that model id.',
    );
    const lines = read(WORKFLOW).split('\n');
    expect(
      [firstLineFor('--strict'), SECOND_LINE].map((l) => lines.includes(l)),
      `${WORKFLOW}: the message block, cell 1's two lines`,
    ).toEqual([true, true]);
    expect(read(WORKFLOW), `${WORKFLOW} still says --model has no check`).not.toContain(
      '`--model` has no check on its value',
    );
    // C-2 extended these two sentences with the page's other guarded options (re-pinned there).
    claim(
      'docs/reference/cli/realm-agent.md',
      '`--model`, `--force-model`, `--project`, `--params` and `--base-url` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.',
    );
    claim(
      'docs/reference/cli/realm-listen.md',
      '`--model` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.',
    );
    expect(flat(unreleased()), 'the CHANGELOG [Unreleased] #920 bullet').toContain(
      flat(
        '**A word that starts with `-` is refused as the value of `--model` (issue #920).** `realm agent`, `realm listen`, `realm workflow validate`, `register` and `watch` now refuse a value that starts with `-` (a lone `-` is accepted) as the value of `--model`; `--model --strict` used to take `--strict` as the model id and drop the flag, so a CI gate passed. Write `--model=<id>` for a value that starts with `-`.',
      ),
    );
  });
});

/** The guard's two lines for an option, as the built `realm` prints them. */
function guardLines(flags: string, long: string, word: string): string[] {
  return [
    `error: option '${flags}' argument is ambiguous: '${word}' looks like a flag.`,
    `Did you forget to specify the option argument for '${long}'? To specify an option argument starting with a dash use '${long}=-XYZ'.`,
  ];
}

describe('#920 C-2 — the other 19 options, one command family each (the built realm)', () => {
  // Each: the option typed with a real flag of the command after it, as the typo; the run exits 1
  // with the guard's two lines, prints nothing on standard output and does nothing. (a) red when the
  // family's row is missing from the guarded table (the command then runs: it writes, drains, starts
  // a server, or prints another message); (b) prints the run.
  const ID = '00000000-0000-4000-8000-000000000920';
  function refusedBy(r: Run, flags: string, long: string, word: string): void {
    expect([r.code, r.stdout, r.stderr.split('\n').slice(0, 2)], r.shown).toEqual([
      1,
      '',
      guardLines(flags, long, word),
    ]);
  }

  it('run drain <id> --extensions-module --force: refused (it drained nothing and said so)', () => {
    refusedBy(
      realm(['run', 'drain', ID, '--extensions-module', '--force']),
      '--extensions-module <path>',
      '--extensions-module',
      '--force',
    );
  }, 20_000);

  it('workflow run <dir> --project --params: refused before the run starts', async () => {
    const dir = retryProject();
    refusedBy(
      realm(['workflow', 'run', dir, '--project', '--params']),
      '--project <dir>',
      '--project',
      '--params',
    );
    // #616 PR-2c, c10a-2b: through the store, not a folder (a fence FILE stands there at the flip).
    // A belt, not a pin: the guard is a preAction hook and refuses before any run could be made, and
    // with it off both commands refuse for other reasons first (P9) — the cell's pin is refusedBy.
    expect(await runIds(h.home.runStore), 'no run made').toEqual([]);
  }, 20_000);

  it('run purge --older-than 0m --workflow --force: refused (it was a silent dry run)', () => {
    refusedBy(
      realm(['run', 'purge', '--older-than', '0m', '--workflow', '--force']),
      '--workflow <id>',
      '--workflow',
      '--force',
    );
  }, 20_000);

  it('run export <id> --out --accept-partial-disclosure: refused, no file named after the flag', () => {
    const r = realm(['run', 'export', ID, '--out', '--accept-partial-disclosure']);
    refusedBy(r, '--out <path>', '--out', '--accept-partial-disclosure');
    expect(readdirSync(base).includes('--accept-partial-disclosure'), r.shown).toBe(false);
  }, 20_000);

  it('agent --project --register: refused, no run made', async () => {
    const dir = retryProject();
    const r = realm([
      'agent',
      '--workflow',
      join(dir, 'workflow.yaml'),
      '--provider',
      'anthropic',
      '--model',
      'claude-sonnet-5-5',
      '--project',
      '--register',
    ]);
    refusedBy(r, '--project <dir>', '--project', '--register');
    // A belt, not a pin (see the cell above): no existing break reddens it; refusedBy is the pin.
    expect(await runIds(h.home.runStore), r.shown).toEqual([]);
  }, 20_000);

  it('mcp --extensions-module --check: refused at once, the server is not started', () => {
    refusedBy(
      realm(['mcp', '--extensions-module', '--check'], 8_000),
      '--extensions-module <path>',
      '--extensions-module',
      '--check',
    );
  }, 20_000);

  it('run list --workflow --stuck: refused (it said "No runs found")', () => {
    refusedBy(
      realm(['run', 'list', '--workflow', '--stuck']),
      '--workflow <id>',
      '--workflow',
      '--stuck',
    );
  }, 20_000);

  // Issues #944, #949 (old → new): `serve --port` and `listen --port` left the guard; their own
  // parser refuses `-1` first, with its one sentence. (a) red when the parser is removed (the guard
  // no longer holds the option, so the value reaches the bind); (b) prints the run.
  const portRefused = (r: Run, flags: string): void => {
    expect([r.code, r.stdout, r.stderr.split('\n').filter((l) => l !== '')], r.shown).toEqual([
      1,
      '',
      [
        `error: option '${flags}' argument '-1' is invalid. --port must be a whole number from 0 to 65535.`,
      ],
    ]);
  };

  it('serve --dev --port -1: refused by its parser, not a Node RangeError', () => {
    portRefused(realm(['serve', '--dev', '--port', '-1'], 8_000), '--port <number>');
  }, 20_000);

  it('listen <workflow> --port -1: refused by its parser, not an uncaught stack', () => {
    const hook = triggerProject();
    portRefused(
      realm(
        ['listen', hook, '--port', '-1', '--provider', 'anthropic', '--model', 'claude-sonnet-5-5'],
        8_000,
      ),
      '--port <n>',
    );
  }, 20_000);
  /** A live run of a one-step workflow, made in this HOME's store; returns the store and its id. */
  async function liveRun(): Promise<{ runs: RunStore; id: string }> {
    const runs = h.home.runStore;
    const def = {
      id: 'live',
      name: 'live',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { a: { description: 'A.', execution: 'agent', depends_on: [] } },
    } as WorkflowDefinition;
    await h.home.workflowStore.register(def);
    const { record: run } = await runs.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    return { runs, id: run.id };
  }

  /** A run waiting at an open question (`confirm`, choices approve/reject, not expired). */
  async function atOpenQuestion(): Promise<{ runs: RunStore; id: string; gate: string }> {
    const runs = h.home.runStore;
    const def = {
      id: 'asked',
      name: 'asked',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        confirm: {
          description: 'Confirm',
          execution: 'auto',
          trust: 'human_confirmed',
          depends_on: [],
          gate: { choices: ['approve', 'reject'], timeout_seconds: 3600 },
        },
        after: { description: 'After', execution: 'auto', depends_on: ['confirm'] },
      },
    } as WorkflowDefinition;
    await h.home.workflowStore.register(def);
    const { record: run } = await runs.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    const opened = await executeStep(runs, def, {
      runId: run.id,
      command: 'confirm',
      input: {},
      dispatcher: async () => ({}),
    });
    if (opened.status !== 'confirm_required' || opened.gate === undefined)
      throw new Error(`fixture: ${opened.status}`);
    return { runs, id: run.id, gate: opened.gate.gate_id };
  }

  it('run abandon <live run> --reason --help: refused, the run goes on; --reason=--help ends it with that cause', async () => {
    // (a) red when the `abandon --reason` row is missing (the typo then ends the run with cause
    // `--help`), and — separately — when the adjacency test is dropped (`--reason=--help` is then
    // refused); (b) prints the run and the run's phase and cause, read from the store.
    const typo = await liveRun();
    const r = realm(['run', 'abandon', typo.id, '--reason', '--help']);
    const after = (await typo.runs.get(typo.id)).record;
    expect(
      {
        code: r.code,
        stdout: r.stdout,
        lines: r.stderr.split('\n').slice(0, 2),
        phase: after.run_phase,
        cause: after.terminal_reason,
      },
      `${r.shown}; store: ${after.run_phase}, cause ${String(after.terminal_reason)}`,
    ).toEqual({
      code: 1,
      stdout: '',
      lines: guardLines('--reason <text>', '--reason', '--help'),
      phase: 'running',
      cause: undefined,
    });
    const meant = await liveRun();
    const e = realm(['run', 'abandon', meant.id, '--reason=--help']);
    const ended = (await meant.runs.get(meant.id)).record;
    expect(
      { code: e.code, phase: ended.run_phase, cause: ended.terminal_reason },
      `${e.shown}; store: ${ended.run_phase}, cause ${String(ended.terminal_reason)}`,
    ).toEqual({ code: 0, phase: 'abandoned', cause: '--help' });
  }, 45_000);

  it('run respond <run> --gate <g> --choice approve --by --project: refused, the question stays open; --by=--project records that name', async () => {
    // (a) red when the `respond --by` row is missing (the typo then records the answer, answered by
    // `--project`), and — separately — when the adjacency test is dropped (`--by=--project` is then
    // refused); (b) prints the run and the store's question and stated names (never `driven_by`,
    // which holds the OS user and host).
    const typo = await atOpenQuestion();
    const r = realm([
      'run',
      'respond',
      typo.id,
      '--gate',
      typo.gate,
      '--choice',
      'approve',
      '--by',
      '--project',
    ]);
    const after = (await typo.runs.get(typo.id)).record;
    const stated = (run: typeof after): unknown[] =>
      run.evidence.map((ev) => ev.responded_by).filter((by) => by !== undefined);
    expect(
      {
        code: r.code,
        stdout: r.stdout,
        lines: r.stderr.split('\n').slice(0, 2),
        open: after.pending_gate?.gate_id === typo.gate,
        stated: stated(after),
      },
      `${r.shown}; store: open ${String(after.pending_gate?.gate_id === typo.gate)}, stated ${JSON.stringify(stated(after))}`,
    ).toEqual({
      code: 1,
      stdout: '',
      lines: guardLines('--by <name>', '--by', '--project'),
      open: true,
      stated: [],
    });
    const meant = await atOpenQuestion();
    const e = realm([
      'run',
      'respond',
      meant.id,
      '--gate',
      meant.gate,
      '--choice',
      'approve',
      '--by=--project',
    ]);
    const answered = (await meant.runs.get(meant.id)).record;
    expect(
      {
        code: e.code,
        open: answered.pending_gate?.gate_id === meant.gate,
        stated: stated(answered),
      },
      `${e.shown}; store: open ${String(answered.pending_gate?.gate_id === meant.gate)}, stated ${JSON.stringify(stated(answered))}`,
    ).toEqual({ code: 0, open: false, stated: ['--project'] });
  }, 45_000);

  it('run reclaim <live run> --force --step --help: refused, no `Reclaiming` line; --step=--help passes the guard', async () => {
    // (a) red when the `reclaim --step` row is missing (the typo then reaches the command: exit 0
    // and a `Reclaiming '--help'` line), and — separately — when the adjacency test is dropped
    // (`--step=--help` is then refused: `guardRefused` true); (b) prints the run. The `=` call pins
    // only that the guard lets it through: what reclaim then answers for a step with no claim is the
    // unit #922's, which changes it.
    const { id } = await liveRun();
    const r = realm(['run', 'reclaim', id, '--force', '--step', '--help']);
    expect(
      {
        code: r.code,
        stdout: r.stdout,
        lines: r.stderr.split('\n').slice(0, 2),
        reclaiming: r.stderr.includes('Reclaiming'),
      },
      r.shown,
    ).toEqual({
      code: 1,
      stdout: '',
      lines: guardLines('--step <name>', '--step', '--help'),
      reclaiming: false,
    });
    const e = realm(['run', 'reclaim', id, '--force', '--step=--help']);
    expect({ guardRefused: e.stderr.includes('is ambiguous') }, e.shown).toEqual({
      guardRefused: false,
    });
  }, 45_000);
});

describe('#920 C-2 — the pages name every guarded option', () => {
  it('the C-2 sentences, word for word, at their places on four pages', () => {
    // (a) red when a page loses a sentence; (b) prints the page and the sentence. (realm-agent.md and
    // realm-listen.md: cell 7.)
    const one = (o: string): string =>
      `\`${o}\` refuses a value that starts with \`-\`, except a lone \`-\`; write \`--option=value\` for one.`;
    const two = (a: string, b: string): string =>
      `\`${a}\` and \`${b}\` refuse a value that starts with \`-\`, except a lone \`-\`; write \`--option=value\` for one.`;
    const WORKFLOW = 'docs/reference/cli/realm-workflow.md';
    const READING = 'docs/reference/cli/realm-run-reading.md';
    const ACTING = 'docs/reference/cli/realm-run-acting.md';
    const MCP = 'docs/reference/cli/realm-mcp-and-serve.md';
    claim(WORKFLOW, one('--project'));
    claim(READING, one('--workflow'));
    claim(READING, one('--out'));
    claim(ACTING, two('--project', '--extensions-module'));
    claim(ACTING, two('--by', '--project'));
    claim(ACTING, one('--reason'));
    // #922 P1b: reclaim's sentence names `--claimed-at` too.
    claim(
      ACTING,
      '`--step`, `--claimed-at` and `--workflow` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.',
    );
    claim(MCP, two('--project', '--extensions-module'));
    // `realm mcp` and `realm serve` each hold the two-option sentence (`serve --port` left the
    // guard: issues #944, #949).
    // Counted as whole lines: the two-option sentence is also the tail of the old three-option one.
    expect(
      read(MCP)
        .split('\n')
        .filter((l) => l === two('--project', '--extensions-module')).length,
      `${MCP}: the --project and --extensions-module sentence, under realm mcp and realm serve`,
    ).toBe(2);
    // On realm-run-acting.md the --project single-option sentence stands after one section
    // (advance) and the --workflow one after one (purge); reclaim holds the two-option
    // sentence for --step and --workflow, respond the one for --by and --project, abandon the
    // single --reason one.
    const acting = flat(read(ACTING));
    const count = (text: string): number => acting.split(flat(text)).length - 1;
    expect(
      {
        project: count(one('--project')),
        workflow: count(one('--workflow')),
        reason: count(one('--reason')),
        // #922 P1b: reclaim's sentence names `--claimed-at` too.
        stepClaimedAtAndWorkflow: count(
          '`--step`, `--claimed-at` and `--workflow` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.',
        ),
      },
      `${ACTING}: the single-option sentences, and reclaim's two-option one`,
    ).toEqual({ project: 1, workflow: 1, reason: 1, stepClaimedAtAndWorkflow: 1 });
    expect(flat(unreleased()), 'the CHANGELOG [Unreleased] #920 bullet, C-2 clause').toContain(
      flat(
        'The same now holds for 20 other options that took any word: `--project` (on `workflow run`, `agent`, `run drain`, `run respond`, `run advance`, `mcp` and `serve`), `--extensions-module` (`run drain`, `mcp`, `serve`), `--workflow` (`run list`, `reclaim`, `purge`), `run export --out`, `run abandon --reason`, `run respond --by`, `run reclaim --step`, and `agent --params` and `--base-url`, and `db migrate --backup`.',
      ),
    );
  });
});
