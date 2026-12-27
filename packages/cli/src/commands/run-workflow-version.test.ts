// run-workflow-version.test.ts — a run records the workflow text it was created from, and each entry of
// its history the text it was made with. The case behind it: Maria's refund waits for her manager while
// the shop registers a new version of the workflow; afterwards the record must say which text asked the
// manager and which one paid. On a real SQLite home, through the MCP tools and the BUILT `realm`.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  loadWorkflowFromFile,
  workflowVersionOf,
  type RunRecord,
  type RunStore,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { createRealmMcpServer } from '@sensigo/realm-mcp';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { InMemoryStore } from '@sensigo/realm-testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

type Home = TempHome & { readonly root: string };
type Json = Record<string, unknown>;

/** The refund, as the shop's file has it: `look_up`, then the manager is asked `question`, then `pay`. */
const refund = (question: string, more = ''): string => `id: refund
name: Refund
version: 1${more}
steps:
  look_up:
    description: Look up the order.
    execution: auto
  manager_ok:
    description: The manager decides.
    execution: auto
    depends_on: [look_up]
    trust: human_confirmed
    gate:
      choices: [approve, refuse]
      message: '${question}'
  pay:
    description: Pay the refund.
    execution: agent
    depends_on: [manager_ok]
    prompt: Pay the refund.
`;
const V1 = refund('Manager: refund 5000 EUR to Maria?');
const V2 = refund('Manager: refund up to 100 EUR to Maria?');

const homes: Home[] = [];
const clients: Client[] = [];
let h: Home;
beforeEach(async () => {
  h = await newHome();
});
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  for (const home of homes.splice(0)) await home.cleanup();
});

async function newHome(): Promise<Home> {
  const home = await makeTempHome();
  homes.push(home);
  return home;
}

/** Writes `yaml` as the workflow file of a folder on `home`'s machine; returns the folder. */
function fileOf(home: Home, yaml: string, name = 'refund'): string {
  const dir = join(home.root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'workflow.yaml'), yaml);
  return dir;
}
const loaded = (dir: string): WorkflowDefinition =>
  loadWorkflowFromFile(join(dir, 'workflow.yaml'));

/** The built `realm` on `home`'s machine: what it printed, both streams, and its exit code. */
async function realm(home: Home, ...args: string[]): Promise<{ code: unknown; said: string }> {
  const env = {
    PATH: process.env['PATH'] ?? '',
    HOME: home.root,
    NO_COLOR: '1',
    REALM_OPERATOR: 'tester',
    ANTHROPIC_API_KEY: 'k-fake-refund',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  };
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: home.root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  child.stdout.on('data', (d: Buffer) => (said += d.toString()));
  child.stderr.on('data', (d: Buffer) => (said += d.toString()));
  const code = await new Promise((done) => child.on('close', done));
  return { code, said };
}

const parse = (text: string): Json => {
  if (!text.startsWith('{')) throw new Error(`the tool answered: ${text}`);
  return JSON.parse(text) as Json;
};

