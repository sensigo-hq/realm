// workflow-list-checked-cp3b.test.ts — CP-3b piece 2: what `realm workflow list` shows of the verdict
// recorded beside each registered copy, on a real SQLite home. Check 1, the standing (core's
// `workflowCheckEntry`, the one place it is derived): the newest row by the installed major.minor
// decides; rows by other versions only are `unchecked`; none is `no_record`. Check 2, the command: the
// CHECKED cell, one ⚠ line per copy this version's rules refuse, one ℹ line for the copies it has not
// checked, `--json`'s `check`; exit 0 in every case.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CURRENT_WORKFLOW_SCHEMA_VERSION, VERSION, workflowCheckEntry } from '@sensigo/realm';
import { workflowListCommand } from './workflow-list.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const [MAJOR, MINOR, PATCH] = VERSION.split(/[.-]/).map(Number) as [number, number, number];
/** Another minor's version string, and a patch release of this build's minor (never literals). */
const OTHER = `${MAJOR}.${MINOR > 0 ? MINOR - 1 : MINOR + 1}.0`;
const SIBLING = `${MAJOR}.${MINOR}.${PATCH + 1}`;

let root: string;
let h: TempHome;
let originalHome: string | undefined;
let out: string[];
let err: string[];
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'realm-cp3b-list-'));
  h = await makeTempHome({ home: join(root, '.realm') });
  originalHome = process.env['HOME'];
  process.env['HOME'] = root;
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'warn').mockImplementation((m: unknown) => void err.push(String(m)));
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});

