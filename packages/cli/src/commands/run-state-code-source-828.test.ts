// run-state-code-source-828.test.ts — #828 unit 3a-ii (prompt feat-828-u3a-ii-run-state-code-source.md
// rev 2.3, checks 1–6; and feat-828-u3a-ii-correction-1.md rev 2.2, check 2): `get_run_state` carries `code_source` on each attempt and on each failure that
// has its evidence entry — which code Realm chose for the attempt, as `codeSourceOf` reads the entry,
// read with the run's own version of its workflow only.
//
// Every cell runs the BUILT `realm` on real runs: a project folder registered by `realm workflow
// register`, runs made by `realm run advance` or over MCP, read through `get_run_state` on the built
// `realm mcp` over stdio (the agent audience). An old entry is made as an upgrade meets it: a run
// exported by `realm run export`, its `code_source` removed, and imported by `realm run import` into a
// fresh home (import refuses a run already stored). The 0.50.0 record is the CLI's corpus `realm.db`,
// migrated by `realm db migrate`. Names, paths and data are synthetic. Every assertion carries (1) the
// change that turns it red and (2) what it prints when it fails.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  codeSourceOf,
  executeChain,
  executeStep,
  type EvidenceSnapshot,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { letGoOfVersion } from '../test-support/run-version.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../../../..');
const CLI = join(HERE, '../../dist/index.js');
/** The published schema of `get_run_state`'s reply, as committed. */
const PUBLISHED = JSON.parse(
  readFileSync(join(ROOT, 'docs/reference/mcp/run-state.schema.json'), 'utf8'),
) as Record<string, unknown>;

type Json = Record<string, unknown>;
type Attempt = Json & { code_source?: unknown };
interface Reply extends Json {
  steps?: Record<string, { attempts: Attempt[] }>;
  failures?: Json[];
  pending_gate?: unknown;
  terminal_state?: boolean;
}
type Read = (args: Json) => Promise<{ reply: Reply; text: string; isError?: boolean; twin?: Json }>;

/** sha256 of a file, computed here, not read from the record. */
const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Whether a reply's object fits the committed published schema (true, or the validator's message). */
const fits = (value: unknown): string | true => {
  const verdict = new AjvJsonSchemaValidator().getValidator(PUBLISHED)(value);
  return verdict.valid ? true : (verdict.errorMessage ?? 'invalid');
};

/** The project module: `make_doc`, and a `check_quotes` in place of Realm's own that fails once per
 *  run and then succeeds — or fails every time when the run's params say `fail: true`. Its errors
 *  are retryable (a plain `Error` is not retried), so `retry` runs the second attempt. */
const MODULE = [
  "import { WorkflowError } from '@sensigo/realm';",
  "const busy = (text) => new WorkflowError(text, { code: 'SERVICE_UNAVAILABLE', category: 'SERVICE', agentAction: 'wait_for_service', retryable: true });",
  'const seen = new Set();',
  'export default { handlers: {',
  "  make_doc: { id: 'make_doc', execute: async () => ({ data: { text: 'The rent is 1,200 EUR.' } }) },",
  "  check_quotes: { id: 'check_quotes', execute: async (_inputs, ctx) => {",
  "    if (ctx.run_params.fail === true) throw busy('the fictional ledger is locked');",
  '    if (!seen.has(ctx.run_id)) {',
  '      seen.add(ctx.run_id);',
  "      throw busy('the fictional quote service is busy');",
  '    }',
  '    return { data: { all_found: true } };',
  '  } },',
  '} };',
  '',
].join('\n');

/** `make_doc`, then `quote_check` (Realm's `check_quotes` name), retried once. No `extensions:` line:
 *  the code comes from `--extensions-module`. */
const CROWN_YAML = [
  'id: u3aii-crown',
  'name: Crown',
  'version: 1',
  'params_schema:',
  '  type: object',
  '  properties:',
  '    fail: { type: boolean }',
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
  '',
].join('\n');

