// workflow-checks-memory-cp3b.test.ts — CP-3b, brought up to date with the memory tables of version 3:
// a version-3 home with a saved memory, a reservation and an open run goes to version 4 and back to 3,
// and every row of version 3's tables is the same before and after. The home is made at version 3
// through the open's seam, so the rows are written by the store's own doors.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ExtensionRegistry,
  executeStep,
  loadWorkflowFromString,
  memoryKeyHashOf,
  type RunRecord,
  type StepHandler,
} from '@sensigo/realm';
import { afterEach, describe, expect, it } from 'vitest';
import { openRealmHome } from './index.js';
import { openMaintenance, type MigrateProgress } from './maintenance.js';
import { openHome } from './open-realm-home.js';
import { openForeignConnection } from './test-support/foreign-connection.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SUPPORT = loadWorkflowFromString(`id: support
name: Support
version: 1
steps:
  send_offer:
    description: Send the offer.
    execution: auto
    handler: offer
    remember:
      as: offers
      key: { customer_email: run.params.sender }
      keep_days: 365
`);

/** Every row of every table of the file but `workflow_checks`, by table. */
async function rowsByTable(home: string): Promise<Record<string, string[]>> {
  const c = await openForeignConnection(home);
  try {
    const tables = c
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name <> 'workflow_checks' ORDER BY name",
      )
      .all()
      .map((r) => String(r['name']));
    return Object.fromEntries(
      tables.map((t) => [
        t,
        c
          .prepare(`SELECT * FROM "${t}"`)
          .all()
          .map((r) => JSON.stringify(r))
          .sort(),
      ]),
    );
  } finally {
    c.close();
  }
}

describe('CP-3b check 2 — version 4 and back on a home that holds memory', () => {
  it('a version-3 home with a saved memory, a reservation and an open run: every row is the same at 4 and back at 3 but the open run’s, held to its version and let go again, and the step back names what it drops', async () => {
    const root = mkdtempSync(join(tmpdir(), 'realm-cp3b-memory-'));
    dirs.push(root);
    const home = join(root, '.realm');
    const registry = new ExtensionRegistry();
    registry.register('handler', 'offer', {
      id: 'offer',
      execute: async () => ({ data: { percent: 20 } }),
    } as StepHandler);

    const made = await openHome({ home }, { schemaVersion: 3 });
    await made.workflowStore.register(SUPPORT);
    const params = { sender: 'maria@example.test' };
    const sent = await made.runStore.create({ workflowId: 'support', workflowVersion: 1, params });
    await executeStep(made.runStore, SUPPORT, {
      runId: sent.record.id,
      command: 'send_offer',
      input: {},
      dispatcher: async () => ({}),
      registry,
    });
    const open = await made.runStore.create({ workflowId: 'support', workflowVersion: 1, params });
    const now = new Date();
    await made.runStore.memory.reserve({
      workflow_id: 'support',
      asked_by: 'support',
      memory: 'offers',
      key_hash: memoryKeyHashOf({ customer_email: 'dan@example.test' }),
      run_id: open.record.id,
      saving_steps: ['send_offer'],
      now,
      since: new Date(now.getTime() - 86_400_000),
      until: new Date(now.getTime() + 86_400_000),
    });
    made.close();
    const before = await rowsByTable(home);

    const up = await openMaintenance({ home, verb: 'migrate' }, {});
    await up.migrate({ backup: false });
    up.close();
    const atFour = await rowsByTable(home);
    const h = await openRealmHome({ home });
    await h.workflowStore.recordCheck('support', {
      realm: '0.52.0',
      verdict: 'pass',
      findings: [],
      not_run: [],
    });
    h.close();

    const said: string[] = [];
    const down = await openMaintenance({ home, verb: 'migrate' }, {});
    await down.migrate({
      backup: false,
      to: 3,
      progress: (e: MigrateProgress) => {
        if (e.kind === 'stepBack') said.push(String(e.loses));
      },
    });
    down.close();

    // The home holds what the case names (or the comparisons below would compare empty tables).
    // (1) red when a write above stores nothing; (2) prints the three counts.
    expect([
      before['memory']?.length,
      before['memory_reservations']?.length,
      before['runs']?.length,
    ]).toEqual([1, 1, 2]);
    /** The rows with the open run's `definition` left out and its version as at 3; and both. */
    const openRunApart = (rows: Record<string, string[]>) => {
      let apart: unknown;
      const runs = rows['runs']!.map((text) => {
        const row = JSON.parse(text) as { id: string; record: string };
        if (row.id !== open.record.id) return text;
        const { definition, ...record } = JSON.parse(row.record) as RunRecord;
        apart = [definition?.origin, record.version - open.record.version];
        return JSON.stringify({
          ...row,
          version: open.record.version,
          record: JSON.stringify({ ...record, version: open.record.version }),
        });
      });
      return { rows: { ...rows, runs }, apart };
    };
    // (1) red when version 4's step, up or back, changes or drops any other row of version 3's
    //     tables, does not hold the open run or let it go, or the step back says other words; (2)
    //     prints the rows by table that differ, the open run's facts and the words.
    expect({
      atFour: openRunApart(atFour),
      back: openRunApart(await rowsByTable(home)),
      said,
    }).toEqual({
      atFour: { rows: { ...before, unsaved_tries: [] }, apart: ['upgrade', 1] },
      back: { rows: before, apart: [undefined, 2] },
      said: [
        "No workflow hands a step a file or a folder. No run that can still go on read a file after it had started. No run that can still go on was moved with a renamed step. No workflow names a model for its steps. No workflow names a program of the machine. The workflow_checks table was dropped: the record of 1 check(s) of registered copies against a version's rules is no longer in the file. 1 run(s) that can still go on are no longer held to their workflow version: they follow the newest registered one again. No run that can still go on had its own copy of the project's code. The unsaved_tries table was dropped; it held no cut try.",
      ],
    });
  });
});
