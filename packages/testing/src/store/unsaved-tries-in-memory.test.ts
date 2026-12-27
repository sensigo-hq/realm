// The unsaved-tries laws on `InMemoryStore`, and each law caught breaking: a store that breaks it, and
// only what the law says, fails that law's case.
import { describe, expect, it } from 'vitest';
import type { UnsavedTryStore } from '@sensigo/realm';
import { InMemoryStore } from './in-memory-store.js';
import {
  UNSAVED_TRIES_LAWS,
  unsavedTriesContract,
  type UnsavedTriesLaw,
} from './unsaved-tries-contract.js';

/** The family on `InMemoryStore`, its tries wrapped by `change` when given. */
function family(change?: (tries: UnsavedTryStore, store: InMemoryStore) => UnsavedTryStore) {
  return unsavedTriesContract({
    storeName: 'InMemoryStore',
    makeStore: async ({ clock }) => {
      const store = new InMemoryStore({ clock });
      const tries = store.unsavedTries!;
      if (change !== undefined)
        Object.defineProperty(store, 'unsavedTries', { value: change(tries, store) });
      return { store };
    },
  });
}

/** `tries` with `methods` in place of its own. */
const having = (tries: UnsavedTryStore, methods: Partial<UnsavedTryStore>): UnsavedTryStore =>
  Object.assign(Object.create(tries) as UnsavedTryStore, methods);

/** For each law, stores that break it. */
const BREAKS: Record<
  UnsavedTriesLaw,
  Record<string, (tries: UnsavedTryStore, store: InMemoryStore) => UnsavedTryStore>
> = {
  UT_SAVE_REPLACES: {
    'keeps the text of the save before': (tries) =>
      having(tries, {
        save: async (request) => {
          const old = (await tries.read(request.run_id)).find((t) => t.try_id === request.try_id);
          return tries.save({ ...old, ...request });
        },
      }),
    'keeps one row for a try id across steps': (tries) =>
      having(tries, { save: (request) => tries.save({ ...request, step_id: 'refund' }) }),
  },
  UT_TIMES: {
    'moves started_at': (tries) =>
      having(tries, {
        save: async (request) => {
          await tries.clear(request.run_id, request.step_id, request.try_id);
          return tries.save(request);
        },
      }),
    'reads the clock in clear': (tries, store) =>
      having(tries, {
        clear: async (...at) => {
          store.clock.now();
          return tries.clear(...at);
        },
      }),
  },
  UT_KEEPS_FIVE: {
    'drops the oldest first, calls or not': (tries) =>
      having(tries, {
        save: async (request) => {
          const rows = (await tries.read(request.run_id)).filter(
            (t) => t.step_id === request.step_id && t.try_id !== request.try_id,
          );
          if (rows.length >= 5)
            await tries.clear(rows[0]!.run_id, rows[0]!.step_id, rows[0]!.try_id);
          return tries.save(request);
        },
      }),
  },
  UT_CLEAR: {
    'clears the step': (tries) =>
      having(tries, {
        clear: async (runId, stepId) => {
          for (const t of await tries.read(runId))
            if (t.step_id === stepId) await tries.clear(runId, stepId, t.try_id);
        },
      }),
  },
  UT_READ_ORDER: {
    'reads in the order of the last save': (tries) =>
      having(tries, {
        read: async (runId) =>
          (await tries.read(runId)).sort((a, b) => (a.saved_at < b.saved_at ? -1 : 1)),
      }),
  },
  UT_KEEPS_FIELDS: {
    'keeps the fields it knows': (tries) =>
      having(tries, {
        save: (request) =>
          tries.save({
            ...request,
            tools: request.tools.map(({ name, answered }) => ({ name, answered })),
          }),
      }),
  },
  UT_NO_RUN: {
    'answers saved for any run': (tries) =>
      having(tries, {
        save: async (request) => {
          await tries.save(request);
          return { saved: true };
        },
      }),
  },
  UT_NO_RUN_WRITE: {
    'writes the run at a save': (tries, store) =>
      having(tries, {
        save: async (request) => {
          await store.update((await store.get(request.run_id)).record);
          return tries.save(request);
        },
      }),
  },
};

describe('the unsaved-tries laws, on InMemoryStore', () => {
  it.each(UNSAVED_TRIES_LAWS)('%s holds, and a store that breaks it is caught', async (law) => {
    const caseOf = (cases: ReturnType<typeof family>) => cases.find((c) => c.law === law)!;
    // Red when `InMemoryStore` breaks the law; prints the law, what it expects and what it got.
    await caseOf(family()).run();
    for (const [broken, change] of Object.entries(BREAKS[law])) {
      // Red when the case lets the broken store through; prints which one.
      await expect(caseOf(family(change)).run(), `a store that ${broken}`).rejects.toThrow(
        new RegExp(`^${law}: `),
      );
    }
  });

  it('is left out with unsavedTries: null', () => {
    // Red when the option does nothing; prints the store it kept.
    expect(new InMemoryStore({ unsavedTries: null }).unsavedTries).toBeNull();
  });
});