describe('#828 unit 3a-ii — get_run_state carries code_source', { timeout: 180_000 }, () => {
  let h: TempHome & { readonly root: string };
  const homes: Array<TempHome & { readonly root: string }> = [];
  const folders: string[] = [];
  const closers: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    h = await makeTempHome();
    homes.push(h);
  });
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
    for (const one of homes.splice(0).reverse()) await one.cleanup();
    for (const d of folders.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** The child processes' environment: the home, and nothing of this machine's but PATH. */
  const envOf = (home: string): Record<string, string> => ({
    PATH: process.env['PATH'] ?? '',
    HOME: home,
    NO_COLOR: '1',
    REALM_OPERATOR: 'tester',
  });

  /** The built `realm` on `home`, from `cwd`. */
  function realm(args: string[], cwd: string, home = h.root): { code: number | null; out: string } {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd,
      env: envOf(home),
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }

  /** A project folder outside every home: `workflow.yaml`, `ext/<file>`, and the repo's
   *  `node_modules`, registered on `home` by the built `realm`. */
  function project(yaml: string, modules: Record<string, string>, home = h.root): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3aii-proj-')));
    folders.push(dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    mkdirSync(join(dir, 'ext'), { recursive: true });
    for (const [file, text] of Object.entries(modules)) writeFileSync(join(dir, 'ext', file), text);
    writeFileSync(join(dir, 'workflow.yaml'), yaml);
    const reg = realm(['workflow', 'register', './'], dir, home);
    if (reg.code !== 0) throw new Error(`fixture: register failed:\n${reg.out}`);
    return dir;
  }

  /** The built `realm mcp` with `args` on `home`, over stdio; returns its tool caller. */
  async function mcp(
    home: string,
    args: string[] = [],
    cwd = home,
  ): Promise<Read & { call: Read }> {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI, 'mcp', ...args],
      env: envOf(home),
      cwd,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'run-state-code-source-828', version: '0' });
    await client.connect(transport);
    await client.listTools();
    closers.push(() => client.close());
    const call =
      (name: string): Read =>
      async (toolArgs) => {
        const raw = (await client.callTool({ name, arguments: toolArgs })) as {
          content: Array<{ text?: string }>;
          structuredContent?: Json;
          isError?: boolean;
        };
        const text = raw.content[0]?.text ?? '{}';
        return {
          text,
          reply: JSON.parse(text) as Reply,
          ...(raw.isError !== undefined ? { isError: raw.isError } : {}),
          ...(raw.structuredContent !== undefined ? { twin: raw.structuredContent } : {}),
        };
      };
    const state = call('get_run_state');
    return Object.assign(state, {
      call: (async (toolArgs) => call(String(toolArgs['tool']))(toolArgs['args'] as Json)) as Read,
    });
  }

  /** The stored run's attempt entries of `step`, in order (answers and reclaims are not attempts). */
  async function entriesOf(home: TempHome, runId: string, step: string) {
    const { record } = await home.home.runStore.get(runId);
    return record.evidence.filter(
      (e) => e.step_id === step && e.kind !== 'gate_response',
    ) as EvidenceSnapshot[];
  }

  // Check 1, the crown case, over MCP: a project module replaces Realm's `check_quotes`; the step is
  // retried once, then succeeds.
  it("check 1: each attempt's code_source is codeSourceOf on its entry — the module's form, replacing Realm's check_quotes", async () => {
    const dir = project(CROWN_YAML, { 'cq.mjs': MODULE });
    const module = join(dir, 'ext', 'cq.mjs');
    const state = await mcp(h.root, ['--extensions-module', module], dir);
    const started = await state.call({ tool: 'start_run', args: { workflow_id: 'u3aii-crown' } });
    const runId = String(started.reply['run_id']);
    const advanced = await state.call({ tool: 'advance_run', args: { run_id: runId } });
    const read = await state({ run_id: runId, include_steps: true });
    const definition = await h.home.workflowStore.get('u3aii-crown');
    const expected = {
      make_doc: (await entriesOf(h, runId, 'make_doc')).map((e) => codeSourceOf(e, definition)),
      quote_check: (await entriesOf(h, runId, 'quote_check')).map((e) =>
        codeSourceOf(e, definition),
      ),
    };
    const fromModule = (name: string, replaces: boolean) => ({
      source: {
        kind: 'handler',
        name,
        from: {
          source: 'project',
          declared: module,
          via: 'override_flag',
          entry_hash: sha(module),
          folder_tree_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
        ...(replaces ? { replaces_built_in: true } : {}),
      },
    });
    // (1) red when an attempt carries no `code_source` (the member removed from the step view), or
    //     one other than the reader's result on its own entry, or the reply does not fit the
    //     published schema (an error result); (2) prints advance's status, every attempt's status
    //     and member, the reader's results and the schema's verdict.
    expect({
      advanced: advanced.reply['status'],
      statuses: read.reply.steps?.['quote_check']?.attempts.map((a) => a['status']),
      reply: {
        make_doc: read.reply.steps?.['make_doc']?.attempts.map((a) => a.code_source),
        quote_check: read.reply.steps?.['quote_check']?.attempts.map((a) => a.code_source),
      },
      isError: read.isError,
      fits: fits(read.twin),
    }).toEqual({
      advanced: 'ok',
      statuses: ['error', 'success'],
      reply: expected,
      isError: undefined,
      fits: true,
    });
    // The reader's results themselves: the module's form, `replaces_built_in` on check_quotes only.
    expect(expected).toEqual({
      make_doc: [fromModule('make_doc', false)],
      quote_check: [fromModule('check_quotes', true), fromModule('check_quotes', true)],
    });
  });

  // Check 2, the failure: the same module fails for good; and a failure with no entry.
  it("check 2: a failure's code_source is its last attempt's; the entry_not_found arm carries none", async () => {
    const dir = project(CROWN_YAML, { 'cq.mjs': MODULE });
    const module = join(dir, 'ext', 'cq.mjs');
    const state = await mcp(h.root, ['--extensions-module', module], dir);
    const started = await state.call({
      tool: 'start_run',
      args: { workflow_id: 'u3aii-crown', params: { fail: true } },
    });
    const runId = String(started.reply['run_id']);
    await state.call({ tool: 'advance_run', args: { run_id: runId } });
    const plain = await state({ run_id: runId });
    const asked = await state({ run_id: runId, include_steps: true });
    const attempts = asked.reply.steps?.['quote_check']?.attempts ?? [];
    // A hand-made record: a failed step with no failed entry.
    await h.home.runStore.save({
      id: 'u3aii-gone',
      workflow_id: 'u3aii-crown',
      workflow_version: 1,
      version: 1,
      params: {},
      run_phase: 'failed',
      completed_steps: [],
      in_progress_steps: [],
      failed_steps: ['gone'],
      skipped_steps: [],
      terminal_state: true,
      created_at: '2026-01-01T09:00:00.000Z',
      updated_at: '2026-01-01T09:00:01.000Z',
      evidence: [],
    } as never);
    const gone = await state({ run_id: 'u3aii-gone' });
    // (1) red when a failure that has its entry carries no `code_source` (the member left off the
    //     failures), one unlike its last attempt's, or the entry_not_found arm gains one; (2) prints
    //     the failures with and without include_steps, the attempts' members and the arm.
    expect({
      failed: plain.reply['failed_steps'],
      attempts: attempts.length,
      plain: plain.reply.failures?.[0]?.['code_source'],
      asked: asked.reply.failures?.[0]?.['code_source'],
      fits: [fits(plain.twin), fits(asked.twin)],
      gone: gone.reply.failures,
    }).toEqual({
      failed: ['quote_check'],
      attempts: 2,
      plain: attempts[1]?.code_source,
      asked: attempts[1]?.code_source,
      fits: [true, true],
      gone: [{ step: 'gone', absent: 'entry_not_found' }],
    });
    // The last attempt's member is the module's form, so the comparison above is not of two blanks.
    expect(attempts[1]?.code_source).toEqual({
      source: expect.objectContaining({
        name: 'check_quotes',
        replaces_built_in: true,
        from: expect.objectContaining({ declared: module, via: 'override_flag' }),
      }),
    });
  });

  // Check 3, the version rule (correction 1's case here): v2 of the run's workflow is registered after
  // the run, which is held to no version. First cell: an entry that records no code — an agent step's
  // answer.
  it('check 3, first cell: read after v2 is registered, an entry that records no code reads definition_unavailable', async () => {
    // An agent step at v1, answered; v2 makes it a handler step.
    const v1: WorkflowDefinition = {
      id: 'u3aii-ver',
      name: 'Agent then handler',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { ask: { description: 'Ask.', execution: 'agent', depends_on: [] } },
    };
    const asHandler = {
      ask: { description: 'Ask.', execution: 'auto' as const, depends_on: [], handler: 'h' },
    };
    const answered = async (definition: WorkflowDefinition): Promise<string> => {
      await h.home.workflowStore.register(definition);
      const { record } = await h.home.runStore.create({
        workflowId: definition.id,
        workflowVersion: 1,
        params: {},
      });
      await executeStep(h.home.runStore, definition, {
        runId: record.id,
        command: 'ask',
        input: { answer: 'yes' },
        dispatcher: async () => ({}),
      });
      return record.id;
    };
    const agentId = await answered(v1);
    await letGoOfVersion(h.home.runStore, agentId);
    await h.home.workflowStore.register({ ...v1, version: 2, steps: asHandler });
    // The same answered agent step, its workflow then registered again under the SAME version as a
    // handler step: that copy counts as the run's own (the page says so).
    const same: WorkflowDefinition = { ...v1, id: 'u3aii-same' };
    const sameId = await answered(same);
    await letGoOfVersion(h.home.runStore, sameId);
    await h.home.workflowStore.register({ ...same, steps: asHandler });
    const state = await mcp(h.root);
    const membersOf = async (id: string) =>
      (await state({ run_id: id, include_steps: true })).reply.steps?.['ask']?.attempts.map(
        (a) => a.code_source,
      );
    // (1) red when the reader is given the v2 copy (the rule removed: the answer then reads
    //     `predates_code_source`); the same-number read is red when the rule compares anything but
    //     the version number (the copy registered again is then not read); (2) prints both members.
    expect({ agent: await membersOf(agentId), sameNumber: await membersOf(sameId) }).toEqual({
      agent: [{ absent_cause: 'definition_unavailable' }],
      sameNumber: [{ absent_cause: 'predates_code_source' }],
    });
  });

  // Check 3, second cell: an entry that recorded its code, read after v2 is registered.
  it('check 3, second cell: read after v2 is registered, an entry that recorded its code still carries it', async () => {
    // A project handler at v1, run by `realm run advance`; v2 changes its description.
    const dir = project(
      [
        'id: u3aii-ver-code',
        'name: Handler',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  make:',
        '    description: Make it.',
        '    execution: auto',
        '    handler: make_doc',
        '',
      ].join('\n'),
      { 'mod.mjs': MODULE },
    );
    const code = await h.home.runStore.create({
      workflowId: 'u3aii-ver-code',
      workflowVersion: 1,
      params: {},
    });
    const advanced = realm(['run', 'advance', code.record.id], dir);
    const v1Code = await h.home.workflowStore.get('u3aii-ver-code');
    await h.home.workflowStore.register({
      ...v1Code,
      version: 2,
      steps: { make: { ...v1Code.steps['make']!, description: 'Make it again.' } },
    });
    const recorded = (await entriesOf(h, code.record.id, 'make'))[0]?.code_source;
    const state = await mcp(h.root);
    const handler = await state({ run_id: code.record.id, include_steps: true });
    // (1) red when the rule also drops a recorded entry's code (it then reads
    //     `definition_unavailable`); (2) prints advance's exit, the member and the recorded field.
    expect({
      advanced: advanced.code,
      handler: handler.reply.steps?.['make']?.attempts.map((a) => a.code_source),
    }).toEqual({ advanced: 0, handler: [{ source: recorded }] });
    expect(recorded).toEqual(expect.objectContaining({ kind: 'handler', name: 'make_doc' }));
  });

  // Check 4, one definition per reply: an ended run and a run waiting on a question, each with a
  // failed handler entry that carries no `code_source`, read with and without include_steps.
  it('check 4: an old failed entry reads predates_code_source on the ended and the question branch, with and without include_steps', async () => {
    const failing =
      "export default { handlers: { always_fails: { id: 'always_fails', execute: async () => { throw new Error('fails on purpose'); } } } };\n";
    // The ended branch: one step, which fails, so the run ends failed.
    const endedDir = project(
      [
        'id: u3aii-old-ended',
        'name: Old, ended',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  fail:',
        '    description: A handler that always throws.',
        '    execution: auto',
        '    handler: always_fails',
        '',
      ].join('\n'),
      { 'mod.mjs': failing },
    );
    // A deployment manifest with no secrets: the run records it, so a home that holds no workflow
    // still reads the run's declared values (none) and shows the reply's words, not their shapes.
    writeFileSync(join(endedDir, 'realm.yaml'), 'version: 1\n');
    const dir = project(
      [
        'id: u3aii-old',
        'name: Old',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  fail:',
        '    description: A handler that always throws.',
        '    execution: auto',
        '    handler: always_fails',
        '  ask:',
        '    description: An agent step whose answer a person confirms.',
        '    execution: agent',
        '    trust: human_confirmed',
        '  last:',
        '    description: After both.',
        '    execution: agent',
        '    depends_on: [fail, ask]',
        '',
      ].join('\n'),
      { 'mod.mjs': failing },
    );
    const definition = await h.home.workflowStore.get('u3aii-old');
    const endedDefinition = await h.home.workflowStore.get('u3aii-old-ended');
    // The question branch: `fail` fails, then `ask`'s answer opens a question.
    const waiting = await h.home.runStore.create({
      workflowId: 'u3aii-old',
      workflowVersion: 1,
      params: {},
    });
    realm(['run', 'advance', waiting.record.id], dir);
    await executeChain(h.home.runStore, definition, {
      runId: waiting.record.id,
      command: 'ask',
      input: { answer: 'yes' },
      dispatcher: async (_step, input) => input,
    });
    const ended = await h.home.runStore.create({
      workflowId: 'u3aii-old-ended',
      workflowVersion: 1,
      params: {},
    });
    const endedAdvance = realm(['run', 'advance', ended.record.id], endedDir);

    // Each run exported, its failed entry's `code_source` removed, and imported into a fresh home
    // where the workflow is registered at the same version.
    const fresh = await makeTempHome();
    homes.push(fresh);
    await fresh.home.workflowStore.register(definition);
    await fresh.home.workflowStore.register(endedDefinition);
    const removed: boolean[] = [];
    for (const id of [ended.record.id, waiting.record.id]) {
      const file = join(dir, `${id}.realm.json`);
      const exported = realm(['run', 'export', id, '--out', file], dir);
      if (exported.code !== 0) throw new Error(`fixture: export failed:\n${exported.out}`);
      const bundle = JSON.parse(readFileSync(file, 'utf8')) as {
        run: { evidence: Array<Json> };
      };
      for (const e of bundle.run.evidence) {
        if (e['step_id'] === 'fail' && typeof e['error'] === 'string') {
          removed.push(e['code_source'] !== undefined);
          delete e['code_source'];
        }
      }
      writeFileSync(file, JSON.stringify(bundle));
      const imported = realm(['run', 'import', file], dir, fresh.root);
      if (imported.code !== 0) throw new Error(`fixture: import failed:\n${imported.out}`);
    }
    // The ended run again, in a home that holds no workflow at all: no workflow can be read.
    const bare = await makeTempHome();
    homes.push(bare);
    const bareImport = realm(
      ['run', 'import', join(dir, `${ended.record.id}.realm.json`)],
      dir,
      bare.root,
    );
    const bareState = await mcp(bare.root);
    const bareRead = {
      plain: (await bareState({ run_id: ended.record.id })).reply.failures?.map(
        (f) => f['code_source'],
      ),
      asked: (
        await bareState({ run_id: ended.record.id, include_steps: true })
      ).reply.failures?.map((f) => f['code_source']),
    };
    const state = await mcp(fresh.root);
    const readBoth = async (id: string) => {
      const plain = await state({ run_id: id });
      const asked = await state({ run_id: id, include_steps: true });
      return {
        terminal: plain.reply.terminal_state,
        question: plain.reply.pending_gate !== undefined,
        failure: plain.reply.failures?.map((f) => f['code_source']),
        askedFailure: asked.reply.failures?.map((f) => f['code_source']),
        attempt: asked.reply.steps?.['fail']?.attempts.map((a) => a.code_source),
      };
    };
    const old = { absent_cause: 'predates_code_source' };
    // (1) red when the failures are read only with the live branch's definition (the ended and the
    //     waiting run then read `definition_unavailable` without include_steps), or the attempt and
    //     its failure disagree; (2) prints whether the ended run's advance stopped on its failure,
    //     which entries carried the field before it was removed, and each run's branch and members.
    expect({
      endedAdvance: endedAdvance.code !== 0,
      removed,
      bareImport: bareImport.code,
      bare: bareRead,
      ended: await readBoth(ended.record.id),
      waiting: await readBoth(waiting.record.id),
    }).toEqual({
      endedAdvance: true,
      removed: [true, true],
      bareImport: 0,
      bare: {
        plain: [{ absent_cause: 'definition_unavailable' }],
        asked: [{ absent_cause: 'definition_unavailable' }],
      },
      ended: {
        terminal: true,
        question: false,
        failure: [old],
        askedFailure: [old],
        attempt: [old],
      },
      waiting: {
        terminal: false,
        question: true,
        failure: [old],
        askedFailure: [old],
        attempt: [old],
      },
    });
  });

  // Correction 1, check 2 (the fresh reader's case): the version rule on the failures path. A failed
  // handler step at v1 whose entry records no code, read after v2 makes that step an agent step.
  it('correction 1, check 2: a failure read after v2 is registered reads definition_unavailable, with and without include_steps', async () => {
    const failing =
      "export default { handlers: { always_fails: { id: 'always_fails', execute: async () => { throw new Error('the fictional ledger is locked'); } } } };\n";
    const dir = project(
      [
        'id: u3aii-c1-again',
        'name: Registered again',
        'version: 1',
        'extensions: ./ext/mod.mjs',
        'steps:',
        '  fail:',
        '    description: A handler that always throws.',
        '    execution: auto',
        '    handler: always_fails',
        '',
      ].join('\n'),
      { 'mod.mjs': failing },
    );
    // A deployment manifest with no secrets, so the reply's words show (as check 4's ended run).
    writeFileSync(join(dir, 'realm.yaml'), 'version: 1\n');
    const v1 = await h.home.workflowStore.get('u3aii-c1-again');
    const run = await h.home.runStore.create({
      workflowId: 'u3aii-c1-again',
      workflowVersion: 1,
      params: {},
    });
    const advanced = realm(['run', 'advance', run.record.id], dir);
    // The run exported, its failed entry's `code_source` removed, and imported into a fresh home
    // where v1 is registered (as check 4 makes an old entry).
    const fresh = await makeTempHome();
    homes.push(fresh);
    await fresh.home.workflowStore.register(v1);
    const file = join(dir, `${run.record.id}.realm.json`);
    const exported = realm(['run', 'export', run.record.id, '--out', file], dir);
    if (exported.code !== 0) throw new Error(`fixture: export failed:\n${exported.out}`);
    const bundle = JSON.parse(readFileSync(file, 'utf8')) as { run: { evidence: Array<Json> } };
    const removed: boolean[] = [];
    for (const e of bundle.run.evidence) {
      if (e['step_id'] === 'fail' && typeof e['error'] === 'string') {
        removed.push(e['code_source'] !== undefined);
        delete e['code_source'];
      }
    }
    writeFileSync(file, JSON.stringify(bundle));
    const imported = realm(['run', 'import', file], dir, fresh.root);
    if (imported.code !== 0) throw new Error(`fixture: import failed:\n${imported.out}`);
    const readBoth = async () => {
      const state = await mcp(fresh.root);
      const plain = await state({ run_id: run.record.id });
      const asked = await state({ run_id: run.record.id, include_steps: true });
      return {
        terminal: plain.reply.terminal_state,
        failure: plain.reply.failures?.map((f) => f['code_source']),
        askedFailure: asked.reply.failures?.map((f) => f['code_source']),
        attempt: asked.reply.steps?.['fail']?.attempts.map((a) => a.code_source),
      };
    };
    const atV1 = await readBoth();
    // v2: the same step is now an agent step. The run is held to no version.
    await letGoOfVersion(fresh.home.runStore, run.record.id);
    await fresh.home.workflowStore.register({
      ...v1,
      version: 2,
      steps: {
        fail: { description: 'An agent step now.', execution: 'agent', depends_on: [] },
      },
    });
    const atV2 = await readBoth();
    const old = { absent_cause: 'predates_code_source' };
    const gone = { absent_cause: 'definition_unavailable' };
    // (1) red when the failures path hands the reader the definition without `codeDefinitionFor`
    //     (the failure then reads v2's `not_a_code_step`, while its attempt stays
    //     `definition_unavailable`); (2) prints whether advance stopped on the failure, which entry
    //     carried the field before it was removed, and the members at v1 and at v2.
    expect({ advanced: advanced.code !== 0, removed, atV1, atV2 }).toEqual({
      advanced: true,
      removed: [true],
      atV1: { terminal: true, failure: [old], askedFailure: [old], attempt: [old] },
      atV2: { terminal: true, failure: [gone], askedFailure: [gone], attempt: [gone] },
    });
  });

  // Check 5, the 0.50.0 corpus, migrated, through get_run_state with include_steps.
  it("check 5: the 0.50.0 corpus: code steps' attempts read predates_code_source, agent steps' not_a_code_step", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3aii-corpus-')));
    folders.push(home);
    mkdirSync(join(home, '.realm'));
    writeFileSync(
      join(home, '.realm', 'realm.db'),
      gunzipSync(readFileSync(join(HERE, '../corpus/0.50.0/realm.db.gz'))),
    );
    const migrated = realm(['db', 'migrate'], home, home);
    // The runs name the recorder's manifest (/tmp/realm-corpus/work/project/realm.yaml), which is not
    // on this machine: an agent's read then withholds every value (partial, manifest_changed). As on
    // the machine that made the home, the record names the corpus's own manifest, copied here.
    // Its secret resolves from the `.env` beside it (the manifest declares no `secrets:` sources, so
    // dotenv is the default); the corpus keeps that file as `stand-in.env`, as corpus.test.ts reads it.
    mkdirSync(join(home, 'project'));
    writeFileSync(
      join(home, 'project', 'realm.yaml'),
      readFileSync(join(HERE, '../corpus/0.50.0/project/realm.yaml')),
    );
    writeFileSync(
      join(home, 'project', '.env'),
      readFileSync(join(HERE, '../corpus/0.50.0/project/stand-in.env')),
    );
    // A second connection on the home's realm.db, through the store's one loader (#616: only its
    // driver loads Node's SQLite).
    const db = await openForeignConnection(join(home, '.realm'));
    // The store's fence lets a record change only with its version advanced by one; here the path is
    // the one value changed, so the fence steps aside for this write and is put back from its own SQL.
    const fence = (
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?")
        .get('runs_version_fence') as { sql: string }
    ).sql;
    db.exec('BEGIN; DROP TRIGGER runs_version_fence;');
    const moved = db
      .prepare('UPDATE runs SET record = replace(record, ?, ?)')
      .run(
        '/tmp/realm-corpus/work/project/realm.yaml',
        join(home, 'project', 'realm.yaml'),
      ).changes;
    db.exec(`${fence}; COMMIT;`);
    db.close();
    const listed = realm(['run', 'list'], home, home).out.split('\n');
    const idOf = (workflow: string): string =>
      listed.find((l) => l.includes(` ${workflow} v1 `))?.split(' ')[0] ?? `no ${workflow} run`;
    const state = await mcp(home);
    const readOf = async (id: string) => {
      const { reply } = await state({ run_id: id, include_steps: true });
      const receipt = (reply['disclosure'] ?? {}) as Json;
      return {
        receipt: { declared: receipt['declared'], values: receipt['values'] },
        members: Object.fromEntries(
          Object.entries(reply.steps ?? {}).map(([step, view]) => [
            step,
            view.attempts.map((a) => a.code_source),
          ]),
        ),
      };
    };
    const review = await readOf(idOf('pr-review'));
    const oneStep = await readOf(idOf('corpus-one-step'));
    // The setup first: migrate's exit, both runs' path moved, and both reads showing their values.
    // (1) red when the path is not moved or the manifest's secret does not resolve (the read then
    //     withholds every value, and the words below would arrive as their shapes); (2) prints them.
    expect({
      migrated: migrated.code,
      moved,
      receipts: [review.receipt, oneStep.receipt],
    }).toEqual({
      migrated: 0,
      moved: 2,
      // A receipt that withholds says `values: 'withheld'`; one that shows them carries no `values`.
      receipts: [
        { declared: 'resolved', values: undefined },
        { declared: 'resolved', values: undefined },
      ],
    });
    const old = { absent_cause: 'predates_code_source' };
    const agent = { absent_cause: 'not_a_code_step' };
    // (1) red when an old code step's attempt reads anything but `predates_code_source` (the rule
    //     comparing the record's `version`, 10 and 3 here, makes every one `definition_unavailable`),
    //     or an agent step's reads anything but `not_a_code_step`; (2) prints each step's members.
    expect({ review: review.members, oneStep: oneStep.members }).toEqual({
      review: {
        fetch_pr: [old],
        write_review: [agent],
        confirm_review: [agent],
        post_approval: [old],
      },
      oneStep: { summarise: [agent] },
    });
  });

  // Check 6, the class: the agent audience, a module under the HOME the server's disclosure set
  // reads, passed by --extensions-module.
  it("check 6: under HOME, the attempt's and the failure's module path read alike and masked", async () => {
    const dir = project(CROWN_YAML, {});
    mkdirSync(join(h.root, 'shop', 'ext'), { recursive: true });
    // The module imports `@sensigo/realm`: the repository's node_modules, beside it.
    symlinkSync(join(ROOT, 'node_modules'), join(h.root, 'shop', 'node_modules'));
    const module = join(h.root, 'shop', 'ext', 'cq.mjs');
    writeFileSync(module, MODULE);
    const state = await mcp(h.root, ['--extensions-module', module], dir);
    const started = await state.call({
      tool: 'start_run',
      args: { workflow_id: 'u3aii-crown', params: { fail: true } },
    });
    const runId = String(started.reply['run_id']);
    await state.call({ tool: 'advance_run', args: { run_id: runId } });
    const read = await state({ run_id: runId, include_steps: true });
    const declaredOf = (member: unknown) =>
      (member as { source?: { from?: { declared?: string } } } | undefined)?.source?.from?.declared;
    const attempts = read.reply.steps?.['quote_check']?.attempts ?? [];
    // (1) red when the failure's member is classed with 2c's code-source rows (its path then comes
    //     out whole), or either place shows the HOME path; (2) prints both paths and whether the
    //     reply's text holds the HOME folder.
    expect({
      attempt: declaredOf(attempts[attempts.length - 1]?.code_source),
      failure: declaredOf(read.reply.failures?.[0]?.['code_source']),
      home: read.text.includes(h.root),
    }).toEqual({
      attempt: '[REDACTED]/shop/ext/cq.mjs',
      failure: '[REDACTED]/shop/ext/cq.mjs',
      home: false,
    });
  });
});
