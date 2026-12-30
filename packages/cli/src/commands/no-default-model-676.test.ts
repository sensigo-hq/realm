// no-default-model-676.test.ts — issue #676 through the BUILT CLI: realm has no default model.
//
// Every cell runs `dist/index.js` with a scratch HOME and working folder, and a minimal
// environment (PATH, HOME and only the keys the cell names), so no real key or `.env` is used.
// Every provider address is local — an in-test server on ANTHROPIC_BASE_URL, or a closed local
// port — so a red build never sends a request to a real provider. Every command is stopped if it
// has not exited after 20 s, so a red build leaves no server running.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startAnthropicStub } from '../agent/test-support/anthropic-stub.js';
import { makeTempHome, type TempHome, runIds } from '../test-support/temp-home.js';
import { MODELS_THERE } from '../test-support/models-there.js';

const CLI_ENTRY = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const ANTHROPIC_LIST = 'https://platform.claude.com/docs/en/models/overview';
const OPENAI_LIST = 'https://developers.openai.com/api/docs/models';
const CLOSED_PORT = 'http://127.0.0.1:9';

const ONLY_ANTHROPIC =
  '--model is required: realm has no default model. ANTHROPIC_API_KEY is set, so the provider is Anthropic; ' +
  `name one of its models (Anthropic lists them at ${ANTHROPIC_LIST}).`;
// A start from a file with an agent step also says that the file can name the model.
const IN_THE_FILE = "Or name one in the workflow: 'defaults:' with 'model:' under it.";
const ANTHROPIC_KEY_MISSING =
  '--provider anthropic was given, but ANTHROPIC_API_KEY is not set or is empty (only OPENAI_API_KEY is set). ' +
  'Set ANTHROPIC_API_KEY, or use --provider openai with an OpenAI model.';
const WORKFLOW_WAY = "Or name one in the workflow: 'defaults:' with 'model:' under it.";
const LISTEN_ANTHROPIC =
  'Error: --model is required: realm has no default model, and realm listen starts realm agent --provider anthropic for every run. ' +
  `Name an Anthropic model; Anthropic lists them at ${ANTHROPIC_LIST}. ${WORKFLOW_WAY} Nothing was started.`;
const LISTEN_NO_PROVIDER =
  'Error: --model is required: realm has no default model, and realm listen starts realm agent for every run. ' +
  'Each one picks its provider from the API key it finds (OpenAI when both are set; choose one with --provider). ' +
  `Anthropic lists its models at ${ANTHROPIC_LIST}; OpenAI at ${OPENAI_LIST}. ${WORKFLOW_WAY} Nothing was started.`;

/** One agent step behind a webhook trigger (no auth: a test on loopback only). */
const WORKFLOW = [
  'id: no-default-model-676',
  'name: No default model 676',
  'version: 1',
  'trigger:',
  '  type: webhook',
  '  path: /hook-676',
  '  auth:',
  '    mode: none',
  'steps:',
  '  ask:',
  '    description: Answer with a short summary.',
  '    execution: agent',
  '',
].join('\n');

let root: string;
let h: TempHome & { readonly root: string };
let home: string;
let wfDir: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'realm-676-cli-'));
  h = await makeTempHome();
  home = h.root;
  wfDir = join(root, 'wf');
  mkdirSync(wfDir);
  writeFileSync(join(wfDir, 'workflow.yaml'), WORKFLOW, 'utf8');
});

afterEach(async () => {
  await h.cleanup();
  rmSync(root, { recursive: true, force: true });
});

function env(extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: process.env['PATH'] ?? '', HOME: home, ...extra };
}

type Done = { code: number | null; stdout: string; stderr: string; timedOut: boolean };

