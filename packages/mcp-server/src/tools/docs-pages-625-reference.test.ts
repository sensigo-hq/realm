// docs-pages-625-reference.test.ts — issue #625 PR-2a, decision C174 (round 22), lane F: the rows of
// `docs/reference/mcp/tools.md` that #625 PR-2a adds or changes and that no cell quoted yet. Each
// cell quotes its sentence or its table row (whole, or from its start) word for word, asserts the
// page still holds it (read from the repository, whitespace folded), and drives the case over a real
// MCP client (`createRealmMcpServer`, in-memory transport); each example reply the page shows is
// compared with the real reply, its IDs put in place — so neither the page nor the reply can change
// alone.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cannotRunParts,
  cannotRunSummary,
  createDefaultRegistry,
  instantText,
  loadWorkflowFromString,
  type ExtensionRegistry,
  type Unavailable,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRealmMcpServer } from '../server.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const TOOLS = 'docs/reference/mcp/tools.md';
const flat = (t: string) => t.replace(/\s+/g, ' ');

/** (a) red when the page no longer holds the sentence word for word; (b) prints the sentence. */
function claim(page: string, sentence: string): void {
  expect(
    flat(readFileSync(join(ROOT, page), 'utf8')),
    `${page} no longer says: ${sentence}`,
  ).toContain(flat(sentence));
}

/** The lines of the page's first fenced block that holds `marker`. */
function block(page: string, marker: string): string[] {
  const text = readFileSync(join(ROOT, page), 'utf8');
  const blocks = text.split(/^```[a-z]*\n/m).filter((_, i) => i % 2 === 1);
  const found = blocks.find((b) => b.includes(marker));
  if (found === undefined) throw new Error(`${page} has no block with: ${marker}`);
  return found.replace(/\n```[\s\S]*$/, '').split('\n');
}

/** The page's JSON block that holds `marker`, parsed, with each page ID replaced by the real one. */
function shown(marker: string, ids: Record<string, string>): Record<string, unknown> {
  const text = Object.entries(ids).reduce(
    (t, [from, to]) => t.replaceAll(from, to),
    block(TOOLS, marker).join('\n'),
  );
  return JSON.parse(text) as Record<string, unknown>;
}

/** The real reply cut to the fields the page's example shows, `next_actions` shown as `["…"]`. */
function asShown(real: Reply, page: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(page).map((k) => [
      k,
      k === 'next_actions' && Array.isArray(real[k]) && (real[k] as unknown[]).length > 0
        ? ['…']
        : real[k],
    ]),
  );
}

type Reply = Record<string, unknown>;

const handles: TempHome[] = [];
afterEach(async () => {
  for (const h of handles.splice(0).reverse()) await h.cleanup();
});

