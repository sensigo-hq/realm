// open-runs-follow.test.ts — a workflow that says `open_runs: follow`: its runs take the newest version,
// as every run did before 0.52.0, through the store's step back and forth too; and what `realm run
// inspect` says of the version a run is on. The case behind it: Maria's refund waits for the manager
// while the shop registers a version without the finance question. The BUILT `realm` on a real home.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { advanceRun, type RunRecord } from '@sensigo/realm';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { letGoOfVersion } from '../test-support/run-version.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

const asks = (step: string, after: string) => `  ${step}:
    description: Somebody decides.
    execution: auto
    depends_on: [${after}]
    trust: human_confirmed
    gate: { choices: [approve, refuse] }
`;
/** The refund: the manager is asked, then finance when `finance`, then the refund is paid. */
const refund = (finance: boolean, more = '', id = 'refund'): string => `id: ${id}
name: Refund
version: 1
${more}steps:
${asks('manager_ok', '')}${finance ? asks('finance_ok', 'manager_ok') : ''}  pay:
    description: Pay the refund.
    execution: agent
    depends_on: [${finance ? 'finance_ok' : 'manager_ok'}]
`;
const FOLLOW = 'open_runs: follow\n';

const homes: TempHome[] = [];
let h: TempHome;
beforeEach(async () => {
  h = await makeTempHome();
  homes.push(h);
});
afterEach(async () => {
  for (const home of homes.splice(0)) await home.cleanup();
});

/** The built `realm` on this home's machine: what it printed, both streams, and its exit code. */
function realm(...args: string[]): { code: number | null; said: string } {
  const env = {
    PATH: process.env['PATH'] ?? '',
    HOME: h.root,
    NO_COLOR: '1',
    REALM_OPERATOR: 'ann',
  };
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: h.root, env, encoding: 'utf8' });
  return { code: r.status, said: r.stdout + r.stderr };
}
/** Writes a workflow file and registers it; what the command printed. */
function register(text: string, id = 'refund'): string {
  mkdirSync(join(h.root!, id), { recursive: true });
  writeFileSync(join(h.root!, id, 'workflow.yaml'), text);
  return realm('workflow', 'register', id).said;
}
/** Starts a run of the newest version, up to its first question. */
async function start(home = h.home, id = 'refund'): Promise<string> {
  const definition = await home.workflowStore.get(id);
  const made = { workflowId: id, workflowVersion: 1, params: {}, definition };
  const { record } = await home.runStore.create(made);
  await advanceRun(home.runStore, definition, { runId: record.id });
  return record.id;
}
const read = async (id: string, home = h.home): Promise<RunRecord> =>
  (await home.runStore.get(id)).record;
const approve = async (id: string): Promise<string> =>
  realm(
    'run',
    'respond',
    id,
    '--gate',
    (await read(id)).pending_gate!.gate_id,
    '--choice',
    'approve',
  ).said;
/** What inspect says of versions: the lines under `Workflow:`, and each step's own words. */
function versionsOf(id: string): { under: string[]; steps: string[] } {
  const lines = realm('run', 'inspect', id)
    .said.replace(/\d+s ago \([^)]*\)/g, '<time>')
    .split('\n');
  return {
    under: lines.slice(
      2,
      lines.findIndex((line) => line.startsWith('Phase:')),
    ),
    steps: lines.flatMap(
      (line) => /^ +\d+\. (\w+) .*hash: \w+ *(.*)$/.exec(line)?.slice(1).join(': ') ?? [],
    ),
  };
}

