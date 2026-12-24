// replaced-screens-828.test.ts — #828 unit 3c (brief plans/replies-3c/brief-3c.md, checks 1–7 but the
// Slack case): `realm agent`, `realm workflow run`, `realm run respond`, `realm run diff` and the
// webhook result say when a project's code replaced one of Realm's built-ins.
//
// The agent, respond, diff and listen cells run the BUILT `realm` on a project folder whose module
// replaces Realm's `check_quotes`. `realm workflow run` needs a terminal, so its cells run the command
// in this process with the prompt mocked (as run-detach.test.ts does). Expected lines are written
// out here, never composed by the code under test. Every assertion names (1) the change that turns it
// red and (2) prints what it saw.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ question: vi.fn(), close: vi.fn() }));
vi.mock('node:readline/promises', () => ({
  createInterface: vi.fn(() => ({ question: mocks.question, close: mocks.close })),
}));

import { runCommand } from './run.js';
import { writerTestSeams } from '../output/writer.js';
import { deriveReadKey, readCode } from '../lib/run-read-address.js';
import { makeTempHome, runIds, type TempHome } from '../test-support/temp-home.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../../../..');
const CLI = join(HERE, '../../dist/index.js');
const SECRET = 'fake-u3c-hook-secret';

const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
const short = (file: string): string => sha(file).slice(0, 12);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `make_doc` (a project name) and, unless `own` is false, a `check_quotes` in place of Realm's,
 *  which takes `ms` to run. */
const moduleText = (ms = 0, own = true, extra = ''): string =>
  [
    extra,
    'export default { handlers: {',
    "  make_doc: { id: 'make_doc', execute: async () => ({ data: { text: 'The rent is 1,200 EUR.', candidates: [{ field: 'rent', value: '1,200 EUR', quote: 'The rent is 1,200 EUR.' }] } }) },",
    ...(own
      ? [
          "  check_quotes: { id: 'check_quotes', execute: async () => {",
          `    await new Promise((r) => setTimeout(r, ${ms}));`,
          '    return { data: { all_found: true } };',
          '  } },',
        ]
      : []),
    '} };',
    '',
  ].join('\n');

const MAKE = [
  '  make_doc:',
  '    description: Make a document.',
  '    execution: auto',
  '    handler: make_doc',
];
const QUOTES = [
  '  quote_check:',
  '    description: Check the quotes.',
  '    execution: auto',
  '    handler: check_quotes',
  '    depends_on: [make_doc]',
  '    config:',
  '      source_step: make_doc',
  '      source_field: text',
  '      candidates_step: make_doc',
  '      candidates_field: candidates',
];
const CLEANUP = [
  '  fin:',
  '    description: Clean up.',
  '    execution: finalizer',
  '    handler: check_quotes',
  '    on_outcome: always',
];
const question = (expiry: boolean): string[] => [
  '  approve:',
  '    description: A person decides.',
  '    execution: auto',
  '    trust: human_confirmed',
  '    gate:',
  '      choices: [ship, hold]',
  ...(expiry ? ['      timeout_seconds: 1', '      on_expiry: abort'] : []),
];
const yaml = (id: string, ...steps: string[][]): string =>
  [`id: ${id}`, `name: ${id}`, 'version: 1', 'steps:', ...steps.flat(), ''].join('\n');

const served = (step: string, module: string): string =>
  `Step '${step}' was served by the module ${module} passed by --extensions-module (entry file sha256 ${short(module)}), in place of Realm's built-in handler 'check_quotes'.`;
const servedIn = (text: string): string[] =>
  text.split('\n').filter((l) => l.includes(' was served by '));

