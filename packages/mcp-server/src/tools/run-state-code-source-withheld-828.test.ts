// run-state-code-source-withheld-828.test.ts — #828 unit 3a-ii, correction 1 (prompt
// feat-828-u3a-ii-correction-1.md rev 2.2, check 1; it replaces 3a-ii's check 7): when values are
// withheld — the declared values cannot be read (`load_failed`), or the server's key only watches runs
// (W2's `watch_key`) — `code_source` is classed field by field by one table, the same in an attempt and
// in a failure. Which code ran stays readable (its kind, name, where it came from, how it was declared,
// its hashes, `replaces_built_in`), an agent step's attempt keeps its `absent_cause`, and only the
// module's path arrives as its shape; the receipt's `shaped` names each such path, never a whole
// `code_source`, and the reply fits the published schema (no error result).
//
// The runs are real: 3a-ii check 1's project module, replacing Realm's `check_quotes`, run by the
// BUILT `realm mcp --extensions-module` on this file's home (a child process given `HOME: root` opens
// the same home): one run where `quote_check` fails once and then succeeds, one where it fails for
// good, in a workflow that also has an agent step. They are read in this process, over the stores of
// that home, by a server whose declared values do not load and by a watch-only one, each against the
// same read with the values shown. The planted failure below is the control the file kept from 3a-ii.
// Each cell names (a) the break that turns it red and (b) what it prints when it fails.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  type RunRecord,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { createRealmMcpServer, type RealmMcpServerOptions } from '../server.js';
import { makeTempHome, seedRun, type TempHome } from '../test-support/temp-home.js';

type Json = Record<string, unknown>;
interface Result {
  content: Array<{ text: string }>;
  structuredContent?: Json;
  isError?: boolean;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const CLI = join(ROOT, 'packages/cli/dist/index.js');
/** The published schema of `get_run_state`'s reply, as committed. */
const PUBLISHED = JSON.parse(
  readFileSync(join(ROOT, 'docs/reference/mcp/run-state.schema.json'), 'utf8'),
) as Json;
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';

/** sha256 of a file, computed here, not read from the record. */
const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Whether a reply's object fits the committed published schema (true, or the validator's message). */
const fits = (value: unknown): string | true => {
  const verdict = new AjvJsonSchemaValidator().getValidator(PUBLISHED)(value);
  return verdict.valid ? true : (verdict.errorMessage ?? 'invalid');
};

/** 3a-ii check 1's project module: `make_doc`, and a `check_quotes` in place of Realm's own that fails
 *  once per run and then succeeds — or fails every time when the run's params say `fail: true`. Its
 *  errors are retryable (a plain `Error` is not retried), so `retry` runs the second attempt. */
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

/** 3a-ii check 1's workflow with an agent step between: `make_doc`, `review` (an agent's answer),
 *  then `quote_check` (Realm's `check_quotes` name), retried once. No `extensions:` line: the code
 *  comes from `--extensions-module`. */
const CROWN_YAML = [
  'id: u3aii-c1-crown',
  'name: Crown, with an agent step',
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
  '  review:',
  '    description: Read the fictional document.',
  '    execution: agent',
  '    depends_on: [make_doc]',
  '  quote_check:',
  '    description: Check the quotes.',
  '    execution: auto',
  '    handler: check_quotes',
  '    depends_on: [review]',
  '    retry:',
  '      max_attempts: 2',
  '    config:',
  '      source_step: make_doc',
  '      source_field: text',
  '      candidates_step: make_doc',
  '      candidates_field: fields',
  '',
].join('\n');

// ─── The control kept from 3a-ii's check 7: a planted failure, read with the values shown ──────

const FLOW: WorkflowDefinition = {
  id: 'u3aii-withheld',
  name: 'Withheld',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    quote_check: {
      description: 'Check the quotes.',
      execution: 'auto',
      depends_on: [],
      handler: 'check_quotes',
    },
  },
} as WorkflowDefinition;

/** The code the failed attempt chose: a project's module in place of Realm's `check_quotes`. */
const CODE = {
  kind: 'handler',
  name: 'check_quotes',
  from: {
    source: 'project',
    declared: './ext/cq.mjs',
    via: 'override_flag',
    entry_hash: 'a'.repeat(64),
    folder_tree_hash: 'b'.repeat(64),
  },
  replaces_built_in: true,
};

const RUN = {
  id: 'u3aii-withheld-run',
  workflow_id: FLOW.id,
  workflow_version: 1,
  version: 1,
  params: {},
  run_phase: 'failed',
  completed_steps: [],
  in_progress_steps: [],
  failed_steps: ['quote_check'],
  skipped_steps: [],
  terminal_state: true,
  created_at: T0,
  updated_at: T1,
  evidence: [
    {
      step_id: 'quote_check',
      started_at: T0,
      completed_at: T1,
      duration_ms: 1000,
      input_summary: {},
      output_summary: {},
      evidence_hash: 'f'.repeat(64),
      status: 'error',
      error: "Handler 'check_quotes' threw: the fictional ledger is locked",
      error_code: 'ENGINE_HANDLER_FAILED',
      error_category: 'ENGINE',
      agent_action: 'stop',
      stop_reason: 'no_retry_policy',
      attempt: 1,
      code_source: CODE,
    },
  ],
} as unknown as RunRecord;

