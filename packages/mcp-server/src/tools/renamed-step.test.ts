// renamed-step.test.ts — an AI app is writing Maria's reply when a move renames that step (a `move_run`
// with `renamed`). The app still knows the step by its old name: what it noted and what it answers
// under that name are the renamed step's, over a real MCP client and a real SQLite home.
//
// The assertion carries (a) the change that turns it red and (b) what it prints.
import { afterEach, expect, it } from 'vitest';
import { loadWorkflowFromString } from '@sensigo/realm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRealmMcpServer } from '../server.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const support = (version: number, reply: string) =>
  loadWorkflowFromString(`id: support
name: Support
version: ${version}
steps:
  ${reply}:
    description: Write the reply to the customer.
    execution: agent
  check_tone:
    description: Read it once more.
    execution: agent
    depends_on: [${reply}]
`);

let home: TempHome;
afterEach(() => home.cleanup());

it("an AI app's notes and answer under a step's old name are the renamed step's", async () => {
  home = await makeTempHome();
  const { runStore, workflowStore } = home.stores;
  await workflowStore.register(support(1, 'write_reply'));
  const server = createRealmMcpServer({ ...home.stores, gateAnswers: 'permitted' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'an-ai-app', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const { content } = result as { content: Array<{ text: string }> };
    return JSON.parse(content[0]!.text) as Record<string, unknown>;
  };
  const { run_id } = await call('start_run', { workflow_id: 'support' });
  const id = String(run_id);
  const note = (event: string) =>
    call('append_trace', { run_id, step_id: 'write_reply', entries: [{ event }] });
  await note('before the move');
  // An earlier `realm agent` gave up on the step: its model did not answer.
  const { record } = await runStore.get(id);
  const at = new Date().toISOString();
  const failure = {
    at,
    step: 'write_reply',
    provider: 'anthropic',
    error_class: 'connection_error' as const,
    elapsed_ms: 5,
    message: 'Connection error.',
  };
  await runStore.update({
    ...record,
    drive_failures: { first_failed_at: at, total: 1, entries: [failure] },
  });
  const v2 = support(2, 'answer_customer');
  await workflowStore.register(v2);
  const { version: expected_version } = (await runStore.get(id)).record;
  const move = { kind: 'move_run', expected_version, door: 'realm_run_move' } as const;
  await runStore.settleStep(id, { ...move, renamed: { write_reply: 'answer_customer' } }, v2);
  await note('after the move');
  const answered = await call('execute_step', {
    run_id,
    command: 'write_reply',
    params: { text: 'Dear Maria, your 40 EUR are on the way.' },
  });
  const { completed_steps, evidence } = (await runStore.get(id)).record;
  const [entry] = evidence;
  const state = await call('get_run_state', { run_id, include_steps: true });
  const failures = state['drive_failures'] as { entries: Array<{ step: string }> };
  const costs = state['drive_failure_costs'] as Array<{ step: string }>;
  // (a) red when either tool refuses the old name, the notes kept before the move stay under it, or
  //     get_run_state names the failed drive's step by it; (b) prints the reply's status, what is done,
  //     the entry's step, notes and answer, and the step of the failed drive and of its cost.
  expect({
    status: answered['status'],
    completed_steps,
    entries: evidence.length,
    step: entry?.step_id,
    notes: entry?.trace?.map((one) => one.event),
    answer: entry?.output_summary,
    failedDrive: [failures.entries[0]?.step, costs[0]?.step],
  }).toEqual({
    status: 'ok',
    completed_steps: ['answer_customer'],
    entries: 1,
    step: 'answer_customer',
    notes: ['before the move', 'after the move'],
    answer: { text: 'Dear Maria, your 40 EUR are on the way.' },
    failedDrive: ['answer_customer', 'answer_customer'],
  });
});