/** Runs the built CLI to its end (async: an in-test server must be able to answer). */
function runCli(args: string[], childEnv: Record<string, string>): Promise<Done> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd: root,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 20_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** Starts `realm listen` in `cwd` and resolves with the port from its `listening` line (20 s limit). */
function startListen(
  args: string[],
  childEnv: Record<string, string>,
  cwd: string = root,
): Promise<{ child: ChildProcess; port: number; output: () => string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, 'listen', ...args], {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const output = (): string => out;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`realm listen never printed its listening line. Output:\n${out}`));
    }, 20_000);
    const onData = (c: Buffer): void => {
      out += c.toString();
      const m = /realm listen on 127\.0\.0\.1:(\d+)/.exec(out);
      if (m !== null) {
        clearTimeout(timer);
        resolve({ child, port: Number(m[1]), output });
      }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.on('close', (code) => {
      clearTimeout(timer);
      reject(new Error(`realm listen exited (${String(code)}) before listening. Output:\n${out}`));
    });
  });
}

/**
 * An Anthropic stand-in: answers every request with the captured 404, echoing the model asked.
 *
 * With `hold`, it records the model as soon as a request arrives, then waits to answer until the
 * test calls `release()` — so the agent is still waiting on it, and alive, until then. `release()` is
 * sticky: once called, every request, also one that arrives later, is answered at once; calling it
 * again, or with nothing waiting, does nothing. Without `hold`, every request is answered at once.
 */
