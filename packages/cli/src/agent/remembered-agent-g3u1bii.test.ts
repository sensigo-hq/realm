// remembered-agent-g3u1bii.test.ts — gap 3, unit 1b-ii, check 8 (realm agent): the line `realm agent`
// prints on stderr, in the form of its default-answer line, for each entry new since its first read
// that remembered nothing (Words 3) — after each engine call's judged record and after the read that
// ends a gate wait, each entry once.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only;
// no model calls (the steps are handler steps).
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  createDefaultRegistry,
  submitHumanResponse,
  type PendingGate,
  type RunStore,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { runAgent } from './run-agent.js';
import { LlmProvider } from './providers/llm-provider.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const GATE = { choices: ['approve', 'reject'] };
const flow = (id: string, steps: Record<string, unknown>) =>
  ({
    id,
    name: id,
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    steps,
  }) as unknown as WorkflowDefinition;

const homes: TempHome[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const h of homes.splice(0)) await h.cleanup();
});

/** One `realm agent` drive of `def`, every gate answered `approve`; its lines in order. */
async function drive(def: WorkflowDefinition): Promise<string[]> {
  const h = await makeTempHome();
  homes.push(h);
  await h.home.workflowStore.register(def);
  const registry = createDefaultRegistry();
  for (const id of ['w', 'g']) {
    registry.register('handler', id, {
      id,
      execute: async () => ({ data: { ok: true } }),
    } as never);
  }
  registry.register('handler', 'boom', {
    id: 'boom',
    execute: async () => {
      throw new Error('the printer is on fire');
    },
  } as never);
  const lines: string[] = [];
  for (const kind of ['log', 'error', 'warn'] as const) {
    vi.spyOn(console, kind).mockImplementation((...a: unknown[]) => {
      lines.push(`${kind}: ${a.join(' ')}`);
    });
  }
  const store: RunStore = h.home.runStore;
  await runAgent(
    {
      store,
      workflowStore: h.home.workflowStore,
      provider: new (class extends LlmProvider {
        async callStep(): Promise<Record<string, unknown>> {
          return {};
        }
      })(),
      registry,
      gateHandler: async (runId: string, gate: PendingGate) => {
        lines.push('-- the gate is answered');
        await submitHumanResponse(store, def, { runId, gateId: gate.gate_id, choice: 'approve' });
      },
    } as never,
    { definition: def, params: {}, pollIntervalMs: 20 } as never,
  );
  vi.restoreAllMocks();
  return lines;
}
const remembered = (lines: string[]) =>
  lines.map((l, i) => [i, l] as const).filter(([, l]) => l.includes('remembered nothing'));

describe('gap 3 (1b-ii), check 8 — realm agent', () => {
  it('a writer whose key was not there, then a gated step in the same advanceRun call: the line prints once, before the gate', async () => {
    const lines = await drive(
      flow('g3u1bii-agent-a', {
        writer: {
          description: 'W.',
          execution: 'auto',
          handler: 'w',
          depends_on: [],
          remember: { as: 'customer', key: { id: 'context.resources.writer.id' }, keep_days: 30 },
        },
        review: {
          description: 'R.',
          execution: 'auto',
          trust: 'human_confirmed',
          depends_on: ['writer'],
          gate: GATE,
        },
      }),
    );
    const found = remembered(lines);
    const gateAt = lines.findIndex((l) => l.includes('⏸  Gate: review'));
    // (a) red when the line prints only after an `ok` reply (the call that opened the gate replies
    //     `confirm_required`), or twice; (b) prints the line, where it is and where the gate is.
    expect({
      lines: found.map(([, l]) => l),
      beforeGate: found.every(([i]) => gateAt !== -1 && i < gateAt),
    }).toEqual({
      lines: [
        "error: • Step 'writer' remembered nothing in 'customer': its key 'id' was not there.",
      ],
      beforeGate: true,
    });
  }, 60_000);

  it('a gated writer whose answer remembered nothing: the line prints once, after the gate wait', async () => {
    const lines = await drive(
      flow('g3u1bii-agent-b', {
        ask: {
          description: 'A.',
          execution: 'auto',
          handler: 'g',
          trust: 'human_confirmed',
          depends_on: [],
          gate: GATE,
          remember: { as: 'customer', key: { id: 'run.params.id' }, keep_days: 30 },
        },
      }),
    );
    const found = remembered(lines);
    const answeredAt = lines.indexOf('-- the gate is answered');
    // (a) red when the read that ends the gate wait is left out of the rule (the run then ends with
    //     no line), or the line prints twice; (b) prints the line and where it is.
    expect({
      lines: found.map(([, l]) => l),
      afterTheWait: found.every(([i]) => answeredAt !== -1 && i > answeredAt),
    }).toEqual({
      lines: ["error: • Step 'ask' remembered nothing in 'customer': its key 'id' was not there."],
      afterTheWait: true,
    });
  }, 60_000);

  it("correction 1: a writer whose key was not there, then a step that fails in the same advanceRun call: the line prints once, at the drive's stop", async () => {
    const lines = await drive(
      flow('g3u1bii-agent-c', {
        writer: {
          description: 'W.',
          execution: 'auto',
          handler: 'w',
          depends_on: [],
          remember: { as: 'customer', key: { id: 'context.resources.writer.id' }, keep_days: 30 },
        },
        breaks: { description: 'B.', execution: 'auto', handler: 'boom', depends_on: ['writer'] },
      }),
    );
    const found = remembered(lines);
    const failedAt = lines.findIndex((l) => l.includes('the printer is on fire'));
    const resumeAt = lines.findIndex((l) => l.includes('Resume:'));
    // (a) red when a stop that ends the drive without holding the judged record skips the rule (no
    //     line), or the line prints twice; (b) prints the line and where it is beside the failure's
    //     line and the way back in.
    expect({
      lines: found.map(([, l]) => l),
      afterTheFailure: found.every(([i]) => failedAt !== -1 && i > failedAt),
      beforeResume: found.every(([i]) => resumeAt !== -1 && i < resumeAt),
    }).toEqual({
      lines: [
        "error: • Step 'writer' remembered nothing in 'customer': its key 'id' was not there.",
      ],
      afterTheFailure: true,
      beforeResume: true,
    });
  }, 60_000);
});
