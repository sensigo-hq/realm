// workflow-checks-cp3b.test.ts — CP-3b: the verdict record beside each registered copy, store side,
// on real files. Store format version 4 adds the `workflow_checks` table: a 0.50.0 home (version 2)
// climbs to 4 in one migrate, a step back to 3 drops the table and names version 3's install range,
// `realm db check` passes at 4, and the stored schema is version 4's exactly. The table is
// append-only by trigger. `recordCheck` writes a row beside the copy the pointer names, unless the
// copy's newest row already says the same; `listChecks` lists the current copies' rows.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  REALM_STORE_VERSIONS,
  WorkflowError,
  type WorkflowCheck,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseLike } from './driver.js';
import { openRealmHome } from './index.js';
import { openMaintenance, type MigrateProgress } from './maintenance.js';
import { openHome } from './open-realm-home.js';
import { storedSchemaDifference } from './schema-ladder.js';

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) {
    try {
      close();
    } catch {
      // closed by its cell
    }
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A scratch folder and the home nested in it: `<tmp>/<name>/.realm`. */
function nestedHome(): { home: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), 'realm-cp3b-checks-'));
  dirs.push(root);
  const home = join(root, '.realm');
  return { home, file: join(home, 'realm.db') };
}

/** Runs `read` on a raw connection to the file at `path`, then closes it. */
function onFile<T>(path: string, read: (c: DatabaseLike) => T): T {
  const c = openDatabase(path);
  try {
    return read(c);
  } finally {
    c.close();
  }
}

const userVersion = (c: DatabaseLike): number =>
  Number(c.prepare('PRAGMA user_version').get()?.['user_version']);

/** The events of a migrate, as short words (the record line left out). */
function recorder(): { seen: string[]; progress: (event: MigrateProgress) => void } {
  const seen: string[] = [];
  const progress = (event: MigrateProgress): void => {
    switch (event.kind) {
      case 'backup':
        seen.push(`backup at version ${event.report.schemaVersion}`);
        break;
      case 'step':
        seen.push(`step ${event.report.from} to ${event.report.to}`);
        break;
      case 'stepBack':
        seen.push(`back ${event.report.from} to ${event.report.to}: ${String(event.loses)}`);
        break;
      case 'install':
        seen.push(`install ${event.range} for ${event.schemaVersion}`);
        break;
      default:
        if (event.kind !== 'recorded') seen.push(event.kind);
    }
  };
  return { seen, progress };
}

const def = (id: string, description = 'a'): WorkflowDefinition =>
  ({
    id,
    name: id,
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    steps: { a: { description, execution: 'agent' } },
  }) as never;

const PASS: WorkflowCheck = { realm: '0.52.0', verdict: 'pass', findings: [], not_run: [] };
const FAIL: WorkflowCheck = {
  realm: '0.52.0',
  verdict: 'fail',
  findings: ["Step 'a': one", "Step 'a': two"],
  not_run: [],
};

/** A rejection as a reader sees it: a typed refusal's code, or the error's message. */
async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'resolved';
  } catch (err) {
    return err instanceof WorkflowError ? err.code : (err as Error).message;
  }
}

/** The rows of `workflow_checks` as stored, oldest first. */
const rowsOf = (c: DatabaseLike): unknown[] =>
  c
    .prepare('SELECT hash, realm, verdict, findings, not_run FROM workflow_checks ORDER BY rowid')
    .all()
    .map((r) => ({ ...r }));

