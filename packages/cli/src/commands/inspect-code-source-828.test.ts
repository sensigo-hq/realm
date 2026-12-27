// inspect-code-source-828.test.ts — #828 unit 3a-i (prompt feat-828-u3a-code-source-words.md rev 2.1,
// checks 2 and 3): `realm run inspect` names the code that ran each attempt (`Code: <phrase>`) and
// each failed step's own entry (`; code: <phrase>` on its `Failed:` line), from core's one composer.
//
// Every cell runs the BUILT `realm` as a child process on real runs: a project folder registered by
// `realm workflow register`, a run created in the home's store, its `auto` steps run by `realm run
// advance` (the project's code loaded by the CLI's loader), then read by `realm run inspect`. Its
// stdout is a pipe, so inspect writes for the `log` audience. The old failed entry and the 0.50.0
// record are records Realm did not write today: the first is seeded in the writer's 0.50.0 shape (no
// failure words, no `code_source`), the second is the CLI's corpus `realm.db`, migrated by the built
// `realm db migrate`. Names, paths and data are synthetic. Every assertion carries (1) the change
// that turns it red and (2) what it prints when it fails.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  executeChain,
  executeStep,
  type RunRecord,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../../../..');
const CLI = join(HERE, '../../dist/index.js');
const NOT_RECORDED =
  'not recorded — this entry was written before Realm recorded it, or by a store that did not keep it';
const REPLACED = ", in place of Realm's built-in handler 'check_quotes'";

/** The first 12 hex characters of a file's sha256, computed here, not read from the record. */
const sha12 = (file: string): string =>
  createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12);

/** The lines of step `step`'s block under `Evidence`, its heading included. */
function blockOf(out: readonly string[], step: string): string[] {
  const evidence = out.findIndex((l) => l.startsWith('Evidence ('));
  const start = out.findIndex(
    (l, i) => i > evidence && new RegExp(`^ {2}\\d+\\. ${step}(\\s|$)`).test(l),
  );
  if (evidence < 0 || start < 0) return [];
  const end = out.findIndex((l, i) => i > start && (/^ {2}\d+\. /.test(l) || /^\S/.test(l)));
  return out.slice(start, end < 0 ? undefined : end);
}

/** The lines under `Failed:`, up to `Skipped:`. */
function failedLines(out: readonly string[]): string[] {
  const start = out.findIndex((l) => l.startsWith('Failed:'));
  const end = out.findIndex((l) => l.startsWith('Skipped:'));
  return start < 0 || end < 0 ? [] : out.slice(start + 1, end);
}

