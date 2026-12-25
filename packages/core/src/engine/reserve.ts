// reserve.ts — one run at a time makes a customer's offer: a `recall` with `reserve:` asks the store for
// the key, and just before a step that saves that memory calls its handler or service, Realm asks again.
//
// Which run holds a key is the store's `reserve` (core's one rule, `reservationDecision`); here is only
// what to ask, when, and what a step says when it is not its turn.
import type { RunRecord } from '../types/run-record.js';
import type { RecallConfig, WorkflowDefinition } from '../types/workflow-definition.js';
import { WorkflowError, type ErrorCode } from '../types/workflow-error.js';
import {
  memoryKeyHashOf,
  type MemoryReserveAnswer,
  type MemoryReserveRequest,
  type MemoryStore,
} from '../store/memory-store.js';
import { describeThrown } from '../release-line.js';
import { isRecallStep } from '../workflow/recall-block.js';
import { resolveInputMap } from './input-map.js';
import { keyPartOf } from './remember-stamp.js';
import { rememberedNothingWords } from './remember-words.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A `recall:` block that reserves. */
export type ReservingRecall = RecallConfig & {
  key: Record<string, string>;
  reserve: { for_days: number };
};

type Steps = Pick<WorkflowDefinition, 'steps'>;

/** The `recall:` block that reserves `memory`; `undefined` when no step does (the loader refuses two). */
export function reservingRecallOf(definition: Steps, memory: string): ReservingRecall | undefined {
  for (const step of Object.values(definition.steps)) {
    if (isRecallStep(step) && step.recall.memory === memory && step.recall.reserve !== undefined) {
      return step.recall as ReservingRecall;
    }
  }
  return undefined;
}

/** What a run asks a store for under `block`'s memory, at `at`; `starting` is the step about to send. */
export function reserveRequestOf(
  definition: Steps,
  block: ReservingRecall,
  key: Record<string, string>,
  asks: { run: Pick<RunRecord, 'id' | 'workflow_id'>; at: Date; starting?: string },
): MemoryReserveRequest {
  const { run, at, starting } = asks;
  return {
    workflow_id: run.workflow_id,
    asked_by: run.workflow_id,
    memory: block.memory,
    key_hash: memoryKeyHashOf(key),
    run_id: run.id,
    saving_steps: Object.keys(definition.steps).filter(
      (name) => definition.steps[name]!.remember?.as === block.memory,
    ),
    since: new Date(at.getTime() - block.within_days * DAY_MS),
    now: at,
    until: new Date(at.getTime() + block.reserve.for_days * DAY_MS),
    ...(starting !== undefined ? { starting_step: starting } : {}),
  };
}

/** The error of a step that uses a memory: `lead` and why, never retried. */
export function memoryError(
  step: string,
  lead: string,
  why: string,
  code: Extract<
    ErrorCode,
    | 'VALIDATION_EMPTY_VALUE'
    | 'ENGINE_MEMORY_UNAVAILABLE'
    | 'ENGINE_STORE_FAILED'
    | 'STATE_MEMORY_HELD'
  >,
): WorkflowError {
  return new WorkflowError(`Step '${step}' ${lead}: ${why}`, {
    code,
    category: code.slice(0, code.indexOf('_')) as 'VALIDATION' | 'ENGINE' | 'STATE',
    agentAction: 'stop',
    retryable: false,
    stepId: step,
  });
}

/** Refuses a store that keeps no memory: never answered as "nothing was saved". */
export function memoryOf(
  memory: MemoryStore | null | undefined,
  step: string,
  lead: string,
): MemoryStore {
  if (memory !== null && memory !== undefined) return memory;
  const why =
    "this run store keeps no memory. Run the workflow on a store that does, such as Realm's SQLite store.";
  throw memoryError(step, lead, why, 'ENGINE_MEMORY_UNAVAILABLE');
}

/** Asks the store. One that can't reserve, or that fails, stops the step: never a `reserved`. */
export async function askToReserve(
  store: MemoryStore,
  request: MemoryReserveRequest,
  step: string,
  lead: string,
): Promise<MemoryReserveAnswer> {
  if (store.reserve === undefined) {
    const why =
      "this run store can't reserve a memory for one run. Run the workflow on a store that can, such as Realm's SQLite store.";
    throw memoryError(step, lead, why, 'ENGINE_MEMORY_UNAVAILABLE');
  }
  try {
    return await store.reserve(request);
  } catch (err) {
    if (err instanceof WorkflowError) throw err;
    const why = `the memory could not be reserved: ${describeThrown(err)}`;
    throw memoryError(step, lead, why, 'ENGINE_STORE_FAILED');
  }
}

const NOT_STARTED = 'was not started';

/**
 * The check just before a step that saves a reserved memory calls its handler or service: resolves when
 * this run holds the key and the call may be made, throws when it may not. `undefined` for a step that
 * saves no reserved memory, so nothing is read or written for it. `nowOf` is read when the check runs.
 * The store can be busy for longer than the step's timeout. The step has then failed already, so the check
 * throws once its `signal` is aborted, whatever the store answered: a call made now would be one the
 * record says did not happen, and a resumed run would make a second.
 */
export function checkBeforeSendOf(
  definition: Steps,
  step: string,
  run: RunRecord,
  memory: MemoryStore | null | undefined,
  nowOf: () => Date,
): ((signal?: AbortSignal) => Promise<void>) | undefined {
  const saves = definition.steps[step]?.remember;
  const block = saves !== undefined ? reservingRecallOf(definition, saves.as) : undefined;
  if (saves === undefined || block === undefined) return undefined;
  return async (signal) => {
    const read = resolveInputMap(saves.key, {}, run);
    const key: Record<string, string> = {};
    for (const name of Object.keys(saves.key)) {
      const part = keyPartOf(read[name]);
      if ('reason' in part) {
        const why = rememberedNothingWords({ not_remembered: part.reason, key_name: name });
        const words = `'${saves.as}' is reserved by key, and ${why}.`;
        throw memoryError(step, NOT_STARTED, words, 'VALIDATION_EMPTY_VALUE');
      }
      key[name] = part.text;
    }
    const answer = await askToReserve(
      memoryOf(memory, step, NOT_STARTED),
      reserveRequestOf(definition, block, key, { run, at: nowOf(), starting: step }),
      step,
      NOT_STARTED,
    );
    signal?.throwIfAborted();
    if (answer.outcome === 'reserved') return;
    const why =
      answer.outcome === 'made'
        ? `run ${answer.run_id} already saved '${saves.as}' for this key at ${answer.at}.`
        : `'${saves.as}' for this key is reserved by run ${answer.run_id}, since ${answer.since}, until ${answer.until}.`;
    throw memoryError(step, NOT_STARTED, why, 'STATE_MEMORY_HELD');
  };
}