describe('CP-3b check 1 — the store step to version 4 and back', () => {
  it('a version-2 home climbs to 4 in one migrate (2→3, 3→4 with its 11 statements); db check passes at 4; the schema is version 4’s exactly; --to 3 drops the table, counts the checks and names version 3’s range', async () => {
    const { home, file } = nestedHome();
    (await openHome({ home }, { schemaVersion: 2 })).close();
    const up = await openMaintenance({ home, verb: 'migrate' }, {});
    closers.push(() => up.close());
    const climbed = await up.migrate({ backup: false });
    up.close();
    const atFour = onFile(file, (c) => ({
      version: userVersion(c),
      difference: storedSchemaDifference(c, REALM_STORE_VERSIONS.get(4)!.schema),
    }));
    const checker = await openMaintenance({ home, verb: 'check' }, {});
    closers.push(() => checker.close());
    const report = await checker.check();
    checker.close();
    // Two checks recorded, so the step back has something to count.
    const h = await openRealmHome({ home });
    closers.push(() => h.close());
    await h.workflowStore.register(def('wf-a'));
    await h.workflowStore.recordCheck('wf-a', PASS);
    await h.workflowStore.recordCheck('wf-a', FAIL);
    // Two workflows whose step 0.51.0 would hand nothing: the place of a folder, the text of a letter.
    for (const [id, path] of [
      ['wf-place', 'workflow.context.scripts.path'],
      ['wf-text', 'workflow.context.letter.raw'],
    ])
      await h.workflowStore.register({
        ...def(id!),
        steps: { a: { description: 'a', execution: 'auto', input_map: { x: path! } } },
      });
    h.close();
    const down = await openMaintenance({ home, verb: 'migrate' }, {});
    closers.push(() => down.close());
    const r = recorder();
    await down.migrate({ to: 3, backup: false, progress: r.progress });
    down.close();
    // (1) red when version 4 is out of the map (no 3→4 step; the file stops at 3), when the
    //     triggers are missing from version 4's schema text (the migrated file then differs from
    //     it), when the check finds the new table foreign, or when version 3's range is left open
    //     (`>=0.51.0`) or missing, or when a workflow with only a `.path` is not named; (2) prints the steps, the version and difference at 4, the
    //     check's status and findings, the step back's events and the version after it.
    expect({
      steps: climbed.steps.map((s) => [s.from, s.to, s.statements]),
      atFour,
      check: { status: report.status, findings: report.findings, schema: report.schema_version },
      back: r.seen,
      after: onFile(file, (c) => ({
        version: userVersion(c),
        difference: storedSchemaDifference(c, REALM_STORE_VERSIONS.get(3)!.schema),
      })),
    }).toEqual({
      steps: [
        [2, 3, 10],
        [3, 4, 11],
      ],
      atFour: { version: 4, difference: { missing: [], extra: [], changed: [] } },
      check: { status: 'ok', findings: [], schema: 4 },
      back: [
        "back 4 to 3: 2 workflow(s) hand a step a file or a folder (`workflow.context.<name>.raw` or `.path` in `input_map`): wf-place, wf-text. Version 0.51.0 hands the step nothing in its place, and the step can run without it: a letter can go out empty. Don't start or continue their runs on it. No run that can still go on read a file after it had started. No run that can still go on was moved with a renamed step. No workflow names a model for its steps. No workflow names a program of the machine. The workflow_checks table was dropped: the record of 2 check(s) of registered copies against a version's rules is no longer in the file. No run was held to a workflow version. No run that can still go on had its own copy of the project's code. The unsaved_tries table was dropped; it held no cut try.",
        'install >=0.51.0 <0.52.0 for 3',
      ],
      after: { version: 3, difference: { missing: [], extra: [], changed: [] } },
    });
  });

  it('a version-3 home (0.51.0) takes the one step to 4; a new home is created at 4', async () => {
    const three = nestedHome();
    (await openHome({ home: three.home }, { schemaVersion: 3 })).close();
    const m = await openMaintenance({ home: three.home, verb: 'migrate' }, {});
    closers.push(() => m.close());
    const report = await m.migrate({ backup: false });
    m.close();
    const fresh = nestedHome();
    (await openRealmHome({ home: fresh.home })).close();
    // (1) red when the step from 3 is missing or a new home is made at another version; (2) prints
    //     the steps and both versions.
    expect({
      steps: report.steps.map((s) => [s.from, s.to, s.statements]),
      migrated: onFile(three.file, userVersion),
      fresh: onFile(fresh.file, userVersion),
    }).toEqual({ steps: [[3, 4, 11]], migrated: 4, fresh: 4 });
  });
});

describe('CP-3b check 2 — the table is append-only by trigger', () => {
  it('an unknown hash, a not_run value that is not JSON, a findings value that is not a list, an UPDATE, a DELETE, a REPLACE at a taken row number and a row number below 1 are each refused; a well-formed insert passes', async () => {
    const { home, file } = nestedHome();
    const h = await openRealmHome({ home });
    closers.push(() => h.close());
    await h.workflowStore.register(def('wf-a'));
    await h.workflowStore.recordCheck('wf-a', PASS);
    h.close();
    const hash = onFile(file, (c) =>
      String(c.prepare("SELECT current_hash AS h FROM workflows WHERE id = 'wf-a'").get()?.['h']),
    );
    const attempt = (sql: string, ...args: Array<string | number>): string =>
      onFile(file, (c) => {
        try {
          c.prepare(sql).run(...args);
          return 'accepted';
        } catch (err) {
          return (err as Error).message.replace(/^.*?(realm\.db:)/s, '$1');
        }
      });
    const INSERT =
      'INSERT INTO workflow_checks (hash, realm, verdict, findings, not_run, checked_at) VALUES (?, ?, ?, ?, ?, ?)';
    const AT = '2026-12-10T00:00:00.000Z';
    const outcomes = {
      unknownHash: attempt(INSERT, 'f'.repeat(64), '0.52.0', 'pass', '[]', '[]', AT),
      notRunNotJson: attempt(INSERT, hash, '0.52.0', 'pass', '[]', 'not json', AT),
      findingsNotAList: attempt(INSERT, hash, '0.52.0', 'pass', '{}', '[]', AT),
      update: attempt("UPDATE workflow_checks SET verdict = 'fail'"),
      delete: attempt('DELETE FROM workflow_checks'),
      replace: attempt(
        'INSERT OR REPLACE INTO workflow_checks (rowid, hash, realm, verdict, findings, not_run, checked_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
        hash,
        '0.52.0',
        'fail',
        '[]',
        '[]',
        AT,
      ),
      rowZero: attempt(
        'INSERT INTO workflow_checks (rowid, hash, realm, verdict, findings, not_run, checked_at) VALUES (0, ?, ?, ?, ?, ?, ?)',
        hash,
        '0.52.0',
        'pass',
        '[]',
        '[]',
        AT,
      ),
      wellFormed: attempt(INSERT, hash, '0.51.0', 'pass', '[]', '[]', AT),
    };
    // (1) red when any guard is missing (its write is then accepted) or a well-formed row is
    //     refused; (2) prints each attempt's outcome and the rows left.
    expect({ outcomes, rows: onFile(file, rowsOf).length }).toEqual({
      outcomes: {
        unknownHash: 'realm.db: a check must name a stored workflow version and list its findings',
        notRunNotJson:
          'realm.db: a check must name a stored workflow version and list its findings',
        findingsNotAList:
          'realm.db: a check must name a stored workflow version and list its findings',
        update: 'realm.db: a recorded check cannot change',
        delete: 'realm.db: a recorded check cannot change',
        replace: 'realm.db: a recorded check cannot change',
        rowZero: 'realm.db: a row number must be 1 or more',
        wellFormed: 'accepted',
      },
      rows: 2,
    });
  });
});