async function notFoundStub(options: { hold?: boolean } = {}): Promise<{
  server: Server;
  url: string;
  models: string[];
  /** Issue #600 PR 2: each request's `system` field, as sent. */
  systems: unknown[];
  release: () => void;
}> {
  const models: string[] = [];
  const systems: unknown[] = [];
  let released = options.hold !== true;
  const waiting: Array<() => void> = [];
  const release = (): void => {
    released = true;
    for (const answer of waiting.splice(0)) answer();
  };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      let model = '';
      let system: unknown;
      try {
        const parsed = JSON.parse(body) as { model?: unknown; system?: unknown };
        model = String(parsed.model);
        system = parsed.system;
      } catch {
        /* not JSON: answer anyway */
      }
      models.push(model);
      systems.push(system);
      const answer = (): void => {
        res.writeHead(404, { 'content-type': 'application/json', 'request-id': 'req_676' });
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'not_found_error', message: `model: ${model}` },
            request_id: 'req_676',
          }),
        );
      };
      if (released) answer();
      else waiting.push(answer);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${port}`, models, systems, release };
}

/** The runs on the handle's home, by id, read through its store (#616 PR-2c, c0). */
async function runFiles(): Promise<string[]> {
  return runIds(h.home.runStore);
}

/** The fields E5 reads from the one run record (`drive_failures` is written only after the 404). */
interface E5Record {
  agent_pid?: number;
  drive_failures?: { entries?: Array<{ declared_per_attempt_ms?: number }> };
}

/** The one run record, read through the handle's store: undefined unless the home holds exactly one. */
async function readOnlyRun(): Promise<E5Record | undefined> {
  const ids = await runFiles();
  if (ids.length !== 1) return undefined;
  return (await h.home.runStore.get(ids[0]!)).record as unknown as E5Record;
}

/** Whether a process with this pid exists (`kill(pid, 0)` does not throw). */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Polls `done` every 50 ms until it holds or `ms` pass; returns whether it held. */
async function waitUntil(done: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

const WF_ARG = ['--workflow', join('wf', 'workflow.yaml')];

describe('realm agent refuses without --model, before any run (issue #676)', () => {
  it('E1 --workflow, ANTHROPIC_API_KEY set, no --model → the refusal + "Nothing was started.", no run file', async () => {
    const r = await runCli(
      ['agent', ...WF_ARG],
      env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(`Error: ${ONLY_ANTHROPIC} ${IN_THE_FILE} Nothing was started.`);
    expect(await runFiles()).toEqual([]);
  }, 30_000);

  // Q1 (#592) unit c: a refusal for want of a model is a startup death — with --run-id it is recorded on
  // the run, and the closing sentence says so (the message before it unchanged).
  it('E2 --run-id of an existing run, no --model → the refusal, then "Run <id> keeps this failure under Drive failures; …"; one startup_failure entry', async () => {
    const store = h.home.runStore;
    const { record: run } = await store.create({
      workflowId: 'no-default-model-676',
      workflowVersion: 1,
      params: {},
    });
    const r = await runCli(
      ['agent', '--run-id', run.id],
      env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(
      `Error: ${ONLY_ANTHROPIC} Run ${run.id} keeps this failure under Drive failures; realm run list --stuck lists it until the run next records a step or a question, or ends.`,
    );
    expect(r.stderr).not.toContain('Nothing was started.');
    const after = (await store.get(run.id)).record;
    expect(
      (after.drive_failures?.entries ?? []).map((e) => [e.step, e.error_class, e.message]),
    ).toEqual([['', 'startup_failure', ONLY_ANTHROPIC]]);
  }, 30_000);

  // Q1 (#592) unit c: the closing sentence says there was no run to record it on.
  it('E2b --run-id of a run that does not exist, no --model → the refusal, then "Run <id> is not in the store; nothing was recorded."; no run file', async () => {
    const r = await runCli(
      ['agent', '--run-id', 'no-such-run-676'],
      env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(
      `Error: ${ONLY_ANTHROPIC} Run no-such-run-676 is not in the store; nothing was recorded.`,
    );
    expect(await runFiles()).toEqual([]);
  }, 30_000);

  it("E7 --model '' → the same refusal as a missing --model, no run file", async () => {
    const r = await runCli(
      ['agent', ...WF_ARG, '--model', ''],
      env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(`Error: ${ONLY_ANTHROPIC} ${IN_THE_FILE} Nothing was started.`);
    expect(await runFiles()).toEqual([]);
  }, 30_000);

  it("E7 --model '   ' → the same refusal as a missing --model, no run file", async () => {
    const r = await runCli(
      ['agent', ...WF_ARG, '--model', '   '],
      env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(`Error: ${ONLY_ANTHROPIC} ${IN_THE_FILE} Nothing was started.`);
    expect(await runFiles()).toEqual([]);
  }, 30_000);

  it('E6 --provider anthropic --model m with only OPENAI_API_KEY → the key refusal, no run file', async () => {
    const r = await runCli(
      ['agent', ...WF_ARG, '--provider', 'anthropic', '--model', 'm'],
      env({
        OPENAI_API_KEY: 'k-676',
        ANTHROPIC_BASE_URL: CLOSED_PORT,
        OPENAI_BASE_URL: CLOSED_PORT,
      }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(`Error: ${ANTHROPIC_KEY_MISSING} Nothing was started.`);
    expect(await runFiles()).toEqual([]);
  }, 30_000);
});

describe('the model-not-found sentence, against a local stand-in (issue #676)', () => {
  it('E3 --model claude-does-not-exist → the failure line, then the sentence; the record keeps the 404', async () => {
    const stub = await notFoundStub();
    try {
      const r = await runCli(
        ['agent', ...WF_ARG, '--model', 'claude-does-not-exist'],
        env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: stub.url }),
      );
      expect(r.code, r.stderr).toBe(1);
      const lines = r.stderr.split('\n');
      const at = lines.findIndex((l) => l.startsWith("✗ Step 'ask' LLM call failed: 404 "));
      expect(at, r.stderr).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toBe(
        '  Anthropic offers no model named claude-does-not-exist to this API key. Check the name, given with --model or in the workflow; ' +
          `current models are listed at ${ANTHROPIC_LIST} and retired ones at ` +
          'https://platform.claude.com/docs/en/about-claude/model-deprecations.',
      );
      expect(stub.models).toContain('claude-does-not-exist');

      const files = await runFiles();
      expect(files).toHaveLength(1);
      const run = (await h.home.runStore.get(files[0]!)).record as unknown as {
        drive_failures?: {
          entries: Array<{ error_class: string; last_observed_status?: number; message: string }>;
        };
      };
      const entry = run.drive_failures!.entries[0]!;
      expect(entry.error_class).toBe('api_status');
      expect(entry.last_observed_status).toBe(404);
      // The provider's own words: the 404 and its body, not realm's sentence.
      expect(entry.message.startsWith('404 ')).toBe(true);
      expect(entry.message).toContain('model: claude-does-not-exist');
      expect(entry.message).not.toContain('Anthropic offers no model');
    } finally {
      stub.server.closeAllConnections();
      await new Promise<void>((r) => stub.server.close(() => r()));
    }
  }, 30_000);
});

describe('realm listen requires --model (issue #676)', () => {
  it('E4 --provider anthropic, no --model, only OPENAI_API_KEY → the --provider anthropic line; nothing registered', async () => {
    const r = await runCli(
      ['listen', 'wf', '--port', '0', '--provider', 'anthropic'],
      env({
        OPENAI_API_KEY: 'k-676',
        ANTHROPIC_BASE_URL: CLOSED_PORT,
        OPENAI_BASE_URL: CLOSED_PORT,
      }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(LISTEN_ANTHROPIC);
    expect((await h.home.workflowStore.list()).length > 0).toBe(false);
  }, 30_000);

  it('E4b no --provider, no --model, no key at all → the no---provider line (refused for the model, never a key)', async () => {
    const r = await runCli(
      ['listen', 'wf', '--port', '0'],
      env({ ANTHROPIC_BASE_URL: CLOSED_PORT, OPENAI_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(LISTEN_NO_PROVIDER);
    expect((await h.home.workflowStore.list()).length > 0).toBe(false);
  }, 30_000);

  it("E7 listen --model '' → the no---provider line; nothing registered", async () => {
    const r = await runCli(
      ['listen', 'wf', '--port', '0', '--model', ''],
      env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(LISTEN_NO_PROVIDER);
    expect((await h.home.workflowStore.list()).length > 0).toBe(false);
  }, 30_000);

  it('E4c no key in listen’s own environment, ANTHROPIC_API_KEY only in the workflow folder’s .env → listen starts', async () => {
    // Example 09's documented shape: each child loads the workflow folder's `.env` itself.
    writeFileSync(
      join(wfDir, '.env'),
      `ANTHROPIC_API_KEY=k-676\nANTHROPIC_BASE_URL=${CLOSED_PORT}\n`,
      'utf8',
    );
    const listen = await startListen(
      [
        'wf',
        '--port',
        '0',
        '--provider',
        'anthropic',
        '--model',
        'm-676',
        '--dedup-store',
        'memory',
      ],
      env(),
    );
    try {
      expect(listen.port).toBeGreaterThan(0);
    } finally {
      listen.child.kill('SIGKILL');
    }
  }, 30_000);

  // issue #744: both keys are set, so the agent picks its provider only from `--provider`: without
  // it, OpenAI wins (`llm-provider.ts:292`) and its client asks the closed local port. The stand-in
  // holds its 404 until the cell has seen the agent running, so the agent is alive at the hit by
  // construction; after the 404 the run record holds the timeout the agent was given
  // (`drive_failures.entries[0].declared_per_attempt_ms`). (a) red when listen stops passing the
  // model, the provider or the timeout to the agent, when `aliveAtHit` is read only after the agent
  // has finished (it then reads false), or when it stops waiting for its agent; (b) prints the
  // models asked for, `aliveAtHit`, the declared timeout, `agentExited` and listen's output (its
  // environment holds only PATH, HOME and the stand-in keys); a request that gets no answer within
  // 20 s fails with listen's output.
  it('E5 the model, the provider and the timeout reach the child: one webhook → the spawned realm agent asks the Anthropic stand-in for m-676 with a 45 s timeout, and exits', async () => {
    const stub = await notFoundStub({ hold: true });
    let listen: { child: ChildProcess; port: number; output: () => string } | undefined;
    let pid: number | undefined;
    try {
      listen = await startListen(
        [
          'wf',
          '--port',
          '0',
          '--provider',
          'anthropic',
          '--model',
          'm-676',
          '--llm-timeout',
          '45',
          '--dedup-store',
          'memory',
        ],
        env({
          ANTHROPIC_API_KEY: 'k-676',
          ANTHROPIC_BASE_URL: stub.url,
          OPENAI_API_KEY: 'k-744',
          OPENAI_BASE_URL: CLOSED_PORT,
        }),
      );
      let res: Response;
      try {
        res = await fetch(`http://127.0.0.1:${listen.port}/hook-676`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(20_000),
        });
      } catch (err) {
        const e = err as Error;
        throw new Error(`${e.name}: ${e.message}\nlisten's output:\n${listen.output()}`, {
          cause: err,
        });
      }
      expect(res.status, await res.text()).toBe(202);
      await waitUntil(() => stub.models.includes('m-676'), 20_000);
      // At the hit, the stand-in has not answered, so the agent is waiting on it. The record and the
      // check are read with no await in between.
      pid = (await readOnlyRun())?.agent_pid;
      const aliveAtHit = pid !== undefined && isAlive(pid);
      stub.release();
      let record = await readOnlyRun();
      await waitUntil(async () => {
        record = await readOnlyRun();
        return (
          record?.drive_failures?.entries?.[0] !== undefined && pid !== undefined && !isAlive(pid)
        );
      }, 10_000);
      expect(
        {
          models: stub.models,
          aliveAtHit,
          declaredPerAttemptMs: record?.drive_failures?.entries?.[0]?.declared_per_attempt_ms,
          agentExited: pid !== undefined && !isAlive(pid),
          // issue #600 PR 2 (G20 leg 1): listen's default `auto` reaches the child — its first
          // trigger, so the listen prior: 1 hour, sent as `ttl`. (a) red when listen does not mark
          // its child --spawned-by-listen (the child then has no measurement and asks for 5
          // minutes, with no ttl).
          cacheControl: (stub.systems[0] as Array<{ cache_control?: unknown }> | undefined)?.[0]
            ?.cache_control,
        },
        listen.output(),
      ).toEqual({
        models: ['m-676'],
        aliveAtHit: true,
        declaredPerAttemptMs: 45000,
        agentExited: true,
        cacheControl: { type: 'ephemeral', ttl: '1h' },
      });
    } finally {
      // Let the agent finish and wait for it BEFORE listen goes: while listen lives it reaps the agent,
      // and once listen is killed an exited agent can linger as a zombie that still answers
      // `kill(pid, 0)`. An agent still alive after the bound is killed, so a failing E5 leaves nothing
      // writing under the removed temp folder.
      stub.release();
      try {
        pid ??= (await readOnlyRun())?.agent_pid;
      } catch {
        /* keep going */
      }
      if (pid !== undefined) {
        const agent = pid;
        if (!(await waitUntil(() => !isAlive(agent), 10_000))) {
          try {
            process.kill(agent, 'SIGKILL');
          } catch {
            /* already gone */
          }
        }
      }
      listen?.child.kill('SIGKILL');
      stub.server.closeAllConnections();
      await new Promise<void>((r) => stub.server.close(() => r()));
    }
  }, 90_000);
});

