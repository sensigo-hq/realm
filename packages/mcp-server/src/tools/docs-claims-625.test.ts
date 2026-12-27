// docs-claims-625.test.ts — issue #625 PR-2a, decision C163 (the method): each sentence about reply
// behaviour that #625 PR-2a adds or changes in `docs/reference/mcp/tools.md` and
// `docs/reference/workflow/gates.md` is pinned here, one cell per tool and case it covers. Each
// cell quotes its sentence exactly and asserts the page still holds it (read from the repository),
// then drives the case over a real MCP client (`createRealmMcpServer`, in-memory transport) and
// asserts what the sentence states — so neither the page nor the behaviour can change alone.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  ExtensionRegistry,
  advanceRun,
  executeStep,
  formatDuration,
  instantText,
  loadWorkflowFromString,
  type EngineReply,
  type RegistryListing,
  type WorkflowDefinition,
  type WorkflowRegistrar,
} from '@sensigo/realm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRealmMcpServer } from '../server.js';
import { renderReply } from '../render-reply.js';

/** #729 PR-6a (B3): when the winning answer was given, as the sentence writes it (`instantText`). */
const givenAtOf = (r: Record<string, unknown>): string =>
  instantText(Date.parse(String((r['outcome'] as { at?: string } | undefined)?.at)));
import { zOf } from '../test-support/instant.js';
import { createTestHome, type TestHome } from '@sensigo/realm-testing';
import { makeTempHome, type TempHome, runsOf } from '../test-support/temp-home.js';

// #715 (b) 04 §D (B4): no cell here waits on the real clock for a question to expire. The run store a
// cell opens sits at a TEST LOCATION (`located`), and `passes(ms)` moves the clock of every location
// the cell opened, in place of a real sleep; the in-process server (or a spawned child) reads that
// clock from the location's file.
const OPENED: TestHome[] = [];
async function located(dir: string): Promise<void> {
  // A second server on the same folder in one cell shares its location (and its clock).
  if (OPENED.some((l) => l.root === dir)) return;
  OPENED.push(await createTestHome({ start: new Date(), root: dir }));
}
async function passes(ms: number): Promise<void> {
  for (const loc of OPENED) await loc.clock.advance(ms);
}
afterEach(() => {
  OPENED.length = 0;
});

const DOCS = join(dirname(fileURLToPath(import.meta.url)), '../../../../docs/reference');
const flat = (t: string) => t.replace(/\s+/g, ' ');

/** F1: the expiry line's lag follows the clock (these cells wait a real second), so `<lag>` stands in
 *  for it — a line with no lag (`had expired —`, as before F1) keeps its words and still differs.
 *  #715 (b) (D6-72 (c)): the lag carries its deadline, written `<instant>`; a line without it is not
 *  normalised. */
const LAG =
  /had expired (?:\d+s|\d+m|\d+h \d+m|\d+d \d+h) before this call \(deadline \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\)/g;
const lagless = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.replace(LAG, 'had expired <lag> before this call (deadline <instant>)')
    : Array.isArray(v)
      ? v.map(lagless)
      : v;

/** (a) red when the page no longer holds the sentence word for word; (b) prints the sentence. */
function claim(
  page: 'mcp/tools.md' | 'workflow/gates.md' | 'core-library.md' | 'glossary.md',
  sentence: string,
): void {
  expect(
    flat(readFileSync(join(DOCS, page), 'utf8')),
    `${page} no longer says: ${sentence}`,
  ).toContain(flat(sentence));
}

type Reply = Record<string, unknown> & { _isError?: boolean; _text?: string };

const handles: TempHome[] = [];
afterEach(async () => {
  for (const h of handles.splice(0).reverse()) await h.cleanup();
});

async function connect(
  registry?: ExtensionRegistry,
  wrap?: (real: WorkflowRegistrar) => WorkflowRegistrar,
) {
  const dir = await mkdtemp(join(tmpdir(), 'realm-docs-625-'));
  await located(dir);
  const h = await makeTempHome({ home: dir });
  handles.push(h);
  const { runStore, workflowStore } = h.stores;
  const server = createRealmMcpServer({
    ...h.stores,
    // The gate-answers default (2026-11-14): the answer tool is listed under permitted only.
    gateAnswers: 'permitted',
    ...(wrap !== undefined ? { workflowStore: wrap(workflowStore) } : {}),
    ...(registry !== undefined ? { registry } : {}),
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'docs-claims-625', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    const raw = (await client.callTool({ name, arguments: args })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    const text = raw.content[0]!.text;
    try {
      return { ...(JSON.parse(text) as Record<string, unknown>), _isError: raw.isError === true };
    } catch {
      return { _text: text, _isError: raw.isError === true };
    }
  };
  return { call, runStore, workflowStore, dir };
}

const next = (r: Reply): string[] =>
  (
    (r['next_actions'] as Array<{
      instruction?: { tool?: string; params?: Record<string, unknown> };
    }>) ?? []
  ).map((n) => `${n.instruction?.tool}:${String(n.instruction?.params?.['command'] ?? '')}`);

/** `confirm` (a question; `on_expiry` as given, 1 s), then a bare `auto` step `after`. */
function gated(id: string, onExpiry?: 'settle_default' | 'abort'): WorkflowDefinition {
  return {
    id,
    name: id,
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    steps: {
      confirm: {
        description: 'Confirm.',
        execution: 'auto',
        trust: 'human_confirmed',
        depends_on: [],
        gate: {
          choices: ['approve', 'reject'],
          ...(onExpiry !== undefined ? { timeout_seconds: 1, on_expiry: onExpiry } : {}),
          ...(onExpiry === 'settle_default' ? { default_choice: 'approve' } : {}),
        },
      },
      after: { description: 'After.', execution: 'auto', depends_on: ['confirm'] },
    },
  } as WorkflowDefinition;
}

/** An agent step `ask` whose answer must be `{ n: integer }`. */
const SCHEMA: WorkflowDefinition = {
  id: 'docs-schema',
  name: 'docs-schema',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    ask: {
      description: 'Ask.',
      execution: 'agent',
      depends_on: [],
      input_schema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
    },
  },
} as WorkflowDefinition;

/**
 * `a` (agent) → `b` (agent); `skipme` (auto, `when: a.go == true`); `fails` (auto, reads the file
 * `run.params.path` names — a missing one fails it, and the run goes on).
 */
const STEPS: WorkflowDefinition = loadWorkflowFromString(
  [
    'id: docs-steps',
    'name: docs-steps',
    'version: 1',
    'services:',
    '  files:',
    '    adapter: filesystem',
    '    trust: engine_delivered',
    'steps:',
    '  a:',
    '    description: A.',
    '    execution: agent',
    '  b:',
    '    description: B.',
    '    execution: agent',
    '    depends_on: [a]',
    '  skipme:',
    '    description: S.',
    '    execution: auto',
    '    depends_on: [a]',
    "    when: 'a.go == true'",
    '  fails:',
    '    description: F.',
    '    execution: auto',
    '    depends_on: [a]',
    '    uses_service: files',
    '    operation: read',
    '    input_map:',
    '      path: run.params.path',
    '',
  ].join('\n'),
);

/** A completed run of `gated('docs-ended')`: its gate answered `approve`, `after` ran. */
async function endedRun() {
  const h = await connect();
  await h.workflowStore.register(gated('docs-ended'));
  const s = await h.call('start_run', { workflow_id: 'docs-ended' });
  const runId = s['run_id'] as string;
  const gateId = (await h.runStore.get(runId)).record.pending_gate!.gate_id;
  await h.call('submit_human_response', { run_id: runId, gate_id: gateId, choice: 'approve' });
  const done = await h.call('advance_run', { run_id: runId });
  expect(done['run_phase'], 'fixture: the run did not complete').toBe('completed');
  return { ...h, runId, gateId };
}

const RUN_ID_ROW =
  'The run: the ID the call named, also when no run has that ID (the refusal is `STATE_RUN_NOT_FOUND`).';
const RUN_VERSION_ABSENT =
  'A new run is at `0`. Absent when a refusal names no run\'s state, such as a run ID that does not exist, a workflow no longer registered, a project\'s code that does not load, an argument refused before the step was tried, a full trace buffer (`BUFFER_FULL`), and every refusal that replies `run_id: ""` (up to version 0.51.0 most of these carried `0`).';
const RUN_VERSION_PRESENT =
  "Yes, except on a refusal from `get_run_state` or `abandon_run`, and on any refusal that names no run's state";
const EMPTY_RUN_ID =
  'Empty (`""`) when `start_run`, `start_run_batch` or `create_workflow` refuses the call, which then makes no run: a workflow that is not registered (`STATE_WORKFLOW_NOT_FOUND`), params its `params_schema` refuses (`VALIDATION_INPUT_SCHEMA` from `start_run`, `VALIDATION_BATCH_ITEMS` from `start_run_batch`), a batch over `max_items` (`VALIDATION_BATCH_TOO_LARGE`), an `idempotency_key` that a run still going holds when `on_live_match` is `fail` (`STATE_RUN_ALREADY_ACTIVE`, whose `errors` name that run), and `create_workflow` refusing its steps.';

describe('#625 PR-2a, C163 — tools.md: the reply table, sentence by sentence, over a real MCP client', () => {
  it.each([
    ['execute_step', { command: 'a', params: {} }],
    ['submit_human_response', { gate_id: 'g', choice: 'approve' }],
    ['advance_run', {}],
    ['append_trace', { step_id: 'a', entries: [] }],
    ['get_run_state', {}],
    ['abandon_run', {}],
  ] as const)(
    'C163 run_id/run_version, a run ID that does not exist — %s: the ID named, STATE_RUN_NOT_FOUND, no run_version',
    async (tool, args) => {
      claim('mcp/tools.md', RUN_ID_ROW);
      claim('mcp/tools.md', RUN_VERSION_ABSENT);
      claim('mcp/tools.md', RUN_VERSION_PRESENT);
      const { call } = await connect();
      const r = await call(tool, { run_id: 'no-such-run', ...args });
      // (a) red when the reply empties the ID, uses another code, or reports a version; (b) prints it.
      expect({ run_id: r['run_id'], error_code: r['error_code'], status: r['status'] }).toEqual({
        run_id: 'no-such-run',
        error_code: 'STATE_RUN_NOT_FOUND',
        status: 'error',
      });
      expect('run_version' in r).toBe(false);
    },
  );

  it.each([
    ['start_run, a workflow that is not registered', 'STATE_WORKFLOW_NOT_FOUND'],
    ['start_run, params its params_schema refuses', 'VALIDATION_INPUT_SCHEMA'],
    ['start_run_batch, a workflow that is not registered', 'STATE_WORKFLOW_NOT_FOUND'],
    ['start_run_batch, an item its params_schema refuses', 'VALIDATION_BATCH_ITEMS'],
    ['start_run_batch, a batch over max_items', 'VALIDATION_BATCH_TOO_LARGE'],
    [
      'start_run, an idempotency_key a run still going holds, on_live_match fail',
      'STATE_RUN_ALREADY_ACTIVE',
    ],
    ['create_workflow refusing its steps', undefined],
  ] as const)('C162, W4-Y2: run_id "" and no run_version — %s', async (kase, code) => {
    claim('mcp/tools.md', EMPTY_RUN_ID);
    claim('mcp/tools.md', RUN_VERSION_ABSENT);
    const { call, workflowStore, runStore } = await connect();
    const ps = {
      ...gated('docs-ps'),
      params_schema: {
        type: 'object',
        properties: { total: { type: 'number' } },
        required: ['total'],
      },
    } as WorkflowDefinition;
    await workflowStore.register(ps);
    await workflowStore.register(gated('docs-live'));
    let r: Reply;
    let owner: string | undefined;
    switch (kase) {
      case 'start_run, a workflow that is not registered':
        r = await call('start_run', { workflow_id: 'nope' });
        break;
      case 'start_run, params its params_schema refuses':
        r = await call('start_run', { workflow_id: 'docs-ps', params: { total: 'x' } });
        break;
      case 'start_run_batch, a workflow that is not registered':
        r = await call('start_run_batch', { workflow_id: 'nope', items: [{ params: {} }] });
        break;
      case 'start_run_batch, an item its params_schema refuses':
        r = await call('start_run_batch', {
          workflow_id: 'docs-ps',
          items: [{ params: { total: 'x' } }],
        });
        break;
      case 'start_run_batch, a batch over max_items':
        r = await call('start_run_batch', {
          workflow_id: 'docs-live',
          items: [{ params: {} }, { params: {} }],
          max_items: 1,
        });
        break;
      case 'start_run, an idempotency_key a run still going holds, on_live_match fail':
        owner = (await call('start_run', { workflow_id: 'docs-live', idempotency_key: 'k' }))[
          'run_id'
        ] as string;
        r = await call('start_run', {
          workflow_id: 'docs-live',
          idempotency_key: 'k',
          on_live_match: 'fail',
        });
        break;
      default:
        r = await call('create_workflow', {
          name: 'dup',
          steps: [
            { id: 'x', description: 'x' },
            { id: 'x', description: 'y' },
          ],
        });
    }
    // (a) red when such a refusal names a run or a version, or its code changes; (b) prints it.
    expect({
      status: r['status'],
      run_id: r['run_id'],
      has_run_version: 'run_version' in r,
      code: r['error_code'],
    }).toEqual({
      status: 'error',
      run_id: '',
      has_run_version: false,
      code,
    });
    if (owner !== undefined) {
      expect(String((r['errors'] as string[])[0])).toContain(owner);
      expect((await runsOf(runStore)).map((s) => s.record).length).toBe(1);
    }
  });

  it('C161, W4-Y1: a schema refusal replies the number from before its write; the next reply that reads the run shows one at least one higher', async () => {
    claim(
      'mcp/tools.md',
      "A refusal of an agent step's answer for its `input_schema` or `output_schema` (`VALIDATION_INPUT_SCHEMA`, `VALIDATION_OUTPUT_SCHEMA`) counts the refusal on the run, a write, and replies the number from before that write, so the next reply that reads the run shows a number at least one higher even when nothing else changed it.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(SCHEMA);
    const runId = (await call('start_run', { workflow_id: SCHEMA.id }))['run_id'] as string;
    const first = await call('execute_step', { run_id: runId, command: 'ask', params: { n: 'x' } });
    const stored = (await runStore.get(runId)).record.version;
    const second = await call('execute_step', {
      run_id: runId,
      command: 'ask',
      params: { n: 'x' },
    });
    // (a) red when the refusal stops writing its count, or replies the number after it; (b) prints them.
    expect({ code: first['error_code'], reply: first['run_version'], stored }).toEqual({
      code: 'VALIDATION_INPUT_SCHEMA',
      reply: stored - 1,
      stored,
    });
    expect(second['run_version'] as number).toBeGreaterThanOrEqual(
      (first['run_version'] as number) + 1,
    );
  });

  it('C163 run_version: the refusal that uses up the limit (VALIDATION_EXHAUSTED) replies the number after its writes', async () => {
    claim(
      'mcp/tools.md',
      "The refusal that uses up the step's limit (`VALIDATION_EXHAUSTED`) replies the number after its writes.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(SCHEMA);
    const runId = (await call('start_run', { workflow_id: SCHEMA.id }))['run_id'] as string;
    let r: Reply = {};
    for (let i = 0; i < 10 && r['error_code'] !== 'VALIDATION_EXHAUSTED'; i += 1) {
      r = await call('execute_step', { run_id: runId, command: 'ask', params: { n: 'x' } });
    }
    // (a) red when the exhausting refusal reports a number from before its writes; (b) prints it.
    expect({ code: r['error_code'], reply: r['run_version'] }).toEqual({
      code: 'VALIDATION_EXHAUSTED',
      reply: (await runStore.get(runId)).record.version,
    });
  });

  it('C163 error_code: on an error — except create_workflow refusing its steps, whose errors say what is wrong', async () => {
    claim(
      'mcp/tools.md',
      "On an error, except `create_workflow`'s refusal of its steps (its `errors` say what is wrong) and an `abandon_run` refusal of an error that is not a Realm error (a store's own failure, such as a full disk or a permission error)",
    );
    const { call } = await connect();
    const r = await call('create_workflow', {
      name: 'dup',
      steps: [
        { id: 'x', description: 'x' },
        { id: 'x', description: 'y' },
      ],
    });
    // (a) red when create_workflow's refusal gains a code, or loses its errors; (b) prints it.
    expect({ status: r['status'], has_code: 'error_code' in r, errors: r['errors'] }).toEqual({
      status: 'error',
      has_code: false,
      errors: ["Duplicate step id: 'x'"],
    });
    const nf = await call('execute_step', { run_id: 'nope', command: 'a', params: {} });
    expect(nf['error_code']).toBe('STATE_RUN_NOT_FOUND');
  });

  it.each(['abandon_run'])(
    'C163 error_code: a %s refusal of an error that is not a Realm error (a run store of the host’s own) has none',
    async (tool) => {
      claim(
        'mcp/tools.md',
        "On an error, except `create_workflow`'s refusal of its steps (its `errors` say what is wrong) and an `abandon_run` refusal of an error that is not a Realm error (a store's own failure, such as a full disk or a permission error)",
      );
      const { call, runStore } = await connect();
      // issue #719: a run file the JSON store cannot read is now its own typed error, with a code;
      // an error that carries none comes from a store that throws something else.
      runStore.get = async () => {
        throw new Error('the disk is gone');
      };
      const r = await call(tool, { run_id: 'broken' });
      // (a) red when such a refusal invents a code; (b) prints it.
      expect({ status: r['status'], has_code: 'error_code' in r, run_id: r['run_id'] }).toEqual({
        status: 'error',
        has_code: false,
        run_id: 'broken',
      });
    },
  );

  it('C163 agent_action: on every error and blocked reply; never on confirm_required', async () => {
    claim('mcp/tools.md', 'On every `error` and `blocked` reply;');
    claim('mcp/tools.md', 'never on `confirm_required`');
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-aa'));
    await workflowStore.register(STEPS);
    const opened = await call('start_run', { workflow_id: 'docs-aa' });
    const error = await call('execute_step', { run_id: 'nope', command: 'a', params: {} });
    const runId = (await call('start_run', { workflow_id: STEPS.id, params: { path: '/x' } }))[
      'run_id'
    ] as string;
    const blocked = await call('execute_step', { run_id: runId, command: 'b', params: {} });
    // (a) red when an error or a blocked reply drops it, or the question's reply gains one; (b) prints them.
    expect([
      [opened['status'], 'agent_action' in opened],
      [error['status'], typeof error['agent_action']],
      [blocked['status'], typeof blocked['agent_action']],
    ]).toEqual([
      ['confirm_required', false],
      ['error', 'string'],
      ['blocked', 'string'],
    ]);
  });
});

describe('#625 PR-2a, C154 — tools.md and gates.md: every tool on a run that has ended, as measured', () => {
  // #729 PR-0 (T-22): the `agent_action` row's new words — `stop`, `report_to_user` and `await` on
  // an `ok` reply; T-22 fires only on an OPEN run, so these ended-run cells stay green by construction.
  const ENDED_ROW =
    'never on `confirm_required`; on a run that had ended before the call `advance_run` replies `ok` without it, and so does `submit_human_response` repeating the recorded choice';
  const OK_STOP =
    'on an `ok` reply as `stop` (`execute_step` on a run that has already ended; a run found ended by another process meanwhile), as `report_to_user` (nothing can be called and the run is open: a step cannot run, or every step it waits on is held by a claim whose deadline has passed, or whose lease no program held when it was checked), or as `await` (a held step that can still finish, or a question handed to the person)';

  it('C154 execute_step: ok with stop, no steps executed', async () => {
    claim('mcp/tools.md', OK_STOP);
    claim(
      'mcp/tools.md',
      '`ok` with `agent_action: "stop"`: `Run \'<id>\' is already terminal (<phase>); no steps executed.`',
    );
    const { call, runId } = await endedRun();
    const r = await call('execute_step', { run_id: runId, command: 'after', params: {} });
    // (a) red when the reply changes status, action or words; (b) prints it.
    expect([r['status'], r['agent_action'], r['context_hint']]).toEqual([
      'ok',
      'stop',
      // #625 A1b-1: then how the run ended, from its record.
      `Run '${runId}' is already terminal (completed); no steps executed. It completed.`,
    ]);
  });

  it('C154 advance_run: ok with stop (#625 A1b-1, D5), nothing ran', async () => {
    claim('mcp/tools.md', ENDED_ROW);
    claim(
      'mcp/tools.md',
      '`ok` with `agent_action: "stop"` (added after version 0.50.0, which gave none): `Run \'<id>\' is already terminal (<phase>); nothing ran.`',
    );
    const { call, runId } = await endedRun();
    const r = await call('advance_run', { run_id: runId });
    // #625 A1b-1: `stop` (D5) and how the run ended.
    expect([r['status'], r['agent_action'], r['context_hint']]).toEqual([
      'ok',
      'stop',
      `Run '${runId}' is already terminal (completed); nothing ran. It completed.`,
    ]);
  });

  it('C154, W4-R1 submit_human_response repeating the recorded choice: ok without agent_action, whose answer stands (#729 PR-6a)', async () => {
    claim('mcp/tools.md', ENDED_ROW);
    claim(
      'mcp/tools.md',
      '`ok` without `agent_action` when it repeats the choice its gate recorded: `Not recorded: the question on step \'<step>\' already had this answer — <c>, by "<name>" (as stated), through <door>, at <time>.`',
    );
    const { call, runId, gateId } = await endedRun();
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'approve',
    });
    expect([r['status'], 'agent_action' in r, r['context_hint']]).toEqual([
      'ok',
      false,
      // #625 A1b-1 (correction 1): on the ended run, then how it ended.
      `Not recorded: the question on step 'confirm' already had this answer — approve, through Realm's MCP answer tool, at ${givenAtOf(r)}. It completed.`,
    ]);
  });

  it.each(['reject', 'maybe'])(
    "C154, W4-R1 submit_human_response, any other choice ('%s') on the gate that recorded one: STATE_BLOCKED, report_to_user",
    async (choice) => {
      claim(
        'mcp/tools.md',
        "Any other choice on that gate is refused with `STATE_BLOCKED`: `Not recorded: your choice '<other>'. The question on step '<step>' was already answered — <c>, …`.",
      );
      claim(
        'mcp/tools.md',
        "`Not recorded: your choice 'discard'. The question on step 'draft' was already answered — send, by \"alice\" (as stated), through a terminal, at 2026-11-12T10:02:14Z.`",
      );
      claim('mcp/tools.md', 'Each refusal carries `report_to_user`.');
      const { call, runId, gateId } = await endedRun();
      const r = await call('submit_human_response', { run_id: runId, gate_id: gateId, choice });
      expect([r['status'], r['error_code'], r['agent_action'], r['context_hint']]).toEqual([
        'error',
        'STATE_BLOCKED',
        'report_to_user',
        // #625 A1b-1 (correction 1): on the ended run, then how it ended.
        `Not recorded: your choice '${choice}'. The question on step 'confirm' was already answered — approve, through Realm's MCP answer tool, at ${givenAtOf(r)}. It completed.`,
      ]);
    },
  );

  it('C154, W4-R1 submit_human_response, another gate ID: STATE_RUN_TERMINAL, report_to_user', async () => {
    claim(
      'mcp/tools.md',
      "Another gate ID is refused with `STATE_RUN_TERMINAL`: `Run '<id>' is terminal (<phase>); cannot submit a gate response — …`, saying how the run ended, then the way out for that kind of ending (the sentence of how it ended, and these words, added after version 0.50.0):",
    );
    const { call, runId } = await endedRun();
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: 'another',
      choice: 'approve',
    });
    expect([r['status'], r['error_code'], r['agent_action'], r['command']]).toEqual([
      'error',
      'STATE_RUN_TERMINAL',
      'report_to_user',
      'submit_gate',
    ]);
    // decision C170: a completed run — nothing is owed, and `realm run resume` (which refuses it) is not offered.
    expect(r['context_hint']).toBe(
      `Run '${runId}' is terminal (completed); cannot submit a gate response — It completed. Nothing is owed.`,
    );
  });

  it('C154 submit_human_response on the gate of a question whose abort ended the run: STATE_RUN_TERMINAL, not recorded, with what the question met (gates.md; #729 PR-6a)', async () => {
    claim(
      'mcp/tools.md',
      'The gate of a question whose `on_expiry: abort` ended the run is refused with `STATE_RUN_TERMINAL`, `answer_recorded: false` and `outcome` carrying `by: { "kind": "timeout" }`; its `errors[0]` is `Not recorded: the question on step \'<step>\' reached its time limit, and the run ended as aborted.`, and its `context_hint` is the refusal that another gate ID gets (added after version 0.49.0), without the sentence of how the run ended, which its time limit already says (added after version 0.50.0). Another gate ID is refused with `STATE_RUN_TERMINAL`: `Run \'<id>\' is terminal (<phase>); cannot submit a gate response — …`, saying how the run ended, then the way out for that kind of ending (the sentence of how it ended, and these words, added after version 0.50.0):',
    );
    claim(
      'workflow/gates.md',
      "An answer that arrives after something else carried out the abort is refused with `STATE_RUN_TERMINAL`. Its reply carries `answer_recorded: false` and an `outcome` that says the question's time limit ended the run (added after version 0.49.0).",
    );
    claim(
      'workflow/gates.md',
      "Over MCP, the first line is the refusal's `errors[0]`, and its `context_hint` is the refusal a run that has ended gives",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-abort', 'abort'));
    const runId = (await call('start_run', { workflow_id: 'docs-abort' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await passes(1_100);
    const carried = await call('advance_run', { run_id: runId });
    expect(carried['run_phase'], 'fixture: the abort was not carried out').toBe('aborted');
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'approve',
    });
    // #729 PR-6a (B2 (3), B7): what the question met, and the time-limit sentence in errors[0].
    expect([
      r['status'],
      r['error_code'],
      r['agent_action'],
      r['answer_recorded'],
      (r['outcome'] as { by?: unknown } | undefined)?.by,
      (r['errors'] as string[])[0],
      String(r['context_hint']).startsWith(`Run '${runId}' is terminal (aborted); cannot submit`),
    ]).toEqual([
      'error',
      'STATE_RUN_TERMINAL',
      'report_to_user',
      false,
      { kind: 'timeout' },
      "Not recorded: the question on step 'confirm' reached its time limit, and the run ended as aborted.",
      true,
    ]);
  });

  it('C154 append_trace: STATE_STEP_NOT_ELIGIBLE, report_to_user', async () => {
    claim(
      'mcp/tools.md',
      "Refused with `STATE_STEP_NOT_ELIGIBLE` and `report_to_user`: `Run '<id>' is terminal (phase: '<phase>') — trace entries can no longer be adopted by any step.`",
    );
    const { call, runId } = await endedRun();
    const r = await call('append_trace', { run_id: runId, step_id: 'after', entries: [] });
    expect([r['status'], r['error_code'], r['agent_action'], (r['errors'] as string[])[0]]).toEqual(
      [
        'error',
        'STATE_STEP_NOT_ELIGIBLE',
        'report_to_user',
        `Run '${runId}' is terminal (phase: 'completed') — trace entries can no longer be adopted by any step.`,
      ],
    );
  });

  it('C154 abandon_run: STATE_RUN_TERMINAL, report_to_user', async () => {
    claim(
      'mcp/tools.md',
      "A completed, aborted or failed run is refused with `STATE_RUN_TERMINAL` and `report_to_user`: `Run '<id>' is already terminal (<phase>); cannot abandon a finished run.`",
    );
    const { call, runId } = await endedRun();
    const r = await call('abandon_run', { run_id: runId });
    expect([r['status'], r['error_code'], r['agent_action'], (r['errors'] as string[])[0]]).toEqual(
      [
        'error',
        'STATE_RUN_TERMINAL',
        'report_to_user',
        `Run '${runId}' is already terminal (completed); cannot abandon a finished run.`,
      ],
    );
  });

  it('C154 get_run_state: the run state, terminal_state true, next_actions empty', async () => {
    claim(
      'mcp/tools.md',
      "The run's state, as for a run that goes on, with `terminal_state: true` and empty `next_actions`.",
    );
    const { call, runId } = await endedRun();
    const r = await call('get_run_state', { run_id: runId });
    expect([r['run_id'], r['terminal_state'], r['next_actions'], r['run_phase']]).toEqual([
      runId,
      true,
      [],
      'completed',
    ]);
  });
});

describe('#625 PR-2a, C163 — tools.md: blocked and resolve_precondition, sentence by sentence', () => {
  async function atB() {
    const h = await connect();
    await h.workflowStore.register(STEPS);
    const runId = (
      await h.call('start_run', { workflow_id: STEPS.id, params: { path: '/no/such/file-625' } })
    )['run_id'] as string;
    await h.call('execute_step', { run_id: runId, command: 'a', params: { go: false } });
    await h.call('advance_run', { run_id: runId });
    return { ...h, runId };
  }

  it.each([
    ['completed', 'it has already completed'],
    ['skipped', 'it was skipped'],
    ['failed', 'it has already failed'],
  ] as const)(
    'C148/C160: a step that has %s is refused — resolve_precondition, the reason, the ready step offered — and does not run again',
    async (kind, why) => {
      claim(
        'mcp/tools.md',
        'The step you called does not run again if it has already completed or been skipped; one that has failed runs again only after [`realm run resume --from <step>`](../cli/realm-run-acting.md#resume) makes it runnable, and `resume` takes only a run that has ended (`failed` or `abandoned`): while the run goes on, end it first with `abandon_run`;',
      );
      const { call, runStore, runId } = await atB();
      const { record: before } = await runStore.get(runId);
      const step = kind === 'completed' ? 'a' : kind === 'skipped' ? 'skipme' : 'fails';
      expect(
        kind === 'completed'
          ? before.completed_steps
          : kind === 'skipped'
            ? before.skipped_steps
            : before.failed_steps,
        'fixture',
      ).toContain(step);
      expect(before.run_phase, 'fixture: the run goes on').toBe('running');
      const r = await call('execute_step', { run_id: runId, command: step, params: {} });
      // (a) red when the step runs again, or the reply drops the reason or the ready step; (b) prints it.
      expect([r['status'], r['agent_action'], next(r)]).toEqual([
        'blocked',
        'resolve_precondition',
        ['execute_step:b'],
      ]);
      expect(String(r['context_hint'])).toBe(
        `Step '${step}' cannot be called now: ${why}. Ready for the agent: 'b'.`,
      );
      expect((await runStore.get(runId)).record.version).toBe(before.version);
    },
  );

  it('C163 blocked: the suggestion for steps only; eligible_steps names the ready engine steps too, which are run by advance_run, never by name (#729 Q3 correction 1, C3)', async () => {
    claim('mcp/tools.md', '`Call one of the steps indicated in next_actions instead.` for steps');
    claim(
      'mcp/tools.md',
      "`eligible_steps`, the steps that are ready and can run here (agent steps and the engine's — an engine step is run by `advance_run`, never by name) — at most ten, then `eligible_steps_more` (added after version 0.48.0) — and a `suggestion`.",
    );
    claim('mcp/tools.md', 'On a run that has ended, each tool replies as follows:');
    const { call, runId } = await atB();
    const r = await call('execute_step', { run_id: runId, command: 'a', params: {} });
    expect((r['blocked_reason'] as { suggestion: string }).suggestion).toBe(
      'Call one of the steps indicated in next_actions instead.',
    );
    // The engine-step case: `first` answered through the library (no chain), so the engine owes `u`.
    const c = await connect();
    const withEngine: WorkflowDefinition = {
      id: 'docs-c3',
      name: 'docs-c3',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        first: { description: 'First.', execution: 'agent', depends_on: [] },
        u: { description: 'U.', execution: 'auto', depends_on: ['first'] },
      },
    } as WorkflowDefinition;
    await c.workflowStore.register(withEngine);
    const { record: run } = await c.runStore.create({
      workflowId: withEngine.id,
      workflowVersion: 1,
      params: {},
    });
    await executeStep(c.runStore, withEngine, {
      runId: run.id,
      command: 'first',
      input: {},
      dispatcher: async () => ({ done: true }),
    });
    const again = await c.call('execute_step', { run_id: run.id, command: 'first', params: {} });
    const byName = await c.call('execute_step', { run_id: run.id, command: 'u', params: {} });
    // (a) red when eligible_steps leaves out the ready engine step, or naming it runs it; (b)
    //     prints the statuses, the listed steps and the calls offered.
    expect({
      again: [
        again['status'],
        (again['blocked_reason'] as { eligible_steps: string[] }).eligible_steps,
      ],
      byName: [byName['status'], next(byName)],
      ran: (await c.runStore.get(run.id)).record.completed_steps.includes('u'),
    }).toEqual({
      again: ['blocked', ['u']],
      byName: ['blocked', ['advance_run:']],
      ran: false,
    });
  });

  it('C163 blocked: the suggestion for the answer to an open question', async () => {
    claim('mcp/tools.md', '`Answer the open question first, as next_actions says.` for the answer');
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-q'));
    const runId = (await call('start_run', { workflow_id: 'docs-q' }))['run_id'] as string;
    const r = await call('execute_step', { run_id: runId, command: 'after', params: {} });
    expect([
      r['status'],
      next(r),
      (r['blocked_reason'] as { suggestion: string }).suggestion,
    ]).toEqual([
      'blocked',
      ['submit_human_response:'],
      'Answer the open question first, as next_actions says.',
    ]);
  });

  it('C163 blocked: the suggestion for advance_run alone', async () => {
    claim('mcp/tools.md', '`Call advance_run, as next_actions says.` for `advance_run` alone');
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-act'));
    const runId = (await call('start_run', { workflow_id: 'docs-act' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await call('submit_human_response', { run_id: runId, gate_id: gateId, choice: 'approve' });
    const r = await call('execute_step', { run_id: runId, command: 'confirm', params: {} });
    expect([
      r['status'],
      next(r),
      (r['blocked_reason'] as { suggestion: string }).suggestion,
    ]).toEqual(['blocked', ['advance_run:'], 'Call advance_run, as next_actions says.']);
  });
});

/** `b` (agent) → `a` (agent, precondition `b.output.go == true`): `go: false` leaves nothing to run. */
const STUCK: WorkflowDefinition = {
  id: 'docs-stuck',
  name: 'docs-stuck',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    b: { description: 'B.', execution: 'agent', depends_on: [] },
    a: {
      description: 'A.',
      execution: 'agent',
      depends_on: ['b'],
      preconditions: ['b.output.go == true'],
    },
  },
} as WorkflowDefinition;

/** `g` (a question) → `d` (agent) and `e` (auto), both after `g`. */
const FORK: WorkflowDefinition = {
  id: 'docs-fork',
  name: 'docs-fork',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    g: {
      description: 'G.',
      execution: 'auto',
      trust: 'human_confirmed',
      depends_on: [],
      gate: { choices: ['yes', 'no'] },
    },
    d: { description: 'D.', execution: 'agent', depends_on: ['g'] },
    e: { description: 'E.', execution: 'auto', depends_on: ['g'] },
  },
} as WorkflowDefinition;

/** `ok` (agent) ready beside `t` (agent, `trust: human_confirm` — not a trust Realm knows). */
const TRUSTY: WorkflowDefinition = {
  id: 'docs-trust',
  name: 'docs-trust',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    ok: { description: 'OK.', execution: 'agent', depends_on: [] },
    t: { description: 'T.', execution: 'agent', depends_on: [], trust: 'human_confirm' },
  },
} as unknown as WorkflowDefinition;

