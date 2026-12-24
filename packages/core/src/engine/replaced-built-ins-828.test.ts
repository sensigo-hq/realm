// replaced-built-ins-828.test.ts — #828 unit 3b (prompt feat-828-u3b-replies-say-replacement.md rev
// 2.1): the library's own replies say when a step's code replaced one of Realm's built-ins. Check 8
// (core's `executeStep`, for code the program hosting Realm registered itself) and check 3's cells
// that only the library reaches (`executeEngineStep`; two attempts of one step plus a second replaced
// step, through `advanceRun`).
//
// Every cell runs the real engine over InMemoryStore; the replacement is registered by this file as
// the hosting program would. Names and data are synthetic. Every assertion carries (1) the change
// that turns it red and (2) what it prints when it fails.
import { describe, expect, it } from 'vitest';
import { InMemoryStore } from '@sensigo/realm-testing';
import { advanceRun, executeEngineStep, executeStep } from './execution-loop.js';
import { createDefaultRegistry } from '../extensions/default-registry.js';
import { codeTextOf } from '../extensions/code-text.js';
import { WorkflowError } from '../types/workflow-error.js';
import type { StepHandler } from '../extensions/step-handler.js';
import type { StepDefinition, WorkflowDefinition } from '../types/workflow-definition.js';

/** The hosting program's own `check_quotes`, in place of Realm's: finds every quote. */
const hostCheck: StepHandler = {
  id: 'check_quotes',
  execute: async () => ({ data: { all_found: true } }),
};

/** A `check_quotes` in place of Realm's that is busy once per run, then finds every quote. Its error is
 *  retryable, so `retry` runs the second attempt in the same call. */
function busyOnce(): StepHandler {
  const seen = new Set<string>();
  return {
    id: 'check_quotes',
    execute: async (_inputs, ctx) => {
      if (!seen.has(ctx.run_id)) {
        seen.add(ctx.run_id);
        throw new WorkflowError('the fictional quote service is busy', {
          code: 'ENGINE_HANDLER_FAILED',
          category: 'ENGINE',
          agentAction: 'stop',
          retryable: true,
        });
      }
      return { data: { all_found: true } };
    },
  };
}

/** Realm's default registry with `impl` registered as `check_quotes` by the hosting program. */
function hosting(impl: StepHandler) {
  const registry = createDefaultRegistry();
  registry.register('handler', 'check_quotes', impl);
  return registry;
}

const auto = (extra: Partial<StepDefinition>): StepDefinition => ({
  description: 'S.',
  execution: 'auto',
  depends_on: [],
  ...extra,
});

function wf(steps: Record<string, StepDefinition>): WorkflowDefinition {
  return {
    id: `u3b-core-${Math.random().toString(36).slice(2)}`,
    name: 'Replaced built-ins',
    version: 1,
    steps,
  };
}

/** The line the replies carry for host-registered code, written out here from the words of the
 *  prompt's Words 1 (not composed by the code under test). */
const hostLine = (step: string, impl: StepHandler): string => {
  const text = codeTextOf(impl);
  if (!('code_text_sha256' in text)) throw new Error('fixture: the code text could not be read');
  return `Step '${step}' was served by code registered by the program hosting Realm (code text sha256 ${text.code_text_sha256.slice(0, 12)}), in place of Realm's built-in handler 'check_quotes'.`;
};

describe('#828 unit 3b — the library’s replies list the steps whose code replaced a built-in', () => {
  // Check 8, the library: an embedder that registered the replacement itself.
  it("check 8: core executeStep's reply carries the list and the line for host-registered code", async () => {
    const def = wf({ quote_check: auto({ handler: 'check_quotes' }) });
    const store = new InMemoryStore();
    const runId = (await store.create({ workflowId: def.id, workflowVersion: 1, params: {} }))
      .record.id;
    const reply = await executeStep(store, def, {
      runId,
      command: 'quote_check',
      input: {},
      registry: hosting(hostCheck),
    });
    // (1) red when the member is added only in the MCP layer (core's reply carries none), or the line
    //     is not at the end of the engine's warnings; (2) prints the status, the member and the
    //     warnings.
    expect({
      status: reply.status,
      replaced: reply.replaced_built_ins,
      lines: reply.warnings.filter((w) => w.startsWith('Step ')),
      last: reply.warnings.at(-1),
    }).toEqual({
      status: 'ok',
      replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
      lines: [hostLine('quote_check', hostCheck)],
      last: hostLine('quote_check', hostCheck),
    });
  });

  // Check 3, core executeEngineStep: the engine's own way to run an auto step.
  it("check 3 (executeEngineStep): the reply carries the step's entry and its line", async () => {
    const def = wf({ quote_check: auto({ handler: 'check_quotes' }) });
    const store = new InMemoryStore();
    const { record: run } = await store.create({
      workflowId: def.id,
      workflowVersion: 1,
      params: {},
    });
    const reply = await executeEngineStep(store, def, {
      runId: run.id,
      step: 'quote_check',
      run,
      registry: hosting(hostCheck),
    });
    // (1) red when the list is computed only in executeChain (or any one entry), so this entry's reply
    //     carries none; (2) prints the status, the member and the replacement lines.
    expect({
      status: reply.status,
      replaced: reply.replaced_built_ins,
      lines: reply.warnings.filter((w) => w.startsWith('Step ')),
    }).toEqual({
      status: 'ok',
      replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
      lines: [hostLine('quote_check', hostCheck)],
    });
  });

  // Check 3, two attempts of one step plus a second replaced step: one entry per step, in the order
  // of their first entry (the record's order, which is not the names' order here).
  it('check 3 (two attempts, two steps): one entry per step in record order, each line once', async () => {
    const impl = busyOnce();
    const def = wf({
      zeta_check: auto({ handler: 'check_quotes', retry: { max_attempts: 2 } }),
      alpha_check: auto({ handler: 'check_quotes', depends_on: ['zeta_check'] }),
    });
    const store = new InMemoryStore();
    const runId = (await store.create({ workflowId: def.id, workflowVersion: 1, params: {} }))
      .record.id;
    const reply = await advanceRun(store, def, { runId, registry: hosting(impl) });
    const { record } = await store.get(runId);
    // (1) red when the list is computed only in executeChain (advanceRun's reply carries none), or an
    //     entry is kept per attempt (zeta_check twice), or the entries are sorted by name; (2) prints
    //     the record's attempt order, the member and the replacement lines.
    expect({
      attempts: record.evidence.map((e) => `${e.step_id}:${e.status}`),
      replaced: reply.replaced_built_ins,
      lines: reply.warnings.filter((w) => w.startsWith('Step ')),
    }).toEqual({
      attempts: ['zeta_check:error', 'zeta_check:success', 'alpha_check:success'],
      replaced: [
        { step: 'zeta_check', kind: 'handler', name: 'check_quotes' },
        { step: 'alpha_check', kind: 'handler', name: 'check_quotes' },
      ],
      lines: [hostLine('zeta_check', impl), hostLine('alpha_check', impl)],
    });
  });
});
