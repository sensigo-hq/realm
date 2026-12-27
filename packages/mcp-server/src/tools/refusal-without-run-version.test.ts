// refusal-without-run-version.test.ts — Q1 (#592) unit e2 (plans/q1-592/e2/brief-build.md): a refusal
// that names no run's state has no `run_version`, a run's real version (0 included) stays, and nothing
// says REALM-D002 any more. Checks 1 to 5, over a real MCP client. Core's said-set is switched off for
// this file, so every call that raised the warning would print it: with it on, an earlier call would
// use up the one line and a "no line" cell would pass for nothing.
//
// Every assertion names (a) the change that turns it red and (b) what it prints on failure.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ElicitRequestSchema,
  LoggingMessageNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { loadWorkflowFromString } from '@sensigo/realm';
import { createRealmMcpServer } from '../server.js';
import { setDeprecationSink } from '../deprecations.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

vi.mock('@sensigo/realm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sensigo/realm')>()),
  markSaid: () => true,
}));

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const flat = (t: string) => t.replace(/\s+/g, ' ');
type Reply = Record<string, unknown>;

const handles: TempHome[] = [];
let stderr: string[] = [];
beforeEach(() => {
  stderr = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  }) as never);
});
/** What the server said of REALM-D002: the lines on the error output, and the notifications. */
async function said(notes: ReadonlyArray<Record<string, unknown>>) {
  await new Promise((r) => setTimeout(r, 50));
  return {
    lines: stderr.flatMap((c) => c.split('\n')).filter((l) => l.includes('REALM-D002')),
    notes: notes.filter((n) => String(n['data']).includes('REALM-D002')),
  };
}
const NOTHING = { lines: [], notes: [] };
/** What each cell compares of a refusal. */
const shown = (r: Reply) => ({
  status: r['status'],
  code: r['error_code'],
  has_run_version: 'run_version' in r,
});
afterEach(async () => {
  setDeprecationSink(undefined);
  vi.restoreAllMocks();
  for (const h of handles.splice(0).reverse()) await h.cleanup();
});

/** One server on a temp home, built to notify of a deprecation, and a connected client. */
async function session(options: { gateAnswers?: 'permitted' | 'asked'; forms?: boolean } = {}) {
  const h = await makeTempHome();
  handles.push(h);
  const server = createRealmMcpServer({
    ...h.stores,
    gateAnswers: options.gateAnswers ?? 'permitted',
    deprecationNotifications: true,
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'no-run-version', version: '0' },
    options.forms === true ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  const notes: Array<Record<string, unknown>> = [];
  client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => {
    notes.push(n.params as Record<string, unknown>);
  });
  if (options.forms === true) {
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'decline' as const }));
  }
  await Promise.all([server.connect(st), client.connect(ct)]);
  const raw = async (name: string, args: Reply): Promise<string> => {
    const result = await client.callTool({ name, arguments: args });
    return (result as { content: Array<{ text: string }> }).content[0]!.text;
  };
  const call = async (name: string, args: Reply): Promise<Reply> => {
    const text = await raw(name, args);
    try {
      return JSON.parse(text) as Reply;
    } catch {
      return { _text: text };
    }
  };
  const register = async (yaml: string) => {
    const def = loadWorkflowFromString(yaml);
    await h.stores.workflowStore.register(def);
    return def;
  };
  return { call, raw, notes, register, stores: h.stores };
}

const AGENT = [
  'id: e2agent',
  'name: e2agent',
  'version: 1',
  'steps:',
  '  a:',
  '    description: Write.',
  '    execution: agent',
  '    instructions: Write it.',
].join('\n');
const AGENT_THEN_AUTO = [
  'id: e2mixed',
  'name: e2mixed',
  'version: 1',
  'steps:',
  '  a:',
  '    description: Write.',
  '    execution: agent',
  '    instructions: Write it.',
  '  b:',
  '    description: Then.',
  '    execution: auto',
  '    handler: check_quotes',
  '    depends_on: [a]',
].join('\n');
const SCHEMA = [
  'id: e2schema',
  'name: e2schema',
  'version: 1',
  'steps:',
  '  a:',
  '    description: Write.',
  '    execution: agent',
  '    instructions: Write it.',
  '    output_schema:',
  '      type: object',
  '      required: [x]',
  '      properties:',
  '        x: { type: string }',
].join('\n');

