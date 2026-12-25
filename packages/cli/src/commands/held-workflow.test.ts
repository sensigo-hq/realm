// held-workflow.test.ts — a workflow id held by a named project (brief
// plans/project-identity/brief-051.md, checks 1–4). A later Realm stores the project's name on the
// registered copy; this version refuses the id to every other folder and keeps the name.
//
// The cells run the BUILT `realm` with a throwaway home. `register` never stores a holder, so the held
// copy is planted in the store, as that later Realm will leave it. `realm workflow run` needs a
// terminal: a preload tells it that it has one, and it is refused before it asks anything. The
// expected words are written out here. Every assertion names (1) the change that turns it red and
// (2) prints what it saw.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkflowFromFile } from '@sensigo/realm';
import { openForeignConnection, plantRegistryRow } from '@sensigo/realm-store-sqlite/test-support';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { makeTempHome, runCount, type TempHome } from '../test-support/temp-home.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '../../dist/index.js');
const TERMINAL = 'data:text/javascript,process.stdin.isTTY=true';
const SECRET = 'sec-held';
const EXT = `export default { handlers: { offer: { id: 'offer', execute: async () => ({ data: { offer: '20% off' } }) } } };\n`;

const yaml = (version: number, project = ''): string =>
  `id: support
name: Support
version: ${version}
${project}extensions: ./ext/offer.mjs
params_schema:
  type: object
  properties:
    email: { type: string }
trigger:
  type: webhook
  path: /support
  auth: { mode: shared_secret, header: X-Token, secret_from: WH_SECRET }
  params_map: { email: body.email }
  result_map: { offer: context.resources.make_offer.offer }
steps:
  make_offer:
    description: Make an offer.
    execution: auto
    handler: offer
`;