describe(
  '#828 unit 3c — the other places say a project’s code replaced a built-in',
  { timeout: 120_000 },
  () => {
    let h: TempHome & { readonly root: string };
    const folders: string[] = [];

    beforeEach(async () => {
      h = await makeTempHome();
    });
    afterEach(async () => {
      await h.cleanup();
      for (const d of folders.splice(0)) rmSync(d, { recursive: true, force: true });
    });

    const envOf = (extra: Record<string, string> = {}): Record<string, string> => ({
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'tester',
      ...extra,
    });
    const MODEL_ENV = {
      ANTHROPIC_API_KEY: 'k-fake-u3c',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    };
    function realm(args: string[], cwd: string, extra: Record<string, string> = {}) {
      const r = spawnSync(process.execPath, [CLI, ...args], {
        cwd,
        env: envOf(extra),
        encoding: 'utf8',
        timeout: 90_000,
      });
      return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
    }

    /** A project folder: `workflow.yaml`, `ext/cq.mjs`; registered unless `register` is false. */
    function project(text: string, module = moduleText(), register = true) {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3c-')));
      folders.push(dir);
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
      symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
      mkdirSync(join(dir, 'ext'));
      const file = join(dir, 'ext', 'cq.mjs');
      writeFileSync(file, module);
      writeFileSync(join(dir, 'workflow.yaml'), text);
      if (register) {
        const reg = realm(['workflow', 'register', './'], dir);
        if (reg.code !== 0) throw new Error(`fixture: register failed:\n${reg.all}`);
      }
      return { dir, module: file };
    }

    /** `realm agent` on the project: one run, driven to its stop. */
    const agent = (p: { dir: string; module: string }) =>
      realm(
        [
          'agent',
          '--workflow',
          join(p.dir, 'workflow.yaml'),
          '--model',
          'claude-x',
          '--extensions-module',
          p.module,
        ],
        p.dir,
        MODEL_ENV,
      );
    const newestRun = async () => {
      const ids = await runIds(h.home.runStore);
      const records = await Promise.all(
        ids.map(async (id) => (await h.home.runStore.get(id)).record),
      );
      records.sort((a, b) => a.created_at.localeCompare(b.created_at));
      return records.at(-1)!;
    };

    /** `realm workflow run` in this process: the prompt answers `{}`, and a question waits until its
     *  watch or timer closes it. */
    async function workflowRun(p: { dir: string; module: string }) {
      const saved = { home: process.env['HOME'], tty: process.stdin.isTTY };
      process.env['HOME'] = h.root;
      process.stdin.isTTY = true;
      const lines: string[] = [];
      const say = (arg: unknown): void => void lines.push(writerTestSeams.visible(String(arg)));
      vi.spyOn(console, 'log').mockImplementation(say);
      vi.spyOn(console, 'warn').mockImplementation(say);
      vi.spyOn(console, 'error').mockImplementation(say);
      vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit');
      }) as never);
      mocks.question.mockImplementation((text: string, opts?: { signal?: AbortSignal }) => {
        if (!text.includes('Choice')) return Promise.resolve('');
        return new Promise((_, reject) => {
          opts!.signal!.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })),
          );
        });
      });
      try {
        await runCommand
          .parseAsync([join(p.dir, 'workflow.yaml'), '--extensions-module', p.module], {
            from: 'user',
          })
          .catch((err: Error) => {
            if (err.message !== 'process.exit') throw err;
          });
      } finally {
        if (saved.home === undefined) delete process.env['HOME'];
        else process.env['HOME'] = saved.home;
        process.stdin.isTTY = saved.tty;
        vi.restoreAllMocks();
        mocks.question.mockReset();
      }
      return lines.join('\n');
    }

    it('check 1: realm agent prints the line once', () => {
      const p = project(yaml('u3c-auto', MAKE, QUOTES));
      const r = agent(p);
      // (1) red when the drive has no reader of new entries; (2) prints the exit code and lines.
      expect({ code: r.code, lines: servedIn(r.all) }, r.all).toEqual({
        code: 0,
        lines: [`⚠ ${served('quote_check', p.module)}`],
      });
    });

    it('check 1: realm workflow run prints the line once', async () => {
      const p = project(yaml('u3c-auto-run', MAKE, QUOTES));
      const text = await workflowRun(p);
      // (1) red when the command has no reader of new entries; (2) prints its screen.
      expect(servedIn(text), text).toEqual([`⚠ ${served('quote_check', p.module)}`]);
    });

    it('check 2: realm agent waits for the cleanup its timer started, and prints the line once', async () => {
      const p = project(yaml('u3c-timed', question(true), CLEANUP), moduleText(3500));
      const r = agent(p);
      const run = await newestRun();
      // (1) red when the host does not wait for the firing (the cleanup is cut: not `completed`, no
      //     line), or the timer prints the line too (two lines); (2) prints the screen.
      expect(
        {
          phase: run.run_phase,
          fin: run.finalizer_ledger?.['fin']?.status,
          lines: servedIn(r.all),
        },
        r.all,
      ).toEqual({
        phase: 'aborted',
        fin: 'completed',
        lines: [`⚠ ${served('fin', p.module)}`],
      });
    });

    it('check 2: realm workflow run waits for the cleanup its timer started, and prints the line once', async () => {
      const p = project(yaml('u3c-timed-run', question(true), CLEANUP), moduleText(1200));
      const text = await workflowRun(p);
      const run = await newestRun();
      // (1) red when the closed-question path reads before the firing is over, or the timer prints
      //     too; (2) prints the screen.
      expect({ fin: run.finalizer_ledger?.['fin']?.status, lines: servedIn(text) }, text).toEqual({
        fin: 'completed',
        lines: [`⚠ ${served('fin', p.module)}`],
      });
    });

    it('check 3: an answer that ends the run — realm run respond prints the cleanup’s line', async () => {
      const p = project(yaml('u3c-answer', question(false), CLEANUP));
      const { record } = await h.home.runStore.create({
        workflowId: 'u3c-answer',
        workflowVersion: 1,
        params: {},
      });
      const opened = realm(['run', 'advance', record.id, '--extensions-module', p.module], p.dir);
      const gate = (await h.home.runStore.get(record.id)).record.pending_gate;
      expect(gate, opened.all).toBeDefined();
      const r = realm(
        [
          'run',
          'respond',
          record.id,
          '--gate',
          gate!.gate_id,
          '--choice',
          'ship',
          '--extensions-module',
          p.module,
        ],
        p.dir,
      );
      // (1) red when respond drops its reply's lines; (2) prints the output.
      expect({ code: r.code, lines: servedIn(r.all) }, r.all).toEqual({
        code: 0,
        lines: [`⚠ ${served('fin', p.module)}`],
      });
    });

    it('check 4: with Realm’s own check_quotes, no screen, diff or result field says anything', async () => {
      const p = project(yaml('u3c-own', MAKE, QUOTES), moduleText(0, false));
      const a = agent(p);
      const idA = (await newestRun()).id;
      const run = await workflowRun(p);
      agent(p);
      const idB = (await newestRun()).id;
      const diff = realm(['run', 'diff', idA, idB], p.dir);
      // (1) red when a line is keyed on the phrase (the project's own `make_doc` has one) instead of
      //     the recorded flag; (2) prints the screens.
      expect(
        {
          codes: [a.code, diff.code],
          lines: [...servedIn(a.all), ...servedIn(run), ...servedIn(diff.all)],
          code: diff.all.split('\n').filter((l) => /different code|not compared/i.test(l)),
        },
        `${a.all}\n${run}\n${diff.all}`,
      ).toEqual({ codes: [0, 0], lines: [], code: [] });
    });

    /** Two runs of one project with `change` between them; the diff's lines after the table. */
    async function diffAfter(change: (p: { dir: string; module: string }) => void) {
      const p = project(
        yaml('u3c-diff', MAKE, QUOTES),
        moduleText(0, true, "import './helper.mjs';"),
        false,
      );
      writeFileSync(join(p.dir, 'ext', 'helper.mjs'), 'export default 1;\n');
      writeFileSync(join(p.dir, 'package-lock.json'), '{"a":1}\n');
      const reg = realm(['workflow', 'register', './'], p.dir);
      expect(reg.code, reg.all).toBe(0);
      const before = short(p.module);
      agent(p);
      const idA = (await newestRun()).id;
      change(p);
      agent(p);
      const idB = (await newestRun()).id;
      const r = realm(['run', 'diff', idA, idB], p.dir);
      const rows = r.out.split('\n');
      const end = rows.findIndex((l, i) => l === '' && rows[i - 1]?.startsWith('quote_check'));
      const table = rows.filter((l) => /^(make_doc|quote_check) /.test(l));
      return {
        p,
        before,
        equal: table.length === 2 && table.every((l) => / = /.test(l)),
        after: end === -1 ? [] : rows.slice(end + 1).filter((l) => l !== ''),
        out: r.all,
      };
    }

    it('check 5: the module edited — different code, both fingerprints', async () => {
      const d = await diffAfter((p) =>
        writeFileSync(p.module, `${readFileSync(p.module)}\n// edit\n`),
      );
      const side = (hash: string): string =>
        `the module ${d.p.module} passed by --extensions-module (entry file sha256 ${hash}), in place of Realm's built-in handler 'check_quotes'`;
      // (1) red when `entry_hash` leaves the comparison; (2) prints diff's output.
      expect({ equal: d.equal, after: d.after }, d.out).toEqual({
        equal: true,
        after: [
          "Step 'make_doc' ran different code.",
          `  A: the module ${d.p.module} passed by --extensions-module (entry file sha256 ${d.before})`,
          `  B: the module ${d.p.module} passed by --extensions-module (entry file sha256 ${short(d.p.module)})`,
          "Step 'quote_check' ran different code.",
          `  A: ${side(d.before)}`,
          `  B: ${side(short(d.p.module))}`,
        ],
      });
    });

    it('check 5: only a helper beside the module edited — the folder line', async () => {
      const d = await diffAfter((p) =>
        writeFileSync(join(p.dir, 'ext', 'helper.mjs'), 'export default 2;\n'),
      );
      const line = (step: string): string =>
        `Step '${step}' ran the same module (entry file sha256 ${d.before}), but another file in its folder differs.`;
      // (1) red when `folder_tree_hash` leaves the comparison; (2) prints diff's output.
      expect({ equal: d.equal, after: d.after }, d.out).toEqual({
        equal: true,
        after: [line('make_doc'), line('quote_check')],
      });
    });

    it('check 5: the lockfile changed — its line', async () => {
      const d = await diffAfter((p) =>
        writeFileSync(join(p.dir, 'package-lock.json'), '{"a":2}\n'),
      );
      // (1) red when the lockfiles are not compared; (2) prints diff's output.
      expect({ equal: d.equal, after: d.after }, d.out).toEqual({
        equal: true,
        after: ["The project's lockfile differs between A and B, so its packages may differ."],
      });
    });

    it('check 5: nothing changed — no line under the table', async () => {
      const d = await diffAfter(() => undefined);
      // (1) red when equal code prints a line; (2) prints diff's output.
      expect({ equal: d.equal, after: d.after }, d.out).toEqual({ equal: true, after: [] });
    });

    it('check 6: a run as 0.50.0 left it, its workflow not registered — code not compared', async () => {
      const p = project(yaml('u3c-old', MAKE, QUOTES), moduleText(), false);
      agent(p);
      const drove = await newestRun();
      // The store keeps evidence append-only, so the old run is a new one given the entries without
      // `code_source`, as a Realm before 0.51.0 wrote them.
      const { record: old } = await h.home.runStore.create({
        workflowId: drove.workflow_id,
        workflowVersion: drove.workflow_version,
        params: {},
      });
      await h.home.runStore.update({
        ...old,
        evidence: drove.evidence.map(({ code_source: _dropped, ...entry }) => entry),
      });
      agent(p);
      const r = realm(['run', 'diff', old.id, (await newestRun()).id], p.dir);
      // (1) red when `definition_unavailable` is treated as nothing to say; (2) prints the output.
      expect(
        r.out.split('\n').filter((l) => l.startsWith('Code not compared')),
        r.all,
      ).toEqual([
        "Code not compared for 'make_doc', 'quote_check': the record of run A does not say which code ran (Realm records it since 0.51.0).",
      ]);
    });

    /** A webhook project whose module is declared in workflow.yaml (listen loads it). */
    function hooked(id: string, path: string, ...steps: string[][]) {
      const text = [
        `id: ${id}`,
        `name: ${id}`,
        'version: 1',
        'extensions: [ext/cq.mjs]',
        'trigger:',
        '  type: webhook',
        `  path: ${path}`,
        '  auth:',
        '    mode: shared_secret',
        '    header: X-Token',
        '    secret_from: U3C_SECRET',
        '  params_map:',
        '    approved: body.approved',
        '  result_map:',
        '    text: context.resources.make_doc.text',
        'steps:',
        ...steps.flat(),
        '',
      ].join('\n');
      return project(text, moduleText(), false);
    }

    /** The built `realm listen` on `dir` with a callback receiver: the three ways the result is read. */
    async function threeReads(id: string, path: string, p: { dir: string }) {
      const posts: string[] = [];
      const receiver = createServer((req, res) => {
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => {
          posts.push(body);
          res.end();
        });
      });
      await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', () => r()));
      onTestFinished(() => new Promise<void>((r) => receiver.close(() => r())));
      const host = `127.0.0.1:${(receiver.address() as { port: number }).port}`;
      const key = realm(['callback', 'key', p.dir, '--host', host], p.dir, { U3C_SECRET: SECRET });
      expect(key.code, key.all).toBe(0);
      const listen: ChildProcess = spawn(
        process.execPath,
        [
          CLI,
          'listen',
          p.dir,
          '--provider',
          'openai',
          '--model',
          'm-u3c',
          '--port',
          '0',
          '--callback-allow-private',
          `http://${host}`,
        ],
        {
          cwd: p.dir,
          env: envOf({ OPENAI_API_KEY: 'k-fake', U3C_SECRET: SECRET }),
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let text = '';
      listen.stdout!.on('data', (d: Buffer) => (text += d.toString()));
      listen.stderr!.on('data', (d: Buffer) => (text += d.toString()));
      onTestFinished(() => void listen.kill('SIGKILL'));
      let port: string | undefined;
      for (let i = 0; i < 1000 && port === undefined; i += 1) {
        port = /realm listen on 127\.0\.0\.1:(\d+) /.exec(text)?.[1];
        await sleep(20);
      }
      expect(port, text).toBeDefined();
      const sent = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-token': SECRET,
          prefer: 'wait=25',
          'realm-callback-url': `http://${host}/cb`,
        },
        body: JSON.stringify({ approved: true }),
      });
      const wait = (await sent.json()) as Record<string, unknown>;
      const runId = String(wait['run_id']);
      const code = readCode(await deriveReadKey(SECRET, id), runId);
      const read = (await (
        await fetch(`http://127.0.0.1:${port}${path}/runs/${runId}`, {
          headers: { authorization: `Bearer ${code}` },
        })
      ).json()) as Record<string, unknown>;
      for (let i = 0; i < 1500 && posts.length === 0; i += 1) await sleep(30);
      const callback = (JSON.parse(posts[0] ?? '{}') as { data?: Record<string, unknown> }).data;
      listen.kill('SIGKILL');
      return {
        fields: [wait, read, callback].map((b) => b?.['built_in_replaced']),
        phases: [wait, read, callback].map((b) => b?.['run_phase']),
        text,
      };
    }

    it('check 7: the read address, the wait and the callback all say built_in_replaced; a replaced cleanup alone says nothing', async () => {
      const step = hooked('u3c-hook', '/u3c-step', MAKE, QUOTES);
      const replaced = await threeReads('u3c-hook', '/u3c-step', step);
      const only = hooked('u3c-hook-fin', '/u3c-fin', MAKE, CLEANUP);
      const cleanupOnly = await threeReads('u3c-hook-fin', '/u3c-fin', only);
      // (1) red when the field is left out of the body, or cleanup steps count; (2) prints both.
      expect(
        {
          replaced: replaced.fields,
          replacedPhases: replaced.phases,
          cleanupOnly: cleanupOnly.fields,
          cleanupPhases: cleanupOnly.phases,
        },
        `${replaced.text}\n${cleanupOnly.text}`,
      ).toEqual({
        replaced: [true, true, true],
        replacedPhases: ['completed', 'completed', 'completed'],
        cleanupOnly: [undefined, undefined, undefined],
        cleanupPhases: ['completed', 'completed', 'completed'],
      });
    });
  },
);
