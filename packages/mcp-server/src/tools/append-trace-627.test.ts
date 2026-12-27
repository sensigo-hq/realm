// append-trace-627.test.ts — #627 W correction 1 (A2): `append_trace`'s error reply is worded by the
// door. Its error path renders a reply whose remedy `getWorkflowForRun` attaches for a live gate;
// before the fix it rendered with no host, so under every value it named the answer call. The cell
// runs THROUGH `createRealmMcpServer` — never a hand-built `registerAppendTrace` options object,
// whose own door would turn it green while the server left the door out.
//
// Correction 2 (3.1, MCP F7): the remedy at a live gate whose copy cannot be read is the REPAIR (the
// listing's `register` way), never the answer, under every value — so neither `append_trace` nor
// `submit_human_response` names an answer tool there, and on the doors that hand questions to the
// person the question is said to wait outside this conversation once the copy is repaired.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure: whether
// the reply's hint and next_actions name an answer way, and the hint — never a token.
import { describe, it, expect, afterEach } from 'vitest';
import { CURRENT_WORKFLOW_SCHEMA_VERSION, loadWorkflowFromString } from '@sensigo/realm';
import type { WorkflowDefinition, WorkflowRegistrar } from '@sensigo/realm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRealmMcpServer } from '../server.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { letGoOfVersion } from '../test-support/run-version.js';

const YAML = [
  'id: at627',
  'name: at627',
  'version: 1',
  'steps:',
  '  q:',
  '    description: Ask.',
  '    execution: auto',
  '    trust: human_confirmed',
  '    gate:',
  '      choices: [approve, reject]',
  '  after:',
  '    description: After.',
  '    execution: agent',
  '    depends_on: [q]',
].join('\n');

/** Names an answer way, in a reply's hint or next_actions (correction 2 adds the CLI command). */
const ANSWER_WAY = /submit_human_response|call_with|claim_token|present_question|run respond/;
/** The handing-off doors' sentence for a register remedy (correction 2, 3.1). */
const WAITS_ONCE_REPAIRED =
  'Once the copy is repaired, the question waits for an answer outside this conversation.';
/** A damaged registered copy: it has no steps, so Realm cannot use it. */
const DAMAGED = {
  id: 'at627',
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
} as WorkflowDefinition;

type Door = 'permitted' | 'asked' | 'withheld';

const handles: TempHome[] = [];
afterEach(async () => {
  for (const h of handles.splice(0).reverse()) await h.cleanup();
});

/** A server with a run waiting at its question, the registered copy's path, and a tool caller. */
async function atGate(gateAnswers: Door, forms = false) {
  const h = await makeTempHome();
  handles.push(h);
  const { runStore, workflowStore } = h.stores;
  await workflowStore.register(loadWorkflowFromString(YAML));
  const server = createRealmMcpServer({
    ...h.stores,
    gateAnswers,
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'at-627', version: '0' },
    forms ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  // A forms client that never answers: the opening form comes back, the question stays open.
  if (forms) {
    const { ElicitRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'decline' }));
  }
  await Promise.all([server.connect(st), client.connect(ct)]);
  await new Promise((r) => setTimeout(r, 20));
  const text = async (name: string, args: Record<string, unknown>) =>
    (
      (await client.callTool({ name, arguments: args })) as {
        content: Array<{ text: string }>;
      }
    ).content[0]!.text;
  const started = JSON.parse(await text('start_run', { workflow_id: 'at627', params: {} })) as {
    run_id: string;
  };
  const gateId = (await runStore.get(started.run_id)).record.pending_gate!.gate_id;
  return {
    runStore,
    workflowStore,
    runId: started.run_id,
    gateId,
    text,
  };
}

/** A reply's hint and next_actions, when it is Realm's JSON reply; nothing for an SDK error text. */
function judged(reply: string): { hint: string; next: string } {
  try {
    const parsed = JSON.parse(reply) as Record<string, unknown>;
    return {
      hint: String(parsed['context_hint'] ?? ''),
      next: JSON.stringify(parsed['next_actions'] ?? []),
    };
  } catch {
    return { hint: '', next: '' };
  }
}

describe('#627 W correction 1 (A2) — append_trace’s error reply names no answer way under withheld', () => {
  it.each([
    ['unreadable', async (store: WorkflowRegistrar) => store.register(DAMAGED)],
    [
      'newer (W-r2)',
      async (store: WorkflowRegistrar) =>
        store.register({
          ...(await store.get('at627')),
          schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION + 1,
        }),
    ],
  ] as const)('the registered copy %s', async (_label, damage) => {
    const s = await atGate('withheld');
    await letGoOfVersion(s.runStore, s.runId);
    await damage(s.workflowStore);
    const reply = await s.text('append_trace', {
      run_id: s.runId,
      step_id: 'after',
      entries: [{ event: 'note' }],
    });
    const parsed = JSON.parse(reply) as Record<string, unknown>;
    const { hint, next } = judged(reply);
    // (a) red when the server passes no door to append_trace — correction 2 (3.1): the repair's own
    //     words say "outside this conversation" on every door, so the door is read from the
    //     handing-off doors' sentence; (b) prints the reply's status, whether it names an answer way,
    //     and whether the hint holds that sentence.
    expect({
      status: parsed['status'],
      namesAnswer: ANSWER_WAY.test(hint) || ANSWER_WAY.test(next),
      waitsOutside: hint.includes(WAITS_ONCE_REPAIRED),
    }).toEqual({ status: 'error', namesAnswer: false, waitsOutside: true });
  });
});