let home: TempHome & { readonly root: string };
let project = '';
let module = '';
/** The two real runs: `quote_check` retried once then succeeding, and failing for good. */
const runs = { passed: '', failed: '' };
/** The built `realm mcp`'s replies while it made the runs, so a failed set-up shows itself. */
const made: Json = {};
const clients: Client[] = [];

/** A client of `server` that has listed the tools (the SDK client validates only after that). */
async function connect(server: ReturnType<typeof createRealmMcpServer>): Promise<Client> {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'u3aii-withheld', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  await client.listTools();
  clients.push(client);
  return client;
}

/** The child processes' environment: the home, and nothing of this machine's but PATH. */
const envOf = (root: string): Record<string, string> => ({
  PATH: process.env['PATH'] ?? '',
  HOME: root,
  NO_COLOR: '1',
  REALM_OPERATOR: 'tester',
});

beforeAll(async () => {
  home = await makeTempHome();
  await home.stores.workflowStore.register(FLOW);
  await seedRun(home.stores.runStore, RUN);

  // The project, outside the home: the workflow, the module and the repo's node_modules, registered
  // by the built `realm`.
  project = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3aii-c1-')));
  writeFileSync(join(project, 'package.json'), JSON.stringify({ type: 'module' }));
  symlinkSync(join(ROOT, 'node_modules'), join(project, 'node_modules'));
  mkdirSync(join(project, 'ext'), { recursive: true });
  module = join(project, 'ext', 'cq.mjs');
  writeFileSync(module, MODULE);
  writeFileSync(join(project, 'workflow.yaml'), CROWN_YAML);
  const reg = spawnSync(process.execPath, [CLI, 'workflow', 'register', './'], {
    cwd: project,
    env: envOf(home.root),
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (reg.status !== 0) throw new Error(`fixture: register failed:\n${reg.stdout}${reg.stderr}`);

  // The runs, made by the built `realm mcp` with the module, over stdio.
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, 'mcp', '--extensions-module', module],
    env: envOf(home.root),
    cwd: project,
    stderr: 'pipe',
  });
  const maker = new Client({ name: 'u3aii-c1-maker', version: '0' });
  await maker.connect(transport);
  try {
    const call = async (name: string, args: Json): Promise<Json> => {
      const r = (await maker.callTool({ name, arguments: args })) as Result;
      return JSON.parse(r.content[0]?.text ?? '{}') as Json;
    };
    for (const [key, params] of [
      ['passed', {}],
      ['failed', { fail: true }],
    ] as const) {
      const started = await call('start_run', { workflow_id: 'u3aii-c1-crown', params });
      const runId = String(started['run_id']);
      runs[key] = runId;
      made[key] = {
        first: (await call('advance_run', { run_id: runId }))['status'],
        review: (
          await call('execute_step', {
            run_id: runId,
            command: 'review',
            params: { verdict: 'the document reads well' },
          })
        )['status'],
        last: (await call('advance_run', { run_id: runId }))['status'],
      };
    }
  } finally {
    await maker.close();
  }
}, 180_000);
afterAll(async () => {
  for (const c of clients) await c.close();
  await home?.cleanup();
  if (project !== '') rmSync(project, { recursive: true, force: true });
});

/** `get_run_state` on a server over this home's stores with `options`, with the steps: the reply's
 *  object, its kind and the schema's verdict. */
async function read(options: Partial<RealmMcpServerOptions>, runId: string) {
  const client = await connect(createRealmMcpServer({ ...home.stores, ...options }));
  const r = (await client.callTool({
    name: 'get_run_state',
    arguments: { run_id: runId, include_steps: true },
  })) as Result;
  const twin = r.structuredContent ?? {};
  return { twin, isError: r.isError, fits: fits(twin) };
}

/** Each attempt's `code_source` by step, and the failures' — from one reply's object. */
function membersOf(twin: Json) {
  const steps = (twin['steps'] ?? {}) as Record<string, { attempts: Json[] }>;
  return {
    steps: Object.fromEntries(
      Object.entries(steps).map(([step, view]) => [
        step,
        view.attempts.map((a) => a['code_source']),
      ]),
    ),
    failures: ((twin['failures'] ?? []) as Json[]).map((f) => f['code_source']),
  };
}

/** A member with `from.declared` replaced by `declared` (the others as they are). */
function withDeclared(member: unknown, declared: string): unknown {
  const m = member as { source?: { from?: Json } & Json };
  if (m.source?.from === undefined) return member;
  return { ...m, source: { ...m.source, from: { ...m.source.from, declared } } };
}

