// store-close-at-exit.test.ts — store-close (2026-12-10): every Realm program closes its store when it
// ends or is stopped, so the store is one file, `realm.db`, and nothing beside it. Without the close,
// `realm.db-wal` and `realm.db-shm` stay after a program that ends through an exit call or a stop
// signal, holding the newest runs; deleting them loses those runs with no error.
//
// The cells run the BUILT programs on a scratch home (an environment of PATH, HOME, NO_COLOR and
// REALM_NO_NUDGE only), with a provider module in place of a model: no model is ever called. Checks 3,
// 9, 12 and 14 are Node children on the built store package (and for 9 and 14 the CLI's built stop
// fallback, imported by file URL). The test process never opens a cell's store: a store open here
// would keep its side files (SQLite removes them at the LAST close). "No side files" means that
// `realm.db-wal` and `realm.db-shm` are both absent once the process is gone.
//
// Each assertion carries the two questions of TESTING-RULES rule 8: (a) the change that turns it red;
// (b) what it prints when it fails. Windows is not checked (no Windows runner).
import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { changelogAbove } from '../test-support/changelog.js';
import { MODELS_THERE } from '../test-support/models-there.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const CLI = join(HERE, '..', '..', 'dist', 'index.js');
const REALM_MCP = join(ROOT, 'packages', 'mcp-server', 'dist', 'bin.js');
const url = (...parts: string[]): string => pathToFileURL(join(ROOT, ...parts)).href;
const STORE = url('packages', 'store-sqlite', 'dist', 'index.js');
const STORE_OPEN = url('packages', 'store-sqlite', 'dist', 'open-realm-home.js');
// The store's one loader of the built-in SQLite (the one-loader law: no other file names it).
const STORE_DRIVER = url('packages', 'store-sqlite', 'dist', 'driver.js');
const CORE_INTERNAL = url('packages', 'core', 'dist', 'internal.js');
const FALLBACK = url('packages', 'cli', 'dist', 'lib', 'stop-fallback.js');
const LLM_PROVIDER = url('packages', 'cli', 'dist', 'agent', 'providers', 'llm-provider.js');
/** The real signal-exit 4 (a devDependency, pinned), loaded by its path as a project module would. */
const SIGNAL_EXIT_4 = createRequire(import.meta.url).resolve('signal-exit');
const SIGNAL_EXIT_4_VERSION = (
  JSON.parse(readFileSync(join(dirname(SIGNAL_EXIT_4), '..', '..', 'package.json'), 'utf8')) as {
    version: string;
  }
).version;
/** A module that loads signal-exit 4 and keeps one `onExit` registration, whose callback writes
 *  `<code> <signal>` to `SC_V4` (an import alone adds no listener: SC-AUC1-01). */
const ON_EXIT_V4 =
  "import { createRequire } from 'node:module';\n" +
  "import { writeFileSync } from 'node:fs';\n" +
  `const { onExit } = createRequire(import.meta.url)(${JSON.stringify(SIGNAL_EXIT_4)});\n` +
  "onExit((code, signal) => writeFileSync(process.env.SC_V4, String(code) + ' ' + signal));\n";
/** File modes bind no root login: the read-only cells are skipped as root. */
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

/** The provider module: `{ ok: true }`, or with SC_READY, its pid written there and a long wait. */
const PROVIDER =
  `import { ToolCapableLlmProvider } from ${JSON.stringify(LLM_PROVIDER)};\n` +
  "import { writeFileSync } from 'node:fs';\n" +
  'class P extends ToolCapableLlmProvider {\n' +
  '  async callStep() {\n' +
  '    if (process.env.SC_READY) { writeFileSync(process.env.SC_READY, String(process.pid)); await new Promise((r) => setTimeout(r, 120000)); }\n' +
  '    return { ok: true };\n' +
  '  }\n' +
  '  async callStepWithTools() { return { output: { ok: true }, toolCalls: [] }; }\n' +
  '}\n' +
  'export default new P();\n';
const ONE_STEP =
  'id: sc-one\nname: sc one\nversion: 1\nsteps:\n  s:\n    description: An agent step.\n    execution: agent\n';
