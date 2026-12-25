// two-projects.test.ts — one workflow id used from two folders, and the character Realm keeps in an id
// (brief plans/memory-commands/brief-warning.md, checks 1–4).
//
// The cells run the BUILT `realm` with a throwaway home, except three doors that cannot be driven that
// way: `realm workflow run` needs a terminal (its prompt is mocked), and `watch` and `listen` run until
// stopped (their registering function is called on the same home). Expected lines are written out
// here, never composed by the code under test. Every assertion names (1) the change that turns it red
// and (2) prints what it saw.
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadWorkflowFromFile } from '@sensigo/realm';

const mocks = vi.hoisted(() => ({ question: vi.fn(), close: vi.fn() }));
vi.mock('node:readline/promises', () => ({
  createInterface: vi.fn(() => ({ question: mocks.question, close: mocks.close })),
}));

import { runCommand } from './run.js';
import { watchWorkflow } from './watch.js';
import { prepareListenWorkflows, type WorkflowEntry } from './listen.js';
import { writerTestSeams } from '../output/writer.js';
import { makeTempHome, runCount, type TempHome } from '../test-support/temp-home.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '../../dist/index.js');

const EXT = `export default { handlers: { offer: { id: 'offer', execute: async () => ({ data: { offer: '20% off' } }) } } };\n`;

/** A workflow of one step; `remember` says whether it keeps its offer for the customer. */
const yaml = (id: string, remember: boolean, version = 1): string =>
  [
    `id: ${id}`,
    'name: Support',
    `version: ${version}`,
    'extensions: ./ext/offer.mjs',
    'params_schema:',
    '  type: object',
    '  properties:',
    '    email: { type: string }',
    '  required: [email]',
    'steps:',
    '  make_offer:',
    '    description: Make an offer.',
    '    execution: auto',
    '    handler: offer',
    ...(remember
      ? [
          '    remember:',
          '      as: offers',
          '      key: { email: run.params.email }',
          '      keep_days: 30',
        ]
      : []),
    '',
  ].join('\n');

const SHARED = 'Both share the memory saved under this name. ';
const REMEDY = 'If these are two projects, give one of them another id.';
const takeover = (from: string, to: string, memory: boolean): string =>
  `⚠ Workflow 'support' was registered from ${from}. It is now registered from ${to}, and runs use this copy. ${memory ? SHARED : ''}${REMEDY}`;
const fileRun = (from: string, to: string): string =>
  `⚠ Workflow 'support' is registered from ${from}. This run uses the copy in ${to}. ${SHARED}${REMEDY}`;
const foldersIn = (text: string): string[] =>
  text.split('\n').filter((l) => /registered from|is registered/.test(l));