describe('CP-3b — recordCheck and listChecks on the SQLite registry', () => {
  it('the same check twice writes one row; a different one writes a second; the first again writes a third (the newest decides); the standing row comes back', async () => {
    const { home, file } = nestedHome();
    const h = await openRealmHome({ home });
    closers.push(() => h.close());
    await h.workflowStore.register(def('wf-a'));
    const first = await h.workflowStore.recordCheck('wf-a', PASS);
    const again = await h.workflowStore.recordCheck('wf-a', PASS);
    await h.workflowStore.recordCheck('wf-a', FAIL);
    await h.workflowStore.recordCheck('wf-a', PASS);
    h.close();
    // (1) red when a duplicate of the newest row is written, when the compare ignores the
    //     findings, or when the dedupe looks at any row rather than the newest; (2) prints the two
    //     returns and the rows.
    expect({
      sameRow: again.checked_at === first.checked_at,
      returned: { ...again, checked_at: '<t>' },
      rows: onFile(file, rowsOf).map((r) => {
        const row = r as Record<string, unknown>;
        return [row['verdict'], row['findings']];
      }),
    }).toEqual({
      sameRow: true,
      returned: { ...PASS, checked_at: '<t>' },
      rows: [
        ['pass', '[]'],
        ['fail', JSON.stringify(FAIL.findings)],
        ['pass', '[]'],
      ],
    });
  });

  it('an unknown id is refused as not found and writes nothing; register alone writes no row', async () => {
    const { home, file } = nestedHome();
    const h = await openRealmHome({ home });
    closers.push(() => h.close());
    await h.workflowStore.register(def('wf-a'));
    const unknown = await refusal(h.workflowStore.recordCheck('wf-none', PASS));
    const listed = await h.workflowStore.listChecks();
    h.close();
    // (1) red when an unknown id gets a row or another refusal, or when the store's own register
    //     writes a row (then listen, agent --register and create_workflow would too); (2) prints
    //     the refusal, the listing's size and the row count.
    expect({ unknown, listed: listed.size, rows: onFile(file, rowsOf).length }).toEqual({
      unknown: 'STATE_WORKFLOW_NOT_FOUND',
      listed: 0,
      rows: 0,
    });
  });

  it('a row lands on the copy the pointer names; listChecks lists only current copies, by id, oldest first', async () => {
    const { home } = nestedHome();
    const h = await openRealmHome({ home });
    closers.push(() => h.close());
    await h.workflowStore.register(def('wf-a'));
    await h.workflowStore.recordCheck('wf-a', PASS);
    await h.workflowStore.register(def('wf-b'));
    await h.workflowStore.recordCheck('wf-b', FAIL);
    await h.workflowStore.recordCheck('wf-b', PASS);
    // A new text for wf-a: its old copy's row is no longer the current copy's.
    await h.workflowStore.register(def('wf-a', 'changed'));
    const afterChange = await h.workflowStore.listChecks();
    await h.workflowStore.recordCheck('wf-a', FAIL);
    const listed = await h.workflowStore.listChecks();
    const verdicts = (m: ReadonlyMap<string, readonly { verdict: string }[]>) =>
      Object.fromEntries([...m].map(([id, rows]) => [id, rows.map((r) => r.verdict)]));
    // (1) red when a row attaches to an old copy, when the listing reads every copy's rows, or
    //     when its order is not oldest first; (2) prints both listings' verdicts by id.
    expect({ afterChange: verdicts(afterChange), listed: verdicts(listed) }).toEqual({
      afterChange: { 'wf-b': ['fail', 'pass'] },
      listed: { 'wf-a': ['fail'], 'wf-b': ['fail', 'pass'] },
    });
  });
});