describe('#627 W correction 2 (3.1, MCP F7) — a copy Realm cannot read: the way on is the repair, on every door', () => {
  it.each([
    ['permitted', 'permitted', false, false],
    // The gate-answers default (2026-11-14): asked without forms hands the question off, as withheld.
    ['asked, a client without forms', 'asked', false, true],
    ['withheld', 'withheld', false, true],
    ['asked, a client with forms', 'asked', true, true],
  ] as const)(
    '%s: neither append_trace nor submit_human_response names an answer way',
    async (_label, door, forms, handsOff) => {
      const s = await atGate(door, forms);
      await letGoOfVersion(s.runStore, s.runId);
      await s.workflowStore.register(DAMAGED);
      const trace = judged(
        await s.text('append_trace', {
          run_id: s.runId,
          step_id: 'after',
          entries: [{ event: 'note' }],
        }),
      );
      const answer = judged(
        await s.text('submit_human_response', {
          run_id: s.runId,
          gate_id: s.gateId,
          choice: 'approve',
        }),
      );
      // (a) red when the `respond` remedy is restored (the agent is told to answer, then refused in a
      //     loop), or the server passes no door to append_trace (the handing-off sentence goes);
      //     (b) prints whether each reply names an answer way, and whether the trace's hint holds the
      //     handing-off doors' sentence.
      expect({
        traceNamesAnswer: ANSWER_WAY.test(trace.hint) || ANSWER_WAY.test(trace.next),
        answerNamesAnswer: ANSWER_WAY.test(answer.hint) || ANSWER_WAY.test(answer.next),
        waitsOnceRepaired: trace.hint.includes(WAITS_ONCE_REPAIRED),
      }).toEqual({
        traceNamesAnswer: false,
        answerNamesAnswer: false,
        waitsOnceRepaired: handsOff,
      });
    },
  );

  it('get_run_state on a handing-off door: the elsewhere entry for the repair holds the sentence', async () => {
    const s = await atGate('withheld');
    await letGoOfVersion(s.runStore, s.runId);
    await s.workflowStore.register(DAMAGED);
    const read = JSON.parse(await s.text('get_run_state', { run_id: s.runId })) as {
      elsewhere?: Array<{ verb: string; human_readable: string }>;
    };
    const register = (read.elsewhere ?? []).find((e) => e.verb === 'register');
    // (a) red when the elsewhere words drop the handing-off sentence, or (3.2) offer the COPY as a
    //     file to register from ("again from <path>"); (b) prints the entry's words.
    expect({
      words: register?.human_readable,
      againFrom: register?.human_readable.includes('again from') ?? true,
    }).toEqual({
      words: `Workflow 'at627''s registered copy cannot be used; an operator repairs it, outside this conversation. ${WAITS_ONCE_REPAIRED}`,
      againFrom: false,
    });
  });
});

describe('#627 W correction 2 (8.1) — append_trace on a step waiting at its own question', () => {
  /** A gated agent step: its output submitted, its question open, the step still in progress. */
  const GATED = [
    'id: at8',
    'name: at8',
    'version: 1',
    'steps:',
    '  write:',
    '    description: Write.',
    '    execution: agent',
    '    trust: human_confirmed',
    '    gate:',
    '      choices: [approve, reject]',
  ].join('\n');
  const atOwnQuestion = async (gateAnswers: Door) => {
    const h = await makeTempHome();
    handles.push(h);
    const { runStore, workflowStore } = h.stores;
    await workflowStore.register(loadWorkflowFromString(GATED));
    const server = createRealmMcpServer({
      ...h.stores,
      gateAnswers,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'at8-627', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(
        ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> })
          .content[0]!.text,
      ) as Record<string, unknown>;
    const started = await call('start_run', { workflow_id: 'at8', params: {} });
    const runId = String(started['run_id']);
    await call('execute_step', { run_id: runId, command: 'write', params: {} });
    const { record: record } = await runStore.get(runId);
    const reply = await call('append_trace', {
      run_id: runId,
      step_id: 'write',
      entries: [{ event: 'note' }],
    });
    return { reply, gateId: record.pending_gate?.gate_id, inProgress: record.in_progress_steps };
  };

  it('under withheld: the hint says the question waits outside this conversation and names no answer tool', async () => {
    const r = await atOwnQuestion('withheld');
    const { hint, next } = judged(JSON.stringify(r.reply));
    const errors = (r.reply['errors'] as string[] | undefined) ?? [];
    // (a) red when the pre-lock check passes no open gate (the refusal reads "held by another call"
    //     and carries no remedy, so the hint says nothing of where the question is answered);
    //     (b) prints the fixture's state, the refusal's line, and whether the hint holds the wait and
    //     an answer way.
    expect({
      fixture: [r.gateId !== undefined, r.inProgress],
      refusal: errors[0],
      waitsOutside: hint.includes('waiting for an answer outside this conversation'),
      namesAnswer: ANSWER_WAY.test(hint) || ANSWER_WAY.test(next),
    }).toEqual({
      fixture: [true, ['write']],
      refusal: `Step 'write' is waiting for an answer to its question (gate '${r.gateId}'); a trace can no longer be added to it.`,
      waitsOutside: true,
      namesAnswer: false,
    });
  });

  it('under permitted: the hint names submit_human_response for that gate', async () => {
    const r = await atOwnQuestion('permitted');
    const { hint } = judged(JSON.stringify(r.reply));
    // An error reply lists no ways (its next_actions is empty on every error reply — 8.6 (f)'s fact):
    // the remedy is worded in the hint, by the door's remedyWords.
    // (a) red when the pre-lock check passes no open gate (no remedy: no answer named); (b) prints
    //     whether the hint names the tool with that gate's id.
    expect({
      answersThatGate: hint.includes(
        `Answer it: submit_human_response {run_id: '${String(r.reply['run_id'])}', gate_id: '${r.gateId}', choice: <one of: approve, reject>}.`,
      ),
    }).toEqual({ answersThatGate: true });
  });
});
