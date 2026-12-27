// outcome-unknown.ts — a step's code that ran outside this process, and ended before it answered.
import { brandClass, REALM_BRAND } from '../brand.js';
import { WorkflowError } from '../types/workflow-error.js';

/**
 * Thrown by a handler or an adapter whose code began a step and died with its process: nobody knows
 * whether it did its work (the payment may have gone out). The engine records nothing for the step, not
 * done and not failed, and its claim stays, as when Realm itself is killed there. It leaves the engine
 * as it is, with the run and the step. Any other error keeps its meaning: the step failed.
 */
export class StepOutcomeUnknown extends Error {
  /** The run and the step, said by the engine. */
  runId?: string;
  stepId?: string;
  constructor(
    readonly exitCode: number | null,
    readonly signal: string | null,
  ) {
    super(`The step's code stopped (${signal ?? `exit ${exitCode}`}) before it answered`);
    this.name = 'StepOutcomeUnknown';
  }
}

brandClass(StepOutcomeUnknown, Symbol.for('@sensigo/realm/StepOutcomeUnknown'), REALM_BRAND);

/** What is said of it: to `assistant`, who passes it on, or to the person at the terminal. */
export function outcomeUnknownError(err: StepOutcomeUnknown, assistant: boolean): WorkflowError {
  const command = `realm run reclaim ${err.runId}`;
  return new WorkflowError(
    `The code of step '${err.stepId}' stopped (${err.signal ?? `exit ${err.exitCode}`}) before it ` +
      `answered. Realm can't tell whether the step did its work, so it recorded nothing and won't run ` +
      `it again by itself. ` +
      (assistant
        ? `Ask the person to check that first. What they can do then: ${command}`
        : `Check that first. What you can do then: ${command}`),
    {
      code: 'ENGINE_INTERNAL',
      category: 'ENGINE',
      agentAction: 'report_to_user',
      retryable: false,
      details: { outcome_unknown: err.stepId, repair_command: command },
    },
  );
}
