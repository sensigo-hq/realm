// unsaved-tries-contract.ts: the laws of a store's unsaved tries (`RunStore.unsavedTries`), what the
// tries of an agent step had already done before their result was saved. The purge pair is a
// `PerRunArtifactStore` like every other one: a file wiring this family runs
// `perRunArtifactStoreContract` on `store.unsavedTries` too.
//
// Pure case descriptors (no test framework is imported). Each case builds its own store through the
// adapter, on a clock the case moves and counts, and creates its run through the store. A failing case
// throws an error that names the law, what was expected and what the store gave.
import { isDeepStrictEqual } from 'node:util';
import {
  markTestClock,
  type Clock,
  type RunStore,
  type UnsavedTry,
  type UnsavedTryRequest,
  type UnsavedTryStore,
} from '@sensigo/realm';
import { settableClock } from '../clock/settable-clock.js';

/**
 * The laws, by name (each name says what a failure means):
 * - `UT_SAVE_REPLACES` — a second save of a try replaces its tool calls and its texts whole: a text that
 *   is not given again is gone, and there is still one row. The same try id on another step, and on
 *   another run, is a row of its own.
 * - `UT_TIMES` — `started_at` is the store's raw reading at the first save and stays; `saved_at` is the
 *   raw reading of each save, also when the clock went back. A save takes one reading; `clear`, `read`
 *   and the purge pair take none.
 * - `UT_KEEPS_FIVE` — after a save a step has at most 5 tries: a newer one without a tool call goes
 *   before an older one with one, then the oldest goes, never the one just saved, also when it has no
 *   tool call. Another step's tries stay.
 * - `UT_CLEAR` — `clear` deletes that one try; a try that is not there, and a run that does not exist,
 *   are fine.
 * - `UT_READ_ORDER` — `read` gives a run's tries by `started_at`, then `step_id`, then `try_id`, and
 *   none for a run without any.
 * - `UT_KEEPS_FIELDS` — a field of a tool call the store does not know comes back as it was given, and
 *   the texts too.
 * - `UT_NO_RUN` — a save for a run the store does not have answers `run_not_found` and writes nothing.
 * - `UT_NO_RUN_WRITE` — a save, a dropped try and a clear leave the run's `version` and `updated_at`.
 */
export const UNSAVED_TRIES_LAWS = [
  'UT_SAVE_REPLACES',
  'UT_TIMES',
  'UT_KEEPS_FIVE',
  'UT_CLEAR',
  'UT_READ_ORDER',
  'UT_KEEPS_FIELDS',
  'UT_NO_RUN',
  'UT_NO_RUN_WRITE',
] as const;

export type UnsavedTriesLaw = (typeof UNSAVED_TRIES_LAWS)[number];

/** Adapter a calling test file supplies to run the family against one kind of store. */
export interface UnsavedTriesContractAdapter {
  /** A name for the store, at the start of each case's `name`. */
  storeName: string;
  /** Builds a fresh store on `clock` that keeps unsaved tries (`store.unsavedTries`). */
  makeStore(o: { clock: Clock }): Promise<{ store: RunStore; dispose?(): Promise<void> }>;
}

export interface UnsavedTriesContractCase {
  law: UnsavedTriesLaw;
  name: string;
  run: () => Promise<void>;
}

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const iso = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString();

const REFUND = { name: 'send_refund', answered: true };
const TICKET = { name: 'update_ticket', answered: false };
/** The text of one model request that has no reply yet. */
const TEXT = {
  recorded: true,
  dialect: 'anthropic_messages',
  messages: { m1: { text: '{"role":"user","content":"Refund Maria."}' } },
  requests: [{ request_id: null, input: ['m1'], reply: null }],
  tool_list: null,
} as unknown as NonNullable<UnsavedTryRequest['model_text']>;

