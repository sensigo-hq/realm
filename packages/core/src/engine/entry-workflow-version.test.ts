// entry-workflow-version.test.ts — every history entry the engine makes while it holds a definition names
// that definition's text (`definition_hash`): the whole text its call was given, not the run's own and
// not the copy the settlement works on. The real engine over InMemoryStore; one case per writer.
//
// Each run is created from version 1 of its workflow and driven with version 2, as an open run is after
// its file was registered again. So an entry that took the run's own hash shows `the run's text`, and one
// hashed from a changed copy `another text`.
import { describe, expect, it } from 'vitest';
import { createLeaseDouble, InMemoryStore, settableClock } from '@sensigo/realm-testing';
import {
  advanceRun,
  DEFAULT_VALIDATION_EXHAUSTION_THRESHOLD,
  drainFinalizers,
  executeChain,
  executeStep,
  submitHumanResponse,
} from './execution-loop.js';
import { reclaimStep, takeBackStep } from './reclaim-step.js';
import { ExtensionRegistry } from '../extensions/registry.js';
import type { StepHandlerResult } from '../extensions/step-handler.js';
import type { TraceBufferStore } from '../store/trace-buffer-store.js';
import type { EvidenceSnapshot } from '../types/run-record.js';
import type { StepDefinition, WorkflowDefinition } from '../types/workflow-definition.js';
import { WorkflowError } from '../types/workflow-error.js';
import { workflowVersionOf } from '../workflow/workflow-version.js';

const auto = (extra: Partial<StepDefinition> = {}): StepDefinition => ({
  description: 'S.',
  execution: 'auto',
  depends_on: [],
  ...extra,
});
const agent = (extra: Partial<StepDefinition> = {}): StepDefinition =>
  auto({ execution: 'agent', ...extra });
const cleanup = (handler: string): StepDefinition => ({
  description: 'Cleanup.',
  execution: 'finalizer',
  on_outcome: 'always',
  handler,
});
const asks = (gate: Partial<NonNullable<StepDefinition['gate']>> = {}): StepDefinition =>
  auto({
    handler: 'ok',
    trust: 'human_confirmed',
    gate: { choices: ['approve', 'refuse'], ...gate },
  });
/** A guard whose `when` cannot be evaluated: with one in the workflow the settlement works on a copy
 *  of the definition without that `when`. */
const badGuard = (after: string): StepDefinition => ({
  description: 'Guard.',
  execution: 'guard',
  depends_on: [after],
  when: 42 as unknown as string,
  abort_unless: `${after}.choice == 'approve'`,
});

const WHO = { by: 'maria', by_source: 'stated', channel: 'agent' } as const;
const NEEDS_CATEGORY = {
  type: 'object',
  required: ['category'],
  properties: { category: { type: 'string' } },
};
const MODEL_FAILURE = {
  kind: 'transient',
  stop_reason: 'no_retry_policy',
  message: 'Anthropic 503: overloaded',
  attempt: 1,
  error_class: 'api_status',
  status: 503,
} as const;

/** The handlers the cases name. */
function handlers(): ExtensionRegistry {
  const registry = new ExtensionRegistry();
  let tries = 0;
  const does: Record<string, () => StepHandlerResult> = {
    ok: () => ({ data: { status: 'open' } }),
    aborts: () => ({ abort: { message: 'stop' } }),
    throws: () => {
      throw new Error('disk full');
    },
    second_try: () => {
      tries += 1;
      if (tries === 1)
        throw new WorkflowError('the bank is busy', {
          code: 'SERVICE_HTTP_5XX',
          category: 'SERVICE',
          agentAction: 'wait_for_service',
          retryable: true,
        });
      return { data: { ok: true } };
    },
  };
  for (const [id, run] of Object.entries(does))
    registry.register('handler', id, { id, execute: async () => run() });
  return registry;
}

/** A run created from version 1 of a workflow with `steps`, and what drives it with version 2. */
async function start(steps: Record<string, StepDefinition>) {
  const clock = settableClock(new Date());
  const leases = createLeaseDouble();
  const store = new InMemoryStore({ clock, leases });
  const v1: WorkflowDefinition = { id: 'refund', name: 'Refund', version: 1, steps };
  const v2: WorkflowDefinition = { ...v1, version: 2 };
  const { record } = await store.create({
    workflowId: v1.id,
    workflowVersion: 1,
    params: {},
    definition: v1,
  });
  const runId = record.id;
  const registry = handlers();
  const dispatcher = async (_s: string, input: Record<string, unknown>) => ({ ...input });
  const call = { runId, registry, dispatcher };
  return {
    clock,
    leases,
    store,
    v2,
    runId,
    registry,
    dispatcher,
    step: (command: string, input: Record<string, unknown> = {}) =>
      executeStep(store, v2, { ...call, command, input }),
    /** Runs `step`, which asks a question; returns the question's id. */
    ask: async (command: string): Promise<string> => {
      const reply = await executeStep(store, v2, { ...call, command, input: {} });
      if (reply.gate === undefined) throw new Error(`fixture: no question (${reply.status})`);
      return reply.gate.gate_id;
    },
    /** Each entry: its step, how it is told apart, and whose text it names. */
    entries: async () => {
      const { record: run } = await store.get(runId);
      const texts = new Map<string | undefined, string>([
        [undefined, 'none'],
        [run.definition!.hash, "the run's text"],
        [workflowVersionOf(v2).hash, "the call's text"],
      ]);
      return run.evidence.map((e) => [
        e.step_id,
        kindOf(e),
        texts.get(e.definition_hash) ?? 'another text',
      ]);
    },
  };
}
type Started = Awaited<ReturnType<typeof start>>;

