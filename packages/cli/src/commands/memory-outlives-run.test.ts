// memory-outlives-run.test.ts — `realm run purge` and `realm db check --project` also speak of what runs
// saved for later runs (gap 3; brief plans/memory-commands/brief-two-commands.md, checks 1 and 2),
// through the BUILT `realm` command.
//
// Each test has a shop's machine of its own (`memory-shop.ts`): a throwaway home on a test clock.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRealmHome } from '@sensigo/realm-store-sqlite';
import { createTestHome } from '@sensigo/realm-testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAN, MARIA, Shops, type Said } from '../test-support/memory-shop.js';

/** A made-up declared value. */
const SECRET = ['Fake', 'Till', 'Pass', '4417'].join('-');

describe('saved memory outlives its run', { timeout: 120_000 }, () => {
  let shops: Shops;

  beforeEach(() => {
    shops = new Shops(createTestHome);
  });
  afterEach(() => shops.remove());

  /** The lines of a purge that speak of saved memory. */
  const ofMemory = ({ out }: Said): string[] => out.split('\n').filter((l) => l.includes('saved'));

  it('check 1: a purge says how many entries its runs leave in saved memory, before and after, and says nothing for a run that left none', async () => {
    const shop = await shops.open('shop');
    // Maria's two offers are past their keep time when the runs go, and still there.
    await shop.messageFrom(shop.workflow('support', 1, { twice: true }), MARIA);
    await shop.messageFrom(shop.workflow('refunds', 365), DAN);
    await shop.forward(2);
    const preview = await shop.realm('run', 'purge', '--older-than', '1d');
    const purged = await shop.realm('run', 'purge', '--older-than', '1d', '--force');
    const left = await shop.realm('memory', 'list');
    // (a) red when only the first run's entries are counted, or only those inside their keep time;
    //     (b) prints what each command said.
    expect(
      [ofMemory(preview), ofMemory(purged), left.out],
      `${preview.out}${preview.err}\n${purged.out}${purged.err}`,
    ).toEqual([
      ['They saved 3 entries for later runs. Those stay: see realm memory list.'],
      ['These runs saved 3 entries for later runs. Those stay: see realm memory list.'],
      `refunds · offers (key: customer_email)
  1 entry under 1 key, none past their keep time · oldest 2026-03-01, newest 2026-03-01
support · offers (key: customer_email)
  2 entries under 1 key, 2 past their keep time · oldest 2026-03-01, newest 2026-03-01`,
    ]);

    // Dan's next run ends before it makes its offer: it has saved nothing.
    const run = await shop.messageFrom(shop.workflow('asks', 365, { approved: true }), DAN);
    const home = await openRealmHome({ home: shop.home });
    const gate = (await home.runStore.get(run)).record.pending_gate!.gate_id;
    home.close();
    await shop.realm('run', 'respond', run, '--gate', gate, '--choice', 'approve');
    await shop.realm('run', 'abandon', run);
    const nothing = await shop.realm('run', 'purge', run, '--force');
    // (a) red when a purge that leaves nothing speaks of saved memory; (b) prints what it said.
    expect(
      [nothing.out.split(' run(s)')[0], ofMemory(nothing)],
      `${nothing.out}${nothing.err}`,
    ).toEqual(['Purged 1/1', []]);
  });

  it('check 2: a declared secret in capitals in a saved entry is found after its run was purged, and no part of it is printed', async () => {
    const shop = await shops.open('shop');
    const support = shop.workflow('support', 365, { note: `Till: ${SECRET.toUpperCase()}` });
    const run = await shop.messageFrom(support, MARIA);
    const project = join(shop.root, 'project');
    const purged = await shop.realm('run', 'purge', run, '--force');
    mkdirSync(project);
    writeFileSync(
      join(project, 'realm.yaml'),
      `version: 1
secrets:
  sources: [dotenv]
handlers:
  till:
    use: ./till.mjs#till
    config: { pass: '\${secret:TILL}' }
`,
    );
    writeFileSync(join(project, '.env'), `TILL=${SECRET}\n`);
    const text = await shop.realm('db', 'check', '--project', project);
    const json = await shop.realm('db', 'check', '--json', '--project', project);
    const all = `${text.out}${text.err}${json.out}${json.err}`;
    const message = `saved memory 'offers' of workflow 'support', entry of run ${run}: value.note holds the upper-cased form of a declared value — rotate it, then delete the entry with realm memory forget, or with realm memory purge --older-than`;
    // (a) red when saved memory is left out of the scan, or a finding shows what it found;
    //     (b) prints what the check said, the secret's forms written `<FAKE>`.
    expect(
      {
        purged: ofMemory(purged),
        code: text.code,
        found: text.out.split('\n').filter((l) => l.startsWith('✗ ')),
        json: (JSON.parse(json.out) as { findings: unknown[] }).findings,
        parts: ['fake-till', 'pass-4417'].filter((part) => all.toLowerCase().includes(part)),
      },
      all.replaceAll(new RegExp(SECRET, 'gi'), '<FAKE>'),
    ).toEqual({
      purged: ['This run saved 1 entry for later runs. That stays: see realm memory list.'],
      code: 1,
      found: [`✗ ${message}`],
      json: [
        {
          check: 'declared_forms',
          code: 'changed_form_of_declared_value',
          message,
          run_id: run,
          workflow_id: 'support',
          memory: 'offers',
          path: 'value.note',
          kind: 'upper-cased',
        },
      ],
      parts: [],
    });
  });
});
