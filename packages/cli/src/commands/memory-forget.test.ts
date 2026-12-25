// memory-forget.test.ts — `realm memory forget`, and held offers in `realm memory list` (gap 3; brief
// plans/memory-commands/brief-forget.md, checks 1–4), through the BUILT `realm` command.
//
// Each test has a shop's machine of its own (`memory-shop.ts`): a throwaway home on a test clock.
// No workflow can hold an offer yet, so check 3 asks the store for it, as a workflow's run will.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { join } from 'node:path';
import { memoryKeyHashOf } from '@sensigo/realm';
import { openRealmHome } from '@sensigo/realm-store-sqlite';
import { createTestHome } from '@sensigo/realm-testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { DAN, MARIA, Shops, type Said, type Shop } from '../test-support/memory-shop.js';

const OTHERS =
  'Other runs may still hold this key: runs that only looked it up, runs still open, and runs whose entries were cleared before. An open run can save it again; run this command again once it has ended.';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('realm memory forget', { timeout: 120_000 }, () => {
  let shops: Shops;

  beforeEach(() => {
    shops = new Shops(createTestHome);
  });
  afterEach(() => shops.remove());

  /** The operator types a customer's email and an empty line. */
  const forget = (shop: Shop, email: string, ...flags: string[]): Promise<Said> =>
    shop.realmReading(`customer_email=${email}\n\n`, 'memory', 'forget', 'support', ...flags);

  /** How many earlier offers a run's lookup found. */
  async function found(shop: Shop, run: string): Promise<number> {
    const home = await openRealmHome({ home: shop.home });
    const { record } = await home.runStore.get(run);
    home.close();
    const lookup = record.evidence.find((e) => e.step_id === 'recall_offers')?.output_summary;
    return (lookup as { items: unknown[] }).items.length;
  }

  it("check 1: with `realm listen` running and her runs gone, a forgotten customer's email is in none of the store's files, and the others stay", async () => {
    const shop = await shops.open('shop');
    const support = shop.workflow('support', 365);
    const runs = [await shop.messageFrom(support, MARIA), await shop.messageFrom(support, MARIA)];
    await shop.messageFrom(support, DAN);
    const listen = await shop.listen(support);
    let said = '';
    for (const run of runs) said += (await shop.realm('run', 'purge', run, '--force')).out;
    const before = shop.holding(MARIA);
    const forgot = await forget(shop, MARIA, '--force');
    const left = await shop.realm('memory', 'list');
    // (a) red when the log is not reset after the delete, when nothing is deleted, or when every
    //     customer of the memory is forgotten; (b) prints the files that hold her email, and what each
    //     command said.
    expect(
      { before, forgot, after: shop.holding(MARIA), left: left.out, listening: listen.exitCode },
      said,
    ).toEqual({
      before: ['realm.db'],
      forgot: {
        code: 0,
        out: `Forgot this key in 'support': offers 2 entries.
The 2 runs that saved them were already deleted.
${OTHERS}`,
        err: '',
      },
      after: [],
      left: `support · offers (key: customer_email)
  1 entry under 1 key, none past their keep time · oldest 2026-03-01, newest 2026-03-01`,
      listening: null,
    });
  });

  it('check 2: without `--force` nothing goes; with it her runs are named, her next lookup finds nothing, and an old export does not bring her back', async () => {
    const shop = await shops.open('shop');
    const support = shop.workflow('support', 365);
    const other = await shops.open('other');
    const elsewhere = await other.messageFrom(other.workflow('support', 365), MARIA);
    const file = join(other.root, 'old-run.json');
    const exported = await other.realm('run', 'export', elsewhere, '--out', file);
    await shop.forward(1);
    const first = await shop.messageFrom(support, MARIA);
    await shop.messageFrom(shop.workflow('refunds', 365), MARIA);
    await shop.forward(1);
    const second = await shop.messageFrom(support, MARIA);
    await shop.forward(1);

    const preview = await forget(shop, MARIA);
    const still = await shop.realm('memory', 'list');
    const forgot = await forget(shop, MARIA, '--force');
    const imported = await shop.realm('run', 'import', file);
    const left = await shop.realm('memory', 'list');
    const next = await shop.messageFrom(support, MARIA);
    const named = `These runs saved them and still hold the key and their messages: ${[first, second].sort().join(', ')}. To delete one that has ended: realm run purge <id> --force.`;
    const REFUNDS = `refunds · offers (key: customer_email)
  1 entry under 1 key, none past their keep time · oldest 2026-03-02, newest 2026-03-02`;
    // (a) red when the preview deletes, when another workflow's entry goes too, when her runs are not
    //     named, or when no marker is written (the imported run then saves its entry, and her next
    //     lookup finds it); (b) prints what each command said, and what each lookup found.
    expect(
      {
        said: [preview, still, forgot, left].map((r) => r.out),
        imported: imported.code,
        lookups: [await found(shop, second), await found(shop, next)],
      },
      `${exported.out}${exported.err}\n${imported.out}${imported.err}`,
    ).toEqual({
      said: [
        `Would forget this key in 'support': offers 2 entries. Nothing was deleted; add --force to delete.
${named}
${OTHERS}`,
        `${REFUNDS}
support · offers (key: customer_email)
  2 entries under 1 key, none past their keep time · oldest 2026-03-02, newest 2026-03-03`,
        `Forgot this key in 'support': offers 2 entries.
${named}
${OTHERS}`,
        REFUNDS,
      ],
      imported: 0,
      lookups: [1, 0],
    });
  });

  it('check 3: an offer held for a run is listed, named and freed; one whose run was abandoned before its send is not named', async () => {
    const shop = await shops.open('shop');
    const support = shop.workflow('support', 365, { approved: true });
    const [waiting, next, dans] = [
      await shop.messageFrom(support, MARIA),
      await shop.messageFrom(support, MARIA),
      await shop.messageFrom(support, DAN),
    ];
    const home = await openRealmHome({ home: shop.home });
    onTestFinished(() => home.close());
    /** Asks, as the run's lookup will, to be the one run that makes this customer an offer. */
    const ask = async (run_id: string, customer_email: string) => {
      const now = await shop.location.clock.now();
      const since = new Date(now.getTime() - 90 * DAY_MS);
      return home.runStore.memory.reserve({
        ...{ workflow_id: 'support', asked_by: 'support', memory: 'offers', run_id, since, now },
        key_hash: memoryKeyHashOf({ customer_email }),
        saving_steps: ['make_offer'],
        until: new Date(now.getTime() + 3 * DAY_MS),
      });
    };
    const held = [await ask(waiting, MARIA), await ask(next, MARIA), await ask(dans, DAN)];
    // Dan's offer got its yes, and the run was given up before it was sent.
    const gate = (await home.runStore.get(dans)).record.pending_gate!.gate_id;
    const yes = await shop.realm('run', 'respond', dans, '--gate', gate, '--choice', 'approve');
    const abandoned = await shop.realm('run', 'abandon', dans);
    const listed = await shop.realm('memory', 'list');
    const maria = await forget(shop, MARIA, '--force');
    const again = await ask(next, MARIA);
    const dan = await forget(shop, DAN, '--force');
    // (a) red when the list leaves out a held offer or counts the abandoned run's, when forgetting
    //     leaves her reservation (her next run is then still told to wait), when run A is not named, or
    //     when the abandoned run is; (b) prints the store's answers and what each command said.
    expect(
      {
        held: held.map((a) => a.outcome),
        said: [listed, maria, dan].map((r) => r.out),
        again: again.outcome,
      },
      `${yes.out}${yes.err}\n${abandoned.out}${abandoned.err}`,
    ).toEqual({
      held: ['reserved', 'waiting', 'reserved'],
      said: [
        `support · offers
  no entries, 1 held for a run`,
        `Forgot this key in 'support': offers the hold of run ${waiting}.
${OTHERS}`,
        `Forgot this key in 'support': offers no entry, only a hold that had already ended.
${OTHERS}`,
      ],
      again: 'reserved',
    });
  });

  it('check 4: a mistyped key deletes nothing and says why; neither it nor a key given as an argument is ever printed', async () => {
    const shop = await shops.open('shop');
    await shop.messageFrom(shop.workflow('support', 365), MARIA);
    const mistyped = await forget(shop, 'Maria@shop.example', '--force');
    const argument = await shop.realm(
      ...['memory', 'forget', 'support', `customer_email=${MARIA}`, '--force'],
    );
    const left = await shop.realm('memory', 'list');
    // (a) red when a key that differs in its capitals matches, when the key's names or the last
    //     paragraph are left out, or when any output holds an address; (b) prints what each command said.
    expect({ mistyped, argument, left: left.out }).toEqual({
      mistyped: {
        code: 0,
        out: `Nothing in 'support' is saved under this key. Its saved entries use: offers customer_email. Keys are compared exactly, capitals included. Nothing was deleted.
${OTHERS}`,
        err: '',
      },
      argument: {
        code: 1,
        out: '',
        err: `This command takes a workflow, --memory and --force. The key is read from standard input, never from an argument: a terminal keeps its history. Nothing was deleted.
`,
      },
      left: `support · offers (key: customer_email)
  1 entry under 1 key, none past their keep time · oldest 2026-03-01, newest 2026-03-01`,
    });
  });
});