describe('Q1 (#592) unit e2 — check 1: a run or a workflow that does not exist', () => {
  it('the seven tools: the usual code, no run_version, and nothing said of REALM-D002 (check 4)', async () => {
    const s = await session();
    const asked = await session({ gateAnswers: 'asked', forms: true });
    const run = { run_id: 'no-such-run' };
    const got = {
      execute_step: shown(await s.call('execute_step', { ...run, command: 'a', params: {} })),
      advance_run: shown(await s.call('advance_run', run)),
      submit_human_response: shown(
        await s.call('submit_human_response', { ...run, gate_id: 'g', choice: 'approve' }),
      ),
      present_question: shown(await asked.call('present_question', { ...run, gate_id: 'g' })),
      append_trace: shown(
        await s.call('append_trace', { ...run, step_id: 'a', entries: [{ event: 'e' }] }),
      ),
      start_run: shown(await s.call('start_run', { workflow_id: 'no-such-workflow' })),
      start_run_batch: shown(
        await s.call('start_run_batch', {
          workflow_id: 'no-such-workflow',
          items: [{ params: {} }],
        }),
      ),
    };
    // (a) red when one tool's refusal keeps the field, or its code changes; (b) prints all seven.
    const noRun = { status: 'error', code: 'STATE_RUN_NOT_FOUND', has_run_version: false };
    const noWorkflow = {
      status: 'error',
      code: 'STATE_WORKFLOW_NOT_FOUND',
      has_run_version: false,
    };
    expect(got).toEqual({
      execute_step: noRun,
      advance_run: noRun,
      submit_human_response: noRun,
      present_question: noRun,
      append_trace: noRun,
      start_run: noWorkflow,
      start_run_batch: noWorkflow,
    });
    // (a) red when one of these refusals still raises the warning; (b) prints the lines.
    expect(await said([...s.notes, ...asked.notes])).toEqual(NOTHING);
  });

  it("execute_step's reply is 0.51.0's, that one line taken out", async () => {
    const s = await session();
    const now = await s.raw('execute_step', { run_id: 'no-such-run', command: 'a', params: {} });
    // The client's raw result of the same call as 0.51.0 sent it.
    const released = JSON.parse(
      readFileSync(new URL('./run-version-d002-base-reply.json', import.meta.url), 'utf8'),
    ) as { content: Array<{ text: string }> };
    const text = released.content[0]!.text;
    expect(text.split('  "run_version": 0,\n')).toHaveLength(2);
    // (a) red when any other byte of the reply changes, the field's line stays, or the order moves;
    //     (b) prints both.
    expect(now).toBe(text.replace('  "run_version": 0,\n', ''));
  });
});

describe('Q1 (#592) unit e2 — check 2: the other refusals that name no run’s state', () => {
  it('a run whose workflow is no longer registered (the tool had read the run); a number refused in the arguments; create_workflow with a bad step; nothing said of REALM-D002 (check 4)', async () => {
    const s = await session();
    const def = await s.register(AGENT);
    const create = (workflowId: string) =>
      s.stores.runStore.create({ workflowId, workflowVersion: 1, params: {} });
    const { record: ghost } = await create('ghost');
    const { record: known } = await create(def.id);
    const got = {
      'workflow gone, execute_step': shown(
        await s.call('execute_step', { run_id: ghost.id, command: 'a', params: {} }),
      ),
      'workflow gone, advance_run': shown(await s.call('advance_run', { run_id: ghost.id })),
      'number, execute_step': shown(
        await s.call('execute_step', { run_id: known.id, command: 'a', params: { n: Infinity } }),
      ),
      'number, start_run': shown(
        await s.call('start_run', { workflow_id: def.id, params: { n: Infinity } }),
      ),
      'number, start_run_batch': shown(
        await s.call('start_run_batch', {
          workflow_id: def.id,
          items: [{ params: { n: Infinity } }],
        }),
      ),
      create_workflow: shown(
        await s.call('create_workflow', {
          steps: [{ id: 's1', description: 'd', depends_on: ['nope'] }],
        }),
      ),
    };
    // (a) red when one of them keeps the field; (b) prints each.
    const gone = { status: 'error', code: 'STATE_WORKFLOW_NOT_FOUND', has_run_version: false };
    const refused = { status: 'error', code: undefined, has_run_version: false };
    expect(got).toEqual({
      'workflow gone, execute_step': gone,
      'workflow gone, advance_run': gone,
      'number, execute_step': refused,
      'number, start_run': refused,
      'number, start_run_batch': refused,
      create_workflow: refused,
    });
    // (a) red when one of these refusals still raises the warning; (b) prints the lines.
    expect(await said(s.notes)).toEqual(NOTHING);
  });
});

