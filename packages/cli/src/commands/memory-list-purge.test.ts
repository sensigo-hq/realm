// memory-list-purge.test.ts — `realm memory list` and `realm memory purge` (gap 3; brief
// plans/memory-commands/brief-list-clear.md, checks 1–4), through the BUILT `realm` command.
//
// Each test has a shop's machine of its own (`memory-shop.ts`): a throwaway home on a test clock.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { join } from 'node:path';
import { openForeignConnection } from '@sensigo/realm-store-sqlite/test-support';
import { createTestHome } from '@sensigo/realm-testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { DAN, MARIA, Shops, type Shop } from '../test-support/memory-shop.js';

describe('realm memory list and purge', { timeout: 120_000 }, () => {
  let shops: Shops;

  beforeEach(() => {
    shops = new Shops(createTestHome);
  });
  afterEach(() => shops.remove());

  /** Maria's two offers and Dan's one, kept 30 days; 35 days on, Maria's first is past its time. */
  async function threeOffers(): Promise<Shop> {
    const shop = await shops.open('shop');
    const support = shop.workflow('support', 30);
    await shop.messageFrom(support, MARIA);
    await shop.forward(20);
    await shop.messageFrom(support, MARIA);
    await shop.messageFrom(support, DAN);
    await shop.forward(15);
    return shop;
  }
  const LISTED = `support · offers (key: customer_email)
  3 entries under 2 different keys, 1 past its keep time · oldest 2026-03-01, newest 2026-03-21`;

  it('check 1: the list counts entries, keys and what is past its keep time, and shows no email', async () => {
    const shop = await threeOffers();
    const listed = await shop.realm('memory', 'list');
    // (a) red when every entry counts as a key, when nothing or everything is past its keep time, or
    //     when a key's text is printed; (b) prints the whole output.
    expect(listed).toEqual({ code: 0, out: LISTED, err: expect.not.stringContaining('@') });
  });

  it('check 2: `--expired` says what it would delete and deletes nothing; with `--force` that entry goes', async () => {
    const shop = await threeOffers();
    const preview = await shop.realm('memory', 'purge', '--expired');
    const still = await shop.realm('memory', 'list');
    const purged = await shop.realm('memory', 'purge', '--expired', '--force');
    const left = await shop.realm('memory', 'list');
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
    const shop = await shops.open('shop');
    const support = shop.workflow('support', 365);
    const refunds = shop.workflow('refunds', 365);
    const other = await shops.open('other');
    const elsewhere = await other.messageFrom(other.workflow('support', 365), DAN);
    const file = join(other.root, 'old-run.json');
    const exported = await other.realm('run', 'export', elsewhere, '--out', file);
    const old = await shop.messageFrom(support, MARIA);
    const refund = await shop.messageFrom(refunds, MARIA);
    await shop.forward(2);
    const recent = await shop.messageFrom(support, MARIA);
    await shop.forward(89);

    const args = ['memory', 'purge', '--older-than', '90d', '--workflow', 'support', '--force'];
    const purged = await shop.realm(...args);
    const imported = await shop.realm('run', 'import', file);
    const db = await openForeignConnection(shop.home);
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
    const shop = await shops.open('shop');
    const support = shop.workflow('support', 30);
    const runs = [await shop.messageFrom(support, MARIA)];
    await shop.forward(5);
    runs.push(await shop.messageFrom(support, DAN));
    const listen = await shop.listen(support);
    let said = '';
    for (const run of runs) said += (await shop.realm('run', 'purge', run, '--force')).out;
    const purge = () => shop.realm('memory', 'purge', '--expired', '--force');

    await shop.forward(26);
    const maria = {
      before: shop.holding(MARIA),
      said: (await purge()).out,
      after: shop.holding(MARIA),
    };
    await shop.forward(5);
    const reader = await openForeignConnection(shop.home);
    onTestFinished(() => reader.close());
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM memory').get();
    const dan = { said: (await purge()).out, kept: shop.holding(DAN).includes('realm.db-wal') };
    reader.exec('COMMIT');
    const again = { ...(await purge()), after: shop.holding(DAN) };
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