afterEach(async () => {
  if (originalHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = originalHome;
  await h.cleanup();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A registered copy, and its rows in the order recorded: `[version, findings]`, none = a pass. */
async function copy(id: string, ...rows: Array<[realm: string, findings?: string[]]>) {
  await h.home.workflowStore.register({
    id,
    name: id,
    version: 1,
    schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
    origin: 'human',
    steps: { a: { description: 'a', execution: 'agent' } },
  } as never);
  for (const [realm, findings] of rows) {
    await h.home.workflowStore.recordCheck(id, {
      realm,
      verdict: findings === undefined ? 'pass' : 'fail',
      findings: findings ?? [],
      not_run: [],
    });
  }
}

/** The command's last cell per row, by id; its exit; its standard error lines. */
async function list(): Promise<{ cells: Record<string, string>; lines: string[]; exit: unknown }> {
  out = [];
  err = [];
  await workflowListCommand.parseAsync([], { from: 'user' });
  const table = out.slice(1).filter((l) => !l.startsWith('\n'));
  const at = out[0]!.indexOf('CHECKED');
  return {
    cells: Object.fromEntries(table.map((l) => [l.split(' ')[0]!, l.slice(at)])),
    lines: err,
    exit: exitSpy.mock.calls[0]?.[0],
  };
}

describe('CP-3b check 1 — the standing of a copy under the installed version', () => {
  it('the newest row by this major.minor decides, whatever another version said later; other versions only → unchecked; no row → no_record', async () => {
    await copy('pass', [VERSION]);
    await copy('fail', [VERSION, ['x']]);
    await copy('other-only', [OTHER]);
    await copy('none');
    await copy('patch-sibling', [SIBLING]);
    await copy('fail-then-other', [VERSION, ['x']], [OTHER]);
    await copy('other-then-fail', [OTHER], [VERSION, ['x']]);
    const records = await h.home.workflowStore.listChecks();
    const standing = Object.fromEntries(
      [
        'pass',
        'fail',
        'other-only',
        'none',
        'patch-sibling',
        'fail-then-other',
        'other-then-fail',
      ].map((id) => {
        const e = workflowCheckEntry(records.get(id) ?? [], VERSION);
        return [id, [e.standing, e.realm]];
      }),
    );
    // (1) red when the newest row decides regardless of its version (`fail-then-other` reads
    //     unchecked or passes), when a patch release counts as another version, or when no row reads
    //     as unchecked; (2) prints each copy's standing and the version it rests on.
    expect(standing).toEqual({
      pass: ['passes', VERSION],
      fail: ['fails', VERSION],
      'other-only': ['unchecked', OTHER],
      none: ['no_record', null],
      'patch-sibling': ['passes', SIBLING],
      'fail-then-other': ['fails', VERSION],
      'other-then-fail': ['fails', VERSION],
    });
  });
});

describe('CP-3b check 2 — realm workflow list', () => {
  it('four copies: the four cells, the ⚠ line of the failing one, the ℹ line of the two not checked, --json’s check; REALM_NO_NUDGE keeps both lines; exit 0', async () => {
    await copy('good', [VERSION]);
    await copy('bad', [VERSION, ['Invalid: the first rule', "Step 'a': the second rule"]]);
    await copy('old', [OTHER]);
    await copy('made');
    const plain = await list();
    vi.stubEnv('REALM_NO_NUDGE', '1');
    const quiet = await list();
    out = [];
    await workflowListCommand.parseAsync(['--json'], { from: 'user' });
    const doc = JSON.parse(out.join('\n')) as {
      workflows: Array<{ id: string; check: Record<string, unknown> }>;
    };
    // (1) red when a cell or a line is wrong, the finding keeps its `Invalid: `, a line is silenced
    //     as a nudge, the exit changes for a failing copy, or --json's check loses a field; (2)
    //     prints the cells, the lines, the exit and the four check objects.
    expect({
      ...plain,
      quiet: quiet.lines,
      check: Object.fromEntries(
        doc.workflows.map(({ id, check }) => [
          id,
          {
            ...check,
            checked_at: check['checked_at'] === null ? null : typeof check['checked_at'],
          },
        ]),
      ),
    }).toEqual({
      cells: {
        good: `passes ${VERSION}`,
        bad: `fails ${VERSION}`,
        old: `${OTHER}, not ${VERSION}`,
        made: 'no record',
      },
      lines: [
        `⚠ bad fails realm ${VERSION}'s rules: the first rule (2 findings; realm workflow validate --registered bad prints them all) — it keeps running as registered; fix the file and register it again (realm workflow register <path-to-workflow>).`,
        `ℹ 2 workflows have not been checked by realm ${VERSION}: made (no check on record), old (checked by ${OTHER}) — run: realm workflow validate --registered <id> for each`,
      ],
      exit: undefined,
      quiet: plain.lines,
      check: {
        good: {
          standing: 'passes',
          realm: VERSION,
          verdict: 'pass',
          findings: [],
          not_run: [],
          checked_at: 'string',
        },
        bad: {
          standing: 'fails',
          realm: VERSION,
          verdict: 'fail',
          findings: ['Invalid: the first rule', "Step 'a': the second rule"],
          not_run: [],
          checked_at: 'string',
        },
        old: {
          standing: 'unchecked',
          realm: OTHER,
          verdict: 'pass',
          findings: [],
          not_run: [],
          checked_at: 'string',
        },
        made: {
          standing: 'no_record',
          realm: null,
          verdict: null,
          findings: null,
          not_run: null,
          checked_at: null,
        },
      },
    });
  });

  it('no line without a copy of its kind: an empty store, then only passing copies; one finding and one unchecked copy take the singular words', async () => {
    const empty = await list();
    await copy('good', [VERSION]);
    const passing = await list();
    await copy('bad', [VERSION, ["Step 'a': the only rule"]]);
    await copy('old', [OTHER]);
    const one = await list();
    // (1) red when a ⚠ or an ℹ line prints with no copy of its kind, or the singular words are
    //     wrong; (2) prints the three listings.
    expect({ empty, passing, one }).toEqual({
      empty: { cells: {}, lines: [], exit: undefined },
      passing: { cells: { good: `passes ${VERSION}` }, lines: [], exit: undefined },
      one: {
        cells: {
          good: `passes ${VERSION}`,
          bad: `fails ${VERSION}`,
          old: `${OTHER}, not ${VERSION}`,
        },
        lines: [
          `⚠ bad fails realm ${VERSION}'s rules: Step 'a': the only rule — it keeps running as registered; fix the file and register it again (realm workflow register <path-to-workflow>).`,
          `ℹ 1 workflow has not been checked by realm ${VERSION}: old (checked by ${OTHER}) — run: realm workflow validate --registered <id> for each`,
        ],
        exit: undefined,
      },
    });
  });

  it('a copy an older Realm registered, beside one that passes: its own ⚠ line as before, no cell, under --json’s unreadable', async () => {
    await copy('good', [VERSION]);
    await h.home.workflowStore.register({ id: 'old', name: 'old', version: 1 } as never);
    const text = await list();
    out = [];
    await workflowListCommand.parseAsync(['--json'], { from: 'user' });
    const doc = JSON.parse(out.join('\n')) as {
      workflows: Array<{ id: string }>;
      unreadable: Array<{ workflow_id: string }>;
    };
    // (1) red when the unreadable copy gets a cell, or an ℹ line of its own; (2) prints the cells,
    //     the lines and the two --json lists.
    expect({
      ...text,
      listed: doc.workflows.map((w) => w.id),
      unreadable: doc.unreadable.map((u) => u.workflow_id),
    }).toEqual({
      cells: { good: `passes ${VERSION}` },
      lines: [
        '⚠ 1 workflow in the registry was registered by an older version of Realm: old; re-register each from its source (realm workflow register <path-to-workflow>) — realm cannot audit what it cannot read.',
      ],
      exit: undefined,
      listed: ['good'],
      unreadable: ['old'],
    });
  });
});
