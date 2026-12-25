// memory-list-purge.test.ts — `realm memory list` and `realm memory purge` (gap 3; brief
// plans/memory-commands/brief-list-clear.md, checks 1–4), through the BUILT `realm` command.
//
// Each test has a throwaway home on a test clock, so months pass at once. A shop's workflow saves the
// offer it made to a customer under her email; its step runs a handler, so no model is asked.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHome, type TestHome } from '@sensigo/realm-testing';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
const START = '2026-03-01T09:00:00.000Z';
const MARIA = 'maria@shop.example';
const DAN = 'dan@shop.example';

/** The offer and the letter that makes it: a letter of some pages fills whole pages of the store too. */
const OFFER = `const terms = 'The offer holds for one order. '.repeat(400);
export default { handlers: { offer: { id: 'offer', execute: async ({ params }) => ({
  data: { percent: 20, letter: terms + 'Sent to ' + params.to },
}) } } };\n`;

/** A shop's machine: its home, and the workflows on it. */
interface Shop {
  readonly location: TestHome;
  readonly env: Record<string, string>;
  readonly root: string;
}

describe('realm memory list and purge', { timeout: 120_000 }, () => {
  let scratch: string;
  const shops: Shop[] = [];

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'realm-memory-list-'));
  });
  afterEach(async () => {
    for (const shop of shops.splice(0)) await shop.location.remove();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function machine(name: string): Promise<Shop> {
    const root = join(scratch, name);
    mkdirSync(root);
    const location = await createTestHome({ start: START, root: join(root, '.realm') });
    const env = {
      PATH: process.env['PATH'] ?? '',
      HOME: root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'tester',
      ANTHROPIC_API_KEY: 'k-fake-memory-list',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      WH_SECRET: 'sec-memory-list-0000',
    };
    const shop = { location, env, root };
    shops.push(shop);
    return shop;
  }

  /** Writes a workflow that saves the offer made to a customer, kept `keepDays`; returns its folder. */
  function workflow(shop: Shop, id: string, keepDays: number): string {
    const dir = join(shop.root, id);
    mkdirSync(dir);
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'offer.mjs'), OFFER);
    writeFileSync(
      join(dir, 'workflow.yaml'),
      `id: ${id}
name: Support
version: 1
extensions: ./offer.mjs
trigger:
  type: webhook
  path: /${id}
  auth: { mode: shared_secret, header: X-Token, secret_from: WH_SECRET }
steps:
  make_offer:
    description: Make an offer.
    execution: auto
    handler: offer
    input_map: { to: run.params.customer_email }
    remember:
      as: offers
      key: { customer_email: run.params.customer_email }
      keep_days: ${keepDays}
`,
    );
    return dir;
  }

  async function realm(shop: Shop, ...args: string[]) {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: shop.root, env: shop.env });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    const code = await new Promise<number | null>((done) => child.on('close', done));
    return { code, out: out.trimEnd(), err };
  }

  /** One customer's message: a whole run that saves its offer. Returns the run's id. */
  async function offerTo(shop: Shop, dir: string, customer_email: string): Promise<string> {
    const params = JSON.stringify({ customer_email });
    const { out, err } = await realm(
      shop,
      ...['agent', '--workflow', dir, '--register', '--params', params],
      ...['--provider', 'anthropic', '--model', 'm'],
    );
    const id = /Run ID: (\S+)/.exec(out)?.[1];
    if (id === undefined || !out.includes('Run complete')) throw new Error(`${out}\n${err}`);
    return id;
  }

  const forward = (shop: Shop, days: number) => shop.location.clock.advance(days * DAY_MS);

  /** Maria's two offers and Dan's one, kept 30 days; 35 days on, Maria's first is past its time. */
  async function threeOffers(): Promise<Shop> {
    const shop = await machine('shop');
    const support = workflow(shop, 'support', 30);
    await offerTo(shop, support, MARIA);
    await forward(shop, 20);
    await offerTo(shop, support, MARIA);
    await offerTo(shop, support, DAN);
    await forward(shop, 15);
    return shop;
  }
  const LISTED = `support · offers (key: customer_email)
  3 entries under 2 different keys, 1 past its keep time · oldest 2026-03-01, newest 2026-03-21`;

  it('check 1: the list counts entries, keys and what is past its keep time, and shows no email', async () => {
    const shop = await threeOffers();
    const listed = await realm(shop, 'memory', 'list');
    // (a) red when every entry counts as a key, when nothing or everything is past its keep time, or
    //     when a key's text is printed; (b) prints the whole output.
    expect(listed).toEqual({ code: 0, out: LISTED, err: expect.not.stringContaining('@') });
  });

  it('check 2: `--expired` says what it would delete and deletes nothing; with `--force` that entry goes', async () => {
    const shop = await threeOffers();
    const preview = await realm(shop, 'memory', 'purge', '--expired');
    const still = await realm(shop, 'memory', 'list');
    const purged = await realm(shop, 'memory', 'purge', '--expired', '--force');
    const left = await realm(shop, 'memory', 'list');
    // (a) red when the preview deletes, when `--force` deletes nothing or an entry still kept, or when
    //     the counts are wrong; (b) prints what each of the four commands said.
    expect([preview, still, purged, left].map((r) => r.out)).toEqual([
      'Would delete 1 entry past its keep time: support · offers 1. Nothing was deleted; add --force to delete.',
      LISTED,
      'Deleted 1 entry past its keep time: support · offers 1.',
      `support · offers (key: customer_email)
  2 entries under 2 different keys, none past their keep time · oldest 2026-03-21, newest 2026-03-21`,
    ]);
  });

  it("check 3: `--older-than` deletes one workflow's old entries, and an old export does not bring one back", async () => {
    const shop = await machine('shop');
    const support = workflow(shop, 'support', 365);
    const refunds = workflow(shop, 'refunds', 365);
    const other = await machine('other');
    const elsewhere = await offerTo(other, workflow(other, 'support', 365), DAN);
    const file = join(scratch, 'old-run.json');
    const exported = await realm(other, 'run', 'export', elsewhere, '--out', file);
    const old = await offerTo(shop, support, MARIA);
    const refund = await offerTo(shop, refunds, MARIA);
    await forward(shop, 2);
    const recent = await offerTo(shop, support, MARIA);
    await forward(shop, 89);

    const args = ['memory', 'purge', '--older-than', '90d', '--workflow', 'support', '--force'];
    const purged = await realm(shop, ...args);
    const imported = await realm(shop, 'run', 'import', file);
    const db = await openForeignConnection(join(shop.root, '.realm'));
    onTestFinished(() => db.close());
    const rows = db.prepare('SELECT run_id FROM memory ORDER BY at, workflow_id').all();
    const horizons = db.prepare('SELECT workflow_id, memory, through FROM memory_horizons').all();
    // (a) red when the workflow is left out of the selection (the refund goes too), when the younger
    //     offer goes, or when no horizon is written (the imported run then saves its entry); (b) prints
    //     the command's words, the runs whose entries are there, the horizons and the import's line.
    expect(
      {
        out: purged.out,
        imported: imported.code,
        rows: rows.map((r) => r['run_id']),
        horizons: horizons.map((h) => ({ ...h })),
      },
      `${old}\n${exported.out}${exported.err}\n${imported.out}${imported.err}`,
    ).toEqual({
      out: 'Deleted 1 entry older than 90 days: support · offers 1, still inside its keep time.',
      imported: 0,
      rows: [refund, recent],
      horizons: [{ workflow_id: 'support', memory: 'offers', through: '2026-03-02T09:00:00.000Z' }],
    });
  });

  it("check 4: with `realm listen` running, a deleted entry's email is in none of the store's files; kept there by a reader, it goes when the same command runs again", async () => {
    const shop = await machine('shop');
    const support = workflow(shop, 'support', 30);
    const runs = [await offerTo(shop, support, MARIA)];
    await forward(shop, 5);
    runs.push(await offerTo(shop, support, DAN));
    const listen = spawn(
      process.execPath,
      [CLI, 'listen', support, '--provider', 'anthropic', '--model', 'm', '--port', '0'],
      { cwd: shop.root, env: shop.env },
    );
    onTestFinished(() => void listen.kill('SIGKILL'));
    let said = '';
    await new Promise<void>((up) => {
      const read = (d: Buffer): void => {
        said += d.toString();
        if (said.includes('realm listen on')) up();
      };
      listen.stdout.on('data', read);
      listen.stderr.on('data', read);
      listen.on('close', () => up());
    });
    for (const run of runs) said += (await realm(shop, 'run', 'purge', run, '--force')).out;
    /** The store's files that hold a customer's email. */
    const holding = (email: string): string[] =>
      ['realm.db', 'realm.db-wal'].filter((name) => {
        const file = join(shop.root, '.realm', name);
        return existsSync(file) && readFileSync(file).includes(email);
      });
    const purge = () => realm(shop, 'memory', 'purge', '--expired', '--force');

    await forward(shop, 26);
    const maria = { before: holding(MARIA), said: (await purge()).out, after: holding(MARIA) };
    await forward(shop, 5);
    const reader = await openForeignConnection(join(shop.root, '.realm'));
    onTestFinished(() => reader.close());
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM memory').get();
    const dan = { said: (await purge()).out, kept: holding(DAN).includes('realm.db-wal') };
    reader.exec('COMMIT');
    const again = { ...(await purge()), after: holding(DAN) };
    // (a) red when the log is not reset after a delete, or the free pages are not returned: the file
    //     then still holds Maria's email, which ends her letter; when a busy log is not said; or when
    //     the second run, with nothing left to delete, leaves Dan's email in the log; (b) prints the
    //     files that hold each email, and what each command said.
    expect({ maria, dan, again, listening: listen.exitCode }, said).toEqual({
      maria: {
        before: ['realm.db'],
        said: 'Deleted 1 entry past its keep time: support · offers 1.',
        after: [],
      },
      dan: {
        said: `Deleted 1 entry past its keep time: support · offers 1.
realm.db's log was not reset: another process was using it. Deleted text may stay readable in realm.db-wal. Run the same command again to clear it.`,
        kept: true,
      },
      again: {
        code: 0,
        out: 'No saved entry is past its keep time. Nothing to delete.',
        err: '',
        after: [],
      },
      listening: null,
    });
  });
});
