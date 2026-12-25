// recall-step-g3u3b.test.ts — gap 3, unit 3b, check 5: a `recall` step on a run store that keeps no
// memory, and on one whose memory cannot be read. No command reaches either: Realm's own stores keep
// memory, so these go through the engine. The step must stop and say which; an empty list would read
// as "no earlier offers".
//
// Every assertion carries (a) the change that turns it red and (b) what it prints.
import { describe, expect, it } from 'vitest';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  executeStep,
  WorkflowError,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { InMemoryStore } from './in-memory-store.js';

const support: WorkflowDefinition = {
  id: 'support',
  name: 'Support',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    recall_offers: {
      description: 'Look up earlier offers.',
      execution: 'auto',
      recall: {
        memory: 'offers',
        key: { customer_email: 'run.params.customer_email' },
        within_days: 90,
      },
    },
  },
};

/** Runs the step on `store` and returns the run's last entry and the reply's code and words. */
async function lookUp(store: InMemoryStore) {
  const { record } = await store.create({
    workflowId: 'support',
    workflowVersion: 1,
    params: { customer_email: 'maria@example.test' },
  });
  // No dispatcher: the host is not asked to run this step.
  const reply = await executeStep(store, support, {
    runId: record.id,
    command: 'recall_offers',
    input: {},
  });
  const { evidence, failed_steps } = (await store.get(record.id)).record;
  return { failed_steps, code: evidence.at(-1)?.error_code, errors: reply.errors };
}

describe('gap 3 (3b), check 5 — the store fails, or keeps no memory', () => {
  it('a store that keeps no memory: the step stops and says so', async () => {
    // (a) red when the step answers with an empty list; (b) prints the failed steps and the words.
    expect(await lookUp(new InMemoryStore({ memory: null }))).toEqual({
      failed_steps: ['recall_offers'],
      code: 'ENGINE_MEMORY_UNAVAILABLE',
      errors: [
        "Step 'recall_offers' could not look up 'offers': this run store keeps no memory. Run the workflow on a store that does, such as Realm's SQLite store.",
      ],
    });
  });

  it.each([
    {
      thrown: "the store's own error, passed on as it is",
      error: new WorkflowError('The database is busy.', {
        code: 'STATE_RUN_BUSY',
        category: 'STATE',
        agentAction: 'stop',
        retryable: true,
      }),
      code: 'STATE_RUN_BUSY',
      words: 'The database is busy.',
    },
    {
      thrown: 'an error that is not one of Realm’s, given the step and the memory',
      error: new Error('disk I/O error'),
      code: 'ENGINE_STORE_FAILED',
      words:
        "Step 'recall_offers' could not look up 'offers': the memory could not be read: disk I/O error",
    },
  ])('a store whose read fails with $thrown: the step stops', async ({ error, code, words }) => {
    const store = new InMemoryStore();
    store.memory!.rowsForKey = async () => {
      throw error;
    };
    // (a) red when a failed read becomes an empty list, or its error is replaced; (b) prints the
    //     failed steps, the code and the words.
    expect(await lookUp(store)).toEqual({
      failed_steps: ['recall_offers'],
      code,
      errors: [words],
    });
  });
});