describe('a workflow id held by a named project', { timeout: 180_000 }, () => {
  let h: TempHome & { readonly root: string };
  let base: string;

  beforeEach(async () => {
    h = await makeTempHome();
    base = realpathSync(mkdtempSync(join(tmpdir(), 'realm-held-')));
  });
  afterEach(async () => {
    await h.cleanup();
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const env = () => ({
    PATH: process.env['PATH'] ?? '',
    HOME: h.root,
    NO_COLOR: '1',
    REALM_OPERATOR: 'tester',
    ANTHROPIC_API_KEY: 'k-fake-held',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    WH_SECRET: SECRET,
  });
  function realm(...args: string[]) {
    const r = spawnSync(process.execPath, ['--import', TERMINAL, CLI, ...args], {
      cwd: base,
      env: env(),
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { code: r.status, all: `${r.stdout}${r.stderr}` };
  }

  /** A shop: a project folder with its workflow in a subfolder. Returns the workflow's folder. */
  function shop(name: string, version = 1, project = ''): string {
    const dir = join(base, name, 'flows', 'support');
    mkdirSync(join(dir, 'ext'), { recursive: true });
    writeFileSync(join(base, name, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'ext', 'offer.mjs'), EXT);
    writeFileSync(join(dir, 'workflow.yaml'), yaml(version, project));
    return dir;
  }
  /** Leaves in the store the copy a later Realm would: `dir`'s workflow, with `more` on it. */
  async function plant(dir: string, more: Record<string, unknown>): Promise<void> {
    const definition = loadWorkflowFromFile(join(dir, 'workflow.yaml'));
    await plantRegistryRow(h.path, {
      id: 'support',
      text: JSON.stringify({ ...definition, ...more }),
    });
  }
  /** What the store holds: the current copy's text, and the callback keys' fingerprints. */
  async function stored() {
    const db = await openForeignConnection(h.path);
    try {
      const copy = db
        .prepare(
          'SELECT v.definition AS text FROM workflows w JOIN workflow_versions v ON v.hash = w.current_hash WHERE w.id = ?',
        )
        .get('support') as { text: string };
      const keys = db.prepare('SELECT slot, key_fp FROM callback_keys ORDER BY slot').all();
      return { text: copy.text, keys: keys.map((k) => ({ ...k })) };
    } finally {
      db.close();
    }
  }
  const copyOf = async () => JSON.parse((await stored()).text) as Record<string, unknown>;

  /** Starts a command that keeps running; `until` gives everything it wrote once `seen` is in it. */
  function start(...args: string[]) {
    const proc = spawn(process.execPath, [CLI, ...args], { cwd: base, env: env() });
    onTestFinished(() => void proc.kill('SIGKILL'));
    let all = '';
    proc.stdout.on('data', (d: Buffer) => (all += d.toString()));
    proc.stderr.on('data', (d: Buffer) => (all += d.toString()));
    return {
      all: () => all,
      async until(seen: RegExp): Promise<string> {
        for (let i = 0; i < 1_000 && !seen.test(all) && proc.exitCode === null; i += 1) {
          await new Promise((r) => setTimeout(r, 30));
        }
        return all;
      },
      stop: () => void proc.kill('SIGKILL'),
    };
  }
  const LISTEN = ['--provider', 'anthropic', '--model', 'm', '--port', '0'];
  /** A listener that is up, and what it answers to a webhook. */
  async function listener(dir: string) {
    const p = start('listen', dir, ...LISTEN);
    const port = /realm listen on 127\.0\.0\.1:(\d+) /.exec(
      await p.until(/realm listen on 127\.0\.0\.1:\d+ /),
    )?.[1];
    if (port === undefined) throw new Error(`listen did not start: ${p.all()}`);
    const post = async (headers: Record<string, string> = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}/support`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-token': SECRET, ...headers },
        body: '{"email":"maria@shop.com"}',
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    return { post, all: p.all, stop: p.stop };
  }

  const REFUSED = (): string => {
    const a = join(base, 'shop-a');
    return `'support' belongs to project shop-a (${a}), which needs a newer Realm. Update Realm in this project, then give it a name in realm.yaml. If this is an older release of shop-a, put its files in ${a}.`;
  };
  const HOLDER = { name: 'shop-a' };

  it.each([
    { what: 'as it is', more: {}, removed: false },
    { what: 'written in a newer format', more: { schema_version: 99 }, removed: false },
    { what: "with shop-a's folder removed", more: {}, removed: true },
  ])('check 1: every command of another shop is refused, the held copy $what', async (c) => {
    const a = shop('shop-a');
    const b = shop('shop-b');
    const file = join(b, 'workflow.yaml');
    realm('callback', 'key', a, '--host', 'n8n.example.com');
    await plant(a, { ...c.more, project_holder: HOLDER });
    if (c.removed) rmSync(join(base, 'shop-a'), { recursive: true });
    const before = await stored();
    const agent = ['agent', '--workflow', b, '--params', '{}', '--model', 'm'];
    const watch = start('workflow', 'watch', file);
    const said: Record<string, string> = {
      watch: await watch.until(/belongs to|Registered:/),
      register: realm('workflow', 'register', b).all,
      'agent --register': realm(...agent, '--register').all,
      agent: realm(...agent).all,
      run: realm('workflow', 'run', file, '--params', '{}').all,
      listen: realm('listen', b, ...LISTEN).all,
      'key --rotate': realm('callback', 'key', b, '--host', 'n8n.example.com', '--rotate').all,
      'key --delete': realm('callback', 'key', b, '--host', 'n8n.example.com', '--delete').all,
    };
    watch.stop();
    const { source_dir: _none, ...noFolder } = loadWorkflowFromFile(file);
    const byLibrary = await h.home.workflowStore.register(noFolder).then(
      () => 'registered',
      (e: unknown) => (e as Error).message,
    );
    // (1) red when a door does not ask, when the copy is read through `get` (a newer format), when a
    //     missing folder or no folder says nothing, or when the workflow's subfolder is named;
    //     (2) prints what each command said, the copy and the keys.
    expect(
      {
        ...Object.fromEntries(
          Object.entries(said).map(([k, all]) => [
            k,
            all.split('\n').find((l) => l.includes('belongs to')) ?? all,
          ]),
        ),
        byLibrary,
        runs: await runCount(h.home.runStore),
        after: await stored(),
      },
      Object.values(said).join('\n'),
    ).toEqual({
      watch: expect.stringMatching(/^\[[^\]]+\] Error: /),
      register: `Error: ${REFUSED()}`,
      'agent --register': `Error: ${REFUSED()}`,
      agent: `Error: ${REFUSED()}`,
      run: `Error: ${REFUSED()}`,
      listen: `Error: listen startup failed: ${REFUSED()}`,
      'key --rotate': `Error: ${REFUSED()}`,
      'key --delete': `Error: ${REFUSED()}`,
      byLibrary: REFUSED(),
      runs: 0,
      after: { text: before.text, keys: [{ slot: 'current', key_fp: expect.any(String) }] },
    });
    expect(said['watch']).toContain(REFUSED());
    expect((await stored()).keys).toEqual(before.keys);
  });

  it("check 2: a listener that was already up stops making runs; shop-a's own goes on", async () => {
    const a = shop('shop-a');
    const other = await listener(shop('shop-b'));
    await plant(a, { project_holder: HOLDER });
    const plain = await other.post();
    const withCallback = await other.post({ 'realm-callback-url': 'https://n8n.example.com/x' });
    const runsAfterB = await runCount(h.home.runStore);
    const own = await listener(a);
    const mine = await own.post();
    const refused = { status: 503, body: { error: 'workflow_held', status: 'rejected' } };
    // (1) red when the listener asks only at its start, or only after it looked at the callback, or
    //     when the reply carries the words; (2) prints both replies, shop-a's, the runs and the log.
    expect(
      {
        plain,
        withCallback,
        runsAfterB,
        logged: other.all().split(REFUSED()).length - 1,
        mine: { status: mine.status, run: typeof mine.body['run_id'] },
        runs: await runCount(h.home.runStore),
      },
      `${other.all()}\n${own.all()}`,
    ).toEqual({
      plain: refused,
      withCallback: refused,
      runsAfterB: 0,
      logged: 2,
      mine: { status: 202, run: 'string' },
      runs: 1,
    });
  });

  it('check 3: shop-a back on this version registers from its own folder and stays the holder', async () => {
    const a = shop('shop-a');
    const holder = { name: 'shop-a', since: { release: '0.53.0' } };
    await plant(a, { project_holder: holder });
    writeFileSync(join(a, 'workflow.yaml'), yaml(2, 'project_holder: { name: typed-by-hand }\n'));
    // `listen` takes a file with an unknown key and warns; `register` refuses one.
    const up = await listener(a);
    up.stop();
    const kept = await copyOf();
    const other = realm('workflow', 'register', shop('shop-b'));
    // (1) red when the holder is not kept, only its name is written back, or the file's own
    //     `project_holder` replaces it; (2) prints the copy's version and holder, and shop-b's exit
    //     code and words.
    expect({
      version: kept['version'],
      holder: kept['project_holder'],
      other: [other.code, other.all.includes(REFUSED())],
      after: (await copyOf())['project_holder'],
    }).toEqual({ version: 2, holder, other: [1, true], after: holder });
  });

  it.each([
    {
      what: 'a `project_holder` typed in the file',
      typed: 'project_holder: { name: my-shop }\n',
      planted: {},
      kept: {},
    },
    {
      what: 'a `project` block that Realm 0.50.0 stored',
      typed: '',
      planted: { project: { name: 'my-shop' } },
      kept: { project: { name: 'my-shop' } },
    },
    {
      what: 'a `project_holder` that is plain text',
      typed: '',
      planted: { project_holder: 'my-stuff' },
      kept: { project_holder: 'my-stuff' },
    },
  ])('check 4: nobody holds the workflow: $what', async (c) => {
    const a = shop('shop-a', 1, c.typed);
    if (c.typed === '') await plant(a, c.planted);
    // `listen` takes a file with an unknown key and warns; `register` refuses one.
    else (await listener(a)).stop();
    const first = await copyOf();
    const second = realm('workflow', 'register', shop('shop-b'));
    const last = await copyOf();
    const words = ({ project, project_holder }: Record<string, unknown>) => ({
      ...(project === undefined ? {} : { project }),
      ...(project_holder === undefined ? {} : { project_holder }),
    });
    // (1) red when the `project_holder` that comes with a definition is stored, when `project` is read
    //     as the holder, or when plain text counts as one; (2) prints whose copy is stored after each
    //     registration, and what the second said.
    expect(
      {
        first: [first['source_dir'], words(first)],
        code: second.code,
        warned: second.all.includes(`was registered from ${a}`),
        last: [last['source_dir'], words(last)],
      },
      second.all,
    ).toEqual({
      first: [a, c.kept],
      code: 0,
      warned: true,
      last: [join(base, 'shop-b', 'flows', 'support'), {}],
    });
  });
});