describe('one workflow id, two folders', { timeout: 120_000 }, () => {
  let h: TempHome & { readonly root: string };
  let base: string;

  beforeEach(async () => {
    h = await makeTempHome();
    base = realpathSync(mkdtempSync(join(tmpdir(), 'realm-two-projects-')));
  });
  afterEach(async () => {
    await h.cleanup();
    rmSync(base, { recursive: true, force: true });
  });

  function realm(...args: string[]) {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: base,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: h.root,
        NO_COLOR: '1',
        REALM_OPERATOR: 'tester',
        ANTHROPIC_API_KEY: 'k-fake-two-projects',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      },
      encoding: 'utf8',
      timeout: 90_000,
    });
    return { code: r.status, all: `${r.stdout}${r.stderr}` };
  }

  /** A shop's folder under `base`; its own project unless `ownRoot` is false. */
  function shop(name: string, remember: boolean, ownRoot = true): string {
    const dir = join(base, name);
    mkdirSync(join(dir, 'ext'), { recursive: true });
    if (ownRoot) writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'ext', 'offer.mjs'), EXT);
    writeFileSync(join(dir, 'workflow.yaml'), yaml('support', remember));
    return dir;
  }
  const register = (dir: string) => {
    const r = realm('workflow', 'register', dir);
    return { code: r.code, folders: foldersIn(r.all), all: r.all };
  };
  const agent = (dir: string, ...more: string[]) =>
    realm(
      'agent',
      '--workflow',
      dir,
      '--params',
      '{"email":"maria@shop.com"}',
      '--model',
      'claude-x',
      ...more,
    );

  it.each([
    { what: 'two projects', ownRoot: true },
    { what: 'both shops in one repository', ownRoot: false },
  ])('check 1: the second shop registering `support` names both folders: $what', async (c) => {
    if (!c.ownRoot) writeFileSync(join(base, 'package.json'), '{"type":"module"}');
    const a = shop('shop-a', true, c.ownRoot);
    const b = shop('shop-b', false, c.ownRoot);
    const first = register(a);
    const second = register(b);
    const again = register(b);
    const stored = (await h.home.workflowStore.get('support')).source_dir;
    // (1) red when nothing is compared, when `trust_root` is compared in place of the folder (the one
    //     repository), when only the new copy's `remember` counts, or when the line repeats;
    // (2) prints each registration's exit code and lines, and whose copy the store holds.
    expect(
      {
        first: [first.code, first.folders],
        second: [second.code, second.folders],
        again: [again.code, again.folders],
        stored,
      },
      second.all,
    ).toEqual({
      first: [0, []],
      second: [0, [takeover(a, b, true)]],
      again: [0, []],
      stored: b,
    });
  });

  it('check 1: with no memory on either side, the sentence about memory is left out', () => {
    const a = shop('shop-a', false);
    const b = shop('shop-b', false);
    register(a);
    // (1) red when the memory sentence is always printed; (2) prints the lines.
    expect(register(b).folders).toEqual([takeover(a, b, false)]);
  });

  it('check 2: a new version from the same folder, a symlink to it, and a moved folder say nothing', () => {
    const a = shop('shop-a', true);
    register(a);
    writeFileSync(join(a, 'workflow.yaml'), yaml('support', true, 2));
    const newVersion = register(a);
    symlinkSync(a, join(base, 'current'));
    const viaLink = register(join(base, 'current'));
    register(a);
    const moved = join(base, 'shop-moved');
    renameSync(a, moved);
    const afterMove = register(moved);
    // (1) red when the "old folder still exists" condition is dropped (the move), or folders are
    //     compared as written (the symlink); (2) prints each registration's exit code and lines.
    expect({
      newVersion: [newVersion.code, newVersion.folders],
      viaLink: [viaLink.code, viaLink.folders],
      afterMove: [afterMove.code, afterMove.folders],
    }).toEqual({ newVersion: [0, []], viaLink: [0, []], afterMove: [0, []] });
  });

  it('check 3: realm agent on a file: a workflow that remembers is told; one that does not is not', () => {
    const a = shop('shop-a', true);
    const b = shop('shop-b', true);
    const c = shop('shop-c', false);
    register(a);
    const remembers = agent(b);
    const forgets = agent(c);
    // (1) red when the file's folder is not compared, or the "uses memory" condition is dropped;
    // (2) prints each run's exit code and lines.
    expect(
      {
        remembers: [remembers.code, foldersIn(remembers.all)],
        forgets: [forgets.code, foldersIn(forgets.all)],
      },
      remembers.all,
    ).toEqual({ remembers: [0, [fileRun(a, b)]], forgets: [0, []] });
  });

  it('check 3: a workflow that only looks up what earlier runs saved is told too', () => {
    const a = shop('shop-a', true);
    const b = shop('shop-b', false);
    register(a);
    const recalls = yaml('support', false).replace(
      '    handler: offer',
      [
        '    recall:',
        '      memory: offers',
        '      key: { email: run.params.email }',
        '      within_days: 90',
      ].join('\n'),
    );
    writeFileSync(join(b, 'workflow.yaml'), recalls);
    const looksUp = agent(b);
    // (1) red when only `remember` counts as using memory; (2) prints the exit code and lines.
    expect([looksUp.code, foldersIn(looksUp.all)], looksUp.all).toEqual([0, [fileRun(a, b)]]);
  });

  it('check 3: realm workflow run on a file says it too', async () => {
    const a = shop('shop-a', true);
    const b = shop('shop-b', true);
    register(a);
    const saved = { home: process.env['HOME'], tty: process.stdin.isTTY };
    process.env['HOME'] = h.root;
    process.stdin.isTTY = true;
    const lines: string[] = [];
    const say = (arg: unknown): void => void lines.push(writerTestSeams.visible(String(arg)));
    vi.spyOn(console, 'log').mockImplementation(say);
    vi.spyOn(console, 'warn').mockImplementation(say);
    vi.spyOn(console, 'error').mockImplementation(say);
    mocks.question.mockResolvedValue('');
    try {
      await runCommand.parseAsync([b, '--params', '{"email":"maria@shop.com"}'], { from: 'user' });
    } finally {
      if (saved.home === undefined) delete process.env['HOME'];
      else process.env['HOME'] = saved.home;
      process.stdin.isTTY = saved.tty;
      vi.restoreAllMocks();
      mocks.question.mockReset();
    }
    const text = lines.join('\n');
    // (1) red when the command does not call the comparison; (2) prints its screen.
    expect({ folders: foldersIn(text), runs: await runCount(h.home.runStore) }, text).toEqual({
      folders: [fileRun(a, b)],
      runs: 1,
    });
  });

  it('realm agent --register, realm workflow watch and realm listen each name the takeover', async () => {
    const a = shop('shop-a', true);
    const b = shop('shop-b', true);
    register(a);
    const drive = agent(b, '--register');

    register(a);
    const watched: string[] = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation((l: unknown) => void watched.push(String(l)));
    const stop = new AbortController();
    stop.abort();
    try {
      await watchWorkflow(join(b, 'workflow.yaml'), h.home.workflowStore, stop.signal);
    } finally {
      vi.restoreAllMocks();
    }

    register(a);
    const listened: string[] = [];
    const definition = loadWorkflowFromFile(join(b, 'workflow.yaml'));
    const entry = { path: '/support', definition, trigger: { auth: { mode: 'none' } } };
    await prepareListenWorkflows(new Map([['/support', entry as unknown as WorkflowEntry]]), {
      workflowStore: h.home.workflowStore,
      logger: {
        debug: () => {},
        info: () => {},
        error: () => {},
        warn: (l: string) => void listened.push(l),
      },
    });

    // (1) red when any of the three registers without the comparison; (2) prints each one's lines.
    expect({
      agent: foldersIn(drive.all),
      watch: watched.filter((l) => l.includes('registered from')).map((l) => l.slice(27)),
      listen: listened,
    }).toEqual({
      agent: [takeover(a, b, true)],
      watch: [takeover(a, b, true)],
      listen: [takeover(a, b, true)],
    });
  });

  it('check 4: `team/support` registers with the warning about `/`; `team-support` gets none', () => {
    const of = (id: string) => {
      const dir = shop(id.replace('/', '_'), false);
      writeFileSync(join(dir, 'workflow.yaml'), yaml(id, false));
      const plain = realm('workflow', 'register', dir);
      return {
        code: plain.code,
        warnings: plain.all.split('\n').filter((l) => l.startsWith('⚠')),
        registered: plain.all.includes(`Registered: ${id} v1 (1 step)`),
        strict: realm('workflow', 'register', dir, '--strict').code,
      };
    };
    // (1) red when the check is removed, or refuses in place of warning; (2) prints both outcomes.
    expect({ slash: of('team/support'), dash: of('team-support') }).toEqual({
      slash: {
        code: 0,
        warnings: [
          "⚠ The id 'team/support' contains '/' (line 1). Realm keeps '/' for a project's name in front of a workflow's, and a later release will refuse it here. Use another character, such as '-'. Under the new id the workflow starts fresh: open runs and saved memory stay with the old one.",
        ],
        registered: true,
        strict: 1,
      },
      dash: { code: 0, warnings: [], registered: true, strict: 0 },
    });
  });
});
