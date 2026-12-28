// renamed-steps.test.ts — a step that a move renamed (`move_run` with `renamed`), in the engine: the
// payment under its new name is the one that was made, or failed, under the old one. And the store
// kit's MOVE_RENAMES_STEPS law, red against a store that loses what a move keeps of a rename (the
// SQLite store runs the law in store-sqlite's contract-fidelity-616.test.ts).
//
// Every assertion carries (a) the change that turns it red and (b) what it prints.
import { expect, it } from 'vitest';
import {
  applyResume,
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  executeStep,
  ExtensionRegistry,
  findEligibleSteps,
  type RunRecord,
  type Snapshot,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { InMemoryStore } from './in-memory-store.js';
import { runStoreFidelityContract } from './run-store-fidelity-contract.js';

/** A refund whose payment step is named `pay`: the payment, then a receipt with its number. */
const refund = (version: number, pay: string): WorkflowDefinition => ({
  id: 'refund',
  name: 'Refund',
  version,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    [pay]: { description: 'Pay.', execution: 'auto', handler: 'bank', depends_on: [] },
    receipt: {
      description: 'Send the receipt.',
      execution: 'auto',
      handler: 'mail',
      depends_on: [pay],
      input_map: { number: `context.resources.${pay}.number` },
    },
  },
});

it.each([
  {
    payment: 'finished',
    bankDown: false,
    after: { failed: [], eligible: ['receipt'], paid: ['P-1'], receipts: ['P-1'] },
  },
  {
    payment: 'failed',
    bankDown: true,
    after: {
      failed: ['pay_refund'],
      eligible: [],
      paid: [],
      receipts: [],
      resumed: { paid: ['P-1'], receipts: ['P-1'] },
    },
  },
])(
  'check 1: a payment that $payment, renamed: the move makes no other, and the receipt has its number',
  async ({ bankDown, after }) => {
    const [paid, receipts]: [string[], unknown[]] = [[], []];
    let down = bankDown;
    const registry = new ExtensionRegistry();
    registry.register('handler', 'bank', {
      id: 'bank',
      execute: async () => {
        if (down) throw new Error('the bank is down');
        paid.push(`P-${paid.length + 1}`);
        return { data: { number: paid.at(-1) } };
      },
    });
    registry.register('handler', 'mail', {
      id: 'mail',
      execute: async (inputs) => {
        receipts.push(inputs.params['number']);
        return { data: {} };
      },
    });
    const store = new InMemoryStore();
    const [v1, v2] = [refund(1, 'pay'), refund(2, 'pay_refund')];
    const { record } = await store.create({
      workflowId: 'refund',
      workflowVersion: 1,
      params: {},
      definition: v1,
    });
    const { id: runId } = record;
    const now = async () => (await store.get(runId)).record;
    const step = (definition: WorkflowDefinition, command: string) =>
      executeStep(store, definition, { runId, command, input: {}, registry });
    /** Every step that can run, until none can. */
    const goOn = async () => {
      for (let next; (next = findEligibleSteps(v2, await now())[0]) !== undefined;)
        await step(v2, next);
    };
    await step(v1, 'pay');
    down = false;
    const { version: expected_version } = await now();
    const move = { kind: 'move_run', expected_version, door: 'realm_run_move' } as const;
    await store.settleStep(runId, { ...move, renamed: { pay: 'pay_refund' } }, v2);
    const { failed_steps: failed } = await now();
    const eligible = findEligibleSteps(v2, await now());
    await goOn();
    const said: Record<string, unknown> = {
      failed,
      eligible,
      paid: [...paid],
      receipts: [...receipts],
    };
    if (bankDown) {
      await store.update(applyResume(await now(), 'pay_refund', v2).run);
      await goOn();
      said['resumed'] = { paid, receipts };
    }
    // (a) red when the run's row keeps the old name (the payment is made again), or a later step
    //     looks the result up under the stored one (a receipt with no number); (b) prints what failed and
    //     what could run after the move, each payment and each receipt.
    expect(said).toEqual(after);
  },
);

it('check 3: MOVE_RENAMES_STEPS passes for InMemoryStore; rejects a store that loses the count beside the pairs', async () => {
  class NoCount extends InMemoryStore {
    override async get(runId: string): Promise<Snapshot> {
      const read = await super.get(runId);
      const moves = read.record.moves?.map(({ entries_before: _gone, ...move }) => move);
      const record: RunRecord = { ...read.record, ...(moves !== undefined ? { moves } : {}) };
      return { ...read, record };
    }
  }
  const said = [];
  for (const store of [new InMemoryStore(), new NoCount()]) {
    const law = runStoreFidelityContract({ store, definition: refund(1, 'pay'), stepName: 'pay' });
    const [renames] = law.filter((one) => one.law === 'MOVE_RENAMES_STEPS' && !one.skipped);
    said.push(
      await renames!.run().then(
        () => 'kept',
        (err: Error) => err.message.split('read back ')[1],
      ),
    );
  }
  // (a) red when a pair counts for an entry made after it, or the law does not read what a move
  //     keeps; (b) prints what the law said of each store.
  expect(said).toEqual([
    'kept',
    '{"done":["pay_refund","pay"],"moves":[{"renamed":{"pay":"pay_refund"},"failures_before":0},null],"stored":["pay","pay"],"today":[["pay","the first"],["pay","the second"]]}',
  ]);
});
