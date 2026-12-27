// unsaved-tries.contract.test.ts: the SQLite store of unsaved tries (`SqliteUnsavedTryStore`, a home's
// `runStore.unsavedTries`), what the tries of an agent step had already done, on real files:
//   - the unsaved-tries laws and the per-run artifact contract (`perRunArtifactStoreContract`), every
//     law of each;
//   - store format 4's step up and back, which drops the table and counts the tries;
//   - the home's purge, and `realm db check`'s findings.
//
// Each assertion says (1) what turns it red and (2) what it prints then.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abandonRun, REALM_STORE_VERSIONS, type UnsavedTryRequest } from '@sensigo/realm';
import {
  ARTIFACT_STORE_LAWS,
  perRunArtifactStoreContract,
  unsavedTriesContract,
} from '@sensigo/realm-testing';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from './driver.js';
import { openMaintenance, type MigrateProgress } from './maintenance.js';
import { openHome, type RealmHome } from './open-realm-home.js';
import { storedSchemaDifference } from './schema-ladder.js';
import type { CheckOptions, CheckReport } from './store-check.js';
import { faultyFiles, SQLITE, type FaultyFiles } from './test-support/commit-faults.js';
import { openForeignConnection } from './test-support/foreign-connection.js';
import { SqliteUnsavedTryStore } from './unsaved-try-store.js';

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function newHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'realm-unsaved-tries-'));
  dirs.push(dir);
  return join(dir, '.realm');
}

async function opened(home: string, files?: FaultyFiles): Promise<RealmHome> {
  const handle = await openHome({ home }, files === undefined ? {} : { openFile: files.openFile });
  closers.push(() => handle.close());
  return handle;
}

/** A new run of the home. */
const newRun = async (handle: RealmHome) =>
  (await handle.runStore.create({ workflowId: 'support', workflowVersion: 1, params: {} })).record;

const tried = (
  run_id: string,
  try_id: string,
  more: Partial<UnsavedTryRequest> = {},
): UnsavedTryRequest => ({
  ...{ run_id, step_id: 'refund', try_id },
  tools: [{ name: 'send_refund', answered: true, result: 'sent €49' }],
  ...more,
});

/** Runs statements on a second connection, past the store. */
async function rawly(home: string, ...statements: string[]): Promise<void> {
  const c = await openForeignConnection(home);
  try {
    for (const sql of statements) c.exec(sql);
  } finally {
    c.close();
  }
}

async function onFile<T>(
  home: string,
  read: (c: ReturnType<typeof openDatabase>) => T,
): Promise<T> {
  const c = await openForeignConnection(home);
  try {
    return read(c);
  } finally {
    c.close();
  }
}
const triesIn = (home: string): Promise<number> =>
  onFile(home, (c) => Number(c.prepare('SELECT count(*) AS n FROM unsaved_tries').get()?.['n']));

describe('SqliteRunStore — the unsaved-tries laws', () => {
  // (1) red when the SQLite store breaks a law; (2) prints the law, what it expects and what it got.
  it.each(
    unsavedTriesContract({
      storeName: 'SqliteRunStore',
      makeStore: async ({ clock }) => {
        const handle = await openHome({ home: newHome(), clock }, {});
        return { store: handle.runStore, dispose: async () => handle.close() };
      },
    }),
  )('$name', async ({ run }) => run());
});