/** An assistant on `home`'s MCP server: calls a tool, answers with its reply. */
async function assistant(home: Home): Promise<(tool: string, args: Json) => Promise<Json>> {
  const { runStore, workflowStore, failedAttemptStore, traceBufferStore } = home.home;
  const server = createRealmMcpServer({
    runStore,
    workflowStore,
    failedAttemptStore,
    traceBufferStore,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'refund-desk', version: '1' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  clients.push(client);
  return async (name, args) => {
    const reply = (await client.callTool({ name, arguments: args })) as {
      content: Array<{ text: string }>;
    };
    return parse(reply.content[0]!.text);
  };
}

/** The run as stored. */
const stored = async (home: Home, runId: string): Promise<RunRecord> =>
  (await home.home.runStore.get(runId)).record;
/** The manager says yes and the assistant pays. */
async function finish(home: Home, call: Awaited<ReturnType<typeof assistant>>, run_id: string) {
  const gate_id = (await stored(home, run_id)).pending_gate!.gate_id;
  await realm(home, 'run', 'respond', run_id, '--gate', gate_id, '--choice', 'approve');
  await call('execute_step', { run_id, command: 'pay', params: { paid: 100 } });
  return stored(home, run_id);
}
/** Each entry's step, kind and the text it names. */
const textsOf = (run: RunRecord): unknown[] =>
  run.evidence.map((e) => [e.step_id, e.kind ?? 'execution', e.definition_hash]);
/** How many workflow texts and runs the store holds. */
async function held(home: Home): Promise<{ texts: number; runs: number }> {
  const db = await openForeignConnection(home.path);
  const count = (table: string) =>
    Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!['n']);
  const all = { texts: count('workflow_versions'), runs: count('runs') };
  db.close();
  return all;
}

describe('which workflow text a run was made from', { timeout: 120_000 }, () => {
  it('check 1: a new version is registered while the manager is asked: the record names the first text on the run and what ran before, the second on what ran after', async () => {
    const v1 = loaded(fileOf(h, V1));
    await h.home.workflowStore.register(v1);
    const call = await assistant(h);
    const run = String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']);
    const v2 = loaded(fileOf(h, V2));
    await h.home.workflowStore.register(v2);
    const done = await finish(h, call, run);
    const [first, second] = [workflowVersionOf(v1).hash, workflowVersionOf(v2).hash];
    // (1) red when an entry copies the run's own hash, or start_run stops passing the definition;
    //     (2) prints the run's text, its phase, and each entry's step, kind and text.
    expect([done.definition, done.terminal_state, textsOf(done)]).toEqual([
      { hash: first, origin: 'start' },
      true,
      [
        ['look_up', 'execution', first],
        ['manager_ok', 'execution', first],
        ['manager_ok', 'gate_response', second],
        ['pay', 'execution', second],
      ],
    ]);
  });

  it('check 2: a run from a file never registered keeps its text, in no list; registering the file afterwards says what it always said and stores no second copy', async () => {
    const steps = refund('').split('manager_ok:')[0]!.trimEnd();
    // `project_holder` is a key only a later Realm writes: a register leaves a typed one out, a run
    // keeps the definition exactly as the program held it.
    for (const [name, more] of [
      ['plain', ''],
      ['typed-holder', '\nproject_holder: { name: shop }'],
    ] as const) {
      const home = await newHome();
      const dir = fileOf(home, steps.replace('version: 1', `version: 1${more}`), name);
      const drive = ['agent', '--workflow', dir, '--provider', 'anthropic', '--model', 'm'];
      const { said } = await realm(home, ...drive);
      const run = /Run ID: (\S+)/.exec(said)?.[1];
      if (run === undefined) throw new Error(`fixture: no run\n${said}`);
      const { workflowStore } = home.home;
      const { definition } = await stored(home, run);
      // (1) red when the text is not written with the run, or goes through the register's own
      //     `textToStore`; (2) prints the text read back, and what the list holds.
      expect([
        await workflowStore.getVersion('refund', definition!.hash),
        await workflowStore.list(),
      ]).toEqual([JSON.parse(JSON.stringify(loaded(dir))), []]);

      if (name !== 'plain') continue;
      const fresh = await newHome();
      const before = await realm(fresh, 'workflow', 'register', fileOf(fresh, steps, name));
      const after = await realm(home, 'workflow', 'register', dir);
      // (1) red when the kept text changes what a register says, or is stored a second time; (2)
      //     prints both registers' words and the number of texts.
      expect([after.said.replaceAll(home.root, '~'), (await held(home)).texts]).toEqual([
        before.said.replaceAll(fresh.root, '~'),
        1,
      ]);
    }
  });

  it('a file whose `id` is not text starts its run as before the field: the run names no text, and none is stored', async () => {
    const definition = loaded(fileOf(h, V1.replace('id: refund', 'id: 5')));
    const { created, record } = await h.home.runStore.create({
      workflowId: definition.id,
      workflowVersion: definition.version,
      params: {},
      definition,
    });
    // (1) red when such a text is written with the run: the store's guard refuses it, and no run is
    //     made; (2) prints the store's error, or what the run names and the counts.
    expect([created, record.definition, await held(h)]).toEqual([
      true,
      undefined,
      { texts: 0, runs: 1 },
    ]);
  });

  it('check 4: a second start with the same key after a new version was registered: the same run, still naming the first text, and nothing written', async () => {
    const v1 = loaded(fileOf(h, V1));
    await h.home.workflowStore.register(v1);
    const call = await assistant(h);
    const start = { workflow_id: 'refund', params: {}, idempotency_key: 'order-1' };
    const run = String((await call('start_run', start))['run_id']);
    await h.home.workflowStore.register(loaded(fileOf(h, V2)));
    const [before, holds] = [await stored(h, run), await held(h)];
    const again = await call('start_run', start);
    const batch = await call('start_run_batch', {
      workflow_id: 'refund',
      items: [
        { params: {}, idempotency_key: 'order-1' },
        { params: {}, idempotency_key: 'order-2' },
      ],
    });
    const started = batch['started'] as Array<{ run_id: string }>;
    // (1) red when the run found is stamped with the text the second start holds, or that text is
    //     stored for it; (2) prints the run ids, the record and the counts.
    expect([again['run_id'], started[0]!.run_id, await stored(h, run)]).toEqual([run, run, before]);
    expect(before.definition).toEqual({ hash: workflowVersionOf(v1).hash, origin: 'start' });
    expect(await held(h)).toEqual({ texts: holds.texts, runs: holds.runs + 1 });
    // (1) red when a batch's own new run names no text; (2) prints what it names.
    expect((await stored(h, started[1]!.run_id)).definition?.hash).toBe(
      workflowVersionOf(await h.home.workflowStore.get('refund')).hash,
    );
  });

  it.each(['the SQLite store', 'the in-memory store'])(
    'a definition of another workflow is refused before anything is written (%s)',
    async (which) => {
      const store: RunStore = which === 'the SQLite store' ? h.home.runStore : new InMemoryStore();
      const create = store.create({
        workflowId: 'refund',
        workflowVersion: 1,
        params: {},
        definition: { ...loaded(fileOf(h, V1)), id: 'returns' },
      });
      // (1) red when the ids are not compared: the run would name another workflow's text; (2)
      //     prints the error, or that there was none.
      await expect(create).rejects.toMatchObject({
        code: 'VALIDATION_OPTION_INVALID',
        message:
          "The `definition` given is workflow 'returns', but the run is of workflow 'refund'. No run was created.",
      });
      // (1) red when the check comes after the write; (2) prints the runs found.
      for await (const page of store.scan({}, { pageSize: 10 })) expect(page.items).toEqual([]);
    },
  );

  it('check 5: an open run made before the field goes on to its end: it still names no text, its old entries are untouched, and its new ones name theirs', async () => {
    const dir = fileOf(h, V1);
    const v1 = loaded(dir);
    await h.home.workflowStore.register(v1);
    const call = await assistant(h);
    const id = String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']);
    // The record as 0.51.0 wrote it: the same run without the two fields, on another home.
    const { definition: _run, ...run } = await stored(h, id);
    const old: RunRecord = {
      ...run,
      evidence: run.evidence.map(({ definition_hash: _entry, ...entry }) => entry),
    };
    const later = await newHome();
    await later.home.runStore.save(old);
    await later.home.workflowStore.register(v1);
    const done = await finish(later, await assistant(later), id);
    // (1) red when a run without a text is given one on a later write, or an old entry is; (2)
    //     prints the run's text, its phase and its first entries.
    expect([done.definition, done.terminal_state, done.evidence.slice(0, 2)]).toEqual([
      undefined,
      true,
      old.evidence,
    ]);
    // (1) red when an entry names a text only on a run that has one; (2) prints the new entries.
    const { hash } = workflowVersionOf(v1);
    expect(textsOf(done).slice(2)).toEqual([
      ['manager_ok', 'gate_response', hash],
      ['pay', 'execution', hash],
    ]);
  });
});