const GATED =
  'id: sc-gate\nname: sc gate\nversion: 1\nsteps:\n  review:\n    description: A person decides.\n    execution: auto\n    trust: human_confirmed\n    gate:\n      choices: [ship, hold]\n';
const HOOKED =
  'id: sc-hook\nname: sc hook\nversion: 1\ntrigger:\n  type: webhook\n  path: /hook-sc\n  auth:\n    mode: none\nsteps:\n  ask:\n    description: Answer.\n    execution: agent\n';

const roots: string[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) {
    if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A scratch root holding the home (`<root>/home`, the store in `<root>/home/.realm`) and a project. */
function scratch(): { root: string; home: string; store: string; project: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'realm-store-close-')));
  roots.push(root);
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(home);
  mkdirSync(project);
  writeFileSync(join(project, 'p.mjs'), PROVIDER);
  for (const [dir, text] of [
    ['one', ONE_STEP],
    ['gate', GATED],
    ['hook', HOOKED],
  ] as const) {
    mkdirSync(join(project, dir));
    writeFileSync(join(project, dir, 'workflow.yaml'), text);
  }
  return { root, home, store: join(home, '.realm'), project };
}
const env = (home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  PATH: process.env['PATH'] ?? '',
  HOME: home,
  NO_COLOR: '1',
  REALM_NO_NUDGE: '1',
  ...extra,
});
/** Which of the two side files are beside `realm.db` in `store`. */
const sideFiles = (store: string): string[] =>
  ['realm.db-shm', 'realm.db-wal'].filter((f) => existsSync(join(store, f)));
const hashOf = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

/** The built CLI, to its end. */
function realm(
  home: string,
  args: string[],
  cwd = home,
): { code: number | null; signal: NodeJS.Signals | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: env(home),
    encoding: 'utf8',
    timeout: 45_000,
  });
  return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
}