describe('SqliteUnsavedTryStore — the per-run artifact contract', () => {
  it.each(ARTIFACT_STORE_LAWS)('%s', async (law) => {
    const files = faultyFiles((path) => openDatabase(path));
    const handle = await opened(newHome(), files);
    const store = handle.runStore.unsavedTries;
    const { id } = await newRun(handle);
    const reseed = async (): Promise<void> => {
      await store.save(tried(id, 't1'));
      await store.save(tried(id, 't2', { tools: [] }));
    };
    await reseed();
    const cases = perRunArtifactStoreContract({
      store,
      runIdWithArtifact: id,
      runIdAbsent: randomUUID(),
      reseed,
      injectFailure: () =>
        files.opened.at(-1)!.arm({
          at: (sql) => sql.startsWith('DELETE FROM unsaved_tries'),
          times: Infinity,
          first: 'nothing',
          error: SQLITE.ioError,
        }),
    });
    // (1) red when the store breaks the law, or the contract has no case for it; (2) prints the law's
    //     own message, or the classes that differ.
    expect(store).toBeInstanceOf(SqliteUnsavedTryStore);
    await cases.find((c) => c.law === law)!.run();
  });
});

describe('store format 4 — the table goes at the step back and comes back empty', () => {
  it('a version-3 home migrated, a try saved, stepped back to 3 (which counts it) and migrated again', async () => {
    const home = newHome();
    (await openHome({ home }, { schemaVersion: 3 })).close();
    const said: string[] = [];
    const migrate = async (to?: number): Promise<void> => {
      const m = await openMaintenance({ home, verb: 'migrate' }, {});
      try {
        await m.migrate({
          backup: false,
          ...(to === undefined ? {} : { to }),
          progress: (e: MigrateProgress) => {
            if (e.kind === 'stepBack') said.push(String(e.loses));
          },
        });
      } finally {
        m.close();
      }
    };
    const unlike = (version: number) =>
      onFile(home, (c) => storedSchemaDifference(c, REALM_STORE_VERSIONS.get(version)!.schema));
    await migrate();
    const handle = await opened(home);
    const run = await newRun(handle);
    await handle.runStore.unsavedTries.save(tried(run.id, 't1'));
    await handle.runStore.unsavedTries.save(tried(run.id, 't2'));
    handle.close();
    const saved = await triesIn(home);
    await migrate(3);
    const atThree = await unlike(3);
    await migrate();
    // (1) red when the step back leaves the table (the file then differs from version 3's), counts the
    //     tries wrong or says other words, or the table comes back with rows; (2) prints the counts,
    //     the differences and the words.
    expect({
      saved,
      atThree,
      said: said.map((words) => words.slice(words.indexOf('The unsaved_tries'))),
      atFourAgain: await unlike(4),
      after: await triesIn(home),
    }).toEqual({
      saved: 2,
      atThree: { missing: [], extra: [], changed: [] },
      said: [
        'The unsaved_tries table was dropped: what 2 cut try(s) of an agent step had already done is no longer in the file.',
      ],
      atFourAgain: { missing: [], extra: [], changed: [] },
      after: 0,
    });
  });

  it('a save that is not JSON of the right kind is refused by the file', async () => {
    const home = newHome();
    const handle = await opened(home);
    const { id } = await newRun(handle);
    const insert = (tools: string, text: string) =>
      rawly(
        home,
        `INSERT INTO unsaved_tries VALUES ('${id}', 's', '${randomUUID()}', 'a', 'a', ${tools}, ${text})`,
      ).then(
        () => 'written',
        (err: Error) => err.message,
      );
    const refused = 'realm.db: a try must list its tool calls and keep its texts as JSON';
    // (1) red when a guard of the table lets a damaged text in, or refuses a right one; (2) prints
    //     each answer.
    expect([
      await insert(`'[]'`, `'{}'`),
      await insert(`'[]'`, 'NULL'),
      await insert(`'[{'`, 'NULL'),
      await insert(`'{}'`, 'NULL'),
      await insert(`'[]'`, `'{'`),
      await insert(`'[]'`, `'[]'`),
    ]).toEqual(['written', 'written', refused, refused, refused, refused]);
  });
});