describe('Q1 (#592) unit e2 — check 3: a run’s real version stays, 0 included', () => {
  it('a run just started; append_trace refused on a run still at version 0; an answer refused on one', async () => {
    const s = await session();
    const agent = await s.register(AGENT);
    const mixed = await s.register(AGENT_THEN_AUTO);
    const schema = await s.register(SCHEMA);
    const started = await s.call('start_run', { workflow_id: agent.id });
    const atZero = await s.call('start_run', { workflow_id: mixed.id });
    const trace = await s.call('append_trace', {
      run_id: atZero['run_id'],
      step_id: 'b',
      entries: [{ event: 'e' }],
    });
    const asked = await s.call('start_run', { workflow_id: schema.id });
    const answer = await s.call('execute_step', {
      run_id: asked['run_id'],
      command: 'a',
      params: {},
    });
    // (a) red when the field is dropped because it is 0; (b) prints each reply's code and version.
    expect({
      started: [started['status'], started['run_version']],
      'append_trace refused': [trace['error_code'], trace['run_version']],
      'an answer refused': [answer['error_code'], answer['run_version']],
    }).toEqual({
      started: ['ok', 0],
      'append_trace refused': ['STATE_STEP_NOT_ELIGIBLE', 0],
      'an answer refused': ['VALIDATION_OUTPUT_SCHEMA', 0],
    });
  });
});

describe('Q1 (#592) unit e2 — check 5: the pages say it', () => {
  it('tools.md (the refusal shape, the run_version row), the compatibility page, the changelog, the instructions', () => {
    const page = (path: string) => flat(readFileSync(join(ROOT, path), 'utf8'));
    const tools = page('docs/reference/mcp/tools.md');
    const compatibility = page('docs/reference/compatibility.md');
    // (a) red when a page no longer holds its sentence word for word; (b) prints which.
    expect({
      shape: tools.includes(
        "except that a refusal from `get_run_state` or `abandon_run`, and any refusal that names no run's state, has no `run_version` (up to version 0.51.0 most of the other tools' refusals carried `0`).",
      ),
      present: tools.includes(
        "Yes, except on a refusal from `get_run_state` or `abandon_run`, and on any refusal that names no run's state |",
      ),
      absent: tools.includes(
        'A new run is at `0`. Absent when a refusal names no run\'s state, such as a run ID that does not exist, a workflow no longer registered, a project\'s code that does not load, an argument refused before the step was tried, a full trace buffer (`BUFFER_FULL`), and every refusal that replies `run_id: ""` (up to version 0.51.0 most of these carried `0`).',
      ),
      id: /\| REALM-D002 \| 0\.51\.0 \| 0\.52\.0 +\|/.test(compatibility),
      retired: compatibility.includes(
        "Once the release in a row's `goes away` column is out, what the row describes is gone, and so is its warning. The row stays, and its identifier is never used for anything else.",
      ),
      upgrading: page('CHANGELOG.md').includes(
        "A refusal that names no run's state no longer has `run_version`, as 0.51.0's warning `REALM-D002` said.**",
      ),
      instructions: page('.github/instructions/realm.instructions.md').includes(
        "A refusal that names no run's state (for example: the run does not exist, its workflow is no longer registered, or an argument was refused before the step was tried) has no `run_version`; up to version 0.51.0 it carried `0`. No tool takes a version as an argument. To see where a run stands, call `get_run_state`.",
      ),
    }).toEqual({
      shape: true,
      present: true,
      absent: true,
      id: true,
      retired: true,
      upgrading: true,
      instructions: true,
    });
  });
});
