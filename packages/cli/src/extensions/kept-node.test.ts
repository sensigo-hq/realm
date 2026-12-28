// kept-node.test.ts — an open run also keeps the Node it began with. The case behind it: a refund waits for
// the manager, the machine moves from Node 22 to 24, and the refund's kept database package stops with
// "compiled against a different Node.js version". The same happens in daily use: a terminal on one Node
// beside an AI app on another. Through the BUILT `realm`, on two Nodes: the one that runs the tests, and
// one of another major version, whose path is in REALM_OTHER_NODE.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  app,
  beginShop,
  codeIn,
  endShop,
  onNode,
  put,
  realm,
  stored,
} from '../test-support/marias-shop.js';
import {
  paidFor,
  type Refund,
  runs,
  saved,
  shopThatPays,
  until,
  waiting,
  yes,
} from '../test-support/shop-that-pays.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

const HERE = process.execPath;
const OTHER = process.env['REALM_OTHER_NODE'] ?? '';
const majorOf = (node: string): string =>
  execFileSync(node, ['-p', 'process.versions.node.split(".")[0]']).toString().trim();
const NOW = majorOf(HERE);
const THEN = OTHER === '' ? '' : majorOf(OTHER);
const HOW =
  'These checks need a second Node of another supported major version. Set REALM_OTHER_NODE to its path: ' +
  'REALM_OTHER_NODE=/path/to/node npx vitest run src/extensions/kept-node.test.ts';
const isThere = THEN !== '' && THEN !== NOW;
it.skipIf(isThere || process.env['CI'] === undefined)('the second Node is there', () => {
  throw new Error(HOW);
});
if (!isThere && process.env['CI'] === undefined) fs.writeSync(2, `Skipped. ${HOW}\n`);

const approve = (h: TempHome, { id, gate }: Refund): ReturnType<typeof realm> =>
  realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve');
/** Which code paid the order, and on which Node; one for each payment. */
const by = (order: string): string[] => paidFor(order).map((r) => `${r.code} on ${r.node}`);
const nodesIn = (h: TempHome): string[] =>
  fs
    .readdirSync(join(h.path, 'node'))
    .map((n) => n.split('.')[0]!)
    .sort();
/** What Realm said, without the run's id and the time its code was kept. */
const words = (said: string, { id }: Refund): string =>
  said.replaceAll(id, '<run>').replace(/\d{1,2} [A-Z][a-z]+, \d\d:\d\d/g, '<then>');
/** Refunds that begin on the other Node, in an AI app that is closed before Realm moves to this one. */
async function begunOnTheOther(
  orders: string[],
  workflow = 'refund',
): Promise<{ h: TempHome; refunds: Refund[] }> {
  onNode(OTHER);
  const h = await shopThatPays();
  const call = await app(h);
  const refunds: Refund[] = [];
  for (const order of orders) refunds.push(await waiting(call, workflow, order));
  await call.close();
  onNode(HERE);
  return { h, refunds };
}