// issue #600 PR 2 (G20, legs 2 and 3): the crown — a real webhook to `realm listen`, the agent it
// starts, and what that agent asks Anthropic to cache. Leg 1 rides E5 above. The harness is E5's;
// each cell waits for the agent to exit before listen is killed. On a failing CI host each cell
// prints the `system` field sent, the stored request facts and listen's output (its environment
// holds only PATH, HOME and the dummy keys).
describe('realm listen --prompt-cache reaches the agent it starts (issue #600 PR 2)', () => {
  /** Posts one webhook, then waits until `done` holds and the agent the record names has exited. */
  async function oneWebhook(
    listen: { port: number; output: () => string },
    done: () => boolean | Promise<boolean>,
  ): Promise<void> {
    const res = await fetch(`http://127.0.0.1:${listen.port}/hook-676`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(20_000),
    });
    expect(res.status, listen.output()).toBe(202);
    expect(await waitUntil(done, 20_000), listen.output()).toBe(true);
    const pid = (await readOnlyRun())?.agent_pid;
    if (pid !== undefined && !(await waitUntil(() => !isAlive(pid), 10_000))) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }

  // Caching 3-B (MA 1's wording list, 2026-11-05): the `openai` value names the endpoint the agents
  // will resolve. The real case: OPENAI_BASE_URL naming a gateway. No webhook is posted, so nothing
  // is sent. (a) red when listen reads the endpoint from anything but the resolved client (the
  // gateway would read as OpenAI's own endpoint); (b) prints listen's output.
  it('3-B: OPENAI_BASE_URL naming another endpoint makes the openai value name the custom endpoint', async () => {
    const out: string[] = [];
    for (const extra of [{ OPENAI_BASE_URL: 'http://127.0.0.1:9/v1' }, {}]) {
      const listen = await startListen(
        [
          'wf',
          '--port',
          '0',
          '--provider',
          'openai',
          '--model',
          'm-600',
          '--prompt-cache',
          'short',
          '--dedup-store',
          'memory',
        ],
        env({ OPENAI_API_KEY: 'sk-fake-not-a-key', ...MODELS_THERE, ...extra }),
      );
      listen.child.kill('SIGKILL');
      out.push(listen.output());
    }
    expect(
      [
        out[0]!.includes(
          'listen: caching {"openai":"sends a cache key to the custom endpoint","anthropic":"not used"}',
        ),
        out[1]!.includes(
          'listen: caching {"openai":"sends a cache key on OpenAI\'s own endpoint","anthropic":"not used"}',
        ),
      ],
      out.join('\n---\n'),
    ).toEqual([true, true]);
  }, 60_000);

  // Leg 2. (a) red when listen does not forward the stated value (the child's `auto` asks for 1
  // hour on its first trigger, a block); (b) prints the `system` field sent.
  it('G20 leg 2: listen --prompt-cache off → the child sends the plain string', async () => {
    const stub = await notFoundStub();
    let listen: { child: ChildProcess; port: number; output: () => string } | undefined;
    try {
      listen = await startListen(
        [
          'wf',
          '--port',
          '0',
          '--provider',
          'anthropic',
          '--model',
          'm-600',
          '--prompt-cache',
          'off',
          '--dedup-store',
          'memory',
        ],
        env({ ANTHROPIC_API_KEY: 'k-600', ANTHROPIC_BASE_URL: stub.url }),
      );
      await oneWebhook(listen, () => stub.systems.length > 0);
      expect(typeof stub.systems[0], listen.output()).toBe('string');
      expect(listen.output()).toContain(
        'listen: caching {"anthropic":"off","set_by":"--prompt-cache off"}',
      );
    } finally {
      listen?.child.kill('SIGKILL');
      stub.server.closeAllConnections();
      await new Promise<void>((r) => stub.server.close(() => r()));
    }
  }, 60_000);

  // Leg 3, on the 200 stand-in. (a) red when listen does not forward the stated value, or does not
  // mark its child (the record then says `realm agent`); (b) prints the stored facts, the `system`
  // field sent and listen's output.
  it("G20 leg 3: listen --prompt-cache short → the child's request asks for 5 minutes, recorded as stated on realm listen; its start line says so", async () => {
    const stub = await startAnthropicStub({ finalContent: { summary: 'ok' } });
    let listen: { child: ChildProcess; port: number; output: () => string } | undefined;
    try {
      listen = await startListen(
        [
          'wf',
          '--port',
          '0',
          '--provider',
          'anthropic',
          '--model',
          'm-600',
          '--prompt-cache',
          'short',
          '--dedup-store',
          'memory',
        ],
        env({ ANTHROPIC_API_KEY: 'k-600', ANTHROPIC_BASE_URL: stub.baseUrl }),
      );
      const stored = async () =>
        (
          (await readOnlyRun()) as
            | {
                evidence?: Array<{
                  diagnostics?: { cache?: { requests?: Array<Record<string, unknown>> } };
                }>;
              }
            | undefined
        )?.evidence?.[0]?.diagnostics?.cache?.requests?.[0];
      await oneWebhook(listen, async () => (await stored()) !== undefined);
      const request = (await stored())!;
      expect(
        {
          cache_requested: request['cache_requested'],
          cache_lifetime_s: request['cache_lifetime_s'],
          cache_ttl_sent: request['cache_ttl_sent'],
          cache_requested_source: request['cache_requested_source'],
          cache_requested_by: request['cache_requested_by'],
          cache_auto: request['cache_auto'],
          cacheControl: (stub.requests[0]!['system'] as Array<{ cache_control?: unknown }>)[0]!
            .cache_control,
        },
        listen.output(),
      ).toEqual({
        cache_requested: 'lifetime',
        cache_lifetime_s: 300,
        cache_ttl_sent: false,
        cache_requested_source: 'stated',
        cache_requested_by: 'realm listen',
        cache_auto: undefined,
        cacheControl: { type: 'ephemeral' },
      });
      expect(listen.output()).toContain(
        "Caching: Anthropic is asked to cache each step's fixed instructions and the stable start of its prompt for 5 minutes (set by realm listen --prompt-cache short).",
      );
    } finally {
      listen?.child.kill('SIGKILL');
      await stub.close();
    }
  }, 60_000);
});

