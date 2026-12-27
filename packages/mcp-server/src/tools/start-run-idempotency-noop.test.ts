// Issue-2 headline regression: re-encountering a TERMINAL aborted run through a permanent
// idempotency key must be a clean no-op — start_run / start_run_batch must NOT re-drive or un-abort it.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CURRENT_WORKFLOW_SCHEMA_VERSION } from '@sensigo/realm';
import type { WorkflowDefinition, RunRecord, RunStore, WorkflowRegistrar } from '@sensigo/realm';
import { handleStartRun } from './start-run.js';
import { handleStartRunBatch } from './start-run-batch.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

// guard_step aborts → its downstream `process` (auto, none_failed) has only a *skipped* dependency,
// so pre-fix start_run found it eligible and re-executed it on the terminal run.
const workflow: WorkflowDefinition = {
  id: 'cs1',
  name: 'CS1',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    guard_step: { description: 'Guard', execution: 'agent', depends_on: [] },
    process: {
      description: 'Process',
      execution: 'auto',
      depends_on: ['guard_step'],
      trigger_rule: 'none_failed',
    },
  },
};

const IDEMPOTENCY_KEY = 'cs1-live-12345';

describe('start_run / start_run_batch on a terminal aborted run (idempotency no-op)', () => {
  let h: TempHome;
  let runStore: RunStore;
  let workflowStore: WorkflowRegistrar;

  beforeEach(async () => {
    h = await makeTempHome();
    runStore = h.stores.runStore;
    workflowStore = h.stores.workflowStore;
    await workflowStore.register(workflow);
  });
  afterEach(async () => {
    await h.cleanup();
  });

  /** Seeds a terminal aborted run carrying the permanent idempotency key. */
  async function seedAbortedRun(): Promise<RunRecord> {
    const { record: run } = await runStore.create({
      workflowId: 'cs1',
      workflowVersion: 1,
      params: {},
      idempotencyKey: IDEMPOTENCY_KEY,
    });
    await runStore.update({
      ...run,
      run_phase: 'aborted',
      terminal_state: true,
      sealed_by: { arm: 'guard_abort' },
      terminal_reason: "Guard 'guard_step' aborted the run",
      aborted_at: { step_id: 'guard_step' },
      skipped_steps: ['guard_step'], // aborting step skipped, NOT failed
    });
    return (await runStore.get(run.id)).record;
  }

  it('start_run re-encountering the key leaves the run byte-unchanged (no re-drive, no un-abort)', async () => {
    const before = await seedAbortedRun();

    await handleStartRun(
      { workflow_id: 'cs1', idempotency_key: IDEMPOTENCY_KEY },
      { runStore, workflowStore },
    );

    const { record: after } = await runStore.get(before.id);
    // The invariant (not a specific corrupted phase): the record is untouched.
    expect(after).toEqual(before);
    expect(after.run_phase).toBe('aborted');
    expect(after.terminal_state).toBe(true);
    expect(after.failed_steps).not.toContain('process'); // downstream NOT re-driven into failed_steps
    expect(after.version).toBe(before.version); // no write
  });

  it('start_run_batch re-encountering the key leaves the run byte-unchanged', async () => {
    const before = await seedAbortedRun();

    const result = await handleStartRunBatch(
      { workflow_id: 'cs1', items: [{ params: {}, idempotency_key: IDEMPOTENCY_KEY }] },
      { runStore, workflowStore },
    );

    // Batch returns the existing run id (deduped) and never drives it.
    expect(result.started[0]?.run_id).toBe(before.id);
    const { record: after } = await runStore.get(before.id);
    expect(after).toEqual(before);
    expect(after.run_phase).toBe('aborted');
    expect(after.terminal_state).toBe(true);
    expect(after.version).toBe(before.version);
  });
});

describe('start_run / start_run_batch that find an open run held to an earlier version', () => {
  it('both say what comes next by the run’s own version', async () => {
    const h = await makeTempHome();
    try {
      const { runStore, workflowStore } = h.stores;
      const step = { description: 'S', execution: 'agent' as const, depends_on: [] };
      const v1: WorkflowDefinition = { ...workflow, id: 'refund', steps: { ask_finance: step } };
      await workflowStore.register(v1);
      const key = { idempotency_key: 'order-1' };
      const stores = { runStore, workflowStore };
      const { run_id } = await handleStartRun({ workflow_id: 'refund', ...key }, stores);
      await workflowStore.register({ ...v1, version: 2, steps: { pay: step } });
      const again = await handleStartRun({ workflow_id: 'refund', ...key }, stores);
      const batch = await handleStartRunBatch(
        { workflow_id: 'refund', items: [{ params: {}, ...key }] },
        stores,
      );
      // (a) red when the registered version describes the run found: the reply then sends the assistant
      //     to 'pay', a step the run does not have; (b) prints the run found and the steps named.
      const named = (said: string): string[] =>
        ['ask_finance', 'pay'].filter((x) => said.includes(`'${x}'`));
      expect([
        [again.run_id, named(JSON.stringify(again))],
        [batch.started[0]!.run_id, named(JSON.stringify(batch.started[0]))],
      ]).toEqual([
        [run_id, ['ask_finance']],
        [run_id, ['ask_finance']],
      ]);
    } finally {
      await h.cleanup();
    }
  });
});