async function connect(registry?: ExtensionRegistry) {
  const h = await makeTempHome();
  handles.push(h);
  const { runStore, workflowStore } = h.stores;
  const server = createRealmMcpServer({
    ...h.stores,
    // The gate-answers default (2026-11-14): these pages' examples show the agent answering, on a
    // server started with --gate-answers permitted.
    gateAnswers: 'permitted',
    ...(registry !== undefined ? { registry } : {}),
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'docs-pages-625', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    const raw = (await client.callTool({ name, arguments: args })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    const text = raw.content[0]!.text;
    try {
      return JSON.parse(text) as Reply;
    } catch {
      return { _text: text, _isError: raw.isError === true };
    }
  };
  return { call, client, runStore, workflowStore };
}

const tools = (r: Reply): string[] =>
  ((r['next_actions'] as Array<{ instruction?: { tool?: string } }>) ?? []).map(
    (n) => n.instruction?.tool ?? '',
  );

const wf = (lines: string[]): WorkflowDefinition => loadWorkflowFromString(lines.join('\n') + '\n');

/** The page's `triage`: `classify` (agent), `draft` (agent, a gate: send or discard), `send` (auto). */
const TRIAGE = wf([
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
  '  send:',
  '    description: Send.',
  '    execution: auto',
  '    depends_on: [draft]',
]);

/** A `triage` run with its gate on `draft` open. */
async function atDraftGate(call: (n: string, a: Record<string, unknown>) => Promise<Reply>) {
  const runId = (await call('start_run', { workflow_id: 'triage' }))['run_id'] as string;
  await call('execute_step', { run_id: runId, command: 'classify', params: {} });
  const opened = await call('execute_step', { run_id: runId, command: 'draft', params: {} });
  return { runId, gateId: (opened['gate'] as { gate_id: string }).gate_id };
}

describe('#625 PR-2a, C174 lane F — tools.md rows no cell quoted yet, over a real MCP client', () => {
  it('line 15, the tools table row: advance_run is a tool, and it runs the guard and the auto steps a run owes', async () => {
    claim(
      TOOLS,
      '| [`advance_run`](#advance_run) | Runs the guards and automatic steps a run owes (added after version 0.46.0). |',
    );
    const { call, client, workflowStore, runStore } = await connect();
    await workflowStore.register(
      wf([
        'id: owes',
        'name: owes',
        'version: 1',
        'steps:',
        '  q:',
        '    description: Q.',
        '    execution: auto',
        '    trust: human_confirmed',
        '    gate:',
        '      choices: [approve, reject]',
        '  a:',
        '    description: A.',
        '    execution: auto',
        '    depends_on: [q]',
        '  check:',
        '    description: Check.',
        '    execution: guard',
        '    depends_on: [a]',
        `    abort_unless: ["q.choice == 'approve'"]`,
        '    abort_message: Stopped.',
        '  b:',
        '    description: B.',
        '    execution: auto',
        '    depends_on: [check]',
      ]),
    );
    const names = (await client.listTools()).tools.map((t) => t.name);
    // The answer runs no auto step: `a`, then the guard after it, then `b` are owed to the engine.
    const runId = (await call('start_run', { workflow_id: 'owes' }))['run_id'] as string;
    const answered = await call('submit_human_response', {
      run_id: runId,
      gate_id: (await runStore.get(runId)).record.pending_gate!.gate_id,
      choice: 'approve',
    });
    const r = await call('advance_run', { run_id: runId });
    // (a) red when advance_run is not a tool, or does not run the auto steps and the guard owed;
    //     (b) prints the tools and the reply's parts.
    expect([
      names.includes('advance_run'),
      tools(answered),
      r['status'],
      (r['chained_auto_steps'] as Array<{ step: string }>).map((c) => c.step),
      r['run_phase'],
    ]).toEqual([true, ['advance_run'], 'ok', ['a', 'check', 'b'], 'completed']);
  });

  it('lines 116–123, the table "A run that has ended": each tool’s row, on a completed run', async () => {
    const ROWS = {
      execute_step:
        '| `execute_step` | `ok` with `agent_action: "stop"`: `Run \'<id>\' is already terminal (<phase>); no steps executed.`, then how the run ended (added after version 0.50.0), and for a run an engine failure ended with a failed step `realm run resume` takes, `To make the failed step runnable again: realm run resume <id> --from <step>` after it; for an abandoned run, `To run the work again, start a new run.` in its place |',
      advance_run:
        '| `advance_run` | `ok` with `agent_action: "stop"` (added after version 0.50.0, which gave none): `Run \'<id>\' is already terminal (<phase>); nothing ran.`, then how the run ended (added after version 0.50.0), and for a run an engine failure ended with a failed step `realm run resume` takes, `To make the failed step runnable again: realm run resume <id> --from <step>` after it; for an abandoned run, `To run the work again, start a new run.` in its place |',
      submit_human_response:
        '| `submit_human_response` | `ok` without `agent_action` when it repeats the choice its gate recorded: `Not recorded: the question on step \'<step>\' already had this answer — <c>, by "<name>" (as stated), through <door>, at <time>.`',
      append_trace:
        "| `append_trace` | Refused with `STATE_STEP_NOT_ELIGIBLE` and `report_to_user`: `Run '<id>' is terminal (phase: '<phase>') — trace entries can no longer be adopted by any step.` |",
      get_run_state:
        "| `get_run_state` | The run's state, as for a run that goes on, with `terminal_state: true` and empty `next_actions`. `resumable` names, for a run an engine failure ended, the failed steps `realm run resume` takes and its command (never for an abandoned run: its `terminal_reason` and `sealed_by_arm` say how it ended), and `cleanup_pending` the cleanup steps left `pending` and the command that runs them (added after version 0.46.0). |",
    };
    for (const row of Object.values(ROWS)) claim(TOOLS, row);
    const { call, workflowStore } = await connect();
    await workflowStore.register(TRIAGE);
    const { runId, gateId } = await atDraftGate(call);
    await call('submit_human_response', { run_id: runId, gate_id: gateId, choice: 'send' });
    expect((await call('advance_run', { run_id: runId }))['run_phase']).toBe('completed');

    const exec = await call('execute_step', { run_id: runId, command: 'classify', params: {} });
    // (a) red when execute_step on an ended run is not ok with stop and the row's sentence;
    //     (b) prints the reply's parts.
    expect([exec['status'], exec['agent_action'], exec['context_hint']]).toEqual([
      'ok',
      'stop',
      // #625 A1b-1: then how the run ended.
      `Run '${runId}' is already terminal (completed); no steps executed. It completed.`,
    ]);
    const adv = await call('advance_run', { run_id: runId });
    // (a) red when advance_run on an ended run carries no `stop` (#625 A1b-1, D5) or another sentence;
    //     (b) prints it.
    expect([adv['status'], adv['agent_action'], adv['context_hint']]).toEqual([
      'ok',
      'stop',
      `Run '${runId}' is already terminal (completed); nothing ran. It completed.`,
    ]);
    const same = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'send',
    });
    // (a) red when repeating the recorded choice is refused, carries agent_action, or says
    //     another sentence; (b) prints the reply's parts.
    // #729 PR-6a (B7): the beaten-same sentence, whose answer stands.
    const sameAt = (same['outcome'] as { at?: string } | undefined)?.at;
    expect([same['status'], 'agent_action' in same, same['context_hint']]).toEqual([
      'ok',
      false,
      // #625 A1b-1 (correction 1): on the ended run, then how it ended.
      `Not recorded: the question on step 'draft' already had this answer — send, through Realm's MCP answer tool, at ${instantText(Date.parse(String(sameAt)))}. It completed.`,
    ]);
    const trace = await call('append_trace', {
      run_id: runId,
      step_id: 'classify',
      entries: [{ event: 'late' }],
    });
    // (a) red when append_trace on an ended run is not refused as the row says; (b) prints it.
    expect([trace['error_code'], trace['agent_action'], trace['errors']]).toEqual([
      'STATE_STEP_NOT_ELIGIBLE',
      'report_to_user',
      [
        `Run '${runId}' is terminal (phase: 'completed') — trace entries can no longer be adopted by any step.`,
      ],
    ]);
    const state = await call('get_run_state', { run_id: runId });
    // (a) red when get_run_state on an ended run is not its state with terminal_state and no
    //     next_actions; (b) prints the reply's parts.
    expect([
      state['run_id'],
      state['run_phase'],
      state['terminal_state'],
      state['next_actions'],
    ]).toEqual([runId, 'completed', true, []]);
  });

  it('line 122, the abandon_run row: a completed, aborted or failed run is refused with STATE_RUN_TERMINAL; an abandoned run is not, its note begins already abandoned', async () => {
    claim(
      TOOLS,
      "| `abandon_run` | A completed, aborted or failed run is refused with `STATE_RUN_TERMINAL` and `report_to_user`: `Run '<id>' is already terminal (<phase>); cannot abandon a finished run.` An abandoned run is not refused: the reply is the one [`abandon_run`](#abandon_run) gives, and its `note` begins `already abandoned (no change this call).` |",
    );
    const registry = createDefaultRegistry();
    registry.register('handler', 'boom', {
      id: 'boom',
      async execute() {
        throw new Error('boom');
      },
    } as never);
    const { call, workflowStore, runStore } = await connect(registry);
    await workflowStore.register(TRIAGE);
    await workflowStore.register(
      wf([
        'id: ends',
        'name: ends',
        'version: 1',
        'steps:',
        '  q:',
        '    description: Q.',
        '    execution: auto',
        '    trust: human_confirmed',
        '    gate:',
        '      choices: [approve, reject]',
        '  check:',
        '    description: Check.',
        '    execution: guard',
        '    depends_on: [q]',
        `    abort_unless: ["q.choice == 'approve'"]`,
        '    abort_message: Stopped.',
      ]),
    );
    await workflowStore.register(
      wf([
        'id: fails',
        'name: fails',
        'version: 1',
        'steps:',
        '  go:',
        '    description: Go.',
        '    execution: auto',
        '    handler: boom',
      ]),
    );
    // completed
    const done = await atDraftGate(call);
    await call('submit_human_response', {
      run_id: done.runId,
      gate_id: done.gateId,
      choice: 'send',
    });
    await call('advance_run', { run_id: done.runId });
    // aborted: the guard after the question stops the run on `reject`
    const aborted = (await call('start_run', { workflow_id: 'ends' }))['run_id'] as string;
    await call('submit_human_response', {
      run_id: aborted,
      gate_id: (await runStore.get(aborted)).record.pending_gate!.gate_id,
      choice: 'reject',
    });
    // failed: its only step's handler throws
    const failed = (await call('start_run', { workflow_id: 'fails' }))['run_id'] as string;
    for (const [runId, phase] of [
      [done.runId, 'completed'],
      [aborted, 'aborted'],
      [failed, 'failed'],
    ] as const) {
      const r = await call('abandon_run', { run_id: runId });
      // (a) red when an ended run of this phase is abandoned, or refused otherwise; (b) prints it.
      expect([r['error_code'], r['agent_action'], r['errors']], phase).toEqual([
        'STATE_RUN_TERMINAL',
        'report_to_user',
        [`Run '${runId}' is already terminal (${phase}); cannot abandon a finished run.`],
      ]);
    }
    const open = (await call('start_run', { workflow_id: 'triage' }))['run_id'] as string;
    const first = await call('abandon_run', { run_id: open });
    const again = await call('abandon_run', { run_id: open });
    // (a) red when an abandoned run is refused, or the second reply's note does not begin so;
    //     (b) prints both replies' parts.
    expect([
      first['run_phase'],
      again['run_phase'],
      again['terminal_state'],
      'error_code' in again,
    ]).toEqual(['abandoned', 'abandoned', true, false]);
    expect(again['note']).toMatch(/^already abandoned \(no change this call\)\./);
  });

  it('line 374, the refusal row: the gate was answered with another choice — STATE_BLOCKED, the choice not recorded', async () => {
    claim(
      TOOLS,
      "| The gate was answered with another choice | `STATE_BLOCKED` | `Not recorded: your choice 'discard'. The question on step 'draft' was already answered — send, by \"alice\" (as stated), through a terminal, at 2026-11-12T10:02:14Z.` See below. |",
    );
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(TRIAGE);
    const { runId, gateId } = await atDraftGate(call);
    await call('submit_human_response', { run_id: runId, gate_id: gateId, choice: 'send' });
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: gateId,
      choice: 'discard',
    });
    // (a) red when another choice is not refused with STATE_BLOCKED and the row's message, or is
    //     recorded; (b) prints the reply's parts and the record.
    // #729 PR-6a (B7): the beaten-different sentence in the assistant's words — whose answer stands.
    const at = (r['outcome'] as { at?: string } | undefined)?.at;
    expect([r['error_code'], r['errors']]).toEqual([
      'STATE_BLOCKED',
      [
        `Not recorded: your choice 'discard'. The question on step 'draft' was already answered — send, through Realm's MCP answer tool, at ${instantText(Date.parse(String(at)))}.`,
      ],
    ]);
    expect((await runStore.get(runId)).record.settled?.['draft']?.choice).toBe('send');
  });

  it('line 215, start_run’s example reply: the real reply, its run ID put in place', async () => {
    claim(
      TOOLS,
      "\"context_hint\": \"Run '7da561ee-5987-497d-83a5-1eded6dc9b63' created for workflow 'triage'. Ready for the agent: 'classify'.\",",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(TRIAGE);
    const r = await call('start_run', { workflow_id: 'triage' });
    const page = shown('"command": "start_run"', {
      '7da561ee-5987-497d-83a5-1eded6dc9b63': r['run_id'] as string,
    });
    // (a) red when a field the example shows differs from the real reply (the run ID aside);
    //     (b) prints both.
    expect(asShown(r, page)).toEqual(page);
  });

  it('lines 243–259, start_run_batch’s example reply: the real reply, its run IDs put in place', async () => {
    claim(TOOLS, '"run_id": "2f22727f-1709-4a9d-8f04-a325cbee6c59",');
    claim(TOOLS, '"run_id": "98d5e6f1-e0f7-4609-8907-de70a11b3e62",');
    claim(
      TOOLS,
      "\"context_hint\": \"Run '2f22727f-1709-4a9d-8f04-a325cbee6c59' created for workflow 'triage'. Ready for the agent: 'classify'.\"",
    );
    claim(
      TOOLS,
      "\"context_hint\": \"Run '98d5e6f1-e0f7-4609-8907-de70a11b3e62' created for workflow 'triage'. Ready for the agent: 'classify'.\"",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(TRIAGE);
    const r = await call('start_run_batch', {
      workflow_id: 'triage',
      items: [
        { params: { ticket: 201 }, idempotency_key: 'ticket-201' },
        { params: { ticket: 202 } },
      ],
    });
    const started = r['started'] as Reply[];
    const page = shown('"idempotency_key": "ticket-201"', {
      '2f22727f-1709-4a9d-8f04-a325cbee6c59': started[0]!['run_id'] as string,
      '98d5e6f1-e0f7-4609-8907-de70a11b3e62': started[1]!['run_id'] as string,
    });
    const pageStarted = page['started'] as Array<Record<string, unknown>>;
    // (a) red when an entry's field differs from the page's (run IDs aside), or an item fails;
    //     (b) prints both.
    expect({
      started: started.map((s, i) => asShown(s, pageStarted[i]!)),
      failed: r['failed'],
    }).toEqual(page);
  });

  it('line 553, create_workflow’s example reply: the real reply, its run and workflow IDs put in place', async () => {
    claim(
      TOOLS,
      "\"context_hint\": \"Run '05ae1756-2fe6-4152-91d1-e1ce1c381083' created for workflow 'release-notes-88c897726fbda006'.",
    );
    const { call } = await connect();
    const r = await call('create_workflow', {
      steps: [
        { id: 'collect', description: 'Collect the merged changes.' },
        { id: 'write', description: 'Write the notes.', depends_on: ['collect'] },
      ],
      metadata: { name: 'release-notes' },
    });
    const workflowId = (r['data'] as { workflow_id: string }).workflow_id;
    const page = shown('"command": "create_workflow"', {
      '05ae1756-2fe6-4152-91d1-e1ce1c381083': r['run_id'] as string,
      'release-notes-88c897726fbda006': workflowId,
    });
    // (a) red when a field the example shows differs from the real reply (IDs aside), or the
    //     made-up ID loses its slug; (b) prints both.
    expect([workflowId, asShown(r, page)]).toEqual([
      expect.stringMatching(/^release-notes-[0-9a-f]{16}$/),
      page,
    ]);
  });

  it('lines 611–613, advance_run’s parameter row: run_id, a string, required', async () => {
    claim(TOOLS, '| `run_id` | string | yes | The run. |');
    const { call, client } = await connect();
    const tool = (await client.listTools()).tools.find((t) => t.name === 'advance_run')!;
    const without = await call('advance_run', {});
    // (a) red when advance_run's run_id is not a required string, or a call without it is not
    //     refused by the MCP layer; (b) prints the schema and the reply.
    expect([tool.inputSchema.properties, tool.inputSchema.required]).toEqual([
      { run_id: { type: 'string' } },
      ['run_id'],
    ]);
    expect(without).toEqual({
      _text:
        // the zod 4 unit (Z4) re-pin, was `Required at run_id`: zod 4's wording names the expected type
        'MCP error -32602: Input validation error: Invalid arguments for tool advance_run: Invalid input: expected string, received undefined at run_id',
      _isError: true,
    });
  });

  it('lines 617–622, the act in next_actions: the real act after an answer leaves an auto step owed, the run ID put in place', async () => {
    claim(TOOLS, 'The act in `next_actions` reads:');
    claim(TOOLS, '"tool": "advance_run",');
    const { call, workflowStore, runStore } = await connect();
    await workflowStore.register(
      wf([
        'id: approval',
        'name: approval',
        'version: 1',
        'steps:',
        '  review:',
        '    description: Review.',
        '    execution: auto',
        '    trust: human_confirmed',
        '    gate:',
        '      choices: [approve, reject]',
        '  post_approval:',
        '    description: Post the approval.',
        '    execution: auto',
        '    depends_on: [review]',
      ]),
    );
    const runId = (await call('start_run', { workflow_id: 'approval' }))['run_id'] as string;
    const r = await call('submit_human_response', {
      run_id: runId,
      gate_id: (await runStore.get(runId)).record.pending_gate!.gate_id,
      choice: 'approve',
    });
    const page = shown('"tool": "advance_run"', { '<run>': runId });
    // (a) red when the act differs from the page's (the run ID aside), or is not the last entry;
    //     (b) prints both.
    expect([tools(r).at(-1), (r['next_actions'] as unknown[]).at(-1)]).toEqual([
      'advance_run',
      page,
    ]);
  });
});

