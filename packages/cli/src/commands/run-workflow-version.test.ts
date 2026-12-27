// run-workflow-version.test.ts — a run records the workflow text it was created from, and each entry of
// its history the text it was made with. The case behind it: Maria's refund waits for her manager while
// the shop registers a new version of the workflow; the refund must end by the text it began with, and
// the record must say so. On a real SQLite home, through the MCP tools and the BUILT `realm`.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  advanceRun,
  executeStep,
  loadWorkflowFromFile,
  submitHumanResponse,
  workflowVersionOf,
  type RunRecord,
  type RunStore,
  type WorkflowDefinition,
  type WorkflowError,
} from '@sensigo/realm';
import { createRealmMcpServer } from '@sensigo/realm-mcp';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { InMemoryStore } from '@sensigo/realm-testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { letGoOfVersion, versionOfRun } from '../test-support/run-version.js';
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
const realm = (home: Home, ...args: string[]) => realmHeard(home, () => {}, args);
/** The same; `hear` gets what it has printed so far, at each piece. */
async function realmHeard(
  home: Home,
  hear: (said: string) => void,
  args: string[],
): Promise<{ code: unknown; said: string }> {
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
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (d: Buffer) => hear((said += d.toString())));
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
  it('check 1: a new version is registered while the manager is asked: the run goes on under the first text, on the record and on every entry', async () => {
    const v1 = loaded(fileOf(h, V1));
    await h.home.workflowStore.register(v1);
    const call = await assistant(h);
    const run = String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']);
    await h.home.workflowStore.register(loaded(fileOf(h, V2)));
    const done = await finish(h, call, run);
    const first = workflowVersionOf(v1).hash;
    // (1) red when the run is driven with the newest text, or start_run stops passing the definition;
    //     (2) prints the run's text, its phase, and each entry's step, kind and text.
    expect([done.definition, done.terminal_state, textsOf(done)]).toEqual([
      { hash: first, origin: 'start' },
      true,
      [
        ['look_up', 'execution', first],
        ['manager_ok', 'execution', first],
        ['manager_ok', 'gate_response', first],
        ['pay', 'execution', first],
      ],
    ]);
  });

  it('a new version without finance is registered while the manager is asked: finance is still asked, over MCP and by `realm agent --run-id`', async () => {
    const asks = (who: string, after: string) => `  ${who}_ok:
    description: ${who} decides.
    execution: auto
    depends_on: [${after}]
    trust: human_confirmed
    gate: { choices: [approve, refuse], message: '${who}: refund 5000 EUR to Maria?' }
`;
    const steps = (...asked: string[]) =>
      `id: refund\nname: Refund\nversion: 1\nsteps:\n${asked.join('')}  pay:\n    description: Pay.\n    execution: agent\n    depends_on: [manager_ok]\n`;
    const v1 = loaded(fileOf(h, steps(asks('manager', ''), asks('finance', 'manager_ok'))));
    await h.home.workflowStore.register(v1);
    const call = await assistant(h);
    const start = await call('start_run', { workflow_id: 'refund', params: {} });
    const run = String(start['run_id']);
    await h.home.workflowStore.register(loaded(fileOf(h, steps(asks('manager', '')))));
    const gate = async () => (await stored(h, run)).pending_gate!.gate_id;
    await realm(h, 'run', 'respond', run, '--gate', await gate(), '--choice', 'approve');
    await call('advance_run', { run_id: run });
    const state = await call('get_run_state', { run_id: run });
    const finance = 'finance: refund 5000 EUR to Maria?';
    let answered: Promise<unknown> | undefined;
    // The agent asks finance too and waits; the answer from another terminal lets it go on.
    const drive = ['agent', '--run-id', run, '--provider', 'anthropic', '--model', 'm'];
    const { said } = await realmHeard(
      h,
      (words) => {
        if (!words.includes(finance)) return;
        answered ??= gate().then((id) =>
          realm(h, 'run', 'respond', run, '--gate', id, '--choice', 'approve'),
        );
      },
      drive,
    );
    await answered;
    // (1) red when the run is driven with the newest version: it goes straight to the payment; (2)
    //     prints the question over MCP, whether the agent printed it, and each entry's text.
    const { hash } = workflowVersionOf(v1);
    expect({
      mcp: (state['pending_gate'] as Json)['resolved_message'],
      agent: said.includes(finance),
      texts: [...new Set((await stored(h, run)).evidence.map((e) => e.definition_hash))],
    }).toEqual({ mcp: finance, agent: true, texts: [hash] });
  });

  it('a program that brings the newest version by id: its claim and its answer are refused, nothing is written; with the run’s own version both go through', async () => {
    const { runStore, workflowStore } = h.home;
    const v1 = loaded(fileOf(h, V1));
    await workflowStore.register(v1);
    const call = await assistant(h);
    const run = String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']);
    await workflowStore.register(loaded(fileOf(h, V2)));
    const newest = await workflowStore.get('refund');
    const own = await versionOfRun(h.home, run);
    const answer = async (definition: WorkflowDefinition) =>
      submitHumanResponse(runStore, definition, {
        runId: run,
        gateId: (await stored(h, run)).pending_gate!.gate_id,
        choice: 'approve',
      });
    const before = await stored(h, run);
    const said = [(await answer(newest)).error_code];
    const untouched = [await stored(h, run)];
    said.push((await answer(own)).error_code);
    const between = await stored(h, run);
    const claim = (definition: WorkflowDefinition) =>
      runStore.claimStep(run, 'pay', definition).then(
        () => undefined,
        (err: unknown) => err as WorkflowError,
      );
    const refused = await claim(newest);
    said.push(refused?.code);
    untouched.push(await stored(h, run));
    said.push((await claim(own))?.code);
    // (1) red when the claim, or the answer, is not compared; (2) prints each call's code and the
    //     record after each refusal.
    expect(said).toEqual([
      'STATE_WORKFLOW_VERSION_MISMATCH',
      undefined,
      'STATE_WORKFLOW_VERSION_MISMATCH',
      undefined,
    ]);
    expect(untouched).toEqual([before, between]);
    // (1) red when a word of the error or a hash is wrong; (2) prints both.
    expect([refused?.message, refused?.details]).toEqual([
      `Run ${run} is held to one version of workflow 'refund', and this call brought another one. Nothing was written. A program reads the run's own version with getWorkflowForRun.`,
      { runId: run, held: workflowVersionOf(own).hash, brought: workflowVersionOf(newest).hash },
    ]);
  });

  it('a run from a file never registered, its program gone: `realm run respond`, `realm agent --run-id` and `realm run export` work on it, and the export hides the declared secret', async () => {
    const secret = 'sk-shop-fake-94f1';
    const dir = fileOf(h, V1.replace('execution: agent', 'execution: auto'));
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, '.env'), `SHOP_TOKEN=${secret}\n`);
    writeFileSync(
      join(dir, 'realm.yaml'),
      "version: 1\nadapters:\n  bank:\n    use: http\n    config:\n      base_url: https://bank.example.com\n      auth: { type: bearer, token: '${secret:SHOP_TOKEN}' }\n",
    );
    const own = loaded(dir);
    const { record } = await h.home.runStore.create({
      workflowId: own.id,
      workflowVersion: own.version,
      params: { note: `the key is ${secret}` },
      definition: own,
    });
    await advanceRun(h.home.runStore, own, { runId: record.id });
    const gate = (await stored(h, record.id)).pending_gate!.gate_id;
    const did = [];
    for (const args of [
      ['run', 'respond', record.id, '--gate', gate, '--choice', 'approve'],
      ['agent', '--run-id', record.id, '--provider', 'anthropic', '--model', 'm'],
      ['run', 'export', record.id, '--out', 'refund.json'],
    ])
      did.push((await realm(h, ...args)).code);
    const { params } = (JSON.parse(readFileSync(join(h.root, 'refund.json'), 'utf8')) as Json)[
      'run'
    ] as Json;
    // (1) red when one of them asks for the registered copy, or the export reads no secret names; (2)
    //     prints the exit codes, the run's phase and the exported params.
    expect([did, (await stored(h, record.id)).run_phase, params]).toEqual([
      [0, 0, 0],
      'completed',
      { note: 'the key is [REDACTED]' },
    ]);
  });

  it('the upgrade holds the runs that can still go on, the failed one too; the completed one stays as it was, and one never registered is held at its first use; the step back lets them go, and forward again they are held to the version current then', async () => {
    const gift = (text: string) => text.replace('id: refund', 'id: gift');
    await h.home.workflowStore.register(loaded(fileOf(h, V1)));
    const call = await assistant(h);
    const begin = async () =>
      String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']);
    const [open, failed, done] = [await begin(), await begin(), await begin()];
    await finish(h, call, done);
    const gateId = (await stored(h, failed)).pending_gate!.gate_id;
    await realm(h, 'run', 'respond', failed, '--gate', gateId, '--choice', 'approve');
    await executeStep(h.home.runStore, await h.home.workflowStore.get('refund'), {
      runId: failed,
      command: 'pay',
      input: {},
      dispatcher: async () => {
        throw new Error('the bank is closed');
      },
    });
    const own = loaded(fileOf(h, gift(V1), 'gift'));
    const unregistered = (
      await h.home.runStore.create({ workflowId: 'gift', workflowVersion: 1, params: {} })
    ).record.id;
    await advanceRun(h.home.runStore, own, { runId: unregistered });
    // As 0.51.0 left them: no run is held.
    const all = [open, failed, done, unregistered];
    for (const id of all) await letGoOfVersion(h.home.runStore, id);
    /** The home's file through `realm db migrate`, and the runs as it then holds them. */
    const migrated = async (...args: string[]) => {
      await h.home.close();
      const { said } = await realm(h, 'db', 'migrate', ...args);
      const db = await openForeignConnection(h.path);
      const row = db.prepare('SELECT record, updated_at FROM runs WHERE id = ?');
      const rows = all.map((id) => row.get(id) as { record: string; updated_at: string });
      db.close();
      return { said, rows, runs: rows.map((r) => JSON.parse(r.record) as RunRecord) };
    };
    const [first, second] = [V1, V2].map((text) => workflowVersionOf(loaded(fileOf(h, text))).hash);
    const heldTo = (hash: string | undefined) => ({
      hash,
      origin: 'upgrade',
      at: expect.any(String),
    });
    const held = (runs: RunRecord[]) => runs.map((r) => r.definition);

    const at3 = await migrated('--to', '3');
    const at4 = await migrated();
    // (1) red when the failed run is left out, an ended one is touched, or `updated_at` moves; (2)
    //     prints what each run is held to, whether the completed row is the same, and the times.
    expect(held(at4.runs)).toEqual([heldTo(first), heldTo(first), undefined, undefined]);
    expect(at4.rows[2]).toEqual(at3.rows[2]);
    expect(at4.rows.map((r) => r.updated_at)).toEqual(at3.rows.map((r) => r.updated_at));
    expect(at4.runs.map((r, i) => r.version - at3.runs[i]!.version)).toEqual([1, 1, 0, 0]);

    const reopened = await makeTempHome({ home: h.path });
    homes.push({ ...reopened, root: h.root });
    const later: Home = { ...reopened, root: h.root };
    const { workflowStore, runStore } = later.home;
    await workflowStore.register(loaded(fileOf(h, V2)));
    const desk = await assistant(later);
    await realm(later, 'run', 'resume', failed, '--from', 'pay');
    await desk('execute_step', { run_id: failed, command: 'pay', params: { paid: 100 } });
    await workflowStore.register(own);
    const giftGate = (await stored(later, unregistered)).pending_gate!.gate_id;
    await realm(later, 'run', 'respond', unregistered, '--gate', giftGate, '--choice', 'approve');
    await workflowStore.register(loaded(fileOf(h, gift(V2), 'gift')));
    await desk('execute_step', { run_id: unregistered, command: 'pay', params: { paid: 100 } });
    const ends = async (id: string) => {
      const run = await stored(later, id);
      return [run.run_phase, run.definition, textsOf(run).at(-1)];
    };
    const { hash } = workflowVersionOf(own);
    // (1) red when the resumed run or the gift takes the newest version; (2) prints each one's phase,
    //     what it is held to, and its last entry.
    expect([await ends(failed), await ends(unregistered)]).toEqual([
      ['completed', heldTo(first), ['pay', 'execution', first]],
      [
        'completed',
        { hash, origin: 'first_use', at: expect.any(String) },
        ['pay', 'execution', hash],
      ],
    ]);
    expect((await runStore.get(open)).record.definition?.hash).toBe(first);

    await reopened.home.close();
    const back = await migrated('--to', '3');
    // (1) red when the step back leaves `definition` on a run that can go on, or drops an ended run's;
    //     (2) prints the sentence and what each run is held to.
    expect(back.said).toContain(
      '1 run(s) that can still go on are no longer held to their workflow version: they follow the newest registered one again.',
    );
    expect(held(back.runs).map((d) => d?.hash)).toEqual([undefined, first, undefined, hash]);
    const forth = await migrated();
    // (1) red when the second upgrade takes another version than the current one; (2) prints it.
    expect(held(forth.runs)[0]).toEqual(heldTo(second));
    expect((await realm(h, 'db', 'check')).said).toContain('No problems found by the checks');
  });

  it('a run exported before the upgrade and imported after it is unchanged', async () => {
    await h.home.workflowStore.register(loaded(fileOf(h, V1)));
    const call = await assistant(h);
    const run = String((await call('start_run', { workflow_id: 'refund', params: {} }))['run_id']);
    await letGoOfVersion(h.home.runStore, run);
    await realm(h, 'run', 'export', run, '--out', 'before.json');
    await h.home.close();
    for (const args of [['--to', '3'], []]) await realm(h, 'db', 'migrate', ...args);
    const { said } = await realm(h, 'run', 'import', 'before.json');
    // (1) red when the upgrade's stamp, or its one version, counts as a change: the import says the run
    //     diverged; (2) prints the import's words.
    expect(said).toMatch(/unchanged/);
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

  it('check 5: an open run made before the field goes on to its end: it is held to the text it is first worked on with, its old entries are untouched, and its new ones name that text', async () => {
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
    const { hash } = workflowVersionOf(v1);
    // (1) red when the run's first answer does not hold it, or an old entry is given a text; (2)
    //     prints the run's text, its phase and its first entries.
    expect([done.definition, done.terminal_state, done.evidence.slice(0, 2)]).toEqual([
      { hash, origin: 'first_use', at: expect.any(String) },
      true,
      old.evidence,
    ]);
    // (1) red when an entry names a text only on a run created with one; (2) prints the new entries.
    expect(textsOf(done).slice(2)).toEqual([
      ['manager_ok', 'gate_response', hash],
      ['pay', 'execution', hash],
    ]);
  });
});