describe('the re-attach command repeats the flags the CLI was given (issue #676 review)', () => {
  it('a step blocked on a missing handler → the printed command carries every repeated flag, under the names the CLI parsed', async () => {
    const dir = join(root, 'blocked');
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'workflow.yaml'),
      [
        'id: reattach-cli-676',
        'name: Reattach CLI 676',
        'version: 1',
        'steps:',
        '  publish:',
        '    description: Publish.',
        '    execution: auto',
        '    handler: publish_answer',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(dir, 'ext.mjs'), 'export default { handlers: {} };\n', 'utf8');
    const flags = [
      '--provider',
      'anthropic',
      '--model',
      'm-676',
      '--extensions-module',
      'blocked/ext.mjs',
      '--project',
      'blocked',
      '--schema-retries',
      '3',
      '--llm-timeout',
      '45',
      '--mint-writer-nonce',
    ];
    const r = await runCli(
      ['agent', '--workflow', join('blocked', 'workflow.yaml'), ...flags],
      env({ ANTHROPIC_API_KEY: 'k-676', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    const files = await runFiles();
    expect(files).toHaveLength(1);
    const runId = files[0]!;
    const line = r.stderr.split('\n').find((l) => l.startsWith("⚠ Step 'publish' is blocked:"));
    expect(line).toBe(
      "⚠ Step 'publish' is blocked: handler 'publish_answer' is not registered in this runner. " +
        `The run is NOT failed — add handler 'publish_answer' and re-attach (\`realm agent --run-id ${runId} ${flags.join(' ')}\`).`,
    );
  }, 30_000);

  // issue #600 PR 2 (C6, G22): a stated --prompt-cache is repeated last. The workflow has an agent
  // step after the blocked one, so the setting has a step to apply to (C3e) and no model is called.
  // (a) red when the stated value is not repeated; (b) prints the command line.
  it('a stated --prompt-cache is repeated after --mint-writer-nonce', async () => {
    const dir = join(root, 'blocked-600');
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'workflow.yaml'),
      [
        'id: reattach-cli-600',
        'name: Reattach CLI 600',
        'version: 1',
        'steps:',
        '  publish:',
        '    description: Publish.',
        '    execution: auto',
        '    handler: publish_answer',
        '  ask:',
        '    description: Answer.',
        '    execution: agent',
        '    depends_on: [publish]',
        '',
      ].join('\n'),
      'utf8',
    );
    const flags = [
      '--provider',
      'anthropic',
      '--model',
      'm-600',
      '--mint-writer-nonce',
      '--prompt-cache',
      'long',
    ];
    const r = await runCli(
      ['agent', '--workflow', join('blocked-600', 'workflow.yaml'), ...flags],
      env({ ANTHROPIC_API_KEY: 'k-600', ANTHROPIC_BASE_URL: CLOSED_PORT }),
    );
    expect(r.code).toBe(1);
    const runId = (await runFiles())[0]!;
    const line = r.stderr.split('\n').find((l) => l.startsWith("⚠ Step 'publish' is blocked:"));
    expect(line).toBe(
      "⚠ Step 'publish' is blocked: handler 'publish_answer' is not registered in this runner. " +
        `The run is NOT failed — add handler 'publish_answer' and re-attach (\`realm agent --run-id ${runId} ${flags.join(' ')}\`).`,
    );
  }, 30_000);
});