describe('open_runs: follow, and the version in inspect', { timeout: 120_000 }, () => {
  it('check 4: a run whose workflow follows takes the new version after the manager’s yes, though that version drops the setting; registering does not count it', async () => {
    register(refund(true, FOLLOW));
    const id = await start();
    const registered = register(refund(false));
    const move = realm('run', 'move', id).said;
    const next = await approve(id);
    // (1) red when the run is held (registering counts it, the move offers itself, finance is asked, or
    // the answer is refused); (2) prints what each command said.
    expect({
      counted: registered.includes('open run'),
      move: move.trim(),
      next: /An agent step is ready: '(\w+)'/.exec(next)?.[1],
    }).toEqual({
      counted: false,
      move: `Run ${id} follows the newest version by itself (open_runs: follow).`,
      next: 'pay',
    });
  });

  it('check 4: another value is refused by validate and by register', () => {
    const said = register(refund(true, 'open_runs: always\n'));
    const validated = realm('workflow', 'validate', 'refund');
    // (1) red when the loader takes the value; (2) prints both commands' words and the exit code.
    expect([said.trim(), validated.said.trim(), validated.code]).toEqual([
      "Invalid workflow: 'open_runs' must be 'stay' or 'follow' (found: 'always') (line 4)",
      "Invalid workflow: 'open_runs' must be 'stay' or 'follow' (found: 'always') (line 4)",
      1,
    ]);
  });

  it('check 4: the store steps back and forward: the held run is let go and held again, and the one that follows still follows, as does one 0.51.0 started in between', async () => {
    register(refund(true));
    register(refund(true, FOLLOW, 'gift'), 'gift');
    const [held, follows, between] = [
      await start(),
      await start(h.home, 'gift'),
      await start(h.home, 'gift'),
    ];
    await letGoOfVersion(h.home.runStore, between);
    const row = (await read(follows)).definition;
    await h.home.close();
    const back = realm('db', 'migrate', '--to', '3').said;
    const db = await openForeignConnection(h.path);
    const at3 = [held, follows].map(
      (id) =>
        (
          JSON.parse(
            (db.prepare('SELECT record FROM runs WHERE id = ?').get(id) as { record: string })
              .record,
          ) as RunRecord
        ).definition,
    );
    db.close();
    realm('db', 'migrate');
    const later = await makeTempHome({ home: h.path });
    homes.push(later);
    const marks = await Promise.all(
      [held, follows, between].map(async (id) => (await read(id, later.home)).definition?.follows),
    );
    // (1) red when the step back takes the run that follows, or counts it, or the upgrade holds either
    // of the two; (2) prints the count, both runs at format 3, and each run's mark after the upgrade.
    expect({ count: /(\d+) run\(s\) that can still go on/.exec(back)?.[1], at3, marks }).toEqual({
      count: '1',
      at3: [undefined, row],
      marks: [undefined, true, true],
    });
  });

  it('check 5: inspect says which copy a run is on, when it was moved, and which copy an entry ran with when it is another', async () => {
    register(refund(true));
    const id = await start();
    const first = versionsOf(id);
    register(refund(false));
    const second = versionsOf(id);
    realm('run', 'move', id, '--force');
    // (1) red when a line of the run's version, the move or the step is missing or names another copy;
    // (2) prints all of them.
    expect([first, second, versionsOf(id)]).toEqual([
      { under: ['Version: copy 1 of refund, registered <time>.'], steps: ['manager_ok: '] },
      {
        under: [
          `Version: copy 1 of refund, registered <time>. The newest is copy 2: realm run move ${id} shows what it would change.`,
        ],
        steps: ['manager_ok: '],
      },
      {
        under: [
          'Version: copy 2 of refund, registered <time>.',
          'Moved from copy 1 to copy 2, <time>, by ann (from REALM_OPERATOR, via move).',
        ],
        steps: ['manager_ok: with copy 1'],
      },
    ]);
  });

  it('check 5: a run 0.51.0 left open: held since the upgrade, its old entries not recorded; an imported run whose text is not here is held to none', async () => {
    register(refund(true));
    const id = await start();
    // The run as 0.51.0 wrote it: neither it nor its entries name a text.
    const { definition: _held, ...run } = await read(id);
    const evidence = run.evidence.map(({ definition_hash: _text, ...entry }) => entry);
    const gate = run.pending_gate!.gate_id;
    h = await makeTempHome();
    homes.push(h);
    register(refund(true));
    writeFileSync(join(h.root!, 'old.json'), JSON.stringify({ ...run, evidence }));
    realm('run', 'import', 'old.json');
    await h.home.close();
    realm('db', 'migrate', '--to', '3');
    realm('db', 'migrate');
    realm('run', 'respond', id, '--gate', gate, '--choice', 'approve');
    realm('run', 'advance', id);
    const old = versionsOf(id);
    realm('run', 'export', id, '--out', 'run.json');
    const here = h;
    h = await makeTempHome();
    homes.push(h);
    register(refund(false));
    realm('run', 'import', join(here.root!, 'run.json'));
    // (1) red when an old entry is given a copy, the upgrade is not said, or the imported run is said
    // to be held; (2) prints both runs' lines.
    expect([old, versionsOf(id)]).toEqual([
      {
        under: [
          'Version: copy 1 of refund, registered <time>. Held to copy 1 since the store moved to format 4, <time>; which version its earlier steps ran with was not recorded.',
        ],
        steps: ['manager_ok: version not recorded', 'finance_ok: '],
      },
      {
        under: ['Version: not held to one; its next step takes the newest.'],
        steps: [
          'manager_ok: version not recorded',
          'finance_ok: with a version this store does not have',
        ],
      },
    ]);
  });
});
