// old-copies.test.ts — copies of project code that no run needs go away by themselves. The case behind it:
// Maria's shop saves new code every week, and each version was kept for ever; but a refund that waits, or
// one that can still be taken up again, is refused when its code is gone. Through the BUILT `realm`; a
// day passes by setting the times in Realm's folder back.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  type App,
  ASK,
  beginShop,
  codeIn,
  endShop,
  hashOf,
  machine,
  mariasShop,
  open as opened,
  put,
  realm,
  realmYaml,
  shop,
  stored,
} from '../test-support/marias-shop.js';
import { ledger, paidFor, until, waiting, yes } from '../test-support/shop-that-pays.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

/** What pays, of version `v`. The bank can be closed; and the till can stop while it tidies up. */
const save = (v: string): void =>
  put(
    'shop/pay.ts',
    `import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const beside = (name: string): string => join(import.meta.dirname, name);
const write = (order: string): void => appendFileSync(beside('ledger.txt'), JSON.stringify({ order, code: '${v}' }) + '\\n');
type Context = { run_params: { order: string } };
export const pay = () => ({ id: 'pay', async execute(_: unknown, { run_params: { order } }: Context) {
  if (existsSync(beside('bank-is-closed'))) throw new Error('the bank is closed');
  write(order);
  return { data: { receipt: order } };
} });
export const tidy = () => ({ id: 'tidy', async execute(_: unknown, { run_params: { order } }: Context) {
  if (existsSync(beside('till-stops'))) process.exit(3);
  write('tidied ' + order);
  return { data: {} };
} });
`,
  );
const steps = (id: string, more: string): string =>
  `id: ${id}\nname: refund\nversion: 1\nsteps:\n${ASK}  pay:\n    description: Pay.\n    execution: auto\n    depends_on: [ask]\n    handler: pay\n${more}`;

/** Maria's shop with its first code, and an AI app that is open all along. */
async function theShop(): Promise<{ h: TempHome; call: App }> {
  mariasShop();
  realmYaml('./pay.ts#pay', '  tidy:\n    use: ./pay.ts#tidy\n');
  save('v1');
  put('shop/refund.yaml', steps('refund', ''));
  put(
    'shop/told.yaml',
    steps(
      'told',
      '  tell:\n    description: Tell the buyer.\n    execution: agent\n    depends_on: [pay]\n    trigger_rule: one_failed\n    input_schema: { type: object }\n',
    ),
  );
  put(
    'shop/tidied.yaml',
    steps(
      'tidied',
      '  tidy:\n    description: Tidy up.\n    execution: finalizer\n    on_outcome: always\n    timeout_seconds: 1\n    handler: tidy\n',
    ),
  );
  const h = await machine();
  for (const w of ['refund', 'told', 'tidied']) {
    const { code, said } = await realm(h, 'workflow', 'register', `${w}.yaml`);
    if (code !== 0) throw new Error(said);
  }
  return { h, call: await app(h) };
}
const files = (h: TempHome): string[] => fs.readdirSync(join(codeIn(h), 'files')).sort();
/** The copies there are, by name. */
const kept = (h: TempHome): string[] =>
  fs
    .readdirSync(codeIn(h))
    .filter((n) => /^[0-9a-f]{64}$/.test(n))
    .sort();
/** The contents that the copy lists. */
const contentsOf = (h: TempHome, copy: string): string[] =>
  (
    JSON.parse(fs.readFileSync(join(codeIn(h), copy, 'code.json'), 'utf8')) as {
      files: Array<{ sha: string; stored?: string }>;
    }
  ).files.map(({ sha, stored: own }) => own ?? sha);
const TURN = '.last-removal';
/** Sets back what Realm has in its folder by 25 hours. */
function aDayPasses(h: TempHome): void {
  const then = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const back = (path: string): void => {
    if (fs.existsSync(path)) fs.utimesSync(path, then, then);
  };
  for (const copy of kept(h)) back(join(codeIn(h), copy, 'code.json'));
  for (const file of files(h)) back(join(codeIn(h), 'files', file));
  back(join(codeIn(h), TURN));
}
/** A removal that began after `since` has ended. */
const removalEnds = (h: TempHome, since: number): Promise<unknown> =>
  until(() => {
    const turn = fs.statSync(join(codeIn(h), TURN), { throwIfNoEntry: false });
    return (
      turn !== undefined &&
      turn.mtimeMs >= since &&
      fs.readFileSync(join(codeIn(h), TURN), 'utf8') === ''
    );
  });
const who = (order: string): string[] => paidFor(order).map((r) => r.code);