describe('realm listen started inside its workflow folder, the folder removed (issue #744)', () => {
  it('R1 no workflow argument, the folder removed → 500 spawn_failed, and webhook: spawn failed names the folder as a full path', async () => {
    const dir = join(root, 'gone-744');
    mkdirSync(dir);
    writeFileSync(join(dir, 'workflow.yaml'), WORKFLOW, 'utf8');
    const real = realpathSync(dir);
    let listen: { child: ChildProcess; port: number; output: () => string } | undefined;
    try {
      // No workflow argument: listen loads `./workflow.yaml` from the folder it is started in, as
      // `realm listen ./` does.
      listen = await startListen(
        ['--port', '0', '--model', 'm-744', '--dedup-store', 'memory'],
        env({ ANTHROPIC_API_KEY: 'k-744', ANTHROPIC_BASE_URL: CLOSED_PORT }),
        dir,
      );
      rmSync(dir, { recursive: true, force: true });
      const named = `"cwd":${JSON.stringify(real)}`;
      const expected = {
        status: 500,
        body: { error: 'spawn_failed', status: 'failed', run_id: 'string' },
        line: expect.stringContaining(named),
      };
      let res: Response;
      try {
        res = await fetch(`http://127.0.0.1:${listen.port}/hook-676`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
      } catch {
        // No reply: listen crashed or stopped. Wait for its exit (at most 2 s; `exitCode` is still
        // null the moment the request fails), then report the exit and its last error line.
        const child = listen.child;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          once(child, 'exit').catch(() => undefined),
          new Promise<void>((r) => (timer = setTimeout(r, 2_000))),
        ]);
        clearTimeout(timer);
        const lastError =
          listen
            .output()
            .split('\n')
            .filter((l) => l.startsWith('Error') || l.startsWith('node:'))
            .at(-1) ?? 'no such line';
        expect({ status: 'no reply', exit: child.exitCode, line: lastError }).toEqual(expected);
        return;
      }
      const text = await res.text();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = { unparsable: text };
      }
      const spawnFailed = (): string[] =>
        listen!
          .output()
          .split('\n')
          .filter((l) => l.startsWith('webhook: spawn failed '));
      const deadline = Date.now() + 10_000;
      while (!spawnFailed().some((l) => l.includes(named)) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      // (a) red when the folder is kept relative (`202`: an agent starts in the removed folder and
      //     exits at once), when the line does not name the folder's full path, or when listen
      //     crashes (no reply); (b) prints the status, the body, and the `webhook: spawn failed` line
      //     or "no such line" — or, with no reply, `status: 'no reply'`, listen's exit code and its
      //     last `Error`/`node:` line. Never the whole output, never the environment: `startListen`
      //     prints listen's whole output only when listen never starts, and this cell's environment
      //     holds no secret (PATH, HOME and a made-up key).
      expect({
        status: res.status,
        body: { error: body['error'], status: body['status'], run_id: typeof body['run_id'] },
        line: spawnFailed().find((l) => l.includes(named)) ?? spawnFailed()[0] ?? 'no such line',
      }).toEqual(expected);
    } finally {
      listen?.child.kill('SIGKILL');
    }
  }, 45_000);
});