describe('#872 (a) — tools.md: two or more steps that cannot run here, said once', () => {
  it("start_run: the page's sentence and its example — the real hint of a new run with three steps this server cannot run", async () => {
    claim(
      TOOLS,
      "Two or more `auto` steps that cannot run here for a handler or adapter this server lacks are said in one sentence, in the place of the first of them (added after version 0.48.0): their count, then each missing handler or adapter with at most three of the steps that need it and how many more, at most ten of them and then how many more, the way out once, and where to read them — for example `3 steps cannot run here (capability): handler 'enrich' ('fetch', 'tag'); handler 'publish' ('post') — load the missing extensions, or run these steps on a runner that has them. See engine_runnable in get_run_state.`",
    );
    const { call, workflowStore } = await connect();
    await workflowStore.register(
      wf([
        'id: example-872',
        'name: example',
        'version: 1',
        'steps:',
        '  fetch:',
        '    description: Fetch.',
        '    execution: auto',
        '    handler: enrich',
        '  tag:',
        '    description: Tag.',
        '    execution: auto',
        '    handler: enrich',
        '  post:',
        '    description: Post.',
        '    execution: auto',
        '    handler: publish',
      ]),
    );
    const r = await call('start_run', { workflow_id: 'example-872' });
    // (a) red when the hint or the page's example changes alone (the count, a group, the way out,
    //     the pointer); (b) prints the real hint.
    expect(r['context_hint']).toBe(
      `Run '${String(r['run_id'])}' created for workflow 'example-872'. 3 steps cannot run here (capability): handler 'enrich' ('fetch', 'tag'); handler 'publish' ('post') — load the missing extensions, or run these steps on a runner that has them. See engine_runnable in get_run_state. If the workflow names the wrong handler: correct it and register it again, have someone run \`realm run move ${String(r['run_id'])} --force\`, then call advance_run.`,
    );
  });
});