/** The way out: the run stays on its version, so a person moves it (versions piece 4). */
const wayOut = (id: unknown): string =>
  `Correct the workflow and register it again, have someone run \`realm run move ${String(id)} --force\`, then call advance_run; or end the run with abandon_run.`;

describe('#625 PR-2a, C163 — tools.md: the rest of the reply sections, sentence by sentence', () => {
  it('C163: the server has 12 tools, advance_run among them', async () => {
    claim(
      'mcp/tools.md',
      "Realm's MCP server has 12 tools under `permitted`, and, on `realm mcp`, under `asked` in an app that shows forms (where `present_question` takes the place of `submit_human_response`); and 11 under `withheld`, and under the default `asked` in an app that shows no forms, which list no answer tool.",
    );
    claim(
      'core-library.md',
      '`createRealmMcpServer` returns the MCP server that `realm mcp` runs, with 12 tools, or 11 where no answer tool is listed: under `withheld`, and under the default `asked` in a session whose client shows no forms',
    );
    const listOf = async (options: { gateAnswers?: 'permitted' }) => {
      const h = await makeTempHome();
      handles.push(h);
      const server = createRealmMcpServer({ ...h.stores, ...options });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'docs-claims-625', version: '0' });
      await Promise.all([server.connect(st), client.connect(ct)]);
      return (await client.listTools()).tools.map((t) => t.name);
    };
    const tools = await listOf({ gateAnswers: 'permitted' });
    const plain = await listOf({});
    // (a) red when a tool is added or dropped without the page, or the default lists an answer tool
    //     to a client with no forms; (b) prints the lists.
    expect(tools).toHaveLength(12);
    expect(tools).toContain('advance_run');
    expect([plain.length, plain.includes('submit_human_response')]).toEqual([11, false]);
  });

  it.each([
    'start_run',
    'execute_step',
    'submit_human_response',
    'advance_run',
    'create_workflow',
  ] as const)('C163: %s replies with the shared shape', async (tool) => {
    claim(
      'mcp/tools.md',
      '`start_run`, `execute_step`, `submit_human_response`, `advance_run` and `create_workflow` reply with one JSON object of the same shape.',
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-shape'));
    const started = await call('start_run', { workflow_id: 'docs-shape' });
    const runId = started['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    const r =
      tool === 'start_run'
        ? started
        : tool === 'execute_step'
          ? await call('execute_step', { run_id: runId, command: 'after', params: {} })
          : tool === 'submit_human_response'
            ? await call('submit_human_response', {
                run_id: runId,
                gate_id: gateId,
                choice: 'approve',
              })
            : tool === 'advance_run'
              ? await call('advance_run', { run_id: runId })
              : await call('create_workflow', {
                  name: 'shape',
                  steps: [{ id: 'x', description: 'x' }],
                });
    // (a) red when the tool's reply drops a field of the shared shape; (b) prints its keys.
    for (const k of [
      'command',
      'run_id',
      'run_version',
      'status',
      'context_hint',
      'next_actions',
      'warnings',
      'errors',
      'data',
      'evidence',
    ]) {
      expect(r, `${tool}: ${k}`).toHaveProperty(k);
    }
  });

  it.each(['start_run_batch', 'append_trace', 'get_run_state', 'abandon_run'] as const)(
    'C163: %s refuses a run or workflow that does not exist with the shared shape, without run_version',
    async (tool) => {
      claim(
        'mcp/tools.md',
        "`start_run_batch`, `append_trace`, `get_run_state` and `abandon_run` use that shape when they refuse a call, except that a refusal from `get_run_state` or `abandon_run`, and any refusal that names no run's state, has no `run_version` (up to version 0.51.0 most of the other tools' refusals carried `0`).",
      );
      const { call } = await connect();
      const r =
        tool === 'start_run_batch'
          ? await call('start_run_batch', { workflow_id: 'nope', items: [{ params: {} }] })
          : tool === 'append_trace'
            ? await call('append_trace', { run_id: 'nope', step_id: 'a', entries: [] })
            : await call(tool, { run_id: 'nope' });
      // (a) red when the refusal leaves the shape, or gains run_version; (b) prints its keys.
      for (const k of [
        'command',
        'run_id',
        'status',
        'error_code',
        'errors',
        'agent_action',
        'next_actions',
      ]) {
        expect(r, `${tool}: ${k}`).toHaveProperty(k);
      }
      expect('run_version' in r).toBe(false);
    },
  );

  it('C163: get_workflow_protocol refuses with plain text, marked as an error; list_workflows refuses with its own fields', async () => {
    claim(
      'mcp/tools.md',
      '`list_workflows` refuses with its own fields — `status`, `error_code`, `error_details`, `errors`, `agent_action` and `hint`, with `workflows` and `unreadable` empty — and `get_workflow_protocol` refuses with plain text, marked as an error, as the MCP layer does (above).',
    );
    // The registry itself cannot be read: the listing answers with one `registry_broken` entry, as
    // Realm's registry does, and the tool words the refusal. Everything else stays the real store's
    // (bound to it, so its release line and its `get` work through the wrapper).
    const { call, dir } = await connect(
      undefined,
      (real) =>
        new Proxy(real, {
          get(target, prop) {
            if (prop === 'listWithDiagnostics') {
              return async (): Promise<RegistryListing> => {
                const file = join(dir, 'workflows');
                return {
                  workflows: [],
                  unreadable: [
                    {
                      file,
                      class: 'registry_broken',
                      errno: 'ENOTDIR',
                      reason: `the workflow registry at ${file} cannot be read (ENOTDIR)`,
                      repair: `make ${file} a readable directory`,
                    },
                  ],
                  mismatched: [],
                };
              };
            }
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
    );
    const protocol = await call('get_workflow_protocol', { workflow_id: 'nope' });
    expect([protocol._text, protocol._isError]).toEqual(['Error: Workflow not found: nope', true]);
    const listed = await call('list_workflows', {});
    // (a) red when list_workflows' refusal gains or loses a field; (b) prints its keys.
    expect(listed['status']).toBe('error');
    expect(
      Object.keys(listed)
        .filter((k) => !k.startsWith('_'))
        .sort(),
    ).toEqual([
      'agent_action',
      // #729 PR-3: every reply carries its disclosure receipt.
      'disclosure',
      'error_code',
      'error_details',
      'errors',
      'hint',
      'status',
      'unreadable',
      'workflows',
    ]);
    expect([listed['workflows'], listed['unreadable'], listed['error_code']]).toEqual([
      [],
      [],
      'STATE_WORKFLOW_UNREADABLE',
    ]);
  });

  it('C163 command: a refused answer that names no step says submit_gate — a gate ID that is not the open one, and a run with no question open', async () => {
    claim(
      'mcp/tools.md',
      'A refused answer that names no step — a gate ID that is not the open one, a run with no question open — says `submit_gate`, a word older than `submit_human_response`.',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-cmd'));
    await workflowStore.register(STUCK);
    const open = (await call('start_run', { workflow_id: 'docs-cmd' }))['run_id'] as string;
    const wrong = await call('submit_human_response', {
      run_id: open,
      gate_id: 'other',
      choice: 'approve',
    });
    const none = (await call('start_run', { workflow_id: STUCK.id }))['run_id'] as string;
    const noQuestion = await call('submit_human_response', {
      run_id: none,
      gate_id: 'g',
      choice: 'approve',
    });
    expect([
      wrong['command'],
      wrong['status'],
      noQuestion['command'],
      noQuestion['status'],
    ]).toEqual(['submit_gate', 'error', 'submit_gate', 'error']);
  });

  it('C163 command: an answer refused before the engine reads the run says submit_human_response — a run ID that does not exist, a record that cannot be read, a workflow that cannot be read', async () => {
    claim(
      'mcp/tools.md',
      'An answer the tool refuses before the engine reads the run says `submit_human_response`: a run ID that does not exist (`STATE_RUN_NOT_FOUND`), or a run or workflow that cannot be read.',
    );
    const { call, runStore } = await connect();
    const missing = await call('submit_human_response', {
      run_id: 'nope',
      gate_id: 'g',
      choice: 'x',
    });
    // The store's read throws for this one call and is restored at once, so the next arm reads its run.
    const failingRead = vi
      .spyOn(runStore, 'get')
      .mockRejectedValueOnce(new Error('the disk is gone'));
    const unreadable = await call('submit_human_response', {
      run_id: 'broken',
      gate_id: 'g',
      choice: 'x',
    });
    failingRead.mockRestore();
    const { record: run } = await runStore.create({
      workflowId: 'never-registered',
      workflowVersion: 1,
      params: {},
    });
    const noWorkflow = await call('submit_human_response', {
      run_id: run.id,
      gate_id: 'g',
      choice: 'x',
    });
    // (a) red when one of these says submit_gate or a step, or when the read that fails is not the
    //     one answered (a run that is only missing says the same command, so the code tells them
    //     apart); (b) prints them.
    expect([
      [missing['command'], missing['error_code']],
      [unreadable['command'], unreadable['error_code']],
      [noWorkflow['command'], noWorkflow['status']],
    ]).toEqual([
      ['submit_human_response', 'STATE_RUN_NOT_FOUND'],
      ['submit_human_response', 'ENGINE_STORE_FAILED'],
      ['submit_human_response', 'error'],
    ]);
  });

  it('C163 next_actions: an open question is named by its answer; empty when nothing can be called now', async () => {
    claim(
      'mcp/tools.md',
      'The calls that can be made next; an open question is named by its answer.',
    );
    claim('mcp/tools.md', 'Empty when nothing can be called now (see `ok` below).');
    claim(
      'mcp/tools.md',
      'Follow `next_actions`; an open question is named there by its answer where this session has the answer tool; else by the await entry.',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-next'));
    const opened = await call('start_run', { workflow_id: 'docs-next' });
    const { call: call2, runId } = await endedRun();
    const ended = await call2('advance_run', { run_id: runId });
    expect([next(opened), next(ended)]).toEqual([['submit_human_response:'], []]);
    void call;
  });

  it('C163 ok: next_actions empty when a step cannot run — the hint names it and why, and ends with the way out', async () => {
    claim(
      'mcp/tools.md',
      "When it is empty, nothing can be called now, and `agent_action` names which: the run has ended (`stop`, or none — see [A run that has ended](#a-run-that-has-ended)), a step cannot run (`report_to_user`; `context_hint` names it and why, and ends with the way out when the workflow must be corrected), every step it waits on is held by a claim whose deadline has passed, or whose lease no program held when it was checked (`report_to_user`; `No step is ready: '<step>' was claimed and its deadline passed at <time>; no result is recorded for it. Tell the user: a person can free it.`, or, for a lease no program held, `No step is ready: '<step>' was claimed, and no program held the claim's lease when it was checked; no result is recorded for it. Tell the user: a person can free it.`, then, for a step not declared idempotent, `It is not declared idempotent, so running it again may repeat its effects.`), or nothing is ready while a held step can still finish (`await`, with `poll_after_ms`; `No step is ready: ` and each held step's state, such as `'<step>' has been held since <time> by a claim with no deadline; wait for it. If its program has stopped, a person can free it.`, or, while its deadline is ahead, `'<step>' is held; its deadline is ahead (<time>). Wait for it. A person can free it, but if its program is still running, the step runs twice.`; `get_run_state`'s `step_claims` names the step).",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(STUCK);
    const runId = (await call('start_run', { workflow_id: STUCK.id }))['run_id'] as string;
    const r = await call('execute_step', { run_id: runId, command: 'b', params: { go: false } });
    claim(
      'glossary.md',
      "The field of a tool's reply that tells the caller what to do after an error or a block, and on an `ok` reply too: `stop` on a run that has ended, `report_to_user` when the run cannot go on, `await` when it waits on another process.",
    );
    // #729 PR-0 (T-22): the empty list's word — a step cannot run: `report_to_user`.
    expect([r['status'], next(r), r['agent_action']]).toEqual(['ok', [], 'report_to_user']);
    expect(String(r['context_hint'])).toContain("'a' cannot run (precondition)");
    expect(String(r['context_hint']).endsWith(wayOut(r['run_id']))).toBe(true);
  });

  it('C163 ok: next_actions empty while a held step can still finish — No step is ready, with the step and its state (decision C205; #922 P2-1), step_claims names it', async () => {
    claim(
      'mcp/tools.md',
      "When it is empty, nothing can be called now, and `agent_action` names which: the run has ended (`stop`, or none — see [A run that has ended](#a-run-that-has-ended)), a step cannot run (`report_to_user`; `context_hint` names it and why, and ends with the way out when the workflow must be corrected), every step it waits on is held by a claim whose deadline has passed, or whose lease no program held when it was checked (`report_to_user`; `No step is ready: '<step>' was claimed and its deadline passed at <time>; no result is recorded for it. Tell the user: a person can free it.`, or, for a lease no program held, `No step is ready: '<step>' was claimed, and no program held the claim's lease when it was checked; no result is recorded for it. Tell the user: a person can free it.`, then, for a step not declared idempotent, `It is not declared idempotent, so running it again may repeat its effects.`), or nothing is ready while a held step can still finish (`await`, with `poll_after_ms`; `No step is ready: ` and each held step's state, such as `'<step>' has been held since <time> by a claim with no deadline; wait for it. If its program has stopped, a person can free it.`, or, while its deadline is ahead, `'<step>' is held; its deadline is ahead (<time>). Wait for it. A person can free it, but if its program is still running, the step runs twice.`; `get_run_state`'s `step_claims` names the step).",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(STUCK);
    const runId = (await call('start_run', { workflow_id: STUCK.id }))['run_id'] as string;
    await runStore.claimStep(runId, 'b', STUCK);
    const since = (await runStore.get(runId)).record.claims?.['b']?.since;
    const r = await call('advance_run', { run_id: runId });
    const state = await call('get_run_state', { run_id: runId });
    // #729 PR-0 (T-22, P-2): the empty list's word — a step in flight elsewhere: `await`, paced.
    expect([
      r['status'],
      next(r),
      r['context_hint'],
      r['agent_action'],
      r['poll_after_ms'],
    ]).toEqual([
      'ok',
      [],
      // #922 P2-1: the held step's state — an agent step's claim has no deadline.
      `Run '${runId}': nothing ran. No step is ready: 'b' has been held since ${since} by a claim with no deadline; wait for it. If its program has stopped, a person can free it.`,
      'await',
      30_000,
    ]);
    expect(JSON.stringify(state['step_claims'])).toContain('"b"');
  });

  it('C163 blocked: next_actions names the answer, advance_run, or steps; eligible_steps may differ — the engine owes an auto step: advance_run offered, the step named', async () => {
    claim('mcp/tools.md', 'The step cannot be called now, and `context_hint` says why.');
    claim(
      'mcp/tools.md',
      '`next_actions` names what can be done instead: the agent steps that can be called, `advance_run` when the engine owes work, or the answer to an open question.',
    );
    claim(
      'mcp/tools.md',
      "`blocked_reason.eligible_steps` lists the steps that are ready — agent steps and the engine's alike; an engine step is run by `advance_run`, never by name — at most ten, then `eligible_steps_more` (added after version 0.48.0). It may differ from `next_actions`: for example, when the engine owes an `auto` step it can run, `next_actions` offers `advance_run` and `eligible_steps` names the step.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-owed'));
    const runId = (await call('start_run', { workflow_id: 'docs-owed' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await call('submit_human_response', { run_id: runId, gate_id: gateId, choice: 'approve' });
    const r = await call('execute_step', { run_id: runId, command: 'confirm', params: {} });
    expect([
      r['status'],
      next(r),
      (r['blocked_reason'] as { eligible_steps: string[] }).eligible_steps,
    ]).toEqual(['blocked', ['advance_run:'], ['after']]);
    expect(String(r['context_hint'])).toMatch(/^Step 'confirm' cannot be called now: /);
    // #729 (the Q3 unit, D3): the engine step `eligible_steps` names is never run by name — the
    // agent's execute_step naming it is refused and told advance_run, which runs it.
    const byName = await call('execute_step', { run_id: runId, command: 'after', params: {} });
    const notRun = (await runStore.get(runId)).record.completed_steps.includes('after');
    await call('advance_run', { run_id: runId });
    // (a) red when execute_step naming the engine step runs it, or advance_run does not;
    //     (b) prints the status, the calls offered and whether the step ran.
    expect([
      byName['status'],
      next(byName),
      notRun,
      (await runStore.get(runId)).record.completed_steps.includes('after'),
    ]).toEqual(['blocked', ['advance_run:'], false, true]);
  });

  it('C163 blocked: the suggestion for steps and advance_run together', async () => {
    claim(
      'mcp/tools.md',
      '`Call one of the steps indicated in next_actions, or advance_run, instead.` for both',
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(FORK);
    const runId = (await call('start_run', { workflow_id: FORK.id }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await call('submit_human_response', { run_id: runId, gate_id: gateId, choice: 'yes' });
    const r = await call('execute_step', { run_id: runId, command: 'g', params: {} });
    expect([next(r), (r['blocked_reason'] as { suggestion: string }).suggestion]).toEqual([
      ['execute_step:d', 'advance_run:'],
      'Call one of the steps indicated in next_actions, or advance_run, instead.',
    ]);
  });

  it('C163 blocked: nothing can be done — next_actions empty, report_to_user, the suggestion says no other step', async () => {
    claim('mcp/tools.md', 'It is empty when nothing can be done.');
    claim('mcp/tools.md', '`No other step can be called now.` when it is empty');
    claim(
      'mcp/tools.md',
      '`agent_action: "resolve_precondition"` (`"report_to_user"` when nothing else can be done: no step to call, no question to answer;',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(STUCK);
    const runId = (await call('start_run', { workflow_id: STUCK.id }))['run_id'] as string;
    await call('execute_step', { run_id: runId, command: 'b', params: { go: false } });
    const r = await call('execute_step', { run_id: runId, command: 'b', params: {} });
    expect([
      r['status'],
      r['agent_action'],
      next(r),
      (r['blocked_reason'] as { suggestion: string }).suggestion,
    ]).toEqual(['blocked', 'report_to_user', [], 'No other step can be called now.']);
  });

  it('C163 blocked: stop when the run has ended — including when this call ended it, carrying out an expired abort first', async () => {
    claim(
      'mcp/tools.md',
      '`"stop"` when the run has ended — including when this call ended it, carrying out an expired question\'s declared `abort` first), `blocked_reason`, and in `context_hint` why.',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-stop', 'abort'));
    const runId = (await call('start_run', { workflow_id: 'docs-stop' }))['run_id'] as string;
    await passes(1_100);
    const r = await call('execute_step', { run_id: runId, command: 'after', params: {} });
    expect([r['status'], r['agent_action'], r['run_phase']]).toEqual([
      'blocked',
      'stop',
      'aborted',
    ]);
    expect(
      (r['warnings'] as string[]).some((w) =>
        w.includes('this execute_step call first carried out its declared abort'),
      ),
    ).toBe(true);
  });

  it('C163 resolve_precondition: a step whose dependencies are not settled runs only once they hold — the reply names them and the ready step', async () => {
    claim(
      'mcp/tools.md',
      'Do what `next_actions` names instead: call what it names (a step, or `advance_run`), or answer the open question it names.',
    );
    claim(
      'mcp/tools.md',
      'any other step runs only once what it waits on holds (its precondition, its dependencies, the answer), and this reply does not promise that it will.',
    );
    claim(
      'mcp/tools.md',
      'or its dependencies are not settled (named — then the steps that are ready).',
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(STEPS);
    const runId = (await call('start_run', { workflow_id: STEPS.id, params: { path: '/x' } }))[
      'run_id'
    ] as string;
    const before = (await runStore.get(runId)).record.version;
    const r = await call('execute_step', { run_id: runId, command: 'b', params: {} });
    expect([r['status'], r['agent_action'], next(r), r['context_hint']]).toEqual([
      'blocked',
      'resolve_precondition',
      ['execute_step:a'],
      "Step 'b' cannot be called now: its dependencies are not settled ('a'). Ready for the agent: 'a'.",
    ]);
    expect((await runStore.get(runId)).record.version).toBe(before);
  });

  it('C163 not ready: a step that waits on the question — its choices, answer it with submit_human_response, the answer in next_actions without a claim_token', async () => {
    claim(
      'mcp/tools.md',
      "it waits on the question on step '<q>' (its choices and `answer it with submit_human_response`, with that answer in `next_actions`, without a `claim_token`)",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-waits'));
    const runId = (await call('start_run', { workflow_id: 'docs-waits' }))['run_id'] as string;
    const r = await call('execute_step', { run_id: runId, command: 'after', params: {} });
    expect(String(r['context_hint'])).toContain(
      "Step 'after' cannot be called now: it waits on the question on step 'confirm' (choices: approve, reject) — answer it with submit_human_response.",
    );
    const answer = (
      r['next_actions'] as Array<{ instruction: { tool: string; params: Record<string, unknown> } }>
    )[0]!;
    expect([answer.instruction.tool, 'claim_token' in answer.instruction.params]).toEqual([
      'submit_human_response',
      false,
    ]);
  });

  it('C163: a step refused before its claim (invalid trust) — the refusal, the other step offered, never itself; blocked_reason on the refusal; agent_refused in get_run_state', async () => {
    claim(
      'mcp/tools.md',
      'A step called by name that the engine refuses before its claim, for a failed precondition or an invalid `trust` — an `auto` step, or an agent step (added after version 0.46.0) — returns that refusal.',
    );
    claim(
      'mcp/tools.md',
      'Its `next_actions` and `blocked_reason.eligible_steps` name the steps that can be called instead — never the refused step — and its `agent_action` is `resolve_precondition`, or `report_to_user` when no other step can be called',
    );
    claim('mcp/tools.md', 'With `blocked`, and on a refusal for an invalid `trust`');
    claim(
      'mcp/tools.md',
      'An agent step the run refuses before its claim (a failed precondition, an invalid `trust`) is listed in `agent_refused`, never in `next_actions` (added after version 0.46.0).',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(TRUSTY);
    const runId = (await call('start_run', { workflow_id: TRUSTY.id }))['run_id'] as string;
    const r = await call('execute_step', { run_id: runId, command: 't', params: {} });
    expect([
      r['status'],
      r['agent_action'],
      next(r),
      (r['blocked_reason'] as { eligible_steps: string[] }).eligible_steps,
    ]).toEqual(['error', 'resolve_precondition', ['execute_step:ok'], ['ok']]);
    expect(typeof (r['blocked_reason'] as { suggestion: string }).suggestion).toBe('string');
    const state = await call('get_run_state', { run_id: runId });
    expect(JSON.stringify(state['agent_refused'])).toContain('"t"');
    expect(next(state)).not.toContain('execute_step:t');
  });

  it('C163: a step refused before its claim with nothing else to run — report_to_user and the way out', async () => {
    claim(
      'mcp/tools.md',
      "When nothing else can run, its `context_hint` ends with the way out: ``Correct the workflow and register it again, have someone run `realm run move <id> --force`, then call advance_run; or end the run with abandon_run.`` An input its schema refuses is the caller's own input for an agent step, and that reply is unchanged. For an `auto` step the schema checks the input the engine builds — what its `input_map` builds; else the run's params (no `depends_on`) or an empty input (with `depends_on`) — never your `params`, so the reply routes as that refusal: `resolve_precondition` when another step can be called, else `report_to_user` (added after version 0.47.0, which said `report_to_user` for a step with an `input_map` and, for any other `auto` step, `provide_input` — or ran the step on params that fit), and when nothing else can run its `context_hint` ends with the way out, each refused step's own way first.",
    );
    // #729 Q3 correction 1 (C6): the auto-step half is executed by q3-729.test.ts F1-a…F1-f; the
    // agent step's own input (`ask` below) keeps `provide_input`.
    const { call, workflowStore } = await connect();
    await workflowStore.register(STUCK);
    const runId = (await call('start_run', { workflow_id: STUCK.id }))['run_id'] as string;
    await call('execute_step', { run_id: runId, command: 'b', params: { go: false } });
    const r = await call('execute_step', { run_id: runId, command: 'a', params: {} });
    expect([r['agent_action'], next(r)]).toEqual(['report_to_user', []]);
    expect(String(r['context_hint']).endsWith(wayOut(r['run_id']))).toBe(true);
    await workflowStore.register(SCHEMA);
    const s = (await call('start_run', { workflow_id: SCHEMA.id }))['run_id'] as string;
    const refused = await call('execute_step', { run_id: s, command: 'ask', params: { n: 'x' } });
    expect([refused['error_code'], refused['agent_action']]).toEqual([
      'VALIDATION_INPUT_SCHEMA',
      'provide_input',
    ]);
  });
});

/** `pre` (auto, needs handler `missing`) ready at start; `ask` (agent) ready beside it. */
const NEEDS_HANDLER: WorkflowDefinition = {
  id: 'docs-handler',
  name: 'docs-handler',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    pre: { description: 'Pre.', execution: 'auto', depends_on: [], handler: 'missing' },
  },
} as unknown as WorkflowDefinition;

/** `blk` (auto, a precondition no evidence can meet) is the only step. */
const CANNOT_GO_ON: WorkflowDefinition = {
  id: 'docs-cannot',
  name: 'docs-cannot',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    blk: {
      description: 'Blk.',
      execution: 'auto',
      depends_on: [],
      preconditions: ['nothing.ok == true'],
    },
  },
} as WorkflowDefinition;

/** `ask` (agent) → `work` (auto, bare). */
const AGENT_THEN_AUTO: WorkflowDefinition = {
  id: 'docs-chain',
  name: 'docs-chain',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    ask: { description: 'Ask.', execution: 'agent', depends_on: [] },
    work: { description: 'Work.', execution: 'auto', depends_on: ['ask'] },
  },
} as WorkflowDefinition;

describe('#625 PR-2a, C163 — tools.md: start_run, start_run_batch, submit_human_response, advance_run, sentence by sentence', () => {
  it('C163 start_run: when no step ran the hint says what comes next — the steps ready for the assistant', async () => {
    claim(
      'mcp/tools.md',
      "When no step ran, the reply's `context_hint` says what comes next after `Run '<id>' created for workflow '<workflow>'.`: the steps ready for the assistant, the work owed to the engine, and each step that cannot run",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(AGENT_THEN_AUTO);
    const r = await call('start_run', { workflow_id: AGENT_THEN_AUTO.id });
    expect(r['context_hint']).toBe(
      `Run '${String(r['run_id'])}' created for workflow '${AGENT_THEN_AUTO.id}'. Ready for the agent: 'ask'.`,
    );
  });

  it('C163 start_run: a new run that cannot go on — the step that cannot run, then the way out', async () => {
    // The ways for input refusals, one per group and at most ten, then a count: bounded-sentences-872
    // .test.ts ('input refusals: … their ways shared — one way') and reply-ceiling-correction-2-872
    // .test.ts D1 (the count after ten) (correction 2, D).
    claim(
      'mcp/tools.md',
      "When nothing else is ready and the new run's only owed steps are refused before their claim, the hint ends with the way out `advance_run`'s reply gives (below): ``Correct the workflow and register it again, have someone run `realm run move <id> --force`, then call advance_run; or end the run with abandon_run.`` for a refused `trust` or precondition, and, for steps refused for their input, one way for each group of steps that share it — at most ten, then a count.",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(CANNOT_GO_ON);
    const r = await call('start_run', { workflow_id: CANNOT_GO_ON.id });
    expect(String(r['context_hint'])).toContain("'blk' cannot run (precondition)");
    expect(String(r['context_hint']).endsWith(wayOut(r['run_id']))).toBe(true);
    expect(r['status']).toBe('ok');
  });

  it('C163 start_run: a step needing a handler this server lacks — status ok, the hint names it, the block in warnings in place of its pre-flight warning', async () => {
    claim(
      'mcp/tools.md',
      "When the step it attempts needs a handler or adapter this server lacks, the reply is still the one that created the run (`status: ok`): its `context_hint` names the step (`'<step>' cannot run here (capability): handler '<name>' is not registered here — load the missing extension, or run the step on a runner that has it.`; with two or more such steps, the one sentence above), and the block's own message (`Step '<step>' is blocked: …`) is in `warnings`, in place of that step's pre-flight warning (`… If reached it will block …`): the step was reached.",
    );
    // #872 (a): the clause on two or more steps is pinned by owed-call-625.test.ts's B3 (door) and
    // docs-pages-625-reference.test.ts's #872 (a) cell (the sentence above and its example).
    const { call, workflowStore } = await connect();
    await workflowStore.register(NEEDS_HANDLER);
    const r = await call('start_run', { workflow_id: NEEDS_HANDLER.id });
    expect(r['status']).toBe('ok');
    expect(String(r['context_hint'])).toContain(
      "'pre' cannot run here (capability): handler 'missing' is not registered here — load the missing extension, or run the step on a runner that has it.",
    );
    const warnings = r['warnings'] as string[];
    expect(warnings.some((w) => w.startsWith("Step 'pre' is blocked: "))).toBe(true);
    expect(warnings.some((w) => w.includes('If reached it will block'))).toBe(false);
  });

  it('C163 start_run: a pre-flight warning for a step not reached stays', async () => {
    claim('mcp/tools.md', 'A pre-flight warning for a step not reached stays.');
    const { call, workflowStore } = await connect();
    const def = {
      ...NEEDS_HANDLER,
      id: 'docs-preflight',
      steps: {
        ...NEEDS_HANDLER.steps,
        post: { description: 'Post.', execution: 'auto', depends_on: ['pre'], handler: 'missing2' },
      },
    } as unknown as WorkflowDefinition;
    await workflowStore.register(def);
    const r = await call('start_run', { workflow_id: def.id });
    const warnings = r['warnings'] as string[];
    // (a) red when the not-reached step loses its pre-flight warning, or the reached one keeps it; (b) prints them.
    expect(
      warnings.some((w) => w.includes("'post'") && w.includes('If reached it will block')),
    ).toBe(true);
    expect(
      warnings.some((w) => w.includes("'pre'") && w.includes('If reached it will block')),
    ).toBe(false);
  });

  it('C163 start_run: a step that fails is returned as the error it is', async () => {
    claim('mcp/tools.md', 'A step that fails is returned as the error it is.');
    const { call, workflowStore } = await connect();
    const def = loadWorkflowFromString(
      [
        'id: docs-fails',
        'name: docs-fails',
        'version: 1',
        'services:',
        '  files:',
        '    adapter: filesystem',
        '    trust: engine_delivered',
        'steps:',
        '  read:',
        '    description: R.',
        '    execution: auto',
        '    uses_service: files',
        '    operation: read',
        '    input_map:',
        '      path: run.params.path',
        '',
      ].join('\n'),
    );
    await workflowStore.register(def);
    const r = await call('start_run', {
      workflow_id: def.id,
      params: { path: '/no/such/file-625' },
    });
    expect([r['status'], r['error_code'], r['stopped_step']]).toEqual([
      'error',
      'RESOURCE_FETCH_FAILED',
      'read',
    ]);
  });

  it('C163 start_run: a repeat matched by idempotency_key runs nothing and says what comes next for that run', async () => {
    claim(
      'mcp/tools.md',
      "A repeat matched by `idempotency_key` runs nothing: its `context_hint` opens `Matched existing run '<id>' (idempotent) in phase '<phase>'; no new run created.` and then says what comes next for that run in the same words, the way out included.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(AGENT_THEN_AUTO);
    const first = await call('start_run', {
      workflow_id: AGENT_THEN_AUTO.id,
      idempotency_key: 'k',
    });
    const version = (await runStore.get(first['run_id'] as string)).record.version;
    const again = await call('start_run', {
      workflow_id: AGENT_THEN_AUTO.id,
      idempotency_key: 'k',
    });
    expect(again['context_hint']).toBe(
      `Matched existing run '${String(first['run_id'])}' (idempotent) in phase 'running'; no new run created. Ready for the agent: 'ask'.`,
    );
    expect((await runStore.get(first['run_id'] as string)).record.version).toBe(version);
  });

  it("C163 start_run_batch: each entry's next_actions names its run's first call, its hint the creation sentence and what comes next", async () => {
    claim(
      'mcp/tools.md',
      "Each entry's `next_actions` names its run's first call — empty when what the run owes needs a handler or adapter this server lacks (its `context_hint` then names the step: `'<step>' cannot run here (capability): …`; with two or more such steps it gives the one sentence that counts them, as `start_run`'s hint does — added after version 0.48.0 — and then, as there, the way on for a name the workflow has wrong) — and its `context_hint` is the sentence `start_run`'s reply carries for a run on which nothing ran: `Run '<id>' created for workflow '<workflow>'.` (or `Matched existing run …` for a repeat), then what comes next",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(AGENT_THEN_AUTO);
    const r = await call('start_run_batch', {
      workflow_id: AGENT_THEN_AUTO.id,
      items: [{ params: {} }, { params: {} }],
    });
    const started = r['started'] as Reply[];
    expect(started).toHaveLength(2);
    for (const e of started) {
      expect([next(e), e['context_hint']]).toEqual([
        ['execute_step:ask'],
        `Run '${String(e['run_id'])}' created for workflow '${AGENT_THEN_AUTO.id}'. Ready for the agent: 'ask'.`,
      ]);
    }
  });

  it('C163 chained_auto_steps and stopped_step: from execute_step — the auto step that ran is listed; a step that stopped the call is in stopped_step', async () => {
    claim(
      'mcp/tools.md',
      'From `start_run`, `execute_step` and `advance_run` (added after version 0.46.0).',
    );
    claim(
      'mcp/tools.md',
      "From `execute_step`, `start_run` and `advance_run` (added after version 0.46.0), on an `error`, `blocked` or `confirm_required` reply that a step's call produced",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(AGENT_THEN_AUTO);
    const runId = (await call('start_run', { workflow_id: AGENT_THEN_AUTO.id }))[
      'run_id'
    ] as string;
    const r = await call('execute_step', { run_id: runId, command: 'ask', params: {} });
    expect((r['chained_auto_steps'] as Array<{ step: string }>).map((e) => e.step)).toEqual([
      'work',
    ]);
    await workflowStore.register(gated('docs-stopped'));
    const opened = await call('start_run', { workflow_id: 'docs-stopped' });
    expect([opened['status'], opened['stopped_step']]).toEqual(['confirm_required', 'confirm']);
  });

  // pre-Q3 title: C163 chained_auto_steps: an auto step's entry carries the expiry line of the execute_step call that carried out an expired question first; the reply's warnings list it too
  it("C163 chained_auto_steps: an auto step's entry carries its own call's warnings — a cleanup step left pending when that step ended the run; the reply's warnings list them too", async () => {
    // #729 (the Q3 unit): the former example (an execute_step call naming an auto step that carried
    // out an expired question first) is no longer reachable over MCP — an agent's execute_step naming
    // an engine step is refused (its blocked reply carries the expiry line in its own `warnings`).
    claim(
      'mcp/tools.md',
      "An `auto` step's entry also has `warnings` when that step's own call gave any (such as `finalizer '<name>' left pending — handler not available on this surface`, when that step ended the run and this server lacks a cleanup step's handler); the reply's `warnings` lists them too.",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register({
      id: 'docs-chained',
      name: 'docs-chained',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        a: { description: 'A.', execution: 'agent', depends_on: [] },
        last: { description: 'Last.', execution: 'auto', depends_on: ['a'] },
        tidy: {
          description: 'Tidy.',
          execution: 'finalizer',
          on_outcome: 'complete',
          handler: 'not_on_this_server',
        },
      },
    } as WorkflowDefinition);
    const runId = (await call('start_run', { workflow_id: 'docs-chained' }))['run_id'] as string;
    const r = await call('execute_step', { run_id: runId, command: 'a', params: {} });
    const line = "finalizer 'tidy' left pending — handler not available on this surface";
    const entry = (r['chained_auto_steps'] as Array<{ step: string; warnings?: string[] }>).find(
      (e) => e.step === 'last',
    );
    // (a) red when the entry of the step that ended the run drops its own call's warning, or the
    //     reply's warnings do not list it; (b) prints the entry's and the reply's warnings.
    expect({ entry: entry?.warnings, reply: r['warnings'] }).toEqual({
      entry: [line],
      reply: [line],
    });
  });

  it('C163 submit_human_response: a gate ID that is not the open one — STATE_BLOCKED, the open question named and its answer offered, report_to_user (A-2 row 6)', async () => {
    claim(
      'mcp/tools.md',
      "`Gate 'x' is not the open gate and matches no committed resolution.` See below.",
    );
    claim(
      'mcp/tools.md',
      'A gate ID that is not the open one is refused, and the reply names the question that is open.',
    );
    claim(
      'mcp/tools.md',
      "Its `next_actions` holds that question's answer — or, when the question's time is up and it declares `on_expiry`, `advance_run`, since an answer could no longer be recorded — and its `agent_action` is `report_to_user` (version 0.47.0 said `resolve_precondition` when `next_actions` named something).",
    );
    claim(
      'mcp/tools.md',
      "Its `context_hint` follows the message with `The open question is on step '<step>' (gate '<gate>') — answer it as next_actions says.`, or `The question on step '<step>' (gate '<gate>') can no longer be answered: its time is up — call advance_run to carry out its declared <on_expiry>.`, or `No question is open on this run.`",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-wrong'));
    await workflowStore.register(gated('docs-wrong-exp', 'settle_default'));
    await workflowStore.register(STUCK);
    const open = (await call('start_run', { workflow_id: 'docs-wrong' }))['run_id'] as string;
    const g = (await runStore.get(open)).record.pending_gate!.gate_id;
    const r = await call('submit_human_response', {
      run_id: open,
      gate_id: 'x',
      choice: 'approve',
    });
    expect([r['error_code'], r['agent_action'], next(r), r['context_hint']]).toEqual([
      'STATE_BLOCKED',
      // #729 PR-0 (A-2 row 6, DESIGN-D3 §6): the gate-mismatch error's fixed action word.
      'report_to_user',
      ['submit_human_response:'],
      `Gate 'x' is not the open gate and matches no committed resolution. The open question is on step 'confirm' (gate '${g}') — answer it as next_actions says.`,
    ]);
    const exp = (await call('start_run', { workflow_id: 'docs-wrong-exp' }))['run_id'] as string;
    const ge = (await runStore.get(exp)).record.pending_gate!.gate_id;
    await passes(1_100);
    const late = await call('submit_human_response', {
      run_id: exp,
      gate_id: 'x',
      choice: 'approve',
    });
    expect([late['agent_action'], next(late)]).toEqual(['report_to_user', ['advance_run:']]);
    expect(String(late['context_hint'])).toContain(
      `The question on step 'confirm' (gate '${ge}') can no longer be answered: its time is up — call advance_run to carry out its declared settle_default.`,
    );
    const none = (await call('start_run', { workflow_id: STUCK.id }))['run_id'] as string;
    const n = await call('submit_human_response', {
      run_id: none,
      gate_id: 'x',
      choice: 'approve',
    });
    expect(String(n['context_hint'])).toContain('No question is open on this run.');
    // #729 PR-0 (A-2 row 6): the gate-mismatch error's fixed action word, whatever next_actions holds.
    expect(n['agent_action']).toBe('report_to_user');
  });

  it('C163 submit_human_response: an answer the expiry settled another choice for — report_to_user, the hint says what the run owes, next_actions holds it; the line names the tool', async () => {
    claim(
      'mcp/tools.md',
      'An answer refused because its choice was not recorded — another choice was recorded first, or the gate\'s time was up and it settled another choice (below) — keeps `agent_action: "report_to_user"`: the person must hear that their choice was not recorded.',
    );
    claim(
      'mcp/tools.md',
      "When the run goes on, its `context_hint` follows the message with what the run owes, in the words a recorded answer uses — `… your choice 'discard' was not recorded. Owed to the engine: 'send' — call advance_run.` — and `next_actions` holds it.",
    );
    claim(
      'mcp/tools.md',
      "When one of those guards ended the run, the guard's sentence follows it; when the run goes on, what the run owes follows it, as above.",
    );
    claim(
      'mcp/tools.md',
      "this submit_human_response call first carried out its declared settle_default: the default choice 'hold' was recorded (enacted_via: submit_human_response).",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-late', 'settle_default'));
    const runId = (await call('start_run', { workflow_id: 'docs-late' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await passes(1_100);
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'reject',
    });
    expect([
      r['status'],
      r['error_code'],
      r['agent_action'],
      r['answer_recorded'],
      next(r),
      r['context_hint'],
    ]).toEqual([
      'error',
      'STATE_BLOCKED',
      'report_to_user',
      false,
      ['advance_run:'],
      `Gate '${gateId}' was settled by timeout with choice 'approve' — your choice 'reject' was not recorded. Owed to the engine: 'after' — call advance_run.`,
    ]);
    expect(lagless(r['warnings'])).toContain(
      `gate '${gateId}' on 'confirm' had expired <lag> before this call (deadline <instant>) — this submit_human_response call first carried out its declared settle_default: the default choice 'approve' was recorded (enacted_via: submit_human_response).`,
    );
  });

  it("C163 submit_human_response: an answer in time — the hint says what the run owes, as the page's example", async () => {
    claim(
      'mcp/tools.md',
      "\"context_hint\": \"Gate 'draft' resolved with choice 'send'. Owed to the engine: 'send' — call advance_run.\",",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-intime'));
    const runId = (await call('start_run', { workflow_id: 'docs-intime' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'approve',
    });
    expect([r['status'], r['context_hint'], next(r)]).toEqual([
      'ok',
      "Gate 'confirm' resolved with choice 'approve'. Owed to the engine: 'after' — call advance_run.",
      ['advance_run:'],
    ]);
  });

  it("C163 create_workflow: the new run's hint names the step ready for the agent", async () => {
    claim('mcp/tools.md', "Ready for the agent: 'collect'.\",");
    const { call } = await connect();
    const r = await call('create_workflow', {
      name: 'collect it',
      steps: [{ id: 'collect', description: 'Collect.' }],
    });
    expect(String(r['context_hint'])).toMatch(
      /^Run '[^']+' created for workflow '[^']+'\. Ready for the agent: 'collect'\.$/,
    );
  });

  it('C163 advance_run: carries out an expired question first (the line names advance_run), then the ready auto steps; chained_auto_steps lists what ran; data and evidence empty; continued_by without a driver', async () => {
    claim(
      'mcp/tools.md',
      'Runs the guards and automatic steps a run owes (added after version 0.46.0).',
    );
    claim(
      'mcp/tools.md',
      "first, when the open question's time is up and it declares `on_expiry`, it carries out that default or abort (a line in its `warnings` says so: `gate '<gate>' on '<step>' had expired <how long> before this call — this advance_run call first carried out its declared settle_default: the default choice '<choice>' was recorded (enacted_via: advance_run).`, or `… its declared abort: the run ended …`); then the guards and `auto` steps that are ready.",
    );
    claim(
      'mcp/tools.md',
      "The reply has the same shape as a step's, with `data` and `evidence` empty as in every MCP reply (read the run with `get_run_state`): `chained_auto_steps` lists what ran, guards included, `guards` and `ended_by` what a guard that ended the run settled",
    );
    claim(
      'mcp/tools.md',
      "and with no guard it reads `Run '<id>': its expired question was carried out as declared (see warnings); no step ran.`, then what comes next), and when a step opens a question the reply is `confirm_required` with the gate.",
    );
    claim(
      'mcp/tools.md',
      "It also carries `continued_by`: the name of the program that ran the steps (`{ by: null, absent_cause: 'driver_not_recorded' }` when the host passed none).",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-adv', 'settle_default'));
    const runId = (await call('start_run', { workflow_id: 'docs-adv' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await passes(1_100);
    const r = await call('advance_run', { run_id: runId });
    expect(lagless(r['warnings'])).toContain(
      `gate '${gateId}' on 'confirm' had expired <lag> before this call (deadline <instant>) — this advance_run call first carried out its declared settle_default: the default choice 'approve' was recorded (enacted_via: advance_run).`,
    );
    expect([
      (r['chained_auto_steps'] as Array<{ step: string }>).map((e) => e.step),
      r['data'],
      r['evidence'],
      r['run_phase'],
    ]).toEqual([['after'], {}, [], 'completed']);
    expect(r['continued_by']).toEqual({ by: null, absent_cause: 'driver_not_recorded' });
  });

  it('C163 advance_run: an abort line; a question whose time is not up, or with no on_expiry, is never touched', async () => {
    claim(
      'mcp/tools.md',
      'A question whose time is not up, or that declares no `on_expiry`, is never touched.',
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-adv-abort', 'abort'));
    await workflowStore.register(gated('docs-adv-none'));
    const a = (await call('start_run', { workflow_id: 'docs-adv-abort' }))['run_id'] as string;
    const none = (await call('start_run', { workflow_id: 'docs-adv-none' }))['run_id'] as string;
    const notUp = await call('advance_run', { run_id: a });
    expect([notUp['status'], (await runStore.get(a)).record.pending_gate !== undefined]).toEqual([
      'ok',
      true,
    ]);
    await passes(1_100);
    const ended = await call('advance_run', { run_id: a });
    expect(
      (ended['warnings'] as string[]).some((w) =>
        w.includes('this advance_run call first carried out its declared abort: the run ended'),
      ),
    ).toBe(true);
    const untouched = await call('advance_run', { run_id: none });
    expect([
      untouched['status'],
      (await runStore.get(none)).record.pending_gate !== undefined,
    ]).toEqual(['ok', true]);
  });

  it('C163 advance_run: at an open question — nothing ran, the answer offered without a claim_token; nothing owed is never an error', async () => {
    claim(
      'mcp/tools.md',
      "A call with nothing owed runs nothing and returns the run's view — never an error.",
    );
    claim(
      'mcp/tools.md',
      "At an open question its `next_actions` holds the question's answer (`submit_human_response`, without a `claim_token`) and its `context_hint` reads `Run '<id>': nothing ran. Waiting on the question on step '<q>' (choices: <a>, <b>) — answer it with submit_human_response.` (added after version 0.46.0).",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-adv-q'));
    const runId = (await call('start_run', { workflow_id: 'docs-adv-q' }))['run_id'] as string;
    const r = await call('advance_run', { run_id: runId });
    expect([r['status'], r['context_hint']]).toEqual([
      'ok',
      `Run '${runId}': nothing ran. Waiting on the question on step 'confirm' (choices: approve, reject) — answer it with submit_human_response.`,
    ]);
    const answer = (
      r['next_actions'] as Array<{ instruction: { tool: string; params: Record<string, unknown> } }>
    )[0]!;
    expect([answer.instruction.tool, 'claim_token' in answer.instruction.params]).toEqual([
      'submit_human_response',
      false,
    ]);
  });

  it('C163 advance_run: otherwise the hint says why — nothing ran, then the agent step that is ready', async () => {
    claim(
      'mcp/tools.md',
      "Otherwise its `context_hint` says why: `Run '<id>': nothing ran.`, then the agent steps that are ready, the work still owed, and each step that cannot run",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(AGENT_THEN_AUTO);
    const runId = (await call('start_run', { workflow_id: AGENT_THEN_AUTO.id }))[
      'run_id'
    ] as string;
    const r = await call('advance_run', { run_id: runId });
    expect(r['context_hint']).toBe(`Run '${runId}': nothing ran. Ready for the agent: 'ask'.`);
  });

  it('#872 (a) correction 1 (AC7b): advance_run — two or more steps that cannot run here are said in the one sentence that counts them', async () => {
    claim(
      'mcp/tools.md',
      "two or more steps that cannot run here are said in the one sentence that counts them, as `start_run`'s hint does — added after version 0.48.0 — and, when nothing else is ready, the way on for a name the workflow has wrong follows, as there); `No step is ready.` only when none of these holds",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register({
      id: 'docs-two-roots-872',
      name: 'two roots',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        s1: { description: 'S1.', execution: 'auto', depends_on: [], handler: 'h' },
        s2: { description: 'S2.', execution: 'auto', depends_on: [], handler: 'h' },
      },
    } as WorkflowDefinition);
    const runId = (await call('start_run', { workflow_id: 'docs-two-roots-872' }))[
      'run_id'
    ] as string;
    // start_run attempted `s1`; this call attempts `s2` (its error reply); the next runs nothing.
    const attempt = await call('advance_run', { run_id: runId });
    const r = await call('advance_run', { run_id: runId });
    // (a) red when advance_run's reply says the steps one sentence each, or loses the pointer;
    //     (b) prints both statuses and the hint.
    expect({ attempt: attempt['status'], status: r['status'], hint: r['context_hint'] }).toEqual({
      attempt: 'error',
      status: 'ok',
      hint: `Run '${runId}': nothing ran. 2 steps cannot run here (capability): handler 'h' ('s1', 's2') — load the missing extension, or run these steps on a runner that has it. See engine_runnable in get_run_state. If the workflow names the wrong handler: correct it and register it again, have someone run \`realm run move ${runId} --force\`, then call advance_run.`,
    });
  });

  it('C163 advance_run: a run that cannot go on — the step that cannot run, then the way out; the step is not run and the act is not offered for it', async () => {
    claim(
      'mcp/tools.md',
      // F15: the one fix is said for a refused `trust` or precondition; a step refused for its input
      // gets its own way out.
      'When nothing else is ready and every owed step is refused before its claim — an invalid `trust`, a failed precondition, an input its schema refuses — the hint ends with the way out:',
    );
    claim(
      'mcp/tools.md',
      "is not run; `get_run_state`'s `engine_runnable` names it and why, and the act is no longer offered for it.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(CANNOT_GO_ON);
    const runId = (await call('start_run', { workflow_id: CANNOT_GO_ON.id }))['run_id'] as string;
    const r = await call('advance_run', { run_id: runId });
    expect(String(r['context_hint'])).toBe(
      `Run '${runId}': nothing ran. 'blk' cannot run (precondition): ${String(r['context_hint']).split('cannot run (precondition): ')[1]}`,
    );
    expect(String(r['context_hint']).endsWith(wayOut(r['run_id']))).toBe(true);
    expect(next(r)).toEqual([]);
    expect((await runStore.get(runId)).record.completed_steps).not.toContain('blk');
    const state = await call('get_run_state', { run_id: runId });
    expect(JSON.stringify(state['engine_runnable'])).toContain('"blk"');
  });

  it('C163 advance_run: a handler that is not registered is attempted once — an error reply, and the act is no longer offered for that step', async () => {
    claim(
      'mcp/tools.md',
      "A handler or adapter that is not registered is attempted once, after every other owed step, so the run records which one is missing; that reply is an error: its `context_hint` says the step is blocked (`Step '<step>' is blocked: …`) and names it as a step that cannot run here — or, with two or more such steps, gives the one sentence that counts them all (added after version 0.48.0) — and its `next_actions` no longer offer the act for that step.",
      // #872 (a) correction 1: the one-step reply is pinned by q3-729.test.ts cell 15, the counted one
      // by its AC6 (i) and (ii).
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register({ ...NEEDS_HANDLER, id: 'docs-handler-2' } as WorkflowDefinition);
    const runId = (
      (await call('start_run_batch', {
        workflow_id: 'docs-handler-2',
        items: [{ params: {} }],
      })) as Reply & { started: Reply[] }
    ).started[0]!['run_id'] as string;
    const r = await call('advance_run', { run_id: runId });
    expect([r['status'], next(r)]).toEqual(['error', []]);
    const again = await call('advance_run', { run_id: runId });
    expect(again['status']).toBe('ok');
  });

  it('C163 advance_run: an unknown argument is named in warnings', async () => {
    claim(
      'mcp/tools.md',
      "An unknown argument is named in `warnings` (`advance_run: unknown argument 'x' was ignored.`).",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(AGENT_THEN_AUTO);
    const runId = (await call('start_run', { workflow_id: AGENT_THEN_AUTO.id }))[
      'run_id'
    ] as string;
    const r = await call('advance_run', { run_id: runId, x: 1 });
    expect(r['warnings']).toContain("advance_run: unknown argument 'x' was ignored.");
  });

  it('C163 advance_run: offered LAST in next_actions after an answer, its human_readable and orientation as the page shows; for an expired question its own words', async () => {
    claim(
      'mcp/tools.md',
      'It is always LAST: `next_actions[0]` stays the agent step when one is ready.',
    );
    claim(
      'mcp/tools.md',
      '"human_readable": "Call advance_run to run the step the engine owes: \'post_approval\'. It runs it with this server\'s extensions and environment.",',
    );
    claim('mcp/tools.md', "Engine work is owed: 'post_approval'.\"");
    claim(
      'mcp/tools.md',
      "For an expired question the act reads `Call advance_run to carry out the expired question on '<step>' (its declared <on_expiry>), then run what it leaves owed until a step opens a question, fails or ends the run. It runs with this server's extensions and environment.`",
    );
    claim(
      'mcp/tools.md',
      "Call it when `next_actions` names it: every reply and `get_run_state` end `next_actions` with this act whenever engine work this server can run is owed and nobody is running it — after a gate is answered, when a question's time is up and it declares `on_expiry`, after `resume`, and for a run `start_run_batch` created.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(FORK);
    const runId = (await call('start_run', { workflow_id: FORK.id }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'yes',
    });
    expect(next(r)).toEqual(['execute_step:d', 'advance_run:']);
    const act = (r['next_actions'] as Array<{ human_readable: string; orientation: string }>)[1]!;
    claim('mcp/tools.md', '"tool": "advance_run",');
    claim('mcp/tools.md', '"call_with": { "run_id": "<run>" }');
    claim('mcp/tools.md', '"params": { "run_id": "<run>" },');
    const actInstruction = (
      r['next_actions'] as Array<{
        instruction: { tool: string; params: unknown; call_with: unknown };
      }>
    )[1]!.instruction;
    expect(actInstruction).toMatchObject({
      tool: 'advance_run',
      params: { run_id: runId },
      call_with: { run_id: runId },
    });
    expect([act.human_readable, act.orientation]).toEqual([
      "Call advance_run to run the step the engine owes: 'e'. It runs it with this server's extensions and environment.",
      expect.stringContaining("Engine work is owed: 'e'."),
    ]);
    const state = await call('get_run_state', { run_id: runId });
    expect(next(state)).toEqual(['execute_step:d', 'advance_run:']);
    await workflowStore.register(gated('docs-act-exp', 'settle_default'));
    const exp = (await call('start_run', { workflow_id: 'docs-act-exp' }))['run_id'] as string;
    await passes(1_100);
    const expState = await call('get_run_state', { run_id: exp });
    const expAct = (expState['next_actions'] as Array<{ human_readable: string }>).at(-1)!;
    expect(expAct.human_readable).toBe(
      "Call advance_run to carry out the expired question on 'confirm' (its declared settle_default), then run what it leaves owed until a step opens a question, fails or ends the run. It runs with this server's extensions and environment.",
    );
    await workflowStore.register({
      ...gated('docs-act-batch'),
      steps: { only: { description: 'O.', execution: 'auto', depends_on: [] } },
    } as WorkflowDefinition);
    const batch = (await call('start_run_batch', {
      workflow_id: 'docs-act-batch',
      items: [{ params: {} }],
    })) as Reply & { started: Reply[] };
    expect(next(batch.started[0]!)).toEqual(['advance_run:']);
  });
});

describe('#625 PR-2a, C163 — gates.md: what happens at expiry over MCP, sentence by sentence', () => {
  it('C163 gates.md: once the time is up on a gate with on_expiry, get_run_state offers advance_run (advance_owed), which carries it out and runs what it made ready; a gate with no on_expiry is never touched', async () => {
    claim(
      'workflow/gates.md',
      'Once the time is up on a gate that declares `on_expiry`, `get_run_state` offers `advance_run`, which carries out the declared default or abort and then runs the steps it makes ready; a gate with no `on_expiry` is never touched.',
    );
    claim(
      'workflow/gates.md',
      "The status is then `advance_owed`, or `claim_stale` when another step's claim is past its time.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-g-exp', 'settle_default'));
    await workflowStore.register({
      ...gated('docs-g-none'),
      steps: {
        ...gated('docs-g-none').steps,
        confirm: {
          ...gated('docs-g-none').steps['confirm']!,
          gate: { choices: ['approve', 'reject'], timeout_seconds: 1 },
        },
      },
    } as WorkflowDefinition);
    const exp = (await call('start_run', { workflow_id: 'docs-g-exp' }))['run_id'] as string;
    const none = (await call('start_run', { workflow_id: 'docs-g-none' }))['run_id'] as string;
    await passes(1_100);
    const s = await call('get_run_state', { run_id: exp });
    // (a) red when an expired question is not offered to the engine, or one without on_expiry is; (b) prints them.
    expect([next(s).at(-1), s['next_actions_status']]).toEqual(['advance_run:', 'advance_owed']);
    const done = await call('advance_run', { run_id: exp });
    expect(done['run_phase']).toBe('completed');
    const n = await call('get_run_state', { run_id: none });
    expect([next(n), n['next_actions_status']]).toEqual([
      ['submit_human_response:'],
      'awaiting_human',
    ]);
    await call('advance_run', { run_id: none });
    expect((await runStore.get(none)).record.pending_gate).toBeDefined();
  });

  it('C163 gates.md: the status is claim_stale when another step’s claim is past its time', async () => {
    claim(
      'workflow/gates.md',
      "The status is then `advance_owed`, or `claim_stale` when another step's claim is past its time.",
    );
    const def = {
      id: 'docs-g-stale',
      name: 'docs-g-stale',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        x: { description: 'X.', execution: 'agent', depends_on: [] },
        confirm: gated('docs-g-stale', 'settle_default').steps['confirm']!,
      },
    } as WorkflowDefinition;
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(def);
    const { record: run } = await runStore.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    const runId = run.id;
    await runStore.claimStep(runId, 'x', def);
    const opened = await executeStep(runStore, def, {
      runId,
      command: 'confirm',
      input: {},
      dispatcher: async () => ({}),
    });
    expect(opened.status, 'fixture: the question opens beside the claim').toBe('confirm_required');
    const { record: rec } = await runStore.get(runId);
    expect(rec.pending_gate, 'fixture: the question is open').toBeDefined();
    await runStore.update({
      ...rec,
      claims: { ...rec.claims, x: { ...rec.claims!['x']!, deadline: '2000-01-01T00:00:00.000Z' } },
      pending_gate: { ...rec.pending_gate!, expires_at: '2000-01-01T00:00:00.000Z' },
    });
    const s = await call('get_run_state', { run_id: runId });
    expect(s['next_actions_status']).toBe('claim_stale');
  });

  it('C163 gates.md: a server that cannot read the workflow says workflow_unresolved', async () => {
    claim(
      'workflow/gates.md',
      'A server that cannot read the workflow says `workflow_unresolved` instead.',
    );
    const { call, runStore } = await connect();
    const { record: run } = await runStore.create({
      workflowId: 'never-registered',
      workflowVersion: 1,
      params: {},
    });
    const s = await call('get_run_state', { run_id: run.id });
    expect(s['next_actions_status']).toBe('workflow_unresolved');
  });

  it("C163 gates.md: get_run_state gives the answer the expiry wrote answered_by { by: null, absent_cause: 'settled_by_expiry' }", async () => {
    claim(
      'workflow/gates.md',
      'and `get_run_state` gives that answer `answered_by: { "by": null, "absent_cause": "settled_by_expiry" }`.',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(gated('docs-g-ans', 'settle_default'));
    const runId = (await call('start_run', { workflow_id: 'docs-g-ans' }))['run_id'] as string;
    await passes(1_100);
    await call('advance_run', { run_id: runId });
    const s = await call('get_run_state', { run_id: runId, include_steps: true });
    const answers = (s['steps'] as Record<string, { answers?: Array<{ answered_by: unknown }> }>)[
      'confirm'
    ]?.answers;
    expect(answers?.[0]?.answered_by).toEqual({ by: null, absent_cause: 'settled_by_expiry' });
  });

  it('C163 gates.md: the call that carries out an expiry says so in its warnings, naming itself — over MCP the tool (a late answer, a step of the run, advance_run)', async () => {
    claim(
      'workflow/gates.md',
      "The call that carries out an expiry says so in its `warnings`, naming itself and how long before it the question's time was up, with the deadline beside it (`had expired 15s before this call (deadline 2026-10-09T09:14:00Z)`; seconds under a minute, then minutes, hours and days): over MCP the tool — for a late answer, `this submit_human_response call first carried out its declared …` (`enacted_via: submit_human_response`)",
    );
    claim(
      'workflow/gates.md',
      'A gate whose time is up stays open until a call acts on its run: a late answer, a call to another step of the run, `advance_run` (or `realm run advance`, or `advanceRun` in a program)',
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('docs-g-name', 'settle_default'));
    const runs: Record<string, string> = {};
    for (const tool of ['submit_human_response', 'execute_step', 'advance_run']) {
      runs[tool] = (await call('start_run', { workflow_id: 'docs-g-name' }))['run_id'] as string;
    }
    await passes(1_100);
    for (const tool of ['submit_human_response', 'execute_step', 'advance_run'] as const) {
      const runId = runs[tool]!;
      const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
      expect(
        (await runStore.get(runId)).record.pending_gate,
        `${tool}: still open until a call acts`,
      ).toBeDefined();
      const r =
        tool === 'submit_human_response'
          ? await call(tool, { run_id: runId, gate_id: gateId, choice: 'approve' })
          : tool === 'execute_step'
            ? await call(tool, { run_id: runId, command: 'after', params: {} })
            : await call(tool, { run_id: runId });
      // (a) red when a tool's line names another call; (b) prints its warnings.
      expect(lagless(r['warnings']), tool).toContain(
        `gate '${gateId}' on 'confirm' had expired <lag> before this call (deadline <instant>) — this ${tool} call first carried out its declared settle_default: the default choice 'approve' was recorded (enacted_via: ${tool}).`,
      );
    }
  });
});

/** `b` (agent) → `a` (agent, precondition `b.output.go == true`) → `c` (agent, after `a`). */
const STUCK_CHAIN: WorkflowDefinition = {
  ...STUCK,
  id: 'docs-stuck-chain',
  name: 'docs-stuck-chain',
  steps: { ...STUCK.steps, c: { description: 'C.', execution: 'agent', depends_on: ['a'] } },
} as WorkflowDefinition;

describe('#625 PR-2a, C163 — tools.md: each tool and case a sentence names that the cells above leave out', () => {
  it('C163 chained_auto_steps: from start_run too — the auto steps it ran', async () => {
    claim(
      'mcp/tools.md',
      'From `start_run`, `execute_step` and `advance_run` (added after version 0.46.0).',
    );
    const { call, workflowStore } = await connect();
    const def = {
      id: 'docs-start-chain',
      name: 'docs-start-chain',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        one: { description: 'One.', execution: 'auto', depends_on: [] },
        ask: { description: 'Ask.', execution: 'agent', depends_on: ['one'] },
      },
    } as WorkflowDefinition;
    await workflowStore.register(def);
    const r = await call('start_run', { workflow_id: def.id });
    expect((r['chained_auto_steps'] as Array<{ step: string }>).map((e) => e.step)).toEqual([
      'one',
    ]);
  });

  it('C163 stopped_step: from execute_step on an error a chained step produced, and from advance_run on the question it opened', async () => {
    claim(
      'mcp/tools.md',
      "From `execute_step`, `start_run` and `advance_run` (added after version 0.46.0), on an `error`, `blocked` or `confirm_required` reply that a step's call produced",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(STEPS);
    const runId = (
      await call('start_run', { workflow_id: STEPS.id, params: { path: '/no/such/file-625' } })
    )['run_id'] as string;
    const r = await call('execute_step', { run_id: runId, command: 'a', params: { go: false } });
    expect([r['status'], r['stopped_step'], r['command']]).toEqual(['error', 'fails', 'a']);
    const def = {
      id: 'docs-adv-stop',
      name: 'docs-adv-stop',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        ask: { description: 'Ask.', execution: 'agent', depends_on: [] },
        confirm: { ...gated('x').steps['confirm']!, depends_on: ['ask'] },
      },
    } as WorkflowDefinition;
    await workflowStore.register(def);
    const { record: run } = await runStore.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    await executeStep(runStore, def, {
      runId: run.id,
      command: 'ask',
      input: {},
      dispatcher: async () => ({}),
    });
    const adv = await call('advance_run', { run_id: run.id });
    expect([adv['status'], adv['stopped_step']]).toEqual(['confirm_required', 'confirm']);
  });

  it('C163 start_run: an agent step refused before its claim (an invalid trust) is named as a step that cannot run and never offered', async () => {
    claim(
      'mcp/tools.md',
      '— an `auto` step, or an agent step refused before its claim for a failed precondition or an invalid `trust`, which is never offered in `next_actions`',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(TRUSTY);
    const r = await call('start_run', { workflow_id: TRUSTY.id });
    expect(String(r['context_hint'])).toMatch(/'t' cannot run \(trust\): /);
    expect(next(r)).toEqual(['execute_step:ok']);
  });

  it('C163 not ready: a step whose dependency cannot run — named, then the way out', async () => {
    claim(
      'mcp/tools.md',
      'a step it depends on cannot run (named — then what the run can still do, or the way out);',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(STUCK_CHAIN);
    const runId = (await call('start_run', { workflow_id: STUCK_CHAIN.id }))['run_id'] as string;
    await call('execute_step', { run_id: runId, command: 'b', params: { go: false } });
    const r = await call('execute_step', { run_id: runId, command: 'c', params: {} });
    expect(String(r['context_hint'])).toMatch(
      /^Step 'c' cannot be called now: a step it depends on cannot run \('a'\)/,
    );
    expect(String(r['context_hint']).endsWith(wayOut(r['run_id']))).toBe(true);
    expect([r['agent_action'], next(r)]).toEqual(['report_to_user', []]);
  });

  it('C163 submit_human_response: a gate ID that is not the open one with nothing to offer — report_to_user, No question is open on this run.', async () => {
    claim(
      'mcp/tools.md',
      'and its `agent_action` is `report_to_user` (version 0.47.0 said `resolve_precondition` when `next_actions` named something).',
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(STUCK);
    const runId = (await call('start_run', { workflow_id: STUCK.id }))['run_id'] as string;
    await call('execute_step', { run_id: runId, command: 'b', params: { go: false } });
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: 'x',
      choice: 'approve',
    });
    expect([r['agent_action'], next(r)]).toEqual(['report_to_user', []]);
    expect(String(r['context_hint'])).toContain('No question is open on this run.');
  });

  it('C163 start_run_batch: a repeat matched by an item’s idempotency_key — Matched existing run …', async () => {
    claim('mcp/tools.md', '(or `Matched existing run …` for a repeat)');
    const { call, workflowStore } = await connect();
    await workflowStore.register(AGENT_THEN_AUTO);
    const first = (await call('start_run_batch', {
      workflow_id: AGENT_THEN_AUTO.id,
      items: [{ params: {}, idempotency_key: 'k' }],
    })) as Reply & { started: Reply[] };
    const again = (await call('start_run_batch', {
      workflow_id: AGENT_THEN_AUTO.id,
      items: [{ params: {}, idempotency_key: 'k' }],
    })) as Reply & { started: Reply[] };
    const runId = String(first.started[0]!['run_id']);
    expect(again.started[0]!['context_hint']).toBe(
      `Matched existing run '${runId}' (idempotent) in phase 'running'; no new run created. Ready for the agent: 'ask'.`,
    );
  });

  it('C163 advance_run: offered after resume — a failed auto step made runnable again is engine work owed', async () => {
    claim(
      'mcp/tools.md',
      "every reply and `get_run_state` end `next_actions` with this act whenever engine work this server can run is owed and nobody is running it — after a gate is answered, when a question's time is up and it declares `on_expiry`, after `resume`, and for a run `start_run_batch` created.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(STEPS);
    const runId = (
      await call('start_run', { workflow_id: STEPS.id, params: { path: '/no/such/file-625' } })
    )['run_id'] as string;
    await call('execute_step', { run_id: runId, command: 'a', params: { go: false } });
    await call('abandon_run', { run_id: runId });
    const { applyResume } = await import('@sensigo/realm');
    await runStore.update(applyResume((await runStore.get(runId)).record, 'fails', STEPS).run);
    const state = await call('get_run_state', { run_id: runId });
    expect(next(state).at(-1)).toBe('advance_run:');
  });
});

describe('#625 PR-2a, round 21 — C170, C171, C172 over a real MCP client', () => {
  const PER_KIND =
    "`Nothing is owed.` for a completed run, or, when its ending left a cleanup step pending, `Cleanup step left pending: '<name>' — 'realm run drain <id> --force' runs it with code that has its handler.`, said once (added after version 0.46.0); `An aborted run is never resumed; 'realm run purge <id>' previews what it would remove.` for an aborted one; `To run the work again, start a new run; 'realm run purge <id>' previews what it would remove.` for an abandoned one (never `realm run resume`, which would erase its ending and its reason); `'realm run purge <id>' previews what it would remove; to make the failed step runnable again: realm run resume <id> --from <step>` for a failed one in which a step `realm run resume` takes failed (that step named, several as `<one of: a, b>`; never a cleanup step, which `resume --from` refuses), `'realm run resume' takes none of the steps that failed (<steps>), so it has nothing to run again; 'realm run purge <id>' previews what it would remove.` for a failed one in which only steps it does not take failed, and `No step failed, so 'realm run resume' has nothing to run again; 'realm run purge <id>' previews what it would remove.` for a failed one in which none did.";

  it.each([
    'completed',
    'aborted',
    'failed',
    'abandoned',
    'abandoned after a failed step',
  ] as const)(
    'C170, W4-Y1: an answer to a %s run is refused with the way out true for that kind of ending',
    async (kind) => {
      claim('mcp/tools.md', PER_KIND);
      const { call, workflowStore, runStore } = await connect();
      let runId: string;
      if (kind === 'completed') {
        const again = await endedRun();
        runId = again.runId;
        const r = await again.call('submit_human_response', {
          run_id: runId,
          gate_id: 'other',
          choice: 'approve',
        });
        expect(r['context_hint']).toBe(
          `Run '${runId}' is terminal (completed); cannot submit a gate response — It completed. Nothing is owed.`,
        );
        return;
      }
      if (kind === 'aborted') {
        await workflowStore.register(gated('r21-abort', 'abort'));
        runId = (await call('start_run', { workflow_id: 'r21-abort' }))['run_id'] as string;
        await passes(1_100);
        await call('advance_run', { run_id: runId });
      } else if (kind === 'failed') {
        await workflowStore.register({
          ...SCHEMA,
          id: 'r21-fail',
          steps: { ask: { ...SCHEMA.steps['ask']!, validation_exhaustion: { threshold: 1 } } },
        } as WorkflowDefinition);
        runId = (await call('start_run', { workflow_id: 'r21-fail' }))['run_id'] as string;
        for (let i = 0; i < 3; i += 1) {
          await call('execute_step', { run_id: runId, command: 'ask', params: { n: 'x' } });
        }
      } else if (kind === 'abandoned') {
        await workflowStore.register(AGENT_THEN_AUTO);
        runId = (await call('start_run', { workflow_id: AGENT_THEN_AUTO.id }))['run_id'] as string;
        await call('abandon_run', { run_id: runId });
      } else {
        await workflowStore.register(STEPS);
        runId = (
          await call('start_run', { workflow_id: STEPS.id, params: { path: '/no/such/file-625' } })
        )['run_id'] as string;
        await call('execute_step', { run_id: runId, command: 'a', params: { go: false } });
        await call('abandon_run', { run_id: runId });
      }
      const phase = kind === 'abandoned after a failed step' ? 'abandoned' : kind;
      expect((await runStore.get(runId)).record.run_phase, 'fixture').toBe(phase);
      const r = await call('submit_human_response', {
        run_id: runId,
        gate_id: 'other',
        choice: 'approve',
      });
      const purge = `'realm run purge ${runId}' previews what it would remove`;
      // F2: an abandoned run (both abandoned kinds) is never offered `realm run resume`. #625 A1b-1:
      // how the run ended comes first, from the record only — `abandon_run` gave no reason, so none
      // is shown (Realm's default is never read as a person's reason).
      const wayOut =
        kind === 'aborted'
          ? `Gate 'confirm' expired and the run aborted per the workflow's declared on_expiry. An aborted run is never resumed; ${purge}.`
          : kind === 'failed'
            ? `Step 'ask' failed. ${purge}; to make the failed step runnable again: realm run resume ${runId} --from ask`
            : `It was abandoned; no reason was given. To run the work again, start a new run; ${purge}.`;
      // (a) red when the refusal offers a way out that kind of ending does not have; (b) prints it.
      expect([r['error_code'], r['agent_action'], r['context_hint']]).toEqual([
        'STATE_RUN_TERMINAL',
        'report_to_user',
        `Run '${runId}' is terminal (${phase}); cannot submit a gate response — ${wayOut}`,
      ]);
    },
  );

  it('C170 (the sweep’s member): a run in which two steps failed offers `--from` with both of them to choose from', async () => {
    claim('mcp/tools.md', PER_KIND);
    const { call, workflowStore, runStore } = await connect();
    const twoFail = loadWorkflowFromString(
      [
        'id: r21-two-fail',
        'name: r21-two-fail',
        'version: 1',
        'services:',
        '  files:',
        '    adapter: filesystem',
        '    trust: engine_delivered',
        'steps:',
        '  a:',
        '    description: A.',
        '    execution: agent',
        ...['one', 'two'].flatMap((s) => [
          `  ${s}:`,
          `    description: ${s}.`,
          '    execution: auto',
          '    depends_on: [a]',
          '    uses_service: files',
          '    operation: read',
          '    input_map:',
          '      path: run.params.path',
        ]),
        '  last:',
        '    description: L.',
        '    execution: agent',
        '    depends_on: [one, two]',
        '',
      ].join('\n'),
    );
    await workflowStore.register(twoFail);
    const runId = (
      await call('start_run', {
        workflow_id: 'r21-two-fail',
        params: { path: '/no/such/file-625' },
      })
    )['run_id'] as string;
    await call('execute_step', { run_id: runId, command: 'a', params: {} });
    // `one` fails in the chain `a` starts; advance_run runs `two`, which fails too — `last` can never run.
    await call('advance_run', { run_id: runId });
    const { record: run } = await runStore.get(runId);
    expect([run.run_phase, [...run.failed_steps].sort()], 'fixture').toEqual([
      'failed',
      ['one', 'two'],
    ]);
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: 'other',
      choice: 'approve',
    });
    // red when the refusal names one failed step as the only way back in, or none.
    expect(r['context_hint']).toBe(
      // #625 A1b-1: both failed steps are named first.
      `Run '${runId}' is terminal (failed); cannot submit a gate response — Steps 'one', 'two' failed. 'realm run purge ${runId}' previews what it would remove; to make the failed step runnable again: realm run resume ${runId} --from <one of: ${run.failed_steps.join(', ')}>`,
    );
  });

  it('C204 (round 27 finding 4): a run whose step and cleanup step failed is offered `--from` with the step only; once only the cleanup step is failed, none', async () => {
    claim('mcp/tools.md', PER_KIND);
    const { call, workflowStore, runStore } = await connect();
    const def = loadWorkflowFromString(
      [
        'id: r28-clean',
        'name: r28-clean',
        'version: 1',
        'steps:',
        '  s:',
        '    description: S.',
        '    execution: auto',
        '    handler: boom',
        '  clean:',
        '    description: Clean up.',
        '    execution: finalizer',
        '    handler: boom',
        '    on_outcome: fail',
        '',
      ].join('\n'),
    );
    await workflowStore.register(def);
    const registry = new ExtensionRegistry();
    registry.register('handler', 'boom', {
      id: 'boom',
      execute: async () => {
        throw new Error('it broke');
      },
    });
    const { record: run } = await runStore.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    const runId = run.id;
    // `s` fails, the run seals failed, and its cleanup step runs and fails too.
    await advanceRun(runStore, def, { runId, registry });
    const { record: failed } = await runStore.get(runId);
    expect([failed.run_phase, failed.failed_steps], 'fixture').toEqual(['failed', ['s', 'clean']]);
    const answer = () =>
      call('submit_human_response', { run_id: runId, gate_id: 'other', choice: 'approve' });
    const purge = `'realm run purge ${runId}' previews what it would remove`;
    const first = await answer();
    // Then only the cleanup step is failed: `s` resumed (it leaves `clean` listed), the run abandoned.
    const { applyResume } = await import('@sensigo/realm');
    await runStore.update(applyResume((await runStore.get(runId)).record, 's', def).run);
    await call('abandon_run', { run_id: runId });
    const { record: cleanOnly } = await runStore.get(runId);
    expect([cleanOnly.run_phase, cleanOnly.failed_steps], 'fixture').toEqual([
      'abandoned',
      ['clean'],
    ]);
    const second = await answer();
    // F2: the second run was abandoned, so it is never offered resume; #625 A1b-1: `abandon_run`
    // gave no reason, so none is shown.
    // (a) red when the refusal offers the cleanup step (`resume --from clean` is refused), offers no
    //     step while `s` failed, or offers the undo for the operator's ending; (b) prints both.
    expect([first['context_hint'], second['context_hint']]).toEqual([
      `Run '${runId}' is terminal (failed); cannot submit a gate response — Steps 's', 'clean' failed. ${purge}; to make the failed step runnable again: realm run resume ${runId} --from s`,
      `Run '${runId}' is terminal (abandoned); cannot submit a gate response — It was abandoned; no reason was given. To run the work again, start a new run; ${purge}.`,
    ]);
  });

  it('C171, W4-Y2: repeating the choice the question’s expiry recorded says it was settled by timeout, as the CLI does; a person’s recorded choice repeated still says already resolved', async () => {
    claim(
      'mcp/tools.md',
      'or, when the question\'s expiry recorded that choice, `the outcome matches your choice, but it was settled by timeout; your response was not recorded.` with `answer_recorded: false` and `outcome` carrying `by: { "kind": "timeout" }`.',
    );
    claim(
      'mcp/tools.md',
      "`ok` without `agent_action` when it repeats the choice its gate recorded: `Not recorded: the question on step '<step>' already had this answer — <c>, by \"<name>\" (as stated), through <door>, at <time>.`, or, when the question's expiry recorded that choice, `the outcome matches your choice, but it was settled by timeout; your response was not recorded.`",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('r21-exp', 'settle_default'));
    const runId = (await call('start_run', { workflow_id: 'r21-exp' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await passes(1_100);
    await call('advance_run', { run_id: runId });
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'approve',
    });
    // (a) red when the repeat reads as a person's recorded answer, or (decision C185) its fields do
    //     not say the expiry chose it; (b) prints it.
    const outcome = r['outcome'] as { choice?: string; by?: unknown } | undefined;
    expect([
      r['status'],
      'agent_action' in r,
      r['answer_recorded'],
      r['context_hint'],
      // #729 PR-0 (P-3, A-16; D-H): what decided the question is `outcome`, not `error_details`.
      { choice: outcome?.choice, by: outcome?.by },
      r['error_details'],
    ]).toEqual([
      'ok',
      false,
      false,
      'the outcome matches your choice, but it was settled by timeout; your response was not recorded.',
      { choice: 'approve', by: { kind: 'timeout' } },
      undefined,
    ]);
    const { call: c2, runId: done, gateId: g2 } = await endedRun();
    const human = await c2('submit_human_response', {
      run_id: done,
      gate_id: g2,
      choice: 'approve',
    });
    // #729 PR-6a (B7): a person's recorded choice repeated says whose answer stands.
    expect([human['context_hint'], 'answer_recorded' in human]).toEqual([
      // #625 A1b-1 (correction 1): on the ended run, then how it ended.
      `Not recorded: the question on step 'confirm' already had this answer — approve, through Realm's MCP answer tool, at ${givenAtOf(human)}. It completed.`,
      false,
    ]);
  });

  // #616 PR-2c c12 (LEFTOVERS-2c 34, 35, 40): the SQLite store's case — a stored run that cannot be
  // read back (its record and its rows disagree: store-sqlite run-rows.ts throws a plain Error, which
  // core's runReadError answers as ENGINE_STORE_FAILED naming its cause). The cells below run that
  // route with a store whose read throws a plain Error.
  const CANNOT_READ_MCP =
    'A run whose stored record the store cannot read back (its record and its rows disagree, after a change made outside Realm) is refused by `execute_step`, `submit_human_response`, `advance_run` and `get_run_state` with `ENGINE_STORE_FAILED`, naming the cause (`Failed to load run from store: <its message>`), as the library answers it;';
  it.each([
    ['execute_step', { command: 'a', params: {} }],
    ['submit_human_response', { gate_id: 'g', choice: 'x' }],
    ['advance_run', {}],
    ['get_run_state', {}],
  ] as const)(
    'C172: %s on an untyped failure — ENGINE_STORE_FAILED naming the cause',
    async (tool, args) => {
      claim('mcp/tools.md', CANNOT_READ_MCP);
      const { call, runStore } = await connect();
      runStore.get = async () => {
        throw new Error('the disk is gone');
      };
      const u = await call(tool, { run_id: 'broken', ...args });
      // (a) red when the tool answers ENGINE_INTERNAL; (b) prints it.
      expect([u['status'], u['error_code'], (u['errors'] as string[])[0]]).toEqual([
        'error',
        'ENGINE_STORE_FAILED',
        'Failed to load run from store: the disk is gone',
      ]);
    },
  );

  it.each([
    ['append_trace', { step_id: 'a', entries: [] }, 'ENGINE_INTERNAL'],
    ['abandon_run', {}, undefined],
  ] as const)(
    'C172 (outside #706’s files, reported): %s on an untyped failure — the bare message',
    async (tool, args, code) => {
      claim('mcp/tools.md', CANNOT_READ_MCP);
      claim(
        'mcp/tools.md',
        '`append_trace` refuses it with `ENGINE_INTERNAL`, and `abandon_run` with no code',
      );
      const { call, runStore } = await connect();
      runStore.get = async () => {
        throw new Error('the disk is gone');
      };
      const u = await call(tool, { run_id: 'broken', ...args });
      // (a) red when the untyped failure gains a code; (b) prints the replies.
      expect([u['status'], u['error_code']]).toEqual(['error', code]);
      expect((u['errors'] as string[])[0]).not.toMatch(/^Failed to load run from store/);
    },
  );
});

describe('#625 PR-2a, round 22 — C177, C178 over a real MCP client', () => {
  it.each(['completed', 'abandoned'] as const)(
    'C177, W3-1: abandon_run on a %s run — refused for a run that ended otherwise, the same reply again for an abandoned one',
    async (kind) => {
      claim(
        'mcp/tools.md',
        "A completed, aborted or failed run is refused with `STATE_RUN_TERMINAL` and `report_to_user`: `Run '<id>' is already terminal (<phase>); cannot abandon a finished run.` An abandoned run is not refused: the reply is the one [`abandon_run`](#abandon_run) gives, and its `note` begins `already abandoned (no change this call).`",
      );
      let call: Awaited<ReturnType<typeof connect>>['call'];
      let runId: string;
      if (kind === 'completed') {
        ({ call, runId } = await endedRun());
      } else {
        const h = await connect();
        call = h.call;
        await h.workflowStore.register(AGENT_THEN_AUTO);
        runId = (await call('start_run', { workflow_id: AGENT_THEN_AUTO.id }))['run_id'] as string;
        const first = await call('abandon_run', { run_id: runId });
        expect(first['run_phase'], 'fixture').toBe('abandoned');
      }
      const r = await call('abandon_run', { run_id: runId });
      // (a) red when an abandoned run is refused, or another ended run is not; (b) prints the reply.
      if (kind === 'completed') {
        expect([r['error_code'], r['agent_action'], (r['errors'] as string[])[0]]).toEqual([
          'STATE_RUN_TERMINAL',
          'report_to_user',
          `Run '${runId}' is already terminal (completed); cannot abandon a finished run.`,
        ]);
      } else {
        expect([r['_isError'], r['run_phase'], r['terminal_state']]).toEqual([
          false,
          'abandoned',
          true,
        ]);
        expect(String(r['note'])).toMatch(/^already abandoned \(no change this call\)\./);
      }
    },
  );

  it.each([
    ['this call carries the expiry out', false],
    ['an earlier advance_run carried it out', true],
  ] as const)(
    'C185 (walk c8, W4-a, b): the late answer that names the expiry’s choice (%s) — error_details with resolved_by, and what the run owes, as the other choice’s refusal has them',
    async (_case, earlier) => {
      claim(
        'mcp/tools.md',
        'For a gate that settles its default choice, the reply has `answer_recorded: false`, the guards that the expiry\'s write decided, a `context_hint` that is the expiry\'s sentence, `expiry` — the receipt: when the question\'s time was up (`expired_at`), how long before this call (`overdue.ms`, in milliseconds), and that this call carried it out — and `outcome`, the choice the expiry recorded with `by: { "kind": "timeout" }`; the line in `warnings` says that lag too.',
      );
      claim(
        'mcp/tools.md',
        "When one of those guards ended the run, the guard's sentence follows it; when the run goes on, what the run owes follows it, as above.",
      );
      claim(
        'mcp/tools.md',
        'An answer that names the choice the expiry recorded gets the `status: ok` reply above, its `outcome` and what the run owes included. Neither has the expiry line in `warnings`, nor `expiry`; that call printed it.',
      );
      const { call, workflowStore, runStore } = await connect();
      const id = `r23-same-${earlier ? 'earlier' : 'this'}`;
      await workflowStore.register({
        id,
        name: id,
        version: 1,
        schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
        steps: {
          confirm: {
            description: 'Confirm.',
            execution: 'auto',
            trust: 'human_confirmed',
            depends_on: [],
            gate: {
              choices: ['approve', 'reject'],
              timeout_seconds: 1,
              on_expiry: 'settle_default',
              default_choice: 'approve',
            },
          },
          write: { description: 'Write.', execution: 'agent', depends_on: ['confirm'] },
        },
      } as WorkflowDefinition);
      const runId = (await call('start_run', { workflow_id: id }))['run_id'] as string;
      const { gate_id: gateId, expires_at: expiresAt } = (await runStore.get(runId)).record
        .pending_gate!;
      await passes(1_100);
      if (earlier) await call('advance_run', { run_id: runId });
      const r = await call('submit_human_response', {
        run_id: runId,
        gate_id: gateId,
        choice: 'approve',
      });
      const expiryLine = `gate '${gateId}' on 'confirm' had expired <lag> before this call (deadline <instant>) — this submit_human_response call first carried out its declared settle_default: the default choice 'approve' was recorded (enacted_via: submit_human_response).`;
      // (a) red when the same-choice reply does not say the timeout decided it, its hint stops before
      //     what the run owes, or the expiry line or receipt is in the wrong reply; (b) prints the
      //     reply's fields.
      const outcome = r['outcome'] as { choice?: string; by?: unknown } | undefined;
      const expiry = r['expiry'] as { expired_at?: string; overdue?: { ms?: unknown } } | undefined;
      expect({
        status: r['status'],
        recorded: r['answer_recorded'],
        details: r['error_details'],
        outcome: { choice: outcome?.choice, by: outcome?.by },
        expiry: expiry === undefined ? undefined : [expiry.expired_at, typeof expiry.overdue?.ms],
        hint: r['context_hint'],
        next: next(r),
        expiryLine: ((lagless(r['warnings']) as string[]) ?? []).includes(expiryLine),
      }).toEqual({
        status: 'ok',
        recorded: false,
        // #729 PR-0 (T-2, D-G/D-H): no `error_details` on this ok reply; the timeout's choice is
        // `outcome`; F1: the answer that found the expired question open carries the receipt (when
        // its time was up, how late, by this call); the answer after an earlier call carried the
        // expiry out finds no such question and carries none.
        details: undefined,
        outcome: { choice: 'approve', by: { kind: 'timeout' } },
        expiry: earlier ? undefined : [expiresAt, 'number'],
        hint: "the outcome matches your choice, but it was settled by timeout; your response was not recorded. Ready for the agent: 'write'.",
        next: ['execute_step:write'],
        expiryLine: !earlier,
      });
    },
  );

  it('C185: tools.md’s `expiry` and `outcome` rows and its late same-choice example (the guard ends the run) are the reply, field by field', async () => {
    claim(
      'mcp/tools.md',
      "A late answer's expiry and the choice it recorded are in `expiry` and `outcome` (added after version 0.47.0, which carried `expired_at`, `overdue_ms`, the recorded choice and `resolved_by` here).",
    );
    const page = readFileSync(join(DOCS, 'mcp/tools.md'), 'utf8');
    const blocks = page.split(/^```[a-z]*\n/m).filter((_, i) => i % 2 === 1);
    const example = JSON.parse(
      blocks
        .find((b) => b.includes('"the outcome matches your choice'))!
        .replace(/\n```[\s\S]*$/, ''),
    ) as Reply;
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register({
      id: 'r23-example',
      name: 'r23-example',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        approve: {
          description: 'Approve.',
          execution: 'auto',
          trust: 'human_confirmed',
          depends_on: [],
          gate: {
            choices: ['ship', 'hold'],
            timeout_seconds: 1,
            on_expiry: 'settle_default',
            default_choice: 'hold',
          },
        },
        only_if_shipping: {
          description: 'Ship only when approved.',
          execution: 'guard',
          depends_on: ['approve'],
          abort_unless: ["approve.choice == 'ship'"],
          abort_message: 'The order was held.',
        },
        ship: { description: 'Ship.', execution: 'agent', depends_on: ['only_if_shipping'] },
      },
    } as WorkflowDefinition);
    const runId = (await call('start_run', { workflow_id: 'r23-example' }))['run_id'] as string;
    const { gate_id: gateId, expires_at: expiresAt } = (await runStore.get(runId)).record
      .pending_gate!;
    await passes(1_100);
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'hold',
    });
    // F1: the reply's time facts are this run's — the question's own `expires_at`, a lag in
    // milliseconds, the outcome's moment, and the warning's lag written from it; then the page's
    // values stand in for them. #729 PR-0 (T-2, P-3): they are `expiry` and `outcome`.
    type Receipt = { gate_id: string; expired_at: string; overdue: { ms: number } };
    const got = r['expiry'] as Receipt;
    const shown = example['expiry'] as Receipt;
    const gotAt = String((r['outcome'] as { at?: string }).at);
    const shownAt = String((example['outcome'] as { at?: string }).at);
    const lagOf = (w: unknown) => /had expired (.+?) before this call/.exec(String(w))?.[1];
    // (a) red when the receipt's `expired_at` is not the question's, its lag is missing, or the
    //     warning's lag is not the receipt's written by the one formatter; (b) prints the three.
    expect({
      expired_at: got.expired_at,
      lag: lagOf((r['warnings'] as string[])[0]),
    }).toEqual({
      expired_at: expiresAt,
      lag: typeof got.overdue.ms === 'number' ? formatDuration(got.overdue.ms) : '<none>',
    });
    const ids = (v: unknown) =>
      JSON.parse(
        JSON.stringify(v)
          .split(runId)
          .join(String(example['run_id']))
          .split(gateId)
          .join(shown.gate_id)
          .split(got.expired_at)
          .join(shown.expired_at)
          // #715 (b) (D6-72 (c)): the warning's deadline, to the second.
          .split(zOf(got.expired_at))
          .join(zOf(shown.expired_at))
          .split(gotAt)
          .join(shownAt)
          .replace(`"overdue":{"ms":${got.overdue.ms}}`, `"overdue":{"ms":${shown.overdue.ms}}`)
          .replace(
            `had expired ${String(lagOf((r['warnings'] as string[])[0]))} before this call`,
            `had expired ${String(lagOf((example['warnings'] as string[])[0]))} before this call`,
          ),
      ) as unknown;
    const fields = [
      'command',
      'status',
      'context_hint',
      'run_phase',
      'guards',
      'ended_by',
      'answer_recorded',
      'outcome',
      'expiry',
    ] as const;
    // (a) red when the reply and the page's example differ in any field the example shows (the
    //     expiry line is compared as the example's first warning); (b) prints both.
    expect({
      ...Object.fromEntries(fields.map((f) => [f, ids(r[f])])),
      warning: ids((r['warnings'] as string[])[0]),
    }).toEqual({
      ...Object.fromEntries(fields.map((f) => [f, example[f]])),
      warning: (example['warnings'] as string[])[0],
    });
  });

  /** The triage workflow of tools.md's examples: `classify`, then `draft`, whose answer opens a gate. */
  const TRIAGE = [
    'id: triage',
    'name: triage',
    'version: 1',
    'steps:',
    '  classify:',
    '    description: Classify.',
    '    execution: agent',
    '  draft:',
    '    description: Draft.',
    '    execution: agent',
    '    depends_on: [classify]',
    '    trust: human_confirmed',
    '    gate:',
    '      choices: [send, discard]',
    '',
  ].join('\n');

  /** The run of TRIAGE at its gate: the reply that opened it, and the ids the page stands in for. */
  async function triageAtGate() {
    const conn = await connect();
    await conn.workflowStore.register(loadWorkflowFromString(TRIAGE));
    const runId = (
      await conn.call('start_run', { workflow_id: 'triage', params: { ticket: 101 } })
    )['run_id'] as string;
    await conn.call('execute_step', { run_id: runId, command: 'classify', params: {} });
    const opened = await conn.call('execute_step', {
      run_id: runId,
      command: 'draft',
      params: { reply: 'We have refunded the charge.' },
    });
    const gateId = (opened['gate'] as { gate_id: string }).gate_id;
    return { ...conn, runId, gateId, opened };
  }

  it('#729 PR-0 correction (C1): tools.md\'s "A step with a gate" example is the opening reply, field by field — the hint says the pause only; the token rides the answer instruction alone', async () => {
    claim(
      'mcp/tools.md',
      `"context_hint": "Run is paused at gate '00bb04f5-1bb7-4f38-91c5-14cdb17b3f0e'.",`,
    );
    const page = readFileSync(join(DOCS, 'mcp/tools.md'), 'utf8');
    const found = page
      .split(/^```[a-z]*\n/m)
      .filter((_, i) => i % 2 === 1)
      .filter(
        (b) => b.includes('"status": "confirm_required"') && b.includes('"step_name": "draft"'),
      );
    expect(found.length, 'the page has one "A step with a gate" example').toBe(1);
    const example = JSON.parse(found[0]!.replace(/\n```[\s\S]*$/, '')) as Reply;
    type Answer = { instruction: { params: Record<string, unknown> } };
    const shownToken = String(
      (example['next_actions'] as Answer[])[0]!.instruction.params['claim_token'],
    );
    const { runId, gateId, opened } = await triageAtGate();
    const token = (opened['next_actions'] as Answer[] | undefined)?.[0]?.instruction.params[
      'claim_token'
    ];
    // (a) red when the opening reply carries no token in its answer instruction; (b) prints a
    //     boolean, never the token.
    expect(
      typeof token === 'string' && token !== '',
      'the opening reply carries a claim token',
    ).toBe(true);
    // The run's ids and token replaced by the page's, so the comparison prints the page's stand-ins.
    const ids = (v: unknown): unknown =>
      v === undefined
        ? v
        : JSON.parse(
            JSON.stringify(v)
              .split(runId)
              .join('7da561ee-5987-497d-83a5-1eded6dc9b63')
              .split(gateId)
              .join('00bb04f5-1bb7-4f38-91c5-14cdb17b3f0e')
              .split(String(token))
              .join(shownToken),
          );
    const fields = ['command', 'status', 'context_hint', 'run_phase', 'next_actions', 'gate'];
    // (a) red when the reply and the page's example differ in any field the example shows — the
    //     hint naming the choices again, the token leaving the answer instruction or riding `gate`;
    //     (b) prints both, the run's ids and token put as the page's.
    expect(Object.fromEntries(fields.map((f) => [f, ids(opened[f])]))).toEqual(
      Object.fromEntries(fields.map((f) => [f, example[f]])),
    );
  });

  it('#729 PR-0 correction (C2): tools.md — the opening reply alone carries the claim token, in both forms of the answer instruction, with its sentence; with no token, neither', async () => {
    claim(
      'mcp/tools.md',
      "The reply that opens a gate carries the token of the claim that the opening call made on the gate's step, in both forms of the answer instruction, `instruction.params.claim_token` and `instruction.call_with.claim_token`, and the instruction's `human_readable` text says to pass it back.",
    );
    claim(
      'mcp/tools.md',
      'Up to version 0.47.0 it was also in `gate.claim_token`. When the store gave no token, the field and the sentence are left out. That reply is the only one that carries it. `get_run_state`, `realm run inspect` and every refusal leave it out.',
    );
    type Answer = {
      instruction: {
        tool: string;
        params: Record<string, unknown>;
        call_with: Record<string, unknown>;
      };
      human_readable: string;
    };
    const answerOf = (r: Record<string, unknown>) =>
      ((r['next_actions'] as Answer[] | undefined) ?? []).find(
        (n) => n.instruction?.tool === 'submit_human_response',
      );
    const SENTENCE = 'passing claim_token back unchanged';
    const { call, runId, opened } = await triageAtGate();
    const answer = answerOf(opened)!;
    const token = String(answer.instruction.params['claim_token']);
    const state = await call('get_run_state', { run_id: runId });
    const refused = await call('submit_human_response', {
      run_id: runId,
      gate_id: 'not-the-open-gate',
      choice: 'send',
    });
    expect(refused['status'], 'fixture: the answer naming another gate is refused').toBe('error');
    // (a) red when the token leaves either form of the opening reply's answer, its sentence goes,
    //     it rides `gate`, or get_run_state or a refusal carries it; (b) prints booleans only.
    //     `realm run inspect` is cost-view-disclosure-parity.test.ts's "the claim token is withheld".
    expect({
      params: 'claim_token' in answer.instruction.params,
      call_with: 'claim_token' in answer.instruction.call_with,
      sentence: answer.human_readable.includes(SENTENCE),
      gate: 'claim_token' in ((opened['gate'] as object | undefined) ?? {}),
      state: JSON.stringify(state).includes(token),
      refusal: JSON.stringify(refused).includes(token),
    }).toEqual({
      params: true,
      call_with: true,
      sentence: true,
      gate: false,
      state: false,
      refusal: false,
    });
    // When the store gave no token: the opening reply's answer way carries no proof, and the one
    // renderer leaves out both the field and the sentence.
    const h = await makeTempHome();
    handles.push(h);
    const store = h.stores.runStore;
    const def = loadWorkflowFromString(TRIAGE);
    const { record: run } = await store.create({
      workflowId: 'triage',
      workflowVersion: 1,
      params: {},
    });
    await executeStep(store, def, {
      runId: run.id,
      command: 'classify',
      input: {},
      dispatcher: async () => ({}),
    });
    const lib = await executeStep(store, def, {
      runId: run.id,
      command: 'draft',
      input: { reply: 'We have refunded the charge.' },
      dispatcher: async () => ({}),
    });
    const noToken = {
      ...lib,
      ways: lib.ways.map((w) => {
        if (w.verb !== 'respond') return w;
        const { proof: _proof, ...rest } = w;
        return rest;
      }),
    } as EngineReply;
    const shape = (r: EngineReply) => {
      const a = answerOf(renderReply(r, {}).envelope as Record<string, unknown>)!;
      return {
        params: 'claim_token' in a.instruction.params,
        call_with: 'claim_token' in a.instruction.call_with,
        sentence: a.human_readable.includes(SENTENCE),
      };
    };
    // (a) red when a reply with no token still prints the field or the sentence, or the control
    //     (the same reply with its token) loses them; (b) prints booleans only.
    expect({ withToken: shape(lib), noToken: shape(noToken) }).toEqual({
      withToken: { params: true, call_with: true, sentence: true },
      noToken: { params: false, call_with: false, sentence: false },
    });
  });

  it('#729 PR-0 correction (C2): tools.md — abandon_run at an open question: the first line is errors[0], the second context_hint, as the page shows them', async () => {
    claim(
      'mcp/tools.md',
      'The first line is `errors[0]`, the second `context_hint` (added after version 0.47.0, whose `errors[0]` carried both).',
    );
    const page = readFileSync(join(DOCS, 'mcp/tools.md'), 'utf8');
    const found = page
      .split(/^```[a-z]*\n/m)
      .filter((_, i) => i % 2 === 1)
      .filter((b) => b.includes('it cannot be abandoned while its question is open'));
    expect(found.length, 'the page has one block with the abandon refusal').toBe(1);
    const shown = found[0]!
      .replace(/\n```[\s\S]*$/, '')
      .split('\n')
      .filter((l) => l !== '');
    const { call, runId, gateId } = await triageAtGate();
    const r = await call('abandon_run', { run_id: runId });
    // The page shortens the ids to their first group and an ellipsis.
    const short = (t: unknown) =>
      String(t).split(runId).join('7da561ee-…').split(gateId).join('00bb04f5-…');
    // (a) red when errors[0] and context_hint are not the page's two lines (one carrying both, as
    //     0.47.0 did, or the answer missing from the hint); (b) prints both, the ids shortened.
    expect([short((r['errors'] as string[] | undefined)?.[0]), short(r['context_hint'])]).toEqual(
      shown,
    );
  });

  it('C178, W4-1: a different choice after an earlier call carried the expiry out is told the expiry chose — and outcome says the timeout (#729 PR-0); a person’s recorded choice says the answer', async () => {
    claim(
      'mcp/tools.md',
      "When an earlier call carried the expiry out, an answer that names another choice is refused with the same words and the same `outcome`, `by: { \"kind\": \"timeout\" }` included: `Gate '<gate>' was settled by timeout with choice '<c>' — your choice '<other>' was not recorded.` An answer that names the choice the expiry recorded gets the `status: ok` reply above, its `outcome` and what the run owes included. Neither has the expiry line in `warnings`, nor `expiry`; that call printed it. A choice a person recorded first is refused with `Not recorded: your choice '<other>'. The question on step '<step>' was already answered — <c>, …` (above), and its `outcome` says `by: { \"kind\": \"answer\", … }`.",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(gated('r22-exp', 'settle_default'));
    const runId = (await call('start_run', { workflow_id: 'r22-exp' }))['run_id'] as string;
    const gateId = (await runStore.get(runId)).record.pending_gate!.gate_id;
    await passes(1_100);
    await call('advance_run', { run_id: runId });
    const late = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'reject',
    });
    // (a) red when the refusal reads as a person's choice, or a program cannot tell from
    //     `outcome`; (b) prints the reply.
    const lateOutcome = late['outcome'] as { choice?: string; by?: unknown } | undefined;
    expect([
      late['error_code'],
      late['agent_action'],
      (late['errors'] as string[])[0],
      late['error_details'],
      { choice: lateOutcome?.choice, by: lateOutcome?.by },
      late['answer_recorded'],
      ((late['warnings'] as string[] | undefined) ?? []).some((w) => w.includes('had expired')),
      'expiry' in late,
    ]).toEqual([
      'STATE_BLOCKED',
      'report_to_user',
      `Gate '${gateId}' was settled by timeout with choice 'approve' — your choice 'reject' was not recorded.`,
      // Amendment 11: the moved facts leave `details`; what stays is the mint's own.
      { runId, gateId },
      { choice: 'approve', by: { kind: 'timeout' } },
      false,
      false,
      false,
    ]);
    const { call: c2, runId: done, gateId: g2 } = await endedRun();
    const person = await c2('submit_human_response', {
      run_id: done,
      gate_id: g2,
      choice: 'reject',
    });
    const personOutcome = person['outcome'] as
      { choice?: string; by?: { kind?: string } } | undefined;
    expect([
      (person['errors'] as string[])[0],
      person['error_details'],
      [personOutcome?.choice, personOutcome?.by?.kind],
    ]).toEqual([
      `Not recorded: your choice 'reject'. The question on step 'confirm' was already answered — approve, through Realm's MCP answer tool, at ${givenAtOf(person)}.`,
      { runId: done, gateId: g2 },
      ['approve', 'answer'],
    ]);
  });
});

describe('#625 PR-2a, round 28 — C205: the replies on the states C202 did not list, over a real MCP client', () => {
  const OTHER = { by: 'other@host', by_source: 'derived' as const, channel: 'advance' as const };
  const boom = () => {
    const registry = new ExtensionRegistry();
    registry.register('handler', 'boom', {
      id: 'boom',
      execute: async () => {
        throw new Error('it broke');
      },
    });
    return registry;
  };
  async function connectWith(registry: ExtensionRegistry) {
    const h = await makeTempHome();
    handles.push(h);
    const { runStore, workflowStore } = h.stores;
    const server = createRealmMcpServer({
      ...h.stores,
      // The gate-answers default (2026-11-14): the answer tool is listed under permitted only.
      gateAnswers: 'permitted',
      registry,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'docs-claims-625-c205', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
      const raw = (await client.callTool({ name, arguments: args })) as {
        content: Array<{ text: string }>;
      };
      return JSON.parse(raw.content[0]!.text) as Reply;
    };
    return { call, runStore, workflowStore };
  }

  it('advance_run on a run whose own step failed, and on the run once ended: the hint ends with the way back in', async () => {
    claim(
      'mcp/tools.md',
      "When an engine failure ended the run with a failed step `realm run resume` takes — this call's own step failed, or the run had ended before it — the `context_hint` ends with `To make the failed step runnable again: realm run resume <id> --from <step>`",
    );
    claim(
      'mcp/tools.md',
      '`ok` with `agent_action: "stop"` (added after version 0.50.0, which gave none): `Run \'<id>\' is already terminal (<phase>); nothing ran.`, then how the run ended (added after version 0.50.0), and for a run an engine failure ended with a failed step `realm run resume` takes, `To make the failed step runnable again: realm run resume <id> --from <step>` after it',
    );
    const { call, runStore, workflowStore } = await connectWith(boom());
    const def = loadWorkflowFromString(
      [
        'id: c205-adv',
        'name: c205-adv',
        'version: 1',
        'steps:',
        '  s:',
        '    description: S.',
        '    execution: auto',
        '    handler: boom',
        '',
      ].join('\n'),
    );
    await workflowStore.register(def);
    const { record: run } = await runStore.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    const first = await call('advance_run', { run_id: run.id });
    const second = await call('advance_run', { run_id: run.id });
    const offer = `To make the failed step runnable again: realm run resume ${run.id} --from s`;
    // (a) red when either reply lacks the way back in, or names another step; (b) prints both.
    expect([first['run_phase'], first['context_hint'], second['context_hint']]).toEqual([
      'failed',
      `Step 's' failed. Run is terminated. ${offer}`,
      // #625 A1b-1: on the run once ended, how it ended comes first.
      `Run '${run.id}' is already terminal (failed); nothing ran. Step 's' failed. ${offer}`,
    ]);
  });

  it("submit_human_response whose guard fails the run: the guard's sentence goes on with the way back in", async () => {
    claim(
      'mcp/tools.md',
      "On an answer's reply and `advance_run`'s, the second goes on with the way back in, the guard being a failed step `realm run resume` takes: `To make the failed step runnable again: realm run resume <id> --from <step>` (added after version 0.46.0)",
    );
    const { call, runStore, workflowStore } = await connectWith(new ExtensionRegistry());
    const def = loadWorkflowFromString(
      [
        'id: c205-guard',
        'name: c205-guard',
        'version: 1',
        'steps:',
        '  g:',
        '    description: G.',
        '    execution: auto',
        '    trust: human_confirmed',
        '  check:',
        '    description: Check.',
        '    execution: guard',
        '    depends_on: [g]',
        '    abort_unless: ["g.field == true"]',
        '',
      ].join('\n'),
    );
    await workflowStore.register(def);
    const { record: run } = await runStore.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    await call('advance_run', { run_id: run.id });
    const gateId = (await runStore.get(run.id)).record.pending_gate!.gate_id;
    const r = await call('submit_human_response', {
      run_id: run.id,
      gate_id: gateId,
      choice: 'approve',
    });
    // (a) red when the sentence loses the way back in or names another step; (b) prints it.
    expect([r['run_phase'], r['context_hint']]).toEqual([
      'failed',
      `Guard step 'check' failed with a resolution error. Run is terminated. To make the failed step runnable again: realm run resume ${run.id} --from check`,
    ]);
  });

  it('start_run that matches a run whose only step is held by another call: No step is ready, with the step and its state', async () => {
    claim(
      'mcp/tools.md',
      "`No step is ready.` only when none of these holds — `No step is ready: ` and each held step's state when a step is held by another call (one clause for each group of steps in the same state, the steps whose deadline passed first: `'<step>' was claimed and its deadline passed at <time>; no result is recorded for it. Tell the user: a person can free it.`, then, for a step not declared idempotent, `It is not declared idempotent, so running it again may repeat its effects.`; added after version 0.50.0).",
    );
    const { call, runStore, workflowStore } = await connectWith(new ExtensionRegistry());
    const def = loadWorkflowFromString(
      [
        'id: c205-match',
        'name: c205-match',
        'version: 1',
        'steps:',
        '  p:',
        '    description: P.',
        '    execution: auto',
        '  done:',
        '    description: Done.',
        '    execution: auto',
        '    depends_on: [p]',
        '',
      ].join('\n'),
    );
    await workflowStore.register(def);
    const { record: run } = await runStore.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
      idempotencyKey: 'c205-key',
    });
    await runStore.claimStep(run.id, 'p', def, OTHER);
    const deadline = (await runStore.get(run.id)).record.claims?.['p']?.deadline;
    const r = await call('start_run', { workflow_id: def.id, idempotency_key: 'c205-key' });
    // (a) red when the step in flight is not named with the wait; (b) prints the reply.
    expect([r['run_id'], r['context_hint']]).toEqual([
      run.id,
      `Matched existing run '${run.id}' (idempotent) in phase 'running'; no new run created. No step is ready: 'p' is held; its deadline is ahead (${deadline}). Wait for it. A person can free it, but if its program is still running, the step runs twice.`,
    ]);
  });

  it('submit_human_response that leaves only a step held by another call: No step is ready, with the step and its state', async () => {
    claim(
      'mcp/tools.md',
      "`No step is ready.` only when none of these holds — `No step is ready: ` and each held step's state when a step is held by another call (one clause for each group of steps in the same state, the steps whose deadline passed first: `'<step>' was claimed and its deadline passed at <time>; no result is recorded for it. Tell the user: a person can free it.`, then, for a step not declared idempotent, `It is not declared idempotent, so running it again may repeat its effects.`; added after version 0.50.0).",
    );
    const { call, runStore, workflowStore } = await connectWith(new ExtensionRegistry());
    const def = loadWorkflowFromString(
      [
        'id: c205-held',
        'name: c205-held',
        'version: 1',
        'steps:',
        '  g:',
        '    description: G.',
        '    execution: auto',
        '    trust: human_confirmed',
        '  p:',
        '    description: P.',
        '    execution: auto',
        '  done:',
        '    description: Done.',
        '    execution: auto',
        '    depends_on: [g, p]',
        '',
      ].join('\n'),
    );
    await workflowStore.register(def);
    const { record: run } = await runStore.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    await runStore.claimStep(run.id, 'p', def, OTHER);
    await call('advance_run', { run_id: run.id });
    const gateId = (await runStore.get(run.id)).record.pending_gate!.gate_id;
    const deadline = (await runStore.get(run.id)).record.claims?.['p']?.deadline;
    const r = await call('submit_human_response', {
      run_id: run.id,
      gate_id: gateId,
      choice: 'approve',
    });
    // (a) red when the step in flight is not named with the wait, or `next_actions` offers a call;
    //     (b) prints the reply.
    expect([r['status'], next(r), r['context_hint']]).toEqual([
      'ok',
      [],
      `Gate 'g' resolved with choice 'approve'. No step is ready: 'p' is held; its deadline is ahead (${deadline}). Wait for it. A person can free it, but if its program is still running, the step runs twice.`,
    ]);
  });
});

describe("#625 PR-2a, round 30 — C211 (the architect's addendum; walk c14 W2-2, W3-4): the ways back in on every tool's reply, over a real MCP client", () => {
  const RUN_STATE = 'mcp/run-state-and-health.md';
  const say = (page: string, sentence: string): void =>
    expect(
      flat(readFileSync(join(DOCS, page), 'utf8')),
      `${page} no longer says: ${sentence}`,
    ).toContain(flat(sentence));
  async function connectWith() {
    const registry = new ExtensionRegistry();
    registry.register('handler', 'boom', {
      id: 'boom',
      execute: async () => {
        throw new Error('it broke');
      },
    });
    registry.register('handler', 'quick', { id: 'quick', execute: async () => ({ data: {} }) });
    const h = await makeTempHome();
    handles.push(h);
    const { runStore, workflowStore } = h.stores;
    const server = createRealmMcpServer({
      ...h.stores,
      // The gate-answers default (2026-11-14): the answer tool is listed under permitted only.
      gateAnswers: 'permitted',
      registry,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'docs-claims-625-c211', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
      const raw = (await client.callTool({ name, arguments: args })) as {
        content: Array<{ text: string }>;
      };
      return JSON.parse(raw.content[0]!.text) as Reply;
    };
    return { call, runStore, workflowStore };
  }
  const steps = (id: string, lines: string[]): WorkflowDefinition =>
    loadWorkflowFromString(
      ['id: ' + id, 'name: ' + id, 'version: 1', 'steps:', ...lines, ''].join('\n'),
    );
  const auto = (n: string, h: string, deps: string[] = []) => [
    `  ${n}:`,
    `    description: ${n}.`,
    '    execution: auto',
    `    handler: ${h}`,
    ...(deps.length > 0 ? [`    depends_on: [${deps.join(', ')}]`] : []),
  ];
  const offer = (id: string, step: string) =>
    ` To make the failed step runnable again: realm run resume ${id} --from ${step}`;
  const cleanupSentence = (id: string) =>
    ` Cleanup step left pending: 'tidy' — 'realm run drain ${id} --force' runs it with code that has its handler.`;
  const tidy = [
    '  tidy:',
    '    description: Tidy.',
    '    execution: finalizer',
    '    handler: missing_fin',
    '    on_outcome: always',
  ];

  it('start_run, execute_step: a reply on a run that ended — own step failed, a chained step failed, the run had ended, a key that matched it — ends with the way back in', async () => {
    say(
      'mcp/tools.md',
      "A reply of `execute_step`, `start_run` or `advance_run` on a run that ended — this call's own step failed, or the run had ended before it — ends with the ways back in: for a run an engine failure ended with a failed step `realm run resume` takes, `To make the failed step runnable again: realm run resume <id> --from <step>`;",
    );
    say(
      'mcp/tools.md',
      "; and for cleanup steps the ending left `pending`, ` Cleanup step left pending: '<name>' — 'realm run drain <id> --force' runs it with code that has its handler.` (while another drainer's lease on it has not passed: ` Cleanup step left pending: '<name>' — held by another drainer's lease until <time> (realm cannot tell whether it is still running) — after <time>, 'realm run drain <id> --force' runs it with code that has its handler.`, added after version 0.46.0), which comes before the resume command, so that the command ends the hint;",
    );
    say(
      'mcp/tools.md',
      '`ok` with `agent_action: "stop"`: `Run \'<id>\' is already terminal (<phase>); no steps executed.`, then how the run ended (added after version 0.50.0), and for a run an engine failure ended with a failed step `realm run resume` takes, `To make the failed step runnable again: realm run resume <id> --from <step>` after it',
    );
    const { call, runStore, workflowStore } = await connectWith();
    await workflowStore.register(
      steps('c211-start', [...auto('s', 'boom'), ...auto('done', 'quick', ['s'])]),
    );
    const started = await call('start_run', { workflow_id: 'c211-start', idempotency_key: 'k1' });
    const sid = started['run_id'] as string;
    const ended = await call('execute_step', { run_id: sid, command: 'done', params: {} });
    const matched = await call('start_run', { workflow_id: 'c211-start', idempotency_key: 'k1' });
    await workflowStore.register(
      steps('c211-exec', [
        '  a:',
        '    description: A.',
        '    execution: agent',
        ...auto('s', 'boom', ['a']),
      ]),
    );
    const { record: chained } = await runStore.create({
      workflowId: 'c211-exec',
      workflowVersion: 1,
      params: {},
    });
    const viaChain = await call('execute_step', { run_id: chained.id, command: 'a', params: {} });
    await workflowStore.register(steps('c211-own', [...auto('s', 'boom')]));
    const { record: own } = await runStore.create({
      workflowId: 'c211-own',
      workflowVersion: 1,
      params: {},
    });
    // #729 (the Q3 unit, E2 (a)): `s` is the engine's step — the call whose own step fails is the one
    // that runs it, `advance_run` (an agent's execute_step naming it is refused, q3-729.test.ts).
    const viaOwn = await call('advance_run', { run_id: own.id });
    // (a) red when a reply on the ended run lacks the way back in; (b) prints the hints.
    expect([
      started['context_hint'],
      ended['context_hint'],
      matched['context_hint'],
      viaChain['context_hint'],
      viaOwn['context_hint'],
    ]).toEqual([
      // #625 A1a: start_run's and the chain's replies open with the caller's own act.
      `Run '${sid}' created for workflow 'c211-start'. Step 's' failed. Run is terminated.${offer(sid, 's')}`,
      // #625 A1b-1: a run that had ended before the call says how it ended first.
      `Run '${sid}' is already terminal (failed); no steps executed. Step 's' failed.${offer(sid, 's')}`,
      `Matched existing run '${sid}' (idempotent) in phase 'failed'; no new run created. Step 's' failed.${offer(sid, 's')}`,
      `Step 'a' completed. Step 's' failed. Run is terminated.${offer(chained.id, 's')}`,
      `Step 's' failed. Run is terminated.${offer(own.id, 's')}`,
    ]);
  });

  it('advance_run and submit_human_response: an ending that left a cleanup step pending ends with the command that runs it', async () => {
    const { call, runStore, workflowStore } = await connectWith();
    await workflowStore.register(steps('c211-p', [...auto('a', 'quick'), ...tidy]));
    const { record: run } = await runStore.create({
      workflowId: 'c211-p',
      workflowVersion: 1,
      params: {},
    });
    const advanced = await call('advance_run', { run_id: run.id });
    const again = await call('advance_run', { run_id: run.id });
    await workflowStore.register(
      steps('c211-p-answer', [
        '  g:',
        '    description: G.',
        '    execution: auto',
        '    trust: human_confirmed',
        '    gate:',
        '      choices: [ship, hold]',
        '  check:',
        '    description: Check.',
        '    execution: guard',
        '    depends_on: [g]',
        `    abort_unless: ["g.choice == 'ship'"]`,
        ...tidy,
      ]),
    );
    const { record: q } = await runStore.create({
      workflowId: 'c211-p-answer',
      workflowVersion: 1,
      params: {},
    });
    await call('advance_run', { run_id: q.id });
    const gate = (await runStore.get(q.id)).record.pending_gate!.gate_id;
    const answered = await call('submit_human_response', {
      run_id: q.id,
      gate_id: gate,
      choice: 'hold',
    });
    // (a) red when a reply on the ended run does not name the command; (b) prints the hints.
    expect([advanced['context_hint'], again['context_hint'], answered['context_hint']]).toEqual([
      `Run completed (phase: 'completed'). Call get_run_state with run_id '${run.id}' to retrieve the full evidence record.${cleanupSentence(run.id)}`,
      // #625 A1b-1: the run had ended before the call — how it ended, then the cleanup step.
      `Run '${run.id}' is already terminal (completed); nothing ran. It completed.${cleanupSentence(run.id)}`,
      `Guard step 'check' aborted the run.${cleanupSentence(q.id)}`,
    ]);
  });

  it("submit_human_response: a late answer whose expiry's default made a guard fail the run ends with the way back in", async () => {
    say(
      'mcp/tools.md',
      "`submit_human_response`'s reply on an answer that ended the run ends with the same sentences, a late answer whose expiry's guard failed the run included (added after version 0.46.0).",
    );
    const { call, runStore, workflowStore } = await connectWith();
    await workflowStore.register(
      steps('c211-late', [
        '  g:',
        '    description: G.',
        '    execution: auto',
        '    trust: human_confirmed',
        '    gate:',
        '      choices: [ship, hold]',
        '      timeout_seconds: 60',
        '      on_expiry: settle_default',
        '      default_choice: hold',
        '  check:',
        '    description: Check.',
        '    execution: guard',
        '    depends_on: [g]',
        '    abort_unless: ["g.x == 1"]',
      ]),
    );
    const { record: run } = await runStore.create({
      workflowId: 'c211-late',
      workflowVersion: 1,
      params: {},
    });
    await call('advance_run', { run_id: run.id });
    const { record: r } = await runStore.get(run.id);
    await runStore.update({
      ...r,
      pending_gate: { ...r.pending_gate!, expires_at: new Date(Date.now() - 60_000).toISOString() },
    });
    const late = await call('submit_human_response', {
      run_id: run.id,
      gate_id: r.pending_gate!.gate_id,
      choice: 'ship',
    });
    // (a) red when the late reply lacks the way back in; (b) prints the hint.
    expect([late['answer_recorded'], late['context_hint']]).toEqual([
      false,
      `Gate '${r.pending_gate!.gate_id}' was settled by timeout with choice 'hold' — your choice 'ship' was not recorded. Guard step 'check' failed with a resolution error. Run is terminated.${offer(run.id, 'check')}`,
    ]);
  });

  it('get_run_state: resumable, cleanup_pending and waiting_on_answer; advance_run at the question names the step it holds', async () => {
    say(
      'mcp/tools.md',
      "The run's state, as for a run that goes on, with `terminal_state: true` and empty `next_actions`. `resumable` names, for a run an engine failure ended, the failed steps `realm run resume` takes and its command (never for an abandoned run: its `terminal_reason` and `sealed_by_arm` say how it ended), and `cleanup_pending` the cleanup steps left `pending` and the command that runs them (added after version 0.46.0).",
    );
    say(
      RUN_STATE,
      '| `waiting_on_answer` | A question is open and steps wait for its answer | Those steps: ready by what they depend on, held while the question is open; they go on after the answer. Added after version 0.46.0. |',
    );
    say(
      RUN_STATE,
      '| `resumable` | An engine failure ended the run (`failed`) with a failed step `realm run resume` takes | `steps`, those steps (never a cleanup step) — at most ten, then `steps_more`, how many more — and `command`, `realm run resume <id> --from <step>`, its `<one of: …>` naming at most ten, then how many more (both added after version 0.48.0). Never for an abandoned run: resuming it would erase its ending and its reason, which `terminal_reason` and `sealed_by_arm` give. Added after version 0.46.0. |',
    );
    say(
      RUN_STATE,
      "| `cleanup_pending` | The run ended with cleanup steps left `pending` | `steps`, those steps in the order the engine runs them, and `command`, `realm run drain <id> --force`, which runs them with code that has their handlers. Added after version 0.46.0. `held_until`, while another drainer's lease on one of them has not passed: the time it passes — the command runs nothing before then, and realm cannot tell whether that drainer is still running (added after version 0.46.0). |",
    );
    say(
      'mcp/tools.md',
      "When steps wait for its answer, it names them before the full stop: `— answer it with submit_human_response; '<step>' waits for its answer.` (added after version 0.46.0).",
    );
    const { call, runStore, workflowStore } = await connectWith();
    await workflowStore.register(steps('c211-r', [...auto('s', 'boom'), ...tidy]));
    const { record: failed } = await runStore.create({
      workflowId: 'c211-r',
      workflowVersion: 1,
      params: {},
    });
    await call('advance_run', { run_id: failed.id });
    const failedState = await call('get_run_state', { run_id: failed.id });
    await workflowStore.register(
      steps('c211-w', [
        '  g0:',
        '    description: G0.',
        '    execution: auto',
        '    trust: human_confirmed',
        '    gate:',
        '      choices: [go, stop]',
        '  q:',
        '    description: Q.',
        '    execution: auto',
        '    trust: human_confirmed',
        '    depends_on: [g0]',
        '    gate:',
        '      choices: [yes, no]',
        ...auto('z', 'quick', ['g0']),
      ]),
    );
    const { record: w } = await runStore.create({
      workflowId: 'c211-w',
      workflowVersion: 1,
      params: {},
    });
    await call('advance_run', { run_id: w.id });
    await call('submit_human_response', {
      run_id: w.id,
      gate_id: (await runStore.get(w.id)).record.pending_gate!.gate_id,
      choice: 'go',
    });
    await call('advance_run', { run_id: w.id });
    const atQuestion = await call('advance_run', { run_id: w.id });
    const waitingState = await call('get_run_state', { run_id: w.id });
    // (a) red when a field is missing or says more than the record; (b) prints them.
    expect({
      resumable: failedState['resumable'],
      cleanup: failedState['cleanup_pending'],
      waiting: waitingState['waiting_on_answer'],
      hint: atQuestion['context_hint'],
    }).toEqual({
      resumable: { steps: ['s'], command: `realm run resume ${failed.id} --from s` },
      cleanup: { steps: ['tidy'], command: `realm run drain ${failed.id} --force` },
      waiting: ['z'],
      hint: `Run '${w.id}': nothing ran. Waiting on the question on step 'q' (choices: yes, no) — answer it with submit_human_response; 'z' waits for its answer.`,
    });
  });
});

// issue #729 (the Q3 unit, D1, D4, D8): tools.md's sentences about an `auto` step called by name —
// each quoted, and the behaviour it states run over a real MCP client.
describe('#729 Q3 — tools.md: an automatic step called by name is the engine’s', () => {
  const q3 = (id: string, extra: WorkflowDefinition['steps']): WorkflowDefinition =>
    ({
      id,
      name: id,
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { a: { description: 'A.', execution: 'agent', depends_on: [] }, ...extra },
    }) as WorkflowDefinition;
  /** A run with the agent step `a` answered through the library (no chain): what follows waits. */
  async function answered(
    c: Awaited<ReturnType<typeof connect>>,
    d: WorkflowDefinition,
  ): Promise<string> {
    await c.workflowStore.register(d);
    const { record: run } = await c.runStore.create({
      workflowId: d.id,
      workflowVersion: 1,
      params: {},
    });
    await executeStep(c.runStore, d, {
      runId: run.id,
      command: 'a',
      input: {},
      dispatcher: async () => ({ fromA: 1 }),
    });
    return run.id;
  }

  it('D1: an auto step the engine could run, called by name — blocked, the engine’s sentence, what it owes and advance_run; advance_run runs it with the engine’s input', async () => {
    claim(
      'mcp/tools.md',
      "An `auto` step called by name that the engine could run — nothing refuses it before its claim — is not run on your call: the reply is `blocked`, `context_hint` begins `Step '<step>' cannot be called now: it is an automatic step: the engine runs it when it is owed.` and goes on to what the engine owes and the call to make (`Owed to the engine: … — call advance_run; …`), `next_actions` holds `advance_run` and `agent_action` is `resolve_precondition`.",
    );
    claim(
      'mcp/tools.md',
      "`advance_run` runs the step with the engine's input — what its `input_map` builds; else the run's params (a step with no `depends_on`) or an empty input (a step with `depends_on`) — never with your `params`. Added after version 0.47.0, which ran the step with your `params` as its input.",
    );
    const c = await connect();
    const runId = await answered(
      c,
      q3('q3-d1', { b: { description: 'B.', execution: 'auto', depends_on: ['a'] } }),
    );
    const r = await c.call('execute_step', {
      run_id: runId,
      command: 'b',
      params: { mine: 'AGENT' },
    });
    await c.call('advance_run', { run_id: runId });
    const { record: after } = await c.runStore.get(runId);
    const b = after.evidence.find((e) => e.step_id === 'b');
    // (a) red when the step runs on the call, the hint or routing differ, or advance_run runs it on
    //     the caller's params; (b) prints the fields and whether the params reached the record.
    expect({
      status: r['status'],
      hint: r['context_hint'],
      next: next(r),
      action: r['agent_action'],
      ran: after.completed_steps.includes('b'),
      source: b?.output_source,
      params: JSON.stringify(after.evidence).includes('AGENT'),
    }).toEqual({
      status: 'blocked',
      hint: "Step 'b' cannot be called now: it is an automatic step: the engine runs it when it is owed. Owed to the engine: 'b' — call advance_run.",
      next: ['advance_run:'],
      action: 'resolve_precondition',
      ran: true,
      source: 'dependency',
      params: false,
    });
    // A handler step WITH `depends_on` (#729 Q3 correction 1, C6): the engine gives it an EMPTY
    // input — not its dependency's output, never the caller's params.
    const seen: Array<Record<string, unknown>> = [];
    const registry = new ExtensionRegistry();
    registry.register('handler', 'h', {
      id: 'h',
      execute: async (input: { params: Record<string, unknown> }) => {
        seen.push(input.params);
        return { data: { ok: true } };
      },
    } as never);
    const ch = await connect(registry);
    const handlerRun = await answered(
      ch,
      q3('q3-d1-u', {
        u: { description: 'U.', execution: 'auto', depends_on: ['a'], handler: 'h' },
      }),
    );
    await ch.call('execute_step', { run_id: handlerRun, command: 'u', params: { mine: 'AGENT' } });
    await ch.call('advance_run', { run_id: handlerRun });
    // (a) red when the handler receives its dependency's output or the caller's params; (b) prints
    //     the input's key names and whether the step completed.
    expect({
      inputKeys: seen.map((p) => Object.keys(p)),
      ran: (await ch.runStore.get(handlerRun)).record.completed_steps.includes('u'),
    }).toEqual({ inputKeys: [[]], ran: true });
  });

  // pre-Q3c1 title: 'D1: an auto step this server cannot run, called by name — nothing to call,
  // report_to_user, the capability words; nothing claimed, no capability block recorded'
  it('D1: an auto step this server cannot run, called by name — the capability words, nothing claimed, no capability block; next_actions names what else can be called (an agent step, advance_run), else nothing and report_to_user', async () => {
    claim(
      'mcp/tools.md',
      "When this server cannot run the step (its handler or adapter is not loaded here), the hint carries `'<step>' cannot run here (capability): …` (with two or more steps that cannot run here, the one sentence that counts them, as `start_run`'s hint gives it: `<N> steps cannot run here (capability): …`; added after version 0.48.0), nothing is claimed and no capability block is recorded by your call; `next_actions` names what else can be called — an agent step that is ready, or `advance_run` when the engine owes a step it can run — and is empty, with `agent_action: report_to_user`, when nothing can be.",
    );
    const c = await connect();
    const runId = await answered(
      c,
      q3('q3-d1-k', {
        k: { description: 'K.', execution: 'auto', depends_on: ['a'], handler: 'missing' },
      }),
    );
    const { record: before } = await c.runStore.get(runId);
    const r = await c.call('execute_step', { run_id: runId, command: 'k', params: {} });
    const { record: after } = await c.runStore.get(runId);
    // (a) red when the call claims the step or records the block, or names a call; (b) prints them.
    expect({
      next: next(r),
      action: r['agent_action'],
      ends: String(r['context_hint']).includes("'k' cannot run here (capability): "),
      written: [after.version === before.version, Object.keys(after.capability_blocks ?? {})],
    }).toEqual({ next: [], action: 'report_to_user', ends: true, written: [true, []] });
    // Beside a ready agent step, and beside an owed step the engine can run (#729 Q3 correction 1,
    // C4; the audit's probe2): next_actions names the call, the routing leads on, and the hint still
    // ends with the capability words.
    const besideAgent = await answered(
      c,
      q3('q3-d1-k-agent', {
        k: { description: 'K.', execution: 'auto', depends_on: ['a'], handler: 'missing' },
        second: { description: 'Second.', execution: 'agent', depends_on: ['a'] },
      }),
    );
    const ra = await c.call('execute_step', { run_id: besideAgent, command: 'k', params: {} });
    const besideOwed = await answered(
      c,
      q3('q3-d1-k-owed', {
        k: { description: 'K.', execution: 'auto', depends_on: ['a'], handler: 'missing' },
        u: { description: 'U.', execution: 'auto', depends_on: ['a'] },
      }),
    );
    const ro = await c.call('execute_step', { run_id: besideOwed, command: 'k', params: {} });
    // (a) red when either reply names nothing to call or routes to report_to_user, or its hint drops
    //     the step it can call or the capability words; (b) prints the calls, actions and hints.
    expect({
      agent: [
        next(ra),
        ra['agent_action'],
        String(ra['context_hint']).includes("'second'"),
        String(ra['context_hint']).includes("'k' cannot run here (capability): "),
      ],
      owed: [
        next(ro),
        ro['agent_action'],
        String(ro['context_hint']).includes(
          "Owed to the engine: 'u' — call advance_run. 'k' cannot run here (capability): ",
        ),
      ],
    }).toEqual({
      agent: [['execute_step:second'], 'resolve_precondition', true, true],
      owed: [['advance_run:'], 'resolve_precondition', true],
    });
  });

  it("D4: execute_step submits the assistant's answer to an agent step", async () => {
    claim(
      'mcp/tools.md',
      "| [`execute_step`](#execute_step)                   | Submits the assistant's answer to an agent step.",
    );
    const c = await connect();
    const d = q3('q3-d4', { b: { description: 'B.', execution: 'auto', depends_on: [] } });
    await c.workflowStore.register(d);
    const batch = await c.call('start_run_batch', { workflow_id: d.id, items: [{ params: {} }] });
    const runId = (batch['started'] as Array<{ run_id: string }>)[0]!.run_id;
    const answer = await c.call('execute_step', {
      run_id: runId,
      command: 'a',
      params: { said: 1 },
    });
    const fresh = (await c.call('start_run_batch', { workflow_id: d.id, items: [{ params: {} }] }))[
      'started'
    ] as Array<{ run_id: string }>;
    const engineStep = await c.call('execute_step', {
      run_id: fresh[0]!.run_id,
      command: 'b',
      params: {},
    });
    // (a) red when an agent step's answer is not recorded, or an engine step is run by it; (b)
    //     prints the statuses and what completed.
    expect({
      answer: [
        answer['status'],
        (await c.runStore.get(runId)).record.completed_steps.includes('a'),
      ],
      engineStep: engineStep['status'],
    }).toEqual({ answer: ['ok', true], engineStep: 'blocked' });
  });

  it('D8: a batch run waits for its first call — execute_step on an agent step, advance_run on an auto step that is ready', async () => {
    claim(
      'mcp/tools.md',
      'each run waits for its first call — `execute_step` on an agent step, `advance_run` on an `auto` step that is ready — or for a driver.',
    );
    const c = await connect();
    const autoFirst: WorkflowDefinition = {
      id: 'q3-d8',
      name: 'q3-d8',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { s: { description: 'S.', execution: 'auto', depends_on: [] } },
    } as WorkflowDefinition;
    await c.workflowStore.register(autoFirst);
    const agentFirst = q3('q3-d8-agent', {});
    await c.workflowStore.register(agentFirst);
    const batch = await c.call('start_run_batch', {
      workflow_id: autoFirst.id,
      items: [{ params: {} }],
    });
    const entry = (batch['started'] as Reply[])[0]!;
    const runId = entry['run_id'] as string;
    const named = await c.call('execute_step', { run_id: runId, command: 's', params: {} });
    await c.call('advance_run', { run_id: runId });
    const agentBatch = await c.call('start_run_batch', {
      workflow_id: agentFirst.id,
      items: [{ params: {} }],
    });
    // (a) red when the batch run's first call is not advance_run for a ready auto step (or
    //     execute_step for an agent step), execute_step runs the auto step, or advance_run does not;
    //     (b) prints the calls named, the status and what ran.
    expect({
      first: next(entry),
      named: named['status'],
      ran: (await c.runStore.get(runId)).record.completed_steps,
      agentFirst: next((agentBatch['started'] as Reply[])[0]!),
    }).toEqual({
      first: ['advance_run:'],
      named: 'blocked',
      ran: ['s'],
      agentFirst: ['execute_step:a'],
    });
  });
});