it('check 1: once the last old refund is paid and a day has passed, a new refund takes the old copy away with what only it had; the new one keeps its own', async () => {
  const { h, call } = await theShop();
  const last = await waiting(call, 'refund', 'the last old one');
  const old = hashOf(await stored(h, last.id));
  save('v2');
  await yes(call, last);
  const onlyOld = contentsOf(h, old);
  aDayPasses(h);
  const since = Date.now();
  const next = await waiting(call, 'refund', 'the new one');
  await removalEnds(h, since - 1000);
  const today = hashOf(await stored(h, next.id));
  const shared = contentsOf(h, today);
  save('v3');
  await yes(call, next);
  // (1) red when nothing is removed, when what the new copy shares with the old goes too, or when the
  //     new refund's copy goes; (2) prints the copies, the contents left over and missing, and who paid.
  expect({
    copies: kept(h),
    leftOver: files(h).filter((f) => !shared.includes(f)),
    missing: shared.filter((f) => !files(h).includes(f)),
    goneWithTheOld: onlyOld.filter((f) => !files(h).includes(f)).length,
    paid: [who('the last old one'), who('the new one')],
  }).toEqual({
    copies: [today],
    leftOver: [],
    missing: [],
    goneWithTheOld: 1,
    paid: [['v1'], ['v2']],
  });
  // Someone answers the old refund again, and advances it, in the app and by hand.
  const { id, gate } = last;
  const again = [
    await call('submit_human_response', { run_id: id, gate_id: gate, choice: 'approve' }),
    await call('advance_run', { run_id: id }),
  ].map((reply) => `${String(reply['status'])}: ${String(reply['context_hint'])}`);
  for (const args of [
    ['respond', id, '--gate', gate, '--choice', 'approve'],
    ['advance', id],
  ]) {
    const { code, said } = await realm(h, 'run', ...args);
    again.push(`${String(code)}: ${said}`);
  }
  // (1) red when an ended refund is refused because its copy is gone; (2) prints the four answers, and
  //     who paid.
  expect({ again, paid: who('the last old one') }).toEqual({
    again: [
      expect.stringMatching(/^ok: Not recorded: .* already had this answer .* It completed\.$/),
      expect.stringMatching(/^ok: .* is already terminal \(completed\); nothing ran\./),
      expect.stringMatching(/^0: Not recorded: .* already had this answer .* It completed\./),
      expect.stringMatching(/^0: [^]*Nothing is owed to the engine: the run has ended/),
    ],
    paid: ['v1'],
  });
}, 120_000);

it('check 2: the copies of a refund that waits, one that failed, one that was abandoned and one that still owes its cleanup all stay, and each refund goes on with its old code', async () => {
  const { h, call } = await theShop();
  const open = await waiting(call, 'refund', 'open');
  save('v2');
  put('shop/bank-is-closed', '');
  const failed = await waiting(call, 'refund', 'failed');
  await yes(call, failed);
  save('v3');
  const abandoned = await waiting(call, 'told', 'abandoned');
  await yes(call, abandoned);
  await realm(h, 'run', 'abandon', abandoned.id);
  fs.rmSync(join(shop, 'bank-is-closed'));
  save('v4');
  const owes = await waiting(call, 'tidied', 'owes');
  put('shop/till-stops', '');
  await realm(h, 'run', 'respond', owes.id, '--gate', owes.gate, '--choice', 'approve');
  await realm(h, 'run', 'advance', owes.id);
  fs.rmSync(join(shop, 'till-stops'));
  save('v5');
  // One that nobody needs: it says that the removal has been.
  const paid = await waiting(call, 'refund', 'paid');
  await yes(call, paid);
  save('v6');
  const ids = { open: open.id, failed: failed.id, abandoned: abandoned.id, owes: owes.id };
  const runs = await Promise.all(Object.values(ids).map((id) => stored(h, id)));
  expect(runs.map((r) => [r.run_phase, r.finalizer_ledger?.['tidy']?.status])).toEqual([
    ['gate_waiting', undefined],
    ['failed', undefined],
    ['abandoned', undefined],
    ['completed', 'pending'],
  ]); // fixture
  const unneeded = hashOf(await stored(h, paid.id));
  aDayPasses(h);
  const since = Date.now();
  const today = hashOf(await stored(h, (await waiting(call, 'refund', 'today')).id));
  await removalEnds(h, since - 1000);
  // (1) red when any one of the four conditions is taken out; (2) prints which of the copies are there.
  expect({
    ...Object.fromEntries(
      Object.keys(ids).map((what, i) => [what, kept(h).includes(hashOf(runs[i]!))]),
    ),
    unneeded: kept(h).includes(unneeded),
    today: kept(h).includes(today),
  }).toEqual({
    open: true,
    failed: true,
    abandoned: true,
    owes: true,
    unneeded: false,
    today: true,
  });

  await yes(call, open);
  for (const id of [failed.id, abandoned.id]) {
    await realm(h, 'run', 'resume', id, '--from', 'pay');
    await realm(h, 'run', 'advance', id);
  }
  await realm(h, 'run', 'drain', owes.id, '--force');
  // (1) red when a refund goes on with other code than it began with; (2) prints who paid each.
  expect([
    ...['open', 'failed', 'abandoned', 'owes', 'tidied owes'].map(who),
    ledger().length,
  ]).toEqual([['v1'], ['v2'], ['v3'], ['v4'], ['v4'], 6]);
}, 180_000);