describe('CHANGELOG.md — #872 (a)’s entry (#871’s form: the section that holds it)', () => {
  /** #871's form: `[Unreleased]` until a release renames it, then the first section after `[0.48.0]`'s. */
  const changelogSection = (): string => {
    const text = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
    const start = text.includes('## [Unreleased]')
      ? text.indexOf('## [Unreleased]')
      : text.indexOf('\n## [') + 1;
    return text.slice(start, text.indexOf('\n## [0.48.0]'));
  };
  const cap = (step: string, name: string): Unavailable => ({
    verb: 'run_step',
    step,
    code: 'capability_missing',
    facts: { step, requirement: { kind: 'handler', name }, basis: 'registry' },
    remedy: [],
    no_remedy: { cause: 'requires_other_program', requirement: { kind: 'handler', name } },
  });

  it('AC8 (correction 1): the entry’s changed and new sentences, and the behaviour each states', async () => {
    for (const sentence of [
      '**Two or more steps that cannot run here for a missing handler or adapter are said in one sentence (issue #872).**',
      'the way out once — `load the missing extension` when one handler or adapter is missing, `load the missing extensions` when several are — and `See engine_runnable in get_run_state.`',
      'The error reply of the call that attempts one such step counts them too.',
      "A step or handler name over 500 characters is named by its length in these sentences and in the CLI's lines for a step that cannot run.",
    ]) {
      // (a) red when the entry no longer holds the sentence; (b) prints the sentence.
      expect(flat(changelogSection()), `the CHANGELOG no longer says: ${sentence}`).toContain(
        flat(sentence),
      );
    }
    const { call, workflowStore } = await connect();
    await workflowStore.register(
      wf([
        'id: changelog-872',
        'name: changelog',
        'version: 1',
        'steps:',
        '  s1:',
        '    description: S1.',
        '    execution: auto',
        '    handler: h',
        '  s2:',
        '    description: S2.',
        '    execution: auto',
        '    handler: h',
      ]),
    );
    const runId = String((await call('start_run', { workflow_id: 'changelog-872' }))['run_id']);
    const attempt = await call('advance_run', { run_id: runId });
    const one = cannotRunSummary([cap('a', 'h'), cap('b', 'h')]);
    const several = cannotRunSummary([cap('a', 'h'), cap('b', 'g')]);
    // (a) red when a sentence's behaviour is gone: the number of the way out, the attempt's count,
    //     the bounded name on the CLI's cannot-run lines (core's renderer they print through);
    //     (b) prints booleans and the bounded step.
    expect({
      one: one.endsWith('load the missing extension, or run these steps on a runner that has it'),
      several: several.endsWith(
        'load the missing extensions, or run these steps on a runner that has them',
      ),
      attempt: [
        attempt['status'],
        String(attempt['context_hint']).includes('2 steps cannot run here'),
      ],
      cliLines: cannotRunParts(cap('s'.padEnd(600, 'x'), 'h'))?.step,
    }).toEqual({
      one: true,
      several: true,
      attempt: ['error', true],
      cliLines: '‹600 characters, not kept›',
    });
  });
});