interface Bench {
  readonly store: RunStore;
  readonly tries: UnsavedTryStore;
  /** The run the case saves tries of. */
  readonly run: string;
  /** Sets the clock to `T0` plus `seconds`. */
  at(seconds: number): Promise<void>;
  /** How many readings the store took since the bench was built. */
  reads(): number;
  /** Saves a try of the run with `tools`, `overrides` last. */
  save(
    try_id: string,
    tools: UnsavedTryRequest['tools'],
    overrides?: Partial<UnsavedTryRequest>,
  ): Promise<unknown>;
  /** The run's tries, `step/try` each. */
  ids(): Promise<string[]>;
}

const LAWS: Record<UnsavedTriesLaw, { says: string; run(b: Bench): Promise<[unknown, unknown]> }> =
  {
    UT_SAVE_REPLACES: {
      says: 'a second save replaces the try whole',
      run: async (b) => {
        const { record: other } = await b.store.create({
          workflowId: 'wf-unsaved-tries',
          workflowVersion: 1,
          params: {},
        });
        await b.save('t1', [REFUND, TICKET], { model_text: TEXT });
        await b.save('t1', [TICKET]);
        await b.save('t1', [REFUND], { step_id: 'notify' });
        await b.save('t1', [], { run_id: other.id });
        const row = { run_id: b.run, try_id: 't1', started_at: iso(0), saved_at: iso(0) };
        return [
          [await b.tries.read(b.run), (await b.tries.read(other.id)).length],
          [
            [
              { ...row, step_id: 'notify', tools: [REFUND] },
              { ...row, step_id: 'refund', tools: [TICKET] },
            ],
            1,
          ],
        ];
      },
    },
    UT_TIMES: {
      says: 'started_at stays, saved_at is each save’s raw reading, one reading a save',
      run: async (b) => {
        const times: unknown[] = [];
        const counted = b.reads();
        for (const seconds of [10, 25, 5]) {
          await b.at(seconds);
          await b.save('t1', [REFUND]);
          const [row] = await b.tries.read(b.run);
          times.push([row?.started_at, row?.saved_at]);
        }
        const saves = b.reads() - counted;
        await b.tries.clear(b.run, 'refund', 'another');
        await b.tries.statAllForRun(b.run);
        await b.tries.deleteAllForRun(b.run);
        return [
          { times, saves, others: b.reads() - counted - saves },
          {
            times: [
              [iso(10), iso(10)],
              [iso(10), iso(25)],
              [iso(10), iso(5)],
            ],
            saves: 3,
            others: 0,
          },
        ];
      },
    },
    UT_KEEPS_FIVE: {
      says: 'five tries a step: without a call first, then the oldest, never the one just saved',
      run: async (b) => {
        const seen: string[][] = [];
        await b.save('other-step', [], { step_id: 'notify' });
        const tries: [string, UnsavedTryRequest['tools']][] = [
          ['1-called', [REFUND]],
          ['2-called', [REFUND]],
          ['3-empty', []],
          ['4-called', [REFUND]],
          ['5-empty', []],
          ['6-called', [REFUND]],
          ['7-called', [REFUND]],
          ['8-called', [REFUND]],
          ['9-empty', []],
        ];
        for (const [i, [id, tools]] of tries.entries()) {
          await b.at(i + 1);
          await b.save(id, tools);
          if (i >= 4) seen.push(await b.ids());
        }
        const step = (...ids: string[]): string[] => [
          'notify/other-step',
          ...ids.map((id) => `refund/${id}`),
        ];
        return [
          seen,
          [
            step('1-called', '2-called', '3-empty', '4-called', '5-empty'),
            step('1-called', '2-called', '4-called', '5-empty', '6-called'),
            step('1-called', '2-called', '4-called', '6-called', '7-called'),
            step('2-called', '4-called', '6-called', '7-called', '8-called'),
            step('4-called', '6-called', '7-called', '8-called', '9-empty'),
          ],
        ];
      },
    },
    UT_CLEAR: {
      says: 'clear deletes one try, and an absent one is fine',
      run: async (b) => {
        await b.save('t1', [REFUND]);
        await b.save('t2', [REFUND]);
        await b.save('t1', [REFUND], { step_id: 'notify' });
        await b.tries.clear(b.run, 'refund', 't1');
        await b.tries.clear(b.run, 'refund', 't1');
        await b.tries.clear('run-that-is-not-there', 'refund', 't1');
        return [await b.ids(), ['notify/t1', 'refund/t2']];
      },
    },
    UT_READ_ORDER: {
      says: 'read orders by started_at, then step, then try',
      run: async (b) => {
        await b.at(2);
        await b.save('b', [REFUND], { step_id: 'refund' });
        await b.save('a', [REFUND], { step_id: 'refund' });
        await b.save('z', [REFUND], { step_id: 'notify' });
        await b.at(1);
        await b.save('late', [REFUND], { step_id: 'refund' });
        await b.at(3);
        await b.save('z', [], { step_id: 'notify' });
        return [
          [await b.ids(), await b.tries.read('run-that-is-not-there')],
          [['refund/late', 'notify/z', 'refund/a', 'refund/b'], []],
        ];
      },
    },
    UT_KEEPS_FIELDS: {
      says: 'a tool call’s other fields and the texts come back as given',
      run: async (b) => {
        const call = { ...REFUND, call_id: 'c-1', answer: { amount: 49, tags: ['late'] } };
        await b.save('t1', [call, TICKET], { model_text: TEXT });
        const [row] = await b.tries.read(b.run);
        return [
          { tools: row?.tools, model_text: row?.model_text },
          { tools: [call, TICKET], model_text: TEXT },
        ];
      },
    },
    UT_NO_RUN: {
      says: 'a save for a run that is not there says so and writes nothing',
      run: async (b) => {
        const run_id = 'run-that-is-not-there';
        const answers = [await b.save('t1', [REFUND], { run_id }), await b.save('t1', [REFUND])];
        return [
          { answers, rows: await b.tries.read(run_id) },
          { answers: [{ saved: false, reason: 'run_not_found' }, { saved: true }], rows: [] },
        ];
      },
    },
    UT_NO_RUN_WRITE: {
      says: 'nothing here writes the run',
      run: async (b) => {
        const facts = async (): Promise<unknown> => {
          const { record } = await b.store.get(b.run);
          return { version: record.version, updated_at: record.updated_at };
        };
        const before = await facts();
        for (let i = 1; i <= 7; i += 1) {
          await b.at(i);
          await b.save(`t${String(i)}`, [REFUND]);
        }
        await b.tries.clear(b.run, 'refund', 't7');
        return [await facts(), before];
      },
    },
  };