it('check 3: with a run in the store that cannot be read, nothing is removed, and the start goes on', async () => {
  const { h, call } = await theShop();
  const paid = await waiting(call, 'refund', 'paid');
  await yes(call, paid);
  const unreadable = await waiting(call, 'refund', 'unreadable');
  const old = hashOf(await stored(h, paid.id));
  await opened.pop()!(); // the app
  await h.home.close();
  // The disk has lost a byte of that run's record.
  const db = join(h.path, 'realm.db');
  const bytes = fs.readFileSync(db);
  const at = bytes.indexOf(`{"id":"${unreadable.id}"`);
  expect(at).toBeGreaterThan(0); // fixture
  bytes[at] = 'x'.charCodeAt(0);
  fs.writeFileSync(db, bytes);
  save('v2');
  aDayPasses(h);
  const before = files(h);
  const since = Date.now();
  const again = await app(h);
  const next = await waiting(again, 'refund', 'the new one');
  await removalEnds(h, since - 1000);
  // (1) red when a run that cannot be read is passed over: its copy goes; (2) prints whether the copy is
  //     there, the contents that went, and what the app's log said.
  expect({
    old: kept(h).includes(old),
    gone: before.filter((f) => !files(h).includes(f)),
    said: again.log().match(/\[realm\] Old copies .*/g),
  }).toEqual({
    old: true,
    gone: [],
    said: [
      expect.stringMatching(
        /^\[realm\] Old copies of project code were not removed this time: .+[^.]\.$/,
      ),
    ],
  });
  await yes(again, next);
  // (1) red when the failure reaches the start; (2) prints who paid the new refund.
  expect(who('the new one')).toEqual(['v2']);
}, 120_000);

it('check 4: a copy that a package wrote into stays, and the line that names the file comes once in a program', async () => {
  const { h, call } = await theShop();
  const paid = await waiting(call, 'refund', 'paid');
  await yes(call, paid);
  const old = hashOf(await stored(h, paid.id));
  const cache = join(shop, 'node_modules/money-format/cache.json');
  fs.writeFileSync(join(codeIn(h), old, cache), '{}');
  save('v2');
  for (const order of ['first', 'second']) {
    aDayPasses(h);
    const since = Date.now();
    await yes(call, await waiting(call, 'refund', order));
    await removalEnds(h, since - 1000);
  }
  // (1) red when the copy goes with the package's file, or the line comes at every removal; (2) prints
  //     whether the file is there, and the lines.
  expect({
    there: fs.existsSync(join(codeIn(h), old, cache)),
    said: call.log().match(/\[realm\] The copy .*/g),
  }).toEqual({
    there: true,
    said: [
      `[realm] The copy of project code ${old.slice(0, 12)} is no longer needed, but it was not removed: '${cache}' in it is not Realm's. Delete ${join(codeIn(h), old)} yourself if you don't need that file.`,
    ],
  });
}, 120_000);

it('check 5: `realm run purge --force` of the failed refund takes its copy with it', async () => {
  const { h, call } = await theShop();
  put('shop/bank-is-closed', '');
  const failed = await waiting(call, 'refund', 'failed');
  await yes(call, failed);
  fs.rmSync(join(shop, 'bank-is-closed'));
  const old = hashOf(await stored(h, failed.id));
  save('v2');
  const open = await waiting(call, 'refund', 'open');
  const today = hashOf(await stored(h, open.id));
  aDayPasses(h);
  // Another program's removal was a moment ago: a purge does not wait for the next day.
  fs.writeFileSync(join(codeIn(h), TURN), '');
  const before = kept(h);
  const { code, said } = await realm(h, 'run', 'purge', failed.id, '--force');
  // (1) red when the copy stays, or the command does not say that it went; (2) prints the copies before and
  //     after, the exit code and the line.
  expect({
    before,
    after: kept(h),
    code,
    said: said.match(/Removed .*/g),
  }).toEqual({
    before: [old, today].sort(),
    after: [today],
    code: 0,
    said: [
      expect.stringMatching(
        /^Removed 1 copy of project code that no run needs \(\d+(\.\d)? K?B\)\.$/,
      ),
    ],
  });
}, 120_000);