describe.skipIf(!isThere)('an open run keeps its Node', () => {
  it.each([
    ['the other', 'this one', OTHER, HERE],
    ['this one', 'the other', HERE, OTHER],
  ])(
    'check 1: a refund begins on %s, and the yes comes on %s, with the same code: it is paid on the Node it began with, once in each door; a refund that starts then is paid on the new one',
    async (_from, _to, first, second) => {
      onNode(first);
      const h = await shopThatPays();
      const before = await app(h);
      const typed = await waiting(before, 'refund', 'typed');
      const inApp = await waiting(before, 'refund', 'in-app');
      await before.close();
      onNode(second);
      const said =
        (await approve(h, typed)).said + (await realm(h, 'run', 'advance', typed.id)).said;
      const call = await app(h);
      await yes(call, inApp);
      await yes(call, await waiting(call, 'refund', 'new'));
      // (1) red when only the code is compared: all three are paid on the second Node; (2) prints who
      //     paid each, and on which.
      expect(['typed', 'in-app', 'new'].map(by)).toEqual([
        [`old on ${majorOf(first)}`],
        [`old on ${majorOf(first)}`],
        [`old on ${majorOf(second)}`],
      ]);
      // (1) red when the doors don't say which Node the payment runs on; (2) prints what they said.
      expect(words(said, typed)).toContain(` as it was on <then>, on Node ${majorOf(first)}`);

      // An app stays open while its Node is upgraded: the file it was started from is gone.
      const installed = join(h.root!, 'node');
      fs.copyFileSync(second, installed);
      onNode(installed);
      const open = await app(h);
      const older = await waiting(open, 'refund', 'older');
      fs.rmSync(installed);
      saved('new', 'USD ');
      const told = await yes(open, older);
      // (1) red when the process for older code is started from that file: "… ENOENT", and nothing is paid;
      //     (2) prints who paid, and what the app was told.
      expect([by('older'), told]).toEqual([
        [`old on ${majorOf(second)}`],
        expect.not.stringContaining('ENOENT'),
      ]);
    },
    240_000,
  );

  it('check 2: the kept Node is deleted: the refund is refused, its question stays open, and it is paid once Realm runs on that Node again; another is moved to this Node and paid on it', async () => {
    const { h, refunds } = await begunOnTheOther(['waits', 'moved']);
    const [waits, moved] = refunds as [Refund, Refund];
    fs.rmSync(join(h.path, 'node'), { recursive: true });
    const refused = await approve(h, waits);
    const inApp = await yes(await app(h), waits);
    const GONE =
      `This run began on Node ${THEN}, and Realm runs on Node ${NOW} here. The Node ${THEN} that Realm kept ` +
      `for it is no longer in Realm's folder. Nothing was run and nothing was recorded. To go on, start ` +
      `Realm with Node ${THEN}, or go on with today's: realm run move <run>.`;
    // (1) red when this program's Node is used without a word; (2) prints what the terminal and the app
    //     said, the exit code, the question and who paid.
    expect({
      said: words(refused.said, waits),
      code: refused.code,
      inApp: words(inApp, waits),
      open: (await stored(h, waits.id)).pending_gate?.gate_id,
      paid: by('waits'),
    }).toEqual({
      said: expect.stringContaining(GONE),
      code: 1,
      inApp: expect.stringContaining(GONE),
      open: waits.gate,
      paid: [],
    });
    const move = await realm(h, 'run', 'move', moved.id, '--force');
    expect(move.said).toContain(`  It began on Node ${THEN}. This is Node ${NOW}.\n`);
    await yes(await app(h), moved);
    onNode(OTHER);
    await yes(await app(h), waits);
    expect([by('waits'), by('moved')]).toEqual([[`old on ${THEN}`], [`old on ${NOW}`]]);
  }, 240_000);

  it('check 3: on the kept Node a step that is stuck ends at its time limit, and one that dies right after paying has paid once, also after a resume; no process is left when the app closes', async () => {
    const { h, refunds } = await begunOnTheOther(['stuck'], 'short');
    onNode(OTHER);
    const early = await app(h);
    const dies = await waiting(early, 'refund', 'dies');
    await early.close();
    onNode(HERE);
    const call = await app(h);
    const stuck = await yes(call, refunds[0]!);
    // It is one process for both, and it is stopped five seconds after the limit.
    await until(() => !runs(paidFor('stuck')[0]!.pid));
    await yes(call, dies);
    await realm(h, 'run', 'resume', dies.id, '--from', 'pay');
    await call('advance_run', { run_id: dies.id });
    await yes(call, await waiting(call, 'refund', 'new'));
    const pids = [...paidFor('stuck'), ...paidFor('dies')].map((r) => r.pid);
    await call.close();
    await until(() => !pids.some(runs));
    // (1) red when the limit doesn't reach the process on the other Node, or a resume pays again;
    //     (2) prints what the app was told, and who paid.
    expect(stuck).toMatch(/timed out|time limit|exceeded/i);
    expect(['stuck', 'dies'].map(by)).toEqual([[`old on ${THEN}`], [`old on ${THEN}`]]);
  }, 240_000);

  it('check 4: a kept Node stays while a refund that names it waits or has failed, and goes once they are over; an older patch goes when a newer one is there', async () => {
    const { h, refunds } = await begunOnTheOther(['waits', 'refused']);
    const [waits, refused] = refunds as [Refund, Refund];
    const call = await app(h);
    await yes(call, refused);
    /** A day later a refund starts here, and the removal it sets off has ended. */
    const aDayLater = async (order: string): Promise<string[]> => {
      const then = new Date(Date.now() - 25 * 60 * 60 * 1000);
      const turn = join(codeIn(h), '.last-removal');
      const nodes = fs
        .readdirSync(join(h.path, 'node'))
        .map((n) => join(h.path, 'node', n, 'node'));
      for (const file of [...nodes, turn]) if (fs.existsSync(file)) fs.utimesSync(file, then, then);
      const since = Date.now() - 1000;
      await waiting(call, 'refund', order);
      await until(
        () =>
          (fs.statSync(turn, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= since &&
          fs.readFileSync(turn, 'utf8') === '',
      );
      return nodesIn(h);
    };
    const place = fs.readdirSync(join(h.path, 'node')).find((n) => n.startsWith(`${THEN}.`))!;
    put(`home/.realm/node/${place.replace(/^[\d.]+/, `${THEN}.0.1`)}/node`, 'an older patch');
    // (1) red when a run that waits is not counted, or the older patch stays; (2) prints the Nodes kept.
    expect(await aDayLater('a')).toEqual([THEN, NOW].sort());
    await yes(call, waits);
    // (1) red when only runs that are not over are counted: the failed one can be taken up again.
    expect(await aDayLater('b')).toEqual([THEN, NOW].sort());
    await realm(h, 'run', 'abandon', refused.id);
    const { said } = await realm(h, 'run', 'purge', refused.id, '--force');
    // (1) red when a kept Node is never removed, or it is not said; (2) prints the Nodes kept, and the line.
    expect([nodesIn(h), said.match(/Removed Node .*/g)]).toEqual([
      [NOW],
      [
        expect.stringMatching(
          new RegExp(`^Removed Node ${THEN}, which no run needs \\(\\d+.* MB\\)\\.$`),
        ),
      ],
    ]);
  }, 240_000);

  it('check 5: what is said of a refund whose Node alone differs, of one that differs in both, and of one with neither, which reads as before', async () => {
    const { h, refunds } = await begunOnTheOther(['refused a', 'refused b']);
    const [node, both] = refunds as [Refund, Refund];
    const call = await app(h);
    const neither = await waiting(call, 'refund', 'refused c');
    await call.close();
    const doors = async (run: Refund): Promise<Record<string, string | undefined>> => {
      await approve(h, run);
      const line = (said: string, has: RegExp): string | undefined =>
        words(said, run)
          .split('\n')
          .find((l) => has.test(l))
          ?.trim();
      const TODAY = /To use today's/;
      return {
        failed: line((await realm(h, 'run', 'advance', run.id)).said, TODAY),
        resume: line((await realm(h, 'run', 'resume', run.id, '--from', 'pay')).said, TODAY),
        inspect: line((await realm(h, 'run', 'inspect', run.id)).said, /^\s*Code: /),
        move: line((await realm(h, 'run', 'move', run.id)).said, /This is Node|already/),
      };
    };
    const MOVE = "To use today's: realm run move <run> --force";
    const SHOWS = 'realm run move <run> shows what it would change.';
    const ITS = `This run goes on with Node ${THEN}, which it began with; this is Node ${NOW}. ${MOVE}`;
    const MOVED = `It began on Node ${THEN}. This is Node ${NOW}.`;
    // (1) red when a sentence is taken out, or names the wrong Node; (2) prints the four lines.
    expect(await doors(node)).toEqual({
      failed: ITS,
      resume: ITS,
      inspect: `Code: kept on <then>, with Node ${THEN}. This is Node ${NOW}. ${SHOWS}`,
      move: MOVED,
    });
    // (1) red when anything new is said of a run that has today's code and Node.
    expect(await doors(neither)).toEqual({
      failed: undefined,
      resume: undefined,
      inspect: "Code: kept on <then>. The project's code is still the same.",
      move: "Run <run> is already on the newest version, with today's code.",
    });
    saved('new', 'USD ');
    const BOTH =
      `This run uses the code kept on <then>, on Node ${THEN}. The project's code has changed since: ` +
      `\`amount.ts\`, \`pay.ts\`. ${MOVE}`;
    expect(await doors(both)).toEqual({
      failed: BOTH,
      resume: BOTH,
      inspect: `Code: kept on <then>, with Node ${THEN}. The project's code has changed since: amount.ts, pay.ts. This is Node ${NOW}. ${SHOWS}`,
      move: MOVED,
    });
  }, 240_000);
});