describe('#828 unit 3a-ii, correction 1, check 1 — code_source when values are withheld, field by field', () => {
  const MODES: Array<[string, Partial<RealmMcpServerOptions>]> = [
    [
      'load_failed',
      {
        disclosureProvider: async () => {
          throw new Error('fixture: the declared values do not load');
        },
      },
    ],
    ['watch_key', { limits: { caller: 'dash', watch: true } }],
  ];

  it.each(MODES)(
    '%s: every fact of which code ran arrives as it is, the module path as its shape, named in shaped; the reply fits',
    async (cause, options) => {
      const shown = {
        passed: await read({}, runs.passed),
        failed: await read({}, runs.failed),
      };
      const withheld = {
        passed: await read(options, runs.passed),
        failed: await read(options, runs.failed),
      };
      const pathShape = `‹string, ${module.length} characters›`;
      // The values-shown read with the module's path replaced by its shape: what the withheld read
      // must equal, member by member.
      const expected = (twin: Json) => {
        const m = membersOf(twin);
        return {
          steps: Object.fromEntries(
            Object.entries(m.steps).map(([s, list]) => [
              s,
              list.map((x) => withDeclared(x, pathShape)),
            ]),
          ),
          failures: m.failures.map((x) => withDeclared(x, pathShape)),
        };
      };
      const receipt = (twin: Json) => (twin['disclosure'] ?? {}) as Json;
      const codeShaped = (twin: Json) =>
        ((receipt(twin)['shaped'] ?? []) as string[]).filter((p) => p.includes('code_source'));
      // (a) red when `code_source` is one `bounded` row in the attempt table (the attempts' name and
      //     kind then arrive as shapes), the same in the failures table (the failure's), or
      //     `from.declared` is classed `fact` (the path then arrives whole and `shaped` does not
      //     name it); (b) prints the runs' making, the receipt's cause, every member of both reads,
      //     the shaped code-source paths, the result's kind and the schema's verdict.
      expect({
        made,
        cause: [
          receipt(withheld.passed.twin)['values_cause'],
          receipt(withheld.failed.twin)['values_cause'],
        ],
        passed: membersOf(withheld.passed.twin),
        failed: membersOf(withheld.failed.twin),
        shaped: {
          passed: codeShaped(withheld.passed.twin),
          failed: codeShaped(withheld.failed.twin),
        },
        isError: [withheld.passed.isError, withheld.failed.isError],
        fits: [withheld.passed.fits, withheld.failed.fits],
      }).toEqual({
        // `execute_step` on the agent step runs the auto steps after it in the same call
        // (`executeChain`), so `quote_check`'s retry, or its failure for good, is that call's status.
        made: {
          passed: { first: 'ok', review: 'ok', last: 'ok' },
          failed: { first: 'ok', review: 'error', last: 'ok' },
        },
        cause: [cause, cause],
        passed: expected(shown.passed.twin),
        failed: expected(shown.failed.twin),
        shaped: {
          passed: [
            'steps.make_doc.attempts[0].code_source.source.from.declared',
            'steps.quote_check.attempts[0].code_source.source.from.declared',
            'steps.quote_check.attempts[1].code_source.source.from.declared',
          ],
          failed: [
            'failures[0].code_source.source.from.declared',
            'steps.make_doc.attempts[0].code_source.source.from.declared',
            'steps.quote_check.attempts[0].code_source.source.from.declared',
            'steps.quote_check.attempts[1].code_source.source.from.declared',
          ],
        },
        isError: [undefined, undefined],
        fits: [true, true],
      });
      // The values-shown reads themselves, so the comparison above is not of two blanks: the module's
      // form on each code step, `replaces_built_in` on check_quotes only, the agent step's cause,
      // and the failure's member equal to its last attempt's.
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
      const quote = fromModule('check_quotes', true);
      const steps = {
        make_doc: [fromModule('make_doc', false)],
        review: [{ absent_cause: 'not_a_code_step' }],
        quote_check: [quote, quote],
      };
      expect({
        passed: membersOf(shown.passed.twin),
        failed: membersOf(shown.failed.twin),
      }).toEqual({
        passed: { steps, failures: [] },
        failed: { steps, failures: [quote] },
      });
    },
    120_000,
  );
});

describe('#828 unit 3a-ii — a planted failure’s code_source with the declared values read (check 7’s control)', () => {
  it('CONTROL: with the declared values read, the same failure carries its recorded code_source as data', async () => {
    const reading = await connect(createRealmMcpServer({ ...home.stores }));
    const r = (await reading.callTool({
      name: 'get_run_state',
      arguments: { run_id: RUN.id },
    })) as Result;
    const twin = r.structuredContent ?? {};
    // (a) red when the member is shaped although the values were read, or is missing; (b) prints the
    //     member and the receipt's paths.
    expect({
      member: (twin['failures'] as Json[] | undefined)?.[0]?.['code_source'],
      shaped: ((twin['disclosure'] ?? {}) as Json)['shaped'],
      isError: r.isError,
    }).toEqual({ member: { source: CODE }, shaped: undefined, isError: undefined });
  });
});
