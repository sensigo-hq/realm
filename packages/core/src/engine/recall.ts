// recall.ts — gap 3, unit 3b: what a step with `recall:` does when it runs — looks up what earlier
// runs of its workflow saved in one memory under one key, or (unit 4) under any key of a list, and with
// `newest_per` only the newest entry for each value of one saved field.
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
  NEWEST_PER_REACH,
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

type KeyText = Record<string, string>;

/** One key read from the run: the parts that can be used, and what is wrong with the first that can't. */
interface ReadKey {
  parts: KeyText;
  problem?: { reason: NotRememberedReason; name: string };
}

/** What a step looks under. */
export interface RecallKey {
  /** The keys to look under, each once; none when there is a `problem`. */
  keys: KeyText[];
  /** The key as the step records and returns it: a map, or `keys` when the block has a list. */
  shown: KeyText | KeyText[];
  /** Why there is no key to look under, and whether that is only because it is missing. */
  problem?: { why: string; missing: boolean };
}

const notLookedUp = (memory: string): string => `could not look up '${memory}'`;

function readKey(key: KeyText, run: RunRecord): ReadKey {
  const read = resolveInputMap(key, {}, run);
  const out: ReadKey = { parts: {} };
  for (const name of Object.keys(key)) {
    const part = keyPartOf(read[name]);
    if ('text' in part) out.parts[name] = part.text;
    else if (
      out.problem === undefined ||
      (MISSING.has(out.problem.reason) && !MISSING.has(part.reason))
    ) {
      out.problem = { reason: part.reason, name };
    }
  }
  return out;
}

const wordsOf = ({ reason, name }: NonNullable<ReadKey['problem']>): string =>
  rememberedNothingWords({ not_remembered: reason, key_name: name });

/**
 * The block's key, read from `run`. A part that always stops the step is reported before one that is
 * only missing, so `on_missing_key: empty` never hides it. In a list, a missing key is left out, two that
 * read the same are one, and one that can't be used stops the step whatever the others are. Refuses a
 * block the schema refuses.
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
  if (!Array.isArray(block.key)) {
    const { parts, problem } = readKey(block.key, run);
    if (problem === undefined) return { keys: [parts], shown: parts };
    const missing = MISSING.has(problem.reason);
    return { keys: [], shown: parts, problem: { why: `${wordsOf(problem)}.`, missing } };
  }
  const read = block.key.map((key) => readKey(key, run));
  const good = read.filter((key) => key.problem === undefined).map((key) => key.parts);
  const keys = [...new Map(good.map((parts) => [memoryKeyHashOf(parts), parts])).values()];
  const count = read.length;
  for (const [i, { problem }] of read.entries()) {
    if (problem === undefined || MISSING.has(problem.reason)) continue;
    const why = `${wordsOf(problem)} (key ${i + 1} of ${count}).`;
    return { keys: [], shown: keys, problem: { why, missing: false } };
  }
  if (keys.length > 0) return { keys, shown: keys };
  const why = `none of its ${count} keys was there.`;
  return { keys, shown: keys, problem: { why, missing: true } };
}

/** `MemoryStore.rowsForKey`'s order, for rows of more than one key: newest first; for equal `at`,
 *  `run_id` then `seq`, both ascending. */
function byNewestThenRun(a: MemoryRow, b: MemoryRow): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  if (a.run_id !== b.run_id) return a.run_id < b.run_id ? -1 : 1;
  return a.seq - b.seq;
}

/** Of `rows`, newest first, the first for each value of the saved field `name`, read as a key part is
 *  (7 and `"7"` are one value); a row whose field can't be one is kept. */
function newestPer(rows: MemoryRow[], name: string): MemoryRow[] {
  const seen = new Set<string>();
  return rows.filter(({ value }) => {
    const part = keyPartOf(Object.hasOwn(value, name) ? value[name] : undefined);
    if ('reason' in part) return true;
    if (seen.has(part.text)) return false;
    seen.add(part.text);
    return true;
  });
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
 * window, newest first, this run's own left out; with `newest_per`, the newest of each value among the
 * newest {@link NEWEST_PER_REACH}, and `limit` counts what is left. `now` is the attempt's one clock
 * reading: it bounds the window and judges each entry's keep time. Throws when the key cannot be used,
 * when `memory` is absent (the store keeps none), and when the store's read fails (the store's own
 * error). With `reserve`, it asks for the key first and adds what it was told: `reserved`, `state` and,
 * while another run holds the key, `holder`.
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
    const { why, missing } = key.problem;
    if (!missing || block.on_missing_key !== 'empty') {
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
    const request = reserveRequestOf(definition, block as ReservingRecall, key.keys[0]!, {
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
  const reach = block.newest_per !== undefined ? NEWEST_PER_REACH : limit;
  const rows: MemoryRow[] = [];
  for (const parts of key.keys) {
    try {
      rows.push(
        ...(await memory.rowsForKey({
          workflow_id: run.workflow_id,
          asked_by: run.workflow_id,
          memory: block.memory,
          key_hash: memoryKeyHashOf(parts),
          since: new Date(now.getTime() - block.within_days * DAY_MS),
          now,
          exclude_run_id: run.id,
          limit: reach + 1,
        })),
      );
    } catch (err) {
      if (err instanceof WorkflowError) throw err;
      const why = `the memory could not be read: ${describeThrown(err)}`;
      throw memoryError(step, lead, why, 'ENGINE_STORE_FAILED');
    }
  }
  // One key's rows are in order already, and stay as the store gave them.
  if (key.keys.length > 1) rows.sort(byNewestThenRun);
  const looked = rows.slice(0, reach);
  const kept = block.newest_per !== undefined ? newestPer(looked, block.newest_per) : looked;
  const items = withinCap(kept.slice(0, limit).map(itemOf));
  return {
    // First, so that `realm run inspect`, which cuts a long output, shows who holds the key.
    ...reservation,
    memory: block.memory,
    key: key.shown,
    read_at: now.toISOString(),
    items,
    truncated: rows.length > reach || items.length < kept.length,
  };
}