/** What tells `entry` apart in a case's list. */
function kindOf(entry: EvidenceSnapshot): string {
  const out = entry.output_summary;
  for (const mark of [
    'reclaimed',
    'compensating_unclaim',
    'gate_cancelled_by_abort',
    'gate_expired',
  ])
    if (out[mark] === true) return mark;
  if (entry.resolution === 'expired_default') return 'gate_expired';
  if (entry.kind === 'gate_response') return 'answer';
  if (out['aborted'] === true) return 'abort';
  if (entry.diagnostics?.settled_by_default === true) return 'default';
  return entry.status;
}

/** The step's answers have been refused as often as they may be, but once. */
async function lastAnswer({ store, runId }: Started, step: string): Promise<void> {
  const { record } = await store.get(runId);
  await store.update({
    ...record,
    validation_rejections: { [step]: DEFAULT_VALIDATION_EXHAUSTION_THRESHOLD - 1 },
  });
}

/** Per writer: the workflow's steps, what is done, and the entries it leaves. */
const CASES: ReadonlyArray<
  [string, Record<string, StepDefinition>, (run: Started) => Promise<unknown>, string[][]]
> = [
  [
    'attempts, a failed one tried again among them, and a cleanup step',
    {
      work: auto({
        handler: 'second_try',
        retry: { max_attempts: 2, backoff: 'fixed', base_delay_ms: 1 },
      }),
      tidy: cleanup('ok'),
    },
    async (r) => {
      await r.step('work');
      await drainFinalizers(r.store, r.v2, r.registry, r.runId);
    },
    [
      ['work', 'error'],
      ['work', 'success'],
      ['tidy', 'success'],
    ],
  ],
  [
    "a handler's abort, and cleanup steps that abort and that fail",
    { work: auto({ handler: 'aborts' }), tidy: cleanup('aborts'), close: cleanup('throws') },
    async (r) => {
      await r.step('work');
      await drainFinalizers(r.store, r.v2, r.registry, r.runId);
    },
    [
      ['work', 'abort'],
      ['tidy', 'abort'],
      ['close', 'error'],
    ],
  ],
  [
    'an answer, with the guard it lets run, whose `when` cannot be evaluated',
    { manager_ok: asks(), check: badGuard('manager_ok') },
    async (r) => {
      const gateId = await r.ask('manager_ok');
      await submitHumanResponse(r.store, r.v2, { runId: r.runId, gateId, choice: 'approve' });
    },
    [
      ['manager_ok', 'success'],
      ['manager_ok', 'answer'],
      ['check', 'error'],
    ],
  ],
  ...(
    [
      ['passes', "manager_ok.choice == 'approve'", 'success'],
      ['fires', "manager_ok.choice == 'refuse'", 'abort'],
      ['cannot read its path', "nobody.choice == 'approve'", 'error'],
      ['cannot be read', 42 as unknown as string, 'error'],
    ] as const
  ).map(([what, abort_unless, kind]): (typeof CASES)[number] => [
    `a guard after an answer that ${what}`,
    {
      manager_ok: asks(),
      check: {
        description: 'G.',
        execution: 'guard',
        depends_on: ['manager_ok'],
        abort_unless,
      },
    },
    async (r) => {
      const gateId = await r.ask('manager_ok');
      await submitHumanResponse(r.store, r.v2, { runId: r.runId, gateId, choice: 'approve' });
    },
    [
      ['manager_ok', 'success'],
      ['manager_ok', 'answer'],
      ['check', kind],
    ],
  ]),
  [
    'a guard that starts the run, whose path cannot be read',
    {
      check: { description: 'G.', execution: 'guard', abort_unless: "nobody.choice == 'approve'" },
      work: auto({ handler: 'ok', depends_on: ['check'] }),
    },
    (r) => advanceRun(r.store, r.v2, { runId: r.runId, registry: r.registry }),
    [['check', 'error']],
  ],
  ...(['settle_default', 'abort'] as const).map((on_expiry): (typeof CASES)[number] => [
    `a question that ran out of time (${on_expiry})`,
    {
      manager_ok: asks({
        timeout_seconds: 60,
        on_expiry,
        ...(on_expiry === 'settle_default' ? { default_choice: 'refuse' } : {}),
      }),
      // With it the settlement works on a copy of the definition.
      check: badGuard('manager_ok'),
    },
    async (r) => {
      const gateId = await r.ask('manager_ok');
      await r.clock.set(new Date(Date.now() + 120_000));
      await r.store.settleStep(r.runId, { kind: 'expire_gate', gateId }, r.v2);
    },
    [
      ['manager_ok', 'success'],
      ['manager_ok', 'gate_expired'],
      ...(on_expiry === 'settle_default' ? [['check', 'error']] : []),
    ],
  ]),
  [
    "a question cancelled by another step's abort",
    { manager_ok: asks(), work: auto({ handler: 'aborts' }), check: badGuard('manager_ok') },
    async (r) => {
      const { record } = await r.store.claimStep(r.runId, 'work', r.v2);
      await r.ask('manager_ok');
      await r.store.settleStep(
        r.runId,
        {
          kind: 'settle_step',
          step: 'work',
          outcome: 'abort',
          claimToken: record.claims!['work']!.token!,
          evidence: [],
          abort: { stepId: 'work', abortMessage: 'stop' },
        },
        r.v2,
      );
    },
    [
      ['manager_ok', 'success'],
      ['manager_ok', 'gate_cancelled_by_abort'],
    ],
  ],
  [
    'answers refused too often',
    { classify: agent({ output_schema: NEEDS_CATEGORY }) },
    async (r) => {
      await lastAnswer(r, 'classify');
      await r.step('classify');
    },
    [['classify', 'error']],
  ],
  [
    'answers refused too often, with a default answer',
    {
      classify: agent({
        output_schema: NEEDS_CATEGORY,
        validation_exhaustion: { mode: 'default', default_output: { category: 'other' } },
      }),
    },
    async (r) => {
      await lastAnswer(r, 'classify');
      await r.step('classify');
    },
    [['classify', 'default']],
  ],
  [
    'a model request that failed, then the default answer',
    {
      classify: agent({
        on_model_failure: 'default',
        validation_exhaustion: { default_output: { category: 'other' } },
      }),
    },
    (r) =>
      executeChain(r.store, r.v2, {
        runId: r.runId,
        command: 'classify',
        input: {},
        dispatcher: r.dispatcher,
        modelFailure: MODEL_FAILURE,
      }),
    [
      ['classify', 'error'],
      ['classify', 'default'],
    ],
  ],
  [
    'a claim given back: the trace buffer cannot be read after the claim',
    { classify: agent() },
    (r) => {
      let reads = 0;
      const traceBufferStore = {
        read: async () => {
          reads += 1;
          if (reads > 1) throw new Error('disk full');
          return [];
        },
        delete: async () => {},
      } as unknown as TraceBufferStore;
      return executeStep(r.store, r.v2, {
        runId: r.runId,
        command: 'classify',
        input: {},
        dispatcher: r.dispatcher,
        traceBufferStore,
      });
    },
    [['classify', 'compensating_unclaim']],
  ],
  [
    'a claim taken back by a program, then by a person',
    { classify: agent() },
    async (r) => {
      const claim = async () => {
        const made = await r.leases.hold();
        if (!('held' in made)) throw new Error('fixture: no lease');
        const claimed = await r.store.claimStep(r.runId, 'classify', r.v2, undefined, made.held);
        r.leases.set(made.held.id, 'dead');
        return claimed.record.claims!['classify']!;
      };
      const options = { expectToken: (await claim()).token!, drivenBy: WHO, definition: r.v2 };
      await takeBackStep(r.store, r.runId, 'classify', options);
      const { since } = await claim();
      await reclaimStep(r.store, r.runId, 'classify', {
        force: true,
        definition: r.v2,
        claimed_at: since!,
      });
    },
    [
      ['classify', 'reclaimed'],
      ['classify', 'reclaimed'],
    ],
  ],
];

describe('every entry the engine makes names the whole text of the definition its call was given', () => {
  it.each(CASES)('%s', async (_what, steps, act, expected) => {
    const run = await start(steps);
    await act(run);
    // (1) red when a writer names no text (`none`), the run's own, or the settlement's changed copy
    //     (`another text`); (2) prints each entry: its step, its kind and whose text it names.
    expect(await run.entries()).toEqual(expected.map((e) => [...e, "the call's text"]));
  });

  it('a reclaim given no definition: its entry names none', async () => {
    const run = await start({ classify: agent() });
    const { record } = await run.store.claimStep(run.runId, 'classify', run.v2);
    const late = { ...record.claims!['classify']!, deadline: '2026-01-01T00:00:00.000Z' };
    await run.store.update({ ...record, claims: { classify: late } });
    await reclaimStep(run.store, run.runId, 'classify');
    // (1) red when the entry borrows a text, the run's own; (2) prints the entry as above.
    expect(await run.entries()).toEqual([['classify', 'reclaimed', 'none']]);
  });
});
