// run-untouched-cp3b.test.ts — CP-3b check 7: the run never reads the verdict record. A registered
// copy whose newest record by this version says it FAILS today's rules starts and steps exactly as
// before: the record is a report for the operator, never a gate at dispatch (Argo, n8n, Temporal,
// Trigger.dev and Windmill all pin the registered thing; none decides at execution).
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { afterEach, describe, expect, it } from 'vitest';
import { CURRENT_WORKFLOW_SCHEMA_VERSION, VERSION } from '@sensigo/realm';
import { handleExecuteStep } from './execute-step.js';
import { handleStartRun } from './start-run.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const homes: TempHome[] = [];
afterEach(async () => {
  for (const h of homes.splice(0).reverse()) await h.cleanup();
});

describe('CP-3b check 7 — a copy recorded as failing today’s rules runs as registered', () => {
  it('start_run starts it and execute_step steps it to the end', async () => {
    const h = await makeTempHome();
    homes.push(h);
    await h.stores.workflowStore.register({
      id: 'recorded-fail',
      name: 'Recorded fail',
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: {
        a: { description: 'A.', execution: 'agent', depends_on: [] },
        b: { description: 'B.', execution: 'agent', depends_on: ['a'] },
      },
    } as never);
    // The home's SQLite registry has the members; the server's option type has them optional.
    await h.stores.workflowStore.recordCheck!('recorded-fail', {
      realm: VERSION,
      verdict: 'fail',
      findings: ["Step 'a': a rule this version added"],
      not_run: [],
    });
    const standing = (await h.stores.workflowStore.listChecks!()).get('recorded-fail');
    const start = (await handleStartRun(
      { workflow_id: 'recorded-fail', params: {} },
      h.stores,
    )) as unknown as Record<string, unknown>;
    const runId = String(start['run_id']);
    const steps: unknown[] = [];
    for (const command of ['a', 'b']) {
      const r = (await handleExecuteStep(
        { run_id: runId, command, params: { done: command } },
        h.stores,
      )) as unknown as Record<string, unknown>;
      steps.push([command, r['status']]);
    }
    const run = (await h.stores.runStore.get(runId)).record;
    // (1) red when a start or a step keys a refusal on the record (break: refuse at start when the
    //     copy's newest row by this version says fail); (2) prints the row on record, the start's
    //     status, each step's status, the run's phase and its completed steps.
    expect({
      recorded: standing?.map((c) => c.verdict),
      start: start['status'],
      steps,
      phase: run.run_phase,
      completed: run.completed_steps,
    }).toEqual({
      recorded: ['fail'],
      start: 'ok',
      steps: [
        ['a', 'ok'],
        ['b', 'ok'],
      ],
      phase: 'completed',
      completed: ['a', 'b'],
    });
  });

  // GROUNDING for #651: 0.51.0 stored such a copy with a warning, and 0.52.0's refusal is at
  // validate, register and watch only. Nothing in that change can turn this red: a start reads the
  // store, never the loader. It goes red if a start ever judges the stored copy.
  it('GROUNDING: a stored copy whose name is a number still starts', async () => {
    const h = await makeTempHome();
    homes.push(h);
    await h.stores.workflowStore.register({
      id: 'mistyped',
      name: 5,
      version: 1,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      steps: { a: { description: 'A.', execution: 'agent', depends_on: [] } },
    } as never);
    const start = (await handleStartRun(
      { workflow_id: 'mistyped', params: {} },
      h.stores,
    )) as unknown as Record<string, unknown>;
    // (2) prints the start's status and its error.
    expect({ status: start['status'], error: start['error'] }).toEqual({
      status: 'ok',
      error: undefined,
    });
  });
});
