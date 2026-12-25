// recall.ts — gap 3, unit 3b: what a step with `recall:` does when it runs — looks up what earlier
// runs of its workflow saved in one memory under one key.
//
// The execution loop's dispatch calls it, so every way of running a workflow gets it. The key goes
// through what `remember:` puts its own through (the resolver, the text rule, the hash), so what one
// saves the other finds. It never answers a failed lookup with an empty list: that would read as
// "nothing was saved".
import type { NotRememberedReason, RunRecord } from '../types/run-record.js';
import type { RecallConfig, WorkflowDefinition } from '../types/workflow-definition.js';
import { WorkflowError } from '../types/workflow-error.js';
import { memoryKeyHashOf, type MemoryRow, type MemoryStore } from '../store/memory-store.js';
import { describeThrown } from '../release-line.js';
import {
  isRecallBlock,
  RECALL_LIMIT_DEFAULT,
  recallBlockProblems,
} from '../workflow/recall-block.js';
import { resolveInputMap } from './input-map.js';
import { keyPartOf, REMEMBER_VALUE_MAX_BYTES } from './remember-stamp.js';
import { rememberedNothingWords } from './remember-words.js';
import {
  askToReserve,
  memoryError,
  memoryOf,
  reserveRequestOf,
  type ReservingRecall,
} from './reserve.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The reasons `on_missing_key: empty` answers with an empty list; any other always stops the step. */
const MISSING: ReadonlySet<NotRememberedReason> = new Set(['key_absent', 'key_null', 'key_empty']);

/** A key read from the run: the parts that can be used, and what is wrong with the first that can't. */
export interface RecallKey {
  parts: Record<string, string>;
  problem?: { reason: NotRememberedReason; name: string };
}

const notLookedUp = (memory: string): string => `could not look up '${memory}'`;

/**
 * The block's key, read from `run`. A part that always stops the step is reported before one that is
 * only missing, so `on_missing_key: empty` never hides it. Refuses a block the schema refuses.
 */
export function recallKeyOf(step: string, block: RecallConfig, run: RunRecord): RecallKey {
  if (!isRecallBlock(block)) {
    throw new WorkflowError(recallBlockProblems(step, block).join(' '), {
      code: 'VALIDATION_WORKFLOW_SCHEMA',
      category: 'VALIDATION',
      agentAction: 'stop',
      retryable: false,
      stepId: step,
    });
  }
  const read = resolveInputMap(block.key, {}, run);
  const key: RecallKey = { parts: {} };
  for (const name of Object.keys(block.key)) {
    const part = keyPartOf(read[name]);
    if ('text' in part) key.parts[name] = part.text;
    else if (
      key.problem === undefined ||
      (MISSING.has(key.problem.reason) && !MISSING.has(part.reason))
    ) {
      key.problem = { reason: part.reason, name };
    }
  }
  return key;
}

/** One saved entry, as the step returns it: `choice` when a person was asked; `supplied_by` (`agent`)
 *  when the step that saved it was an agent step, so it means supplied by the writing step. */
function itemOf(row: MemoryRow) {
  return {
    run_id: row.run_id,
    workflow_version: row.workflow_version,
    step: row.step,
    at: row.at,
    ...(row.choice !== undefined ? { choice: row.choice } : {}),
    ...(row.supplied_by !== undefined ? { supplied_by: row.supplied_by } : {}),
    value: row.value,
  };
}

/** The first items whose JSON list stays within the cap; the newest always, whatever its size. */
function withinCap<T>(items: T[]): T[] {
  let bytes = 1; // `[`, then each item with the `,` or `]` after it
  let count = 0;
  for (const item of items) {
    bytes += Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (count > 0 && bytes > REMEMBER_VALUE_MAX_BYTES) break;
    count += 1;
  }
  return items.slice(0, count);
}

/**
 * What the step returns: the entries earlier runs of this workflow saved under `key` within the
 * window, newest first, this run's own left out. `now` is the attempt's one clock reading: it bounds
 * the window and judges each entry's keep time. Throws when the key cannot be used, when `memory` is
 * absent (the store keeps none), and when the store's read fails (the store's own error). With
 * `reserve`, it asks for the key first and adds what it was told: `reserved`, `state` and, while another
 * run holds the key, `holder`.
 */
export async function recalledEntries(
  step: string,
  block: RecallConfig,
  key: RecallKey,
  run: RunRecord,
  definition: Pick<WorkflowDefinition, 'steps'>,
  store: MemoryStore | null | undefined,
  now: Date,
): Promise<Record<string, unknown>> {
  const lead = notLookedUp(block.memory);
  if (key.problem !== undefined) {
    const { reason, name } = key.problem;
    const missing = MISSING.has(reason);
    if (!missing || block.on_missing_key !== 'empty') {
      const why = `${rememberedNothingWords({ not_remembered: reason, key_name: name })}.`;
      const remedy =
        missing && block.reserve === undefined
          ? " To go on with an empty list instead, set 'recall.on_missing_key: empty'."
          : '';
      throw memoryError(step, lead, why + remedy, 'VALIDATION_EMPTY_VALUE');
    }
  }
  const memory = memoryOf(store, step, lead);
  let reservation: Record<string, unknown> = {};
  if (block.reserve !== undefined) {
    const request = reserveRequestOf(definition, block as ReservingRecall, key.parts, {
      run,
      at: now,
    });
    const answer = await askToReserve(memory, request, step, lead);
    reservation = {
      reserved: answer.outcome === 'reserved',
      state: answer.outcome,
      ...(answer.outcome === 'waiting'
        ? { holder: { run_id: answer.run_id, since: answer.since, until: answer.until } }
        : {}),
    };
  }
  const limit = block.limit ?? RECALL_LIMIT_DEFAULT;
  let rows: MemoryRow[] = [];
  if (key.problem === undefined) {
    try {
      rows = await memory.rowsForKey({
        workflow_id: run.workflow_id,
        asked_by: run.workflow_id,
        memory: block.memory,
        key_hash: memoryKeyHashOf(key.parts),
        since: new Date(now.getTime() - block.within_days * DAY_MS),
        now,
        exclude_run_id: run.id,
        limit: limit + 1,
      });
    } catch (err) {
      if (err instanceof WorkflowError) throw err;
      const why = `the memory could not be read: ${describeThrown(err)}`;
      throw memoryError(step, lead, why, 'ENGINE_STORE_FAILED');
    }
  }
  const items = withinCap(rows.slice(0, limit).map(itemOf));
  return {
    // First, so that `realm run inspect`, which cuts a long output, shows who holds the key.
    ...reservation,
    memory: block.memory,
    key: key.parts,
    read_at: now.toISOString(),
    items,
    truncated: items.length < rows.length,
  };
}