interface Started {
  readonly child: ChildProcess;
  text(): string;
  /** The end, once it came within `ms`; `'still running'` otherwise. */
  endWithin(
    ms: number,
  ): Promise<{ code: number | null; signal: NodeJS.Signals | null } | 'still running'>;
}
/** A built program in a child process, once `ready` holds of its output (or of the filesystem). */
async function started(
  argv: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; ready: (text: string) => boolean },
): Promise<Started> {
  const child = spawn(process.execPath, argv, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(child);
  let text = '';
  child.stdout!.on('data', (d: Buffer) => (text += d.toString()));
  child.stderr!.on('data', (d: Buffer) => (text += d.toString()));
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) =>
    child.on('exit', (code, signal) => r({ code, signal })),
  );
  const by = Date.now() + 30_000;
  while (!options.ready(text)) {
    if (child.exitCode !== null || child.signalCode !== null || Date.now() > by) {
      throw new Error(`fixture: not ready (exit ${child.exitCode}, ${child.signalCode}): ${text}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  return {
    child,
    text: () => text,
    endWithin: async (ms) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<'still running'>(
        (r) => (timer = setTimeout(() => r('still running'), ms)),
      );
      try {
        return await Promise.race([ended, late]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** A Node child running `script` (an ES module), to its end. */
function nodeChild(
  script: string,
  args: string[] = [],
  extra: Record<string, string> = {},
): { code: number | null; signal: NodeJS.Signals | null; out: string; err: string } {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, ...args], {
    env: { PATH: process.env['PATH'] ?? '', ...extra },
    encoding: 'utf8',
    timeout: 45_000,
  });
  return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
}

describe(
  'store-close — a program that ends on its own closes the store',
  { timeout: 60_000 },
  () => {
    it('check 1 (the crown): `realm agent` runs a workflow to its end, exit 0, no side files; `realm.db` alone, in a fresh home, lists the run', () => {
      const s = scratch();
      const r = realm(
        s.home,
        ['agent', '--workflow', 'one', '--provider-module', './p.mjs'],
        s.project,
      );
      const left = sideFiles(s.store);
      const fresh = scratch();
      mkdirSync(fresh.store);
      copyFileSync(join(s.store, 'realm.db'), join(fresh.store, 'realm.db'));
      const listed = realm(fresh.home, ['run', 'list']);
      // (a) red when the store's exit listener is removed (the agent ends through `process.exit`: both
      //     side files stay, and `realm.db` alone holds no run); (b) prints the agent's and the list's output.
      expect(
        { code: r.code, left, listed: listed.out.includes('sc-one'), listCode: listed.code },
        `${r.out}${r.err}\n--- run list on the lone copy:\n${listed.out}${listed.err}`,
      ).toEqual({ code: 0, left: [], listed: true, listCode: 0 });
    });

    it('check 2: an error exit — `realm run inspect <unknown id>` exits 1 with the same output, no side files', () => {
      const s = scratch();
      const id = '00000000-0000-4000-8000-000000000000';
      const r = realm(s.home, ['run', 'inspect', id]);
      // (a) red when the close runs only on a zero exit status (both side files stay); (b) prints the output.
      expect({ code: r.code, out: r.out, err: r.err, left: sideFiles(s.store) }).toEqual({
        code: 1,
        out: '',
        err: `Run not found: ${id}\n`,
        left: [],
      });
    });

    it.each(['an uncaught error from a timer', 'an unhandled rejection'])(
      'check 3: %s — exit 1, no side files',
      (how) => {
        const s = scratch();
        const r = nodeChild(
          `const { openRealmHome } = await import(${JSON.stringify(STORE)});
const h = await openRealmHome({ home: ${JSON.stringify(s.store)} });
await h.runStore.create({ workflowId: 'sc', workflowVersion: 1, params: {} });
if (${JSON.stringify(how)} === 'an unhandled rejection') Promise.reject(new Error('sc: rejected'));
else setTimeout(() => { throw new Error('sc: thrown'); }, 10);`,
        );
        // (a) red when the close runs from `process.exit` (or `exitProcess`) instead of the `exit`
        //     event: neither end calls it, so both side files stay; (b) prints the child's stderr.
        expect({ code: r.code, left: sideFiles(s.store) }, r.err).toEqual({ code: 1, left: [] });
      },
    );
  },
);

describe(
  'store-close — a program stopped by a signal closes the store',
  { timeout: 60_000 },
  () => {
    it.each(['SIGINT', 'SIGTERM'] as const)(
      'check 4: `realm agent` stopped by %s while it holds a step: the step is given back, the process dies by the signal, no side files',
      async (sig) => {
        const s = scratch();
        const ready = join(s.root, 'ready');
        const a = await started(
          [CLI, 'agent', '--workflow', 'one', '--provider-module', './p.mjs'],
          { cwd: s.project, env: env(s.home, { SC_READY: ready }), ready: () => existsSync(ready) },
        );
        a.child.kill(sig);
        const end = await a.endWithin(15_000);
        // (a) red when the fallback does not act after the agent's give-back sends the signal again (the
        //     side files stay); (b) prints the end, the files and the agent's output.
        expect(
          {
            end,
            left: sideFiles(s.store),
            giveBack: a
              .text()
              .split('\n')
              .filter((l) => l.includes('let its claim go')),
          },
          a.text(),
        ).toEqual({
          end: { code: null, signal: sig },
          left: [],
          giveBack: [
            `• Step 's': this drive let its claim go (it was stopped by ${sig}), so the step can run again.`,
          ],
        });
      },
    );

    it('check 5: `realm agent` stopped by SIGINT at a gate (Waiting for approval…): death by SIGINT, no side files', async () => {
      const s = scratch();
      const a = await started(
        [CLI, 'agent', '--workflow', 'gate', '--provider-module', './p.mjs'],
        {
          cwd: s.project,
          env: env(s.home),
          ready: (t) => t.includes('Waiting for approval'),
        },
      );
      a.child.kill('SIGINT');
      const end = await a.endWithin(15_000);
      // (a) red without the fallback (nothing of Realm's listens at a gate: the side files stay);
      //     (b) prints the end, the files and the output.
      expect({ end, left: sideFiles(s.store) }, a.text()).toEqual({
        end: { code: null, signal: 'SIGINT' },
        left: [],
      });
    });

    it('check 6: `realm workflow watch` stopped by SIGINT: death by SIGINT, no side files', async () => {
      const s = scratch();
      const w = await started([CLI, 'workflow', 'watch', 'one'], {
        cwd: s.project,
        env: env(s.home),
        ready: (t) =>
          t.includes('press Ctrl+C to stop') && existsSync(join(s.store, 'realm.db-wal')),
      });
      w.child.kill('SIGINT');
      const end = await w.endWithin(15_000);
      // (a) red without the fallback; (b) prints the end, the files and the output.
      expect({ end, left: sideFiles(s.store) }, w.text()).toEqual({
        end: { code: null, signal: 'SIGINT' },
        left: [],
      });
    });

    /** A built MCP program answers `initialize` and one `list_workflows`, then gets SIGTERM. */
    async function oneCallThenSigterm(
      argv: readonly string[],
      s: ReturnType<typeof scratch>,
      extra: Record<string, string> = {},
    ): Promise<{
      during: string[];
      end: Awaited<ReturnType<Started['endWithin']>>;
      text: string;
    }> {
      const m = await started([...argv], {
        cwd: s.home,
        env: env(s.home, extra),
        ready: () => true,
      });
      const send = (msg: unknown): void => void m.child.stdin!.write(`${JSON.stringify(msg)}\n`);
      const answered = async (id: number): Promise<void> => {
        const by = Date.now() + 20_000;
        while (!m.text().includes(`"id":${id}`)) {
          if (Date.now() > by) throw new Error(`fixture: no answer ${id}: ${m.text()}`);
          await new Promise((r) => setTimeout(r, 25));
        }
      };
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'sc', version: '0' },
        },
      });
      await answered(1);
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_workflows', arguments: {} },
      });
      await answered(2);
      const during = sideFiles(s.store);
      m.child.kill('SIGTERM');
      const end = await m.endWithin(15_000);
      return { during, end, text: m.text() };
    }

    it.each([
      ['realm mcp', [CLI, 'mcp']],
      ['realm-mcp', [REALM_MCP]],
    ] as const)(
      'check 7: `%s` stopped by SIGTERM after answering one call: death by SIGTERM, no side files',
      async (_name, argv) => {
        const s = scratch();
        const { during, end, text } = await oneCallThenSigterm(argv, s);
        // (a) red without that program's fallback (neither program nor the SDK listens: the side files
        //     stay); `during` fails when the store was not open; (b) prints the end and the output.
        expect({ during, end, left: sideFiles(s.store) }, text).toEqual({
          during: ['realm.db-shm', 'realm.db-wal'],
          end: { code: null, signal: 'SIGTERM' },
          left: [],
        });
      },
    );

    // Correction 1, check 2: each program's own copy of the fallback, with a project's signal-exit 4
    // loaded by a preload that keeps one `onExit` registration (as write-file-atomic 7 does around a
    // write, or execa while its child runs).
    it.each([
      ['realm mcp', [CLI, 'mcp']],
      ['realm-mcp', [REALM_MCP]],
    ] as const)(
      'check 7 with signal-exit 4 loaded: `%s` stopped by SIGTERM after answering one call: death by SIGTERM, no side files',
      async (_name, argv) => {
        const s = scratch();
        const preload = join(s.root, 'on-exit-v4.mjs');
        writeFileSync(preload, ON_EXIT_V4);
        const v4 = join(s.root, 'v4');
        const { during, end, text } = await oneCallThenSigterm(
          ['--import', pathToFileURL(preload).href, ...argv],
          s,
          { SC_V4: v4 },
        );
        // (a) red when that program's fallback counts signal-exit 3's copies only (no listener acts:
        //     the process is still running after 15 s, with both side files); `during` fails when the
        //     store was not open; `v4` fails when signal-exit 4 was not loaded or its callback did not
        //     run; (b) prints the end, the files, the callback's record and the output.
        expect(
          {
            version: SIGNAL_EXIT_4_VERSION,
            during,
            end,
            left: sideFiles(s.store),
            v4: existsSync(v4) ? readFileSync(v4, 'utf8') : 'no callback',
          },
          text,
        ).toEqual({
          version: '4.1.0',
          during: ['realm.db-shm', 'realm.db-wal'],
          end: { code: null, signal: 'SIGTERM' },
          left: [],
          v4: 'null SIGTERM',
        });
      },
    );

    it.each([
      ['realm serve', 'SIGTERM', ['serve', '--dev', '--port', '0'], /listening on http:\/\/127/],
      [
        'realm listen',
        'SIGTERM',
        ['listen', 'hook', '--model', 'm', '--provider', 'anthropic', '--port', '0'],
        /realm listen on 127/,
      ],
      ['realm serve', 'SIGHUP', ['serve', '--dev', '--port', '0'], /listening on http:\/\/127/],
    ] as const)(
      'check 8: `%s` stopped by %s: #960’s exit (a death by SIGHUP), no side files',
      async (_name, sig, args, ready) => {
        const s = scratch();
        const p = await started([CLI, ...args], {
          cwd: s.project,
          env: env(s.home, { ANTHROPIC_API_KEY: 'k-fake-store-close', ...MODELS_THERE }),
          ready: (t) => ready.test(t),
        });
        const during = sideFiles(s.store);
        p.child.kill(sig);
        const end = await p.endWithin(15_000);
        // (a) SIGTERM: red when the store's exit listener is removed (#960's stop ends in
        //     `process.exit`); SIGHUP: red when the fallback listens on SIGINT and SIGTERM only;
        //     `during` fails when the store was not open; (b) prints the end and the output.
        expect({ during, end, left: sideFiles(s.store) }, p.text()).toEqual({
          during: ['realm.db-shm', 'realm.db-wal'],
          end: sig === 'SIGHUP' ? { code: null, signal: 'SIGHUP' } : { code: 0, signal: null },
          left: [],
        });
      },
    );

    // Check 9: a child that loads proper-lockfile as the programs load it (core's internal entry → the
    // JSON-file store → proper-lockfile → signal-exit 3), opens a home, writes a run, and then waits.
    // (d), correction 1: after the install it also loads signal-exit 4 and keeps one `onExit`
    // registration, as a project module does inside a Realm program.
    const listenerChild = (
      mode: 'alone' | 'stop uses the store' | 'once, before' | 'signal-exit 4 after the install',
    ): string =>
      `await import(${JSON.stringify(CORE_INTERNAL)});
const { openRealmHome } = await import(${JSON.stringify(STORE)});
const { installStopFallback } = await import(${JSON.stringify(FALLBACK)});
const { writeFileSync } = await import('node:fs');
const mode = ${JSON.stringify(mode)};
let h;
// A stop that still uses the store, as #960's does: it writes, then exits.
const stop = (code) => async () => {
  await new Promise((r) => setTimeout(r, 100));
  await h.runStore.create({ workflowId: 'sc-stop', workflowVersion: 1, params: {} });
  process.exit(code);
};
if (mode === 'once, before') process.once('SIGTERM', stop(143));
installStopFallback();
if (mode === 'stop uses the store') process.on('SIGTERM', stop(0));
if (mode === 'signal-exit 4 after the install') {
  const { createRequire } = await import('node:module');
  const { onExit } = createRequire(import.meta.url)(${JSON.stringify(SIGNAL_EXIT_4)});
  onExit((code, signal) => writeFileSync(process.env.SC_V4, String(code) + ' ' + signal));
}
h = await openRealmHome({ home: process.env.SC_STORE });
await h.runStore.create({ workflowId: 'sc', workflowVersion: 1, params: {} });
writeFileSync(process.env.SC_READY, 'ready');
setInterval(() => {}, 1000);`;

    it.each([
      ['alone', { code: null, signal: 'SIGTERM' }],
      ['stop uses the store', { code: 0, signal: null }],
      ['once, before', { code: 143, signal: null }],
    ] as const)(
      'check 9: the fallback and the other listeners on SIGTERM — %s',
      async (mode, expected) => {
        const s = scratch();
        const ready = join(s.root, 'ready');
        const c = await started(['--input-type=module', '-e', listenerChild(mode)], {
          cwd: s.root,
          env: { PATH: process.env['PATH'] ?? '', SC_STORE: s.store, SC_READY: ready },
          ready: () => existsSync(ready),
        });
        c.child.kill('SIGTERM');
        const end = await c.endWithin(2_000);
        // (a) alone: red when signal-exit's listeners count as another listener (the fallback then
        //     waits, signal-exit waits for it, and the process is still running after 2 s). The stop
        //     that uses the store and the `once` before: red when the fallback acts while another
        //     listener exists (the stop's write fails on the closed store: exit 1; the `once`'s 143 is
        //     lost to the death by SIGTERM); the `once`: red too when the fallback is appended instead
        //     of prepended. (b) prints the end, the files and the child's output.
        expect({ end, left: sideFiles(s.store) }, c.text()).toEqual({ end: expected, left: [] });
      },
    );

    it('check 9: the fallback and the other listeners on SIGTERM — (d) signal-exit 4 loaded after the install, one `onExit` kept: death by SIGTERM, no side files, its callback ran', async () => {
      const s = scratch();
      const ready = join(s.root, 'ready');
      const v4 = join(s.root, 'v4');
      const c = await started(
        ['--input-type=module', '-e', listenerChild('signal-exit 4 after the install')],
        {
          cwd: s.root,
          env: { PATH: process.env['PATH'] ?? '', SC_STORE: s.store, SC_READY: ready, SC_V4: v4 },
          ready: () => existsSync(ready),
        },
      );
      c.child.kill('SIGTERM');
      const end = await c.endWithin(2_000);
      // (a) red when the fallback counts signal-exit 3's copies only: with both versions loaded no
      //     listener acts, and the process is still running after 2 s; `v4` fails when signal-exit 4's
      //     callback did not run; (b) prints the end, the files, the callback's record and the output.
      expect(
        {
          version: SIGNAL_EXIT_4_VERSION,
          end,
          left: sideFiles(s.store),
          v4: existsSync(v4) ? readFileSync(v4, 'utf8') : 'no callback',
        },
        c.text(),
      ).toEqual({
        version: '4.1.0',
        end: { code: null, signal: 'SIGTERM' },
        left: [],
        v4: 'null SIGTERM',
      });
    });
  },
);

describe('store-close — the read-only checks', { timeout: 60_000 }, () => {
  it('check 10: `realm db check` on a clean store: exit 0, R1 last, no side files, `realm.db` unchanged', () => {
    const s = scratch();
    expect(realm(s.home, ['run', 'list']).code).toBe(0);
    const before = hashOf(join(s.store, 'realm.db'));
    const r = realm(s.home, ['db', 'check']);
    const lines = r.out.trimEnd().split('\n');
    // (a) red when no read-write close follows the check (a read-only close leaves an empty log and
    //     its index), or when the check changes the file; (b) prints the files and the report.
    expect(
      {
        code: r.code,
        last: lines.at(-1),
        old: r.out.includes('Never delete, move or replace'),
        left: sideFiles(s.store),
        unchanged: hashOf(join(s.store, 'realm.db')) === before,
      },
      `${r.out}${r.err}`,
    ).toEqual({
      code: 0,
      last: 'Never delete, move or separate realm.db-wal and realm.db-shm from realm.db, whether or not a Realm is running, and never replace realm.db while one is.',
      old: false,
      left: [],
      unchanged: true,
    });
  });

  it('check 10: `realm db check` on a store whose log holds a killed writer’s frames: the log stays, its size unchanged', () => {
    const s = scratch();
    const killed = nodeChild(
      `const { openRealmHome } = await import(${JSON.stringify(STORE)});
const h = await openRealmHome({ home: ${JSON.stringify(s.store)} });
await h.runStore.create({ workflowId: 'sc-killed', workflowVersion: 1, params: {} });
process.kill(process.pid, 'SIGKILL');`,
    );
    const wal = join(s.store, 'realm.db-wal');
    const before = existsSync(wal) ? statSync(wal).size : 0;
    const r = realm(s.home, ['db', 'check']);
    // (a) red when the read-write close ignores the log's size (it folds the killed writer's frames
    //     and removes the log); `before` fails when the killed writer left no frames; (b) prints the
    //     sizes and the report.
    expect(
      {
        killed: killed.signal,
        framed: before > 0,
        code: r.code,
        after: existsSync(wal) ? statSync(wal).size : 'gone',
      },
      `${killed.err}\n${r.out}${r.err}`,
    ).toEqual({ killed: 'SIGKILL', framed: true, code: 0, after: before });
  });

  it.skipIf(asRoot)(
    'check 10: `realm db check` beside side files it cannot write and an empty log: exit 0, the same report, both files stay (SC-31)',
    () => {
      const s = scratch();
      expect(realm(s.home, ['run', 'list']).code).toBe(0);
      const plain = realm(s.home, ['db', 'check']);
      // A read-only connection's close leaves an empty log and its index (SC-AU-02); this login may
      // then write the folder and `realm.db`, but not the two side files.
      const left = nodeChild(
        `const { openDatabase } = await import(${JSON.stringify(STORE_DRIVER)});
const db = openDatabase(${JSON.stringify(join(s.store, 'realm.db'))}, { readOnly: true });
db.prepare('SELECT count(*) FROM sqlite_master').get();
db.close();`,
      );
      const wal = join(s.store, 'realm.db-wal');
      const shm = join(s.store, 'realm.db-shm');
      chmodSync(wal, 0o444);
      chmodSync(shm, 0o444);
      const before = hashOf(join(s.store, 'realm.db'));
      const r = realm(s.home, ['db', 'check']);
      // (a) red when the read-write pass removes side files this login cannot write, or its failure
      //     changes the check's status or report; (b) prints the files and both reports. The check's
      //     own read cannot read the frame counts beside an index it cannot write: that line is the
      //     check's, read before the close, and the only one that differs from the plain run's.
      expect(
        {
          made: { code: left.code, files: sideFiles(s.store) },
          code: r.code,
          out: r.out,
          err: r.err,
          left: sideFiles(s.store),
          wal: statSync(wal).size,
          unchanged: hashOf(join(s.store, 'realm.db')) === before,
        },
        `${plain.out}\n---\n${r.out}${r.err}`,
      ).toEqual({
        made: { code: 0, files: ['realm.db-shm', 'realm.db-wal'] },
        code: plain.code,
        out: plain.out.replace(
          'WAL: 0 bytes, 0 frames, 0 of them already copied into the database.',
          'WAL: 0 bytes; its frame counts could not be read.',
        ),
        err: plain.err,
        left: ['realm.db-shm', 'realm.db-wal'],
        wal: 0,
        unchanged: true,
      });
    },
  );

  it('check 11: `realm serve --check` on a clean store: no side files', () => {
    const s = scratch();
    expect(realm(s.home, ['run', 'list']).code).toBe(0);
    const r = realm(s.home, ['serve', '--check']);
    // (a) red when the read-write close runs only on `db check`'s path (the `--check`s read through
    //     `readRegisteredWorkflows`); (b) prints the files and the output.
    expect({ code: r.code, left: sideFiles(s.store) }, `${r.out}${r.err}`).toEqual({
      code: 0,
      left: [],
    });
  });
});

describe('store-close — a failed close, another holder, one listener', { timeout: 60_000 }, () => {
  it('check 12: a close that throws is swallowed: status 3, both lines byte for byte, side files present', () => {
    const s = scratch();
    const r = nodeChild(
      `const { openDatabase } = await import(${JSON.stringify(STORE_DRIVER)});
const { openHome } = await import(${JSON.stringify(STORE_OPEN)});
const openFile = (path, options) => {
  const db = openDatabase(path, options);
  return {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => db.prepare(sql),
    get isTransaction() { return db.isTransaction; },
    close() { throw new Error('sc: the close failed'); },
  };
};
const h = await openHome({ home: ${JSON.stringify(s.store)} }, { openFile });
await h.runStore.create({ workflowId: 'sc', workflowVersion: 1, params: {} });
process.stdout.write('the out line\\n');
process.stderr.write('the err line\\n');
process.exit(3);`,
    );
    // (a) red when the close's error escapes the exit listener (Node prints it on stderr; on this
    //     `process.exit(3)` path the status stays 3); (b) prints the child's output.
    expect({ code: r.code, out: r.out, err: r.err, left: sideFiles(s.store) }).toEqual({
      code: 3,
      out: 'the out line\n',
      err: 'the err line\n',
      left: ['realm.db-shm', 'realm.db-wal'],
    });
  });

  it('check 13: another Realm holds the store: `realm run list` ends, both side files stay, a new `realm run inspect` prints the run the holder created', async () => {
    const s = scratch();
    expect(realm(s.home, ['workflow', 'register', 'one'], s.project).code).toBe(0);
    const serve = await started([CLI, 'serve', '--dev', '--port', '0'], {
      cwd: s.project,
      env: env(s.home),
      ready: (t) => /listening on http:\/\/127\.0\.0\.1:\d+\//.test(t),
    });
    const port = Number(/listening on http:\/\/127\.0\.0\.1:(\d+)\//.exec(serve.text())![1]);
    const client = new Client({ name: 'sc', version: '0' });
    client.onerror = () => {};
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/`),
      ) as unknown as Parameters<Client['connect']>[0],
    );
    let runId: string;
    try {
      const reply = await client.callTool({
        name: 'start_run',
        arguments: { workflow_id: 'sc-one' },
      });
      const text = (reply.content as Array<{ text: string }>)[0]!.text;
      runId = String((JSON.parse(text) as { run_id: string }).run_id);
    } finally {
      await client.close().catch(() => {});
    }
    const list = realm(s.home, ['run', 'list']);
    const left = sideFiles(s.store);
    const inspect = realm(s.home, ['run', 'inspect', runId]);
    serve.child.kill('SIGTERM');
    await serve.endWithin(15_000);
    // (a) red when the close removes the side files by name (the holder's newest run, only in the
    //     log, is then lost: `run inspect` cannot find it); (b) prints the outputs.
    expect(
      {
        listCode: list.code,
        left,
        inspectCode: inspect.code,
        printsTheRun: inspect.out.includes(runId),
      },
      `${list.out}${list.err}\n--- inspect:\n${inspect.out}${inspect.err}\n--- serve:\n${serve.text()}`,
    ).toEqual({
      listCode: 0,
      left: ['realm.db-shm', 'realm.db-wal'],
      inspectCode: 0,
      printsTheRun: true,
    });
  });

  it('check 14: 50 homes open in one process add one `exit` listener and no warning; none has side files; a second install of the fallback adds no signal listener', () => {
    const s = scratch();
    const r = nodeChild(
      `const { join } = await import('node:path');
const { openRealmHome } = await import(${JSON.stringify(STORE)});
const { installStopFallback } = await import(${JSON.stringify(FALLBACK)});
const warnings = [];
process.on('warning', (w) => warnings.push(w.name));
const before = process.listenerCount('exit');
for (let i = 0; i < 50; i += 1) {
  const h = await openRealmHome({ home: join(${JSON.stringify(s.root)}, 'h' + i, '.realm') });
  await h.runStore.create({ workflowId: 'sc', workflowVersion: 1, params: {} });
}
const rose = process.listenerCount('exit') - before;
const signals = () => ['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => process.listenerCount(sig));
const bare = signals();
installStopFallback();
const once = signals();
installStopFallback();
const twice = signals();
await new Promise((r) => setTimeout(r, 50));
process.stdout.write(JSON.stringify({ rose, warnings, added: once.map((n, i) => n - bare[i]), again: twice.map((n, i) => n - once[i]) }));
process.exit(0);`,
    );
    const left = Array.from({ length: 50 }, (_, i) => join(s.root, `h${i}`, '.realm')).filter(
      (store) => sideFiles(store).length > 0,
    );
    // (a) red when each open adds its own `exit` listener (rose 50, and Node's
    //     MaxListenersExceededWarning), or when a second install adds the fallback again;
    //     (b) prints the child's output and the homes with side files.
    expect({ code: r.code, facts: JSON.parse(r.out || '{}') as unknown, left }, r.err).toEqual({
      code: 0,
      facts: { rose: 1, warnings: [], added: [1, 1, 1], again: [0, 0, 0] },
      left: [],
    });
  });
});

describe('store-close — the words', () => {
  const read = (page: string): string => readFileSync(join(ROOT, page), 'utf8');
  it('check 15: C1 stands under Fixed, word for word', () => {
    // (a) red when the line is changed or moved out of Fixed; (b) prints the section.
    const fixed = changelogAbove(read('CHANGELOG.md'), '0.50.0', 'Fixed');
    expect(fixed).toContain(
      '- **Every `realm` command, and `realm mcp` and `realm-mcp`, now close the store when they end or are stopped.** Commands that ended through an exit call or a stop signal, `realm agent` after every run among them, left `realm.db-wal` and `realm.db-shm` beside the store, holding the newest runs. Deleting those two files lost the runs with no error. `realm db check` and the `--check` of `realm mcp` and `realm serve` no longer leave an empty pair behind. Exit statuses are unchanged. The files page, `realm db check` and the `realm db` page now say never to delete or separate the two files.',
    );
  });
});
