// outcome-unknown.ts — a step's code that ran outside this process, and ended before it answered.
import { brandClass, REALM_BRAND } from '../brand.js';

/**
 * Thrown by a handler or an adapter whose code began a step and died with its process: nobody knows
 * whether it did its work (the payment may have gone out). The engine records nothing for the step, not
 * done and not failed, and its claim stays, as when Realm itself is killed there. It leaves the engine
 * as it is, with the step. Any other error keeps its meaning: the step failed.
 */
export class StepOutcomeUnknown extends Error {
  /** The step, said by the engine. */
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