describe('the home’s purge takes a run’s tries with the run', () => {
  it('no row is left, and the receipt holds their bytes, as the preview counts them', async () => {
    const home = newHome();
    const handle = await opened(home);
    const { runStore } = handle;
    const [gone, kept] = [await newRun(handle), await newRun(handle)];
    for (const { id } of [gone, kept]) await runStore.unsavedTries.save(tried(id, 't1'));
    const done = await abandonRun(runStore, gone.id);
    const tries = await runStore.unsavedTries.statAllForRun(gone.id);
    const run = await runStore.statAllForRun(gone.id);
    const report = await handle.purge([{ runId: gone.id, version: done.version }]);
    // (1) red when the purge leaves the run's tries, leaves their bytes out of the receipt, or takes
    //     another run's; (2) prints the receipt beside the stats, and the tries left by run.
    expect({
      receipt: report.runs.map((o) => (o.outcome === 'purged' ? o.bytes_deleted : o.outcome)),
      counted: tries.bytes > 0,
      left: [
        (await runStore.unsavedTries.read(gone.id)).length,
        (await runStore.unsavedTries.read(kept.id)).length,
      ],
    }).toEqual({ receipt: [run.bytes + tries.bytes], counted: true, left: [0, 1] });
  });
});

describe('`realm db check` reads the tries', () => {
  const check = async (home: string, options?: CheckOptions): Promise<CheckReport> => {
    const m = await openMaintenance({ home, verb: 'check' }, {});
    try {
      return await m.check(options);
    } finally {
      m.close();
    }
  };

  it('names a row it cannot read, a row whose run is not there, and a changed form of a declared secret', async () => {
    const home = newHome();
    const handle = await opened(home);
    const { id } = await newRun(handle);
    const secret = ['Fake', 'Scan', 'Value', 'Alpha'].join('-');
    const save = (try_id: string, more: Partial<UnsavedTryRequest>) =>
      handle.runStore.unsavedTries.save(tried(id, try_id, more));
    await save('t1', {});
    await save('t2', {});
    await save('t3', { tools: [{ name: 'charge', answered: true, note: secret.toUpperCase() }] });
    await save('t4', {
      model_text: { recorded: false, why: secret.toLowerCase() } as never,
    });
    handle.close();
    const clean = await check(home);
    const guard = REALM_STORE_VERSIONS.get(4)!.schema.find((s) =>
      s.startsWith('CREATE TRIGGER unsaved_tries_update_valid '),
    )!;
    await rawly(
      home,
      'DROP TRIGGER unsaved_tries_update_valid',
      `UPDATE unsaved_tries SET tools = '[{"name":' WHERE try_id = 't1'`,
      `UPDATE unsaved_tries SET model_text = '"text"' WHERE try_id = 't2'`,
      guard,
      `INSERT INTO unsaved_tries (run_id, step_id, try_id, started_at, saved_at, tools)
        VALUES ('gone', 's', 't', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', '[]')`,
    );
    const report = await check(home, { declaredValues: [secret] });
    const where = (try_id: string): string => `run ${id}, step refund, try ${try_id}`;
    // (1) red when a finding is missing, names another row or says other words, or a clean home has
    //     one; (2) prints the findings.
    expect({
      clean: clean.findings,
      rows: report.findings.filter((f) => f.check !== 'declared_forms'),
      secrets: report.findings
        .filter((f) => f.check === 'declared_forms')
        .map(({ run_id, path, kind }) => ({ run_id, path, kind })),
    }).toEqual({
      clean: [],
      rows: [
        {
          check: 'records',
          code: 'record_unreadable',
          message: '2 rows of unsaved_tries are not the JSON Realm writes.',
          count: 2,
          examples: [where('t1'), where('t2')],
        },
        {
          check: 'orphans',
          code: 'orphaned_rows',
          message: '1 row belongs to a run that is gone: unsaved_tries 1.',
          count: 1,
          examples: ['unsaved_tries, run gone: 1 row'],
        },
      ],
      secrets: [
        { run_id: id, path: 'unsaved_tries refund try t3: tools[0].note', kind: 'upper-cased' },
        { run_id: id, path: 'unsaved_tries refund try t4: model_text.why', kind: 'lower-cased' },
      ],
    });
  });
});