describe('#828 unit 3a-i — realm run inspect names the code that ran', { timeout: 120_000 }, () => {
  let h: TempHome & { readonly root: string };
  const folders: string[] = [];

  beforeEach(async () => {
    h = await makeTempHome();
  });
  afterEach(async () => {
    await h.cleanup();
    for (const d of folders.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** The built `realm` on this home, from `cwd`, stdout piped (the `log` audience), no colour. */
  function realm(
    args: string[],
    cwd: string,
    home = h.root,
  ): { code: number | null; out: string[] } {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd,
      env: { PATH: process.env['PATH'] ?? '', HOME: home, NO_COLOR: '1', REALM_OPERATOR: 'tester' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}`.split('\n').filter((l) => l !== '') };
  }

  /**
   * A project folder outside the home: `workflow.yaml`, the modules `ext/<file>`, and the repo's
   * `node_modules` (so a module's `import '@sensigo/realm'` is the CLI's own copy), registered by the
   * built `realm`. Returns the folder.
   */
  function project(yaml: string, modules: Record<string, string>): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3ai-proj-')));
    folders.push(dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    mkdirSync(join(dir, 'ext'), { recursive: true });
    for (const [file, text] of Object.entries(modules)) writeFileSync(join(dir, 'ext', file), text);
    writeFileSync(join(dir, 'workflow.yaml'), yaml);
    const reg = realm(['workflow', 'register', './'], dir);
    if (reg.code !== 0) throw new Error(`fixture: register failed:\n${reg.out.join('\n')}`);
    return dir;
  }

  async function started(workflowId: string, params: Record<string, unknown> = {}) {
    const { record } = await h.home.runStore.create({ workflowId, workflowVersion: 1, params });
    return record.id;
  }

  // Check 2, first and second bullets: a project's check_quotes, retried once, and a project handler
  // with one attempt; a bare step and a run of Realm's own code print no line.
  it("a project's check_quotes prints its Code line under each attempt; Realm's own code prints none", async () => {
    const dir = project(
      [
        'id: u3ai-retry',
        'name: Retry',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  make_doc:',
        '    description: Make a fictional document.',
        '    execution: auto',
        '    handler: make_doc',
        '  quote_check:',
        '    description: Check the quotes.',
        '    execution: auto',
        '    handler: check_quotes',
        '    depends_on: [make_doc]',
        '    retry:',
        '      max_attempts: 2',
        '    config:',
        '      source_step: make_doc',
        '      source_field: text',
        '      candidates_step: make_doc',
        '      candidates_field: fields',
        '  bare:',
        '    description: A bare step.',
        '    execution: auto',
        '    depends_on: [quote_check]',
        '',
      ].join('\n'),
      {
        'mod.mjs': [
          "import { WorkflowError } from '@sensigo/realm';",
          'let calls = 0;',
          'export default { handlers: {',
          "  make_doc: { id: 'make_doc', execute: async () => ({ data: { text: 'The rent is 1,200 EUR.' } }) },",
          "  check_quotes: { id: 'check_quotes', execute: async () => {",
          '    calls += 1;',
          "    if (calls === 1) throw new WorkflowError('the fictional quote service is busy', { code: 'SERVICE_UNAVAILABLE', category: 'SERVICE', agentAction: 'wait_for_service', retryable: true });",
          '    return { data: { all_found: true } };',
          '  } },',
          '} };',
          '',
        ].join('\n'),
      },
    );
    const id = await started('u3ai-retry');
    const advanced = realm(['run', 'advance', id], dir);
    const { out } = realm(['run', 'inspect', id], dir);
    const code = `Code: the project's ./ext/mod.mjs (entry file sha256 ${sha12(join(dir, 'ext', 'mod.mjs'))})`;
    const quotes = blockOf(out, 'quote_check');
    const doc = blockOf(out, 'make_doc');
    const output = doc.findIndex((l) => l.startsWith('     Output:'));
    // (1) red when the line is printed once per step instead of once per attempt, is missing, sits
    //     anywhere but right under its attempt's row, or loses the replacement suffix; red when a
    //     single entry's line is not right after `Output:`, or a bare step prints one; (2) prints
    //     advance's exit and the three blocks.
    expect({
      advanced: advanced.code,
      quotes: quotes.filter((l) => /^ {5}\(attempt|^ {7}Code:/.test(l)),
      doc: output < 0 ? doc : doc.slice(output, output + 2),
      bare: blockOf(out, 'bare').filter((l) => l.includes('Code:')),
    }).toEqual({
      advanced: 0,
      quotes: [
        expect.stringMatching(/^ {5}\(attempt 1\/2\) {2}error /),
        `       ${code}${REPLACED}`,
        expect.stringMatching(/^ {5}\(attempt 2\/2\) {2}success /),
        `       ${code}${REPLACED}`,
      ],
      doc: [expect.stringMatching(/^ {5}Output: /), `     ${code}`],
      bare: [],
    });

    // A run of Realm's own code only: the built-in filesystem adapter, then a bare step.
    const own = project(
      [
        'id: u3ai-own',
        'name: Own',
        'version: 1',
        'params_schema:',
        '  type: object',
        '  required: [path]',
        '  properties:',
        '    path: { type: string }',
        'services:',
        '  fs:',
        '    adapter: filesystem',
        'steps:',
        '  read_doc:',
        '    description: Read it.',
        '    execution: auto',
        '    uses_service: fs',
        '    service_method: fetch',
        '    operation: read',
        '    input_map:',
        '      path: run.params.path',
        '  bare:',
        '    description: A bare step.',
        '    execution: auto',
        '    depends_on: [read_doc]',
        '',
      ].join('\n'),
      {},
    );
    writeFileSync(join(own, 'doc.txt'), 'A fictional document.\n');
    const ownId = await started('u3ai-own', { path: join(own, 'doc.txt') });
    const ownAdvanced = realm(['run', 'advance', ownId], own);
    const ownOut = realm(['run', 'inspect', ownId], own).out;
    // (1) red when Realm's built-in adapter or a bare step prints a Code line; (2) prints the run's
    //     step headings and every Code line.
    expect({
      advanced: ownAdvanced.code,
      steps: ownOut.filter((l) => /^ {2}\d+\. (read_doc|bare) /.test(l)).map((l) => l.trim()),
      code: ownOut.filter((l) => /Code:|; code:/.test(l)),
    }).toEqual({
      advanced: 0,
      steps: [
        expect.stringMatching(/^1\. read_doc +success /),
        expect.stringMatching(/^2\. bare +success /),
      ],
      code: [],
    });
  });

  // Check 2, third bullet: the CLI's stored 0.50.0 record, migrated by the built CLI.
  it('the 0.50.0 corpus prints "Code: not recorded — …" on its code steps only', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3ai-corpus-')));
    folders.push(home);
    mkdirSync(join(home, '.realm'));
    writeFileSync(
      join(home, '.realm', 'realm.db'),
      gunzipSync(readFileSync(join(HERE, '../corpus/0.50.0/realm.db.gz'))),
    );
    const migrated = realm(['db', 'migrate'], home, home);
    const listed = realm(['run', 'list'], home, home).out;
    const idOf = (workflow: string): string =>
      listed.find((l) => l.includes(` ${workflow} v1 `))?.split(' ')[0] ?? `no ${workflow} run`;
    const codeLines = (id: string, steps: string[]) => {
      const { out } = realm(['run', 'inspect', id], home, home);
      return Object.fromEntries(
        steps.map((s) => [
          s,
          blockOf(out, s)
            .filter((l) => l.includes('Code:'))
            .map((l) => l.trim()),
        ]),
      );
    };
    // (1) red when an old code step's entry prints no line or other words, or an agent step's or the
    //     question step's entry prints one; (2) prints migrate's exit and each step's Code lines.
    expect({
      migrated: migrated.code,
      review: codeLines(idOf('pr-review'), [
        'fetch_pr',
        'write_review',
        'confirm_review',
        'post_approval',
      ]),
      oneStep: codeLines(idOf('corpus-one-step'), ['summarise']),
    }).toEqual({
      migrated: 0,
      review: {
        fetch_pr: [`Code: ${NOT_RECORDED}`],
        write_review: [],
        confirm_review: [],
        post_approval: [`Code: ${NOT_RECORDED}`],
      },
      oneStep: { summarise: [] },
    });
  });

  // Check 2, fourth bullet: the words arm of the `Failed:` line.
  it("a failed attempt of a project's check_quotes names its code before its message", async () => {
    const dir = project(
      [
        'id: u3ai-fail',
        'name: Fail',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  quote_check:',
        '    description: Check the quotes.',
        '    execution: auto',
        '    handler: check_quotes',
        '    config:',
        '      source_step: quote_check',
        '      candidates_step: quote_check',
        '',
      ].join('\n'),
      {
        'mod.mjs':
          "export default { handlers: { check_quotes: { id: 'check_quotes', execute: async () => { throw new Error('the fictional ledger is locked'); } } } };\n",
      },
    );
    const id = await started('u3ai-fail');
    realm(['run', 'advance', id], dir);
    const { out } = realm(['run', 'inspect', id], dir);
    // (1) red when the clause is missing, placed after the message, or names other code; (2) prints
    //     the lines under Failed:.
    expect(failedLines(out)).toEqual([
      `  quote_check: ENGINE_HANDLER_FAILED (ENGINE) — stopped: no_retry_policy; next: stop (attempt 1); code: the project's ./ext/mod.mjs (entry file sha256 ${sha12(join(dir, 'ext', 'mod.mjs'))})${REPLACED} — Handler 'check_quotes' threw: the fictional ledger is locked`,
    ]);
  });

  // Check 2, fifth bullet: the absent-words arm, on an entry in Realm 0.50.0's shape.
  it('an old failed entry names "not recorded" after its "(words not recorded: …)"', async () => {
    await h.home.workflowStore.register({
      id: 'u3ai-old',
      name: 'Old',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { x: { description: 'X.', execution: 'auto', depends_on: [], handler: 'x' } },
    });
    const id = randomUUID();
    await h.home.runStore.save({
      id,
      workflow_id: 'u3ai-old',
      workflow_version: 1,
      version: 1,
      params: {},
      run_phase: 'failed',
      completed_steps: [],
      in_progress_steps: [],
      failed_steps: ['x'],
      skipped_steps: [],
      terminal_state: true,
      created_at: '2026-01-01T09:00:00.000Z',
      updated_at: '2026-01-01T09:00:01.000Z',
      // Realm 0.50.0's failed entry: an error message, no failure words, no attempt, no code_source.
      evidence: [
        {
          step_id: 'x',
          started_at: '2026-01-01T09:00:00.000Z',
          completed_at: '2026-01-01T09:00:01.000Z',
          duration_ms: 1000,
          input_summary: {},
          output_summary: {},
          evidence_hash: 'f'.repeat(64),
          status: 'error',
          error: 'the fictional service refused',
        },
      ],
    } as RunRecord);
    const { out } = realm(['run', 'inspect', id], h.root);
    // (1) red when the clause is missing, placed before the parenthesis, or names one cause only;
    //     (2) prints the Failed: lines and the step's Code line.
    expect({
      failed: failedLines(out),
      code: blockOf(out, 'x').filter((l) => l.includes('Code:')),
    }).toEqual({
      failed: [
        `  x: the fictional service refused (words not recorded: written by Realm 0.50.0 or earlier); code: ${NOT_RECORDED}`,
      ],
      code: [`     Code: ${NOT_RECORDED}`],
    });
  });

  // Check 2, sixth bullet: after a resume that fails again, the clause names the LAST failed entry's
  // code; both entries are attempt 1.
  it('after realm run resume fails again, the Failed: clause names the code of the last failed entry', async () => {
    const dir = project(
      [
        'id: u3ai-resume',
        'name: Resume',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  x:',
        '    description: X.',
        '    execution: auto',
        '    handler: x',
        '',
      ].join('\n'),
      {
        'mod.mjs':
          "export default { handlers: { x: { id: 'x', execute: async () => { throw new Error('version one fails'); } } } };\n",
      },
    );
    const module = join(dir, 'ext', 'mod.mjs');
    const id = await started('u3ai-resume');
    realm(['run', 'advance', id], dir);
    const first = sha12(module);
    writeFileSync(
      module,
      "export default { handlers: { x: { id: 'x', execute: async () => { throw new Error('version two fails too'); } } } };\n",
    );
    const second = sha12(module);
    const resumed = realm(['run', 'resume', id, '--from', 'x'], dir);
    realm(['run', 'advance', id], dir);
    const { out } = realm(['run', 'inspect', id], dir);
    const attempts = (await h.home.runStore.get(id)).record.evidence.map((e) => e.attempt);
    // (1) red when the entry is found by step and attempt (the first `attempt: 1` is version one's),
    //     or the clause is missing; (2) prints both fingerprints, the attempts and the Failed: lines.
    expect({
      differ: first !== second,
      resumed: resumed.code,
      attempts,
      code: blockOf(out, 'x').filter((l) => l.includes('Code:')),
      failed: failedLines(out),
    }).toEqual({
      differ: true,
      resumed: 0,
      attempts: [1, 1],
      code: [
        `       Code: the project's ./ext/mod.mjs (entry file sha256 ${first})`,
        `       Code: the project's ./ext/mod.mjs (entry file sha256 ${second})`,
      ],
      failed: [
        `  x: ENGINE_HANDLER_FAILED (ENGINE) — stopped: no_retry_policy; next: stop (attempt 1); code: the project's ./ext/mod.mjs (entry file sha256 ${second}) — Handler 'x' threw: version two fails too`,
      ],
    });
  });

  // Check 3, the redaction cell: a module under the HOME the disclosure set reads, passed by
  // --extensions-module; inspect piped (the `log` audience).
  it('on a log stream, the Code line masks the module path exactly as the identity line does', async () => {
    const dir = project(
      [
        'id: u3ai-home',
        'name: Home',
        'version: 1',
        'steps:',
        '  x:',
        '    description: X.',
        '    execution: auto',
        '    handler: x',
        '',
      ].join('\n'),
      {},
    );
    mkdirSync(join(h.root, 'shop', 'ext'), { recursive: true });
    const module = join(h.root, 'shop', 'ext', 'x.mjs');
    writeFileSync(
      module,
      "export default { handlers: { x: { id: 'x', execute: async () => ({ data: { ok: true } }) } } };\n",
    );
    const id = await started('u3ai-home');
    const advanced = realm(['run', 'advance', id, '--extensions-module', module], dir);
    const { out } = realm(['run', 'inspect', id], dir);
    const identity = out.find((l) => l.startsWith('     module: '));
    const code = out.find((l) => l.startsWith('     Code: '));
    const identityPath = identity?.match(/^ {5}module: (\S+) -> /)?.[1];
    const codePath = code?.match(/^ {5}Code: the module (\S+) passed by --extensions-module /)?.[1];
    // (1) red when the Code line prints the path any other way than the identity line (a verified
    //     span prints it whole while the identity line is masked), or the HOME text reaches the log;
    //     (2) prints both lines.
    expect({
      advanced: advanced.code,
      same: identityPath !== undefined && identityPath === codePath,
      home: out.some((l) => l.includes(h.root)),
      identity,
      code,
    }).toEqual({
      advanced: 0,
      same: true,
      home: false,
      identity: expect.stringMatching(/^ {5}module: \[REDACTED\]\/shop\/ext\/x\.mjs -> /),
      code: `     Code: the module [REDACTED]/shop/ext/x.mjs passed by --extensions-module (entry file sha256 ${sha12(module)})`,
    });
  });

  // ── Correction 1: the code line reads only the run's own version of its workflow ──────────────
  // `realm run inspect` loads the workflow registered now; the code reader gets it only when its
  // version is the run's `workflow_version`. Each cell registers v2 of the run's workflow after the
  // run, through the home's registry.

  /** Every `Code:` line and `; code:` clause of an inspect output. */
  const codeLines = (out: readonly string[]): string[] =>
    out.filter((l) => /Code:|; code:/.test(l));

  // Correction 1, check 1: the walk's case.
  it("correction 1: an agent step's answer read after v2 made that step run a handler prints no Code line", async () => {
    const v1: WorkflowDefinition = {
      id: 'u3ai-c1-agent',
      name: 'Agent then handler',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { ask: { description: 'Ask.', execution: 'agent', depends_on: [] } },
    };
    await h.home.workflowStore.register(v1);
    const id = await started(v1.id);
    await executeStep(h.home.runStore, v1, {
      runId: id,
      command: 'ask',
      input: { answer: 'yes' },
      dispatcher: async () => ({}),
    });
    const before = realm(['run', 'inspect', id], h.root).out;
    await h.home.workflowStore.register({
      ...v1,
      version: 2,
      steps: { ask: { description: 'Ask.', execution: 'auto', depends_on: [], handler: 'h' } },
    });
    const after = realm(['run', 'inspect', id], h.root).out;
    // (1) red when the reader reads the v2 copy instead of the text the run is held to: the answer,
    //     which no code made, then says "not recorded"; (2) prints the label, the answer's row and every Code
    //     line before and after v2.
    expect({
      before: codeLines(before),
      workflow: after.find((l) => l.startsWith('Workflow:')),
      answer: blockOf(after, 'ask')[0],
      after: codeLines(after),
    }).toEqual({
      before: [],
      workflow: 'Workflow: u3ai-c1-agent v1',
      answer: expect.stringMatching(/^ {2}1\. ask +success /),
      after: [],
    });
  });

  // Correction 1, check 2: the Failed: clause, on a real entry: an agent step's failed model request
  // (on_model_failure: fail) leaves an `error` entry with no code_source; v2 makes the step a code step.
  it('correction 1: a failed agent entry read after v2 made its step run a handler gets no ; code: clause', async () => {
    const v1: WorkflowDefinition = {
      id: 'u3ai-c1-failed',
      name: 'Failed agent then handler',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        classify: {
          description: 'Classify.',
          execution: 'agent',
          depends_on: [],
          retry: { max_attempts: 3 },
          on_model_failure: 'fail',
        },
      },
    };
    await h.home.workflowStore.register(v1);
    const id = await started(v1.id);
    await executeChain(h.home.runStore, v1, {
      runId: id,
      command: 'classify',
      input: {},
      dispatcher: async () => ({}),
      modelFailure: {
        kind: 'transient',
        stop_reason: 'attempts',
        message: 'the fictional provider is overloaded',
        attempt: 3,
        error_class: 'api_status',
        status: 529,
      },
    });
    const failedBefore = failedLines(realm(['run', 'inspect', id], h.root).out);
    await h.home.workflowStore.register({
      ...v1,
      version: 2,
      steps: {
        classify: { description: 'Classify.', execution: 'auto', depends_on: [], handler: 'h' },
      },
    });
    const after = realm(['run', 'inspect', id], h.root).out;
    const entry = (await h.home.runStore.get(id)).record.evidence.find(
      (e) => e.step_id === 'classify',
    );
    // (1) red when the clause reads the v2 copy (the version check removed): the line then names
    //     "not recorded"; (2) prints the entry's fields, the Failed: lines before and after v2.
    expect({
      entry: { error: typeof entry?.error, code_source: entry?.code_source },
      before: failedBefore,
      after: failedLines(after),
      code: codeLines(after),
    }).toEqual({
      entry: { error: 'string', code_source: undefined },
      before: [expect.stringMatching(/^ {2}classify: .* — the fictional provider is overloaded/)],
      after: failedBefore,
      code: [],
    });
  });

  // Correction 1, check 3: an entry that recorded its code prints it at any registered version.
  it("correction 1: a project handler's recorded Code line still prints after v2 is registered", async () => {
    const dir = project(
      [
        'id: u3ai-c1-recorded',
        'name: Recorded',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  x:',
        '    description: X.',
        '    execution: auto',
        '    handler: x',
        '',
      ].join('\n'),
      {
        'mod.mjs':
          "export default { handlers: { x: { id: 'x', execute: async () => ({ data: { ok: true } }) } } };\n",
      },
    );
    const id = await started('u3ai-c1-recorded');
    const advanced = realm(['run', 'advance', id], dir);
    const v1 = await h.home.workflowStore.get('u3ai-c1-recorded');
    await h.home.workflowStore.register({ ...v1, version: 2 });
    const { out } = realm(['run', 'inspect', id], dir);
    // (1) red when the line is dropped whenever the versions differ, recorded entries too; (2) prints
    //     the label and the step's Code lines.
    expect({
      advanced: advanced.code,
      workflow: out.find((l) => l.startsWith('Workflow:')),
      code: codeLines(out),
    }).toEqual({
      advanced: 0,
      workflow: 'Workflow: u3ai-c1-recorded v1',
      code: [
        `     Code: the project's ./ext/mod.mjs (entry file sha256 ${sha12(join(dir, 'ext', 'mod.mjs'))})`,
      ],
    });
  });
});