describe('#872 (b1) B11 — tools.md and the CHANGELOG: the reply ceiling', () => {
  it('"## The reply": the ceiling paragraph, sentence by sentence (correction 1, C6 — each guarantee names its mode and its conditions)', () => {
    for (const sentence of [
      // The guarantee and its exceptions: reply-ceiling-correction-872.test.ts AC3 (the guard arm on
      // the three tools; the field arm on an authored prompt and schema). A gate's question cut once
      // at open, to the view budget, with every declared value known: docs-729-pr4.test.ts :436 and
      // core question-view.test.ts :226 (correction 2, B).
      'A reply is kept at or under 40,000 characters when shortening its lists can make it fit.',
      "`get_workflow_protocol`, `get_workflow_schema`, `list_workflows` and `start_run_batch` shorten nothing yet, and a part written in the workflow itself — a step's prompt or schema — is never shortened (a gate's question is cut once, to the view budget, when it opens with every declared value known — see [Gates](../workflow/gates.md)).",
      // The measure: reply-ceiling.test.ts B1 (ix) (the person block outside it).
      'The size is counted as a JavaScript string\'s length (UTF-16 code units; Codex counts bytes or tokens), the block addressed to the person (`audience: ["user"]`) not counted (added after version 0.48.0).',
      // What is cut and what is kept: reply-ceiling.test.ts B2 (nothing but the cut list), B5 (params).
      'When a reply would pass it, its longer lists are shortened — and on `get_run_state` a long `params` is replaced by its size — and nothing else is: the head an agent acts on — `status`, `run_id`, `run_version`, `error_code`, the first of `errors`, `agent_action`, `context_hint`, `blocked_reason`, `basis`, `disclosure`, `gate`, the first `next_actions` entry whole (its `prompt` and `input_schema` included), `awaiting` and `also` — and every other field stay as they are.',
      // The counts: reply-ceiling-correction-872.test.ts HC4 (the run's lists), HC6 (the envelope's).
      'A shortened list keeps its first items and says how many it left out in a field of its own: `next_actions_more` on every reply that has `next_actions`; `defaulted_steps_more`, `guards_more` and `chained_auto_steps_more` on a reply that carries `defaulted_steps`, `guards` or `chained_auto_steps`; and on `get_run_state` also `defaulted_steps_more`, `skipped_steps_more`, `completed_steps_more`, `skip_details_more`, `waiting_on_answer_more`, `pending_guards_more`, `step_claims_more`, `stuck_claims_more`, `in_progress_steps_more`, `failures_more`, `failed_steps_more`, `engine_runnable_more`, `agent_refused_more`, `capability_blocks_more` and `steps_more` (with `next_cursor`, the cursor to the next page) ([Run state and health findings](run-state-and-health.md)).',
      // C1: reply-ceiling.test.ts B5; crown-872.test.ts AC1; correction 2 A1–A3
      // (reply-ceiling-correction-2-872.test.ts).
      "On `get_run_state` the steps' detail is cut last.",
      // C3, the four arms in order: reply-ceiling-correction-872.test.ts AC3; the floor-cut reply
      // on the field and floor arms: reply-ceiling-correction-2-872.test.ts C1, C2 (correction 2, C).
      'When nothing can make the reply fit, everything Realm can shorten in it is cut to its least, and a line says why.',
      'A plain-text reply gets it as its first line: `This reply was <M> characters, past the 40,000-character ceiling; it is sent whole.`',
      'Any other reply gets it as the first item of `warnings`, its first key: on a reply that shortens nothing, `This reply was <M> characters before this line, past the 40,000-character ceiling; nothing in this reply is shortened.` (`start_run_batch` adds ` Send fewer items per call.`; `get_workflow_schema` without `part` adds ` Ask for one part (part: top, steps:auto, steps:agent, steps:guard, steps:finalizer, steps:template, trigger or defs) to stay under it.`); when a part no list holds is at or over the ceiling by itself, `This reply was <M> characters, past the 40,000-character ceiling: <path> alone is <P>. Everything Realm can shorten in it is cut to its least (each list to one item, with the count of the rest); without this line it is now <N>.` (the largest such part, such as `next_actions[0].prompt` or `gate`); when every list is down to one item and the reply is still over, `This reply was <M> characters, past the 40,000-character ceiling. Everything Realm can shorten in it is cut to its least (each list to one item, with the count of the rest); without this line it is now <N>. Tell the user.`',
      // H2: bounded-sentences-872.test.ts HC2.
      "Names in a reply's sentences stop at ten, then say how many more.",
    ]) {
      claim(TOOLS, sentence);
    }
  });
  it('"## get_run_state": the step_names and cursor rows', () => {
    // Pinned by execution in get-run-state-cursor-872.test.ts (B4, B6).
    claim(
      TOOLS,
      "Adds the named steps' attempts and costs, as `include_steps` does for every step; a name the run has not attempted is named in `warnings`. Added after version 0.48.0.",
    );
    claim(
      TOOLS,
      'Reads the next page of `steps`: the `next_cursor` a reply gave. Needs `include_steps: true` or `step_names`; refused with `VALIDATION_CURSOR` without them, or when it names no step the run has attempted. Added after version 0.48.0.',
    );
  });
  it('"## abandon_run": a reason over 500 characters is shown by its length', () => {
    // Pinned by execution in bounded-echoes-872.test.ts (B8).
    claim(
      TOOLS,
      'A `reason` over 500 characters is recorded whole, and this reply shows it as `‹<N> characters, not kept›` (added after version 0.48.0).',
    );
  });
  it('CHANGELOG.md: the #872 (b1) entry, as written', () => {
    const text = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
    // #871's form, as the helper above: the first section once a release renames `[Unreleased]`.
    const start = text.includes('## [Unreleased]')
      ? text.indexOf('## [Unreleased]')
      : text.indexOf('\n## [') + 1;
    const section = text.slice(start, text.indexOf('\n## [0.48.0]'));
    // (a) red when the entry is changed or moved out of the unreleased section; (b) prints it. Each
    //     sentence is pinned by the cells named above, B7 and AC4 (create_workflow), B9 (the store
    //     law), HC2–HC7 (the bounds by construction).
    expect(flat(section)).toContain(
      flat(
        "**An MCP reply is kept at or under 40,000 characters when shortening its lists can make it fit (issue #872).** `get_workflow_protocol`, `list_workflows` and `start_run_batch` shorten nothing yet, and a step's prompt or schema is never shortened. When a reply would pass the ceiling, its longer lists are shortened — `next_actions` beyond the first, and on `get_run_state` the run's own lists and its other lists, then `params`, replaced by its size, then the steps' detail it was asked for — and each says how many it left out (`next_actions_more`, `steps_more`, …); the head an agent acts on and every other field stay as they are. When nothing can make it fit, everything Realm can shorten in it is cut to its least, and the reply says so: a text reply in its first line, any other in the first item of `warnings` — which part is too long, that nothing in it is shortened, or how long it still is. Names in a reply's sentences stop at ten, then say how many more; steps refused the same way share one clause (at most ten clauses, then a count); `run_health` keeps ten findings of a kind and counts the rest; a failed drive's request list keeps three. `get_run_state` takes `step_names` (only the named steps' detail) and `cursor` (the next page of steps, from `next_cursor`); a refused cursor is `VALIDATION_CURSOR`. `create_workflow`'s refusal says each fault once: steps with the same fault share one line, and each other fault has its own line until the lines reach 8,000 characters; one last line then counts the rest and names three of their steps. A terminal reason or an unknown key over 500 characters is named by its length. The store contract gains `EVIDENCE_WRITE_ORDER`.",
      ),
    );
  });
});