/** The family's cases, one per law, in the list's order. */
export function unsavedTriesContract(
  adapter: UnsavedTriesContractAdapter,
): UnsavedTriesContractCase[] {
  return UNSAVED_TRIES_LAWS.map((law) => ({
    law,
    name: `${adapter.storeName}: ${law} — ${LAWS[law].says}`,
    run: async () => {
      const inner = settableClock(new Date(T0));
      let reads = 0;
      const clock = markTestClock<Clock>({
        now(): Date {
          reads += 1;
          return inner.now();
        },
        at: (when, fn) => inner.at(when, fn),
      });
      const { store, dispose } = await adapter.makeStore({ clock });
      try {
        const tries = store.unsavedTries;
        if (tries === undefined || tries === null)
          throw new Error(`${law}: adapter wiring — the store the adapter built keeps no tries.`);
        const { record } = await store.create({
          workflowId: 'wf-unsaved-tries',
          workflowVersion: 1,
          params: {},
        });
        const [got, expected] = await LAWS[law].run({
          store,
          tries,
          run: record.id,
          at: (seconds) => inner.set(new Date(T0 + seconds * 1000)),
          reads: () => reads,
          save: (try_id, tools, overrides = {}) =>
            tries.save({ run_id: record.id, step_id: 'refund', try_id, tools, ...overrides }),
          ids: async () =>
            (await tries.read(record.id)).map((t: UnsavedTry) => `${t.step_id}/${t.try_id}`),
        });
        if (!isDeepStrictEqual(got, expected))
          throw new Error(
            `${law}: ${LAWS[law].says}.\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(got)}`,
          );
      } finally {
        await dispose?.();
      }
    },
  }));
}
