// run-move-code.test.ts — `realm run move` brings today's code. The case behind it: Maria's refund fails
// on a bug in `pay.ts`; she corrects it, but the refund keeps the code it began with, so only a move pays.
// Through the BUILT `realm`, in a terminal and in an app that was open all along.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  beginShop,
  codeIn,
  copies,
  endShop,
  hashOf,
  put,
  realm,
  realmYaml,
  runIn,
  shop,
  stored,
  under,
} from '../test-support/marias-shop.js';
import {
  paidFor,
  type Refund,
  saved,
  shopThatPays,
  until,
  waiting,
  yes,
} from '../test-support/shop-that-pays.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

const AGENT = ['--model', 'm', '--provider', 'anthropic'];
const KEPT = /Its code was kept on \d{1,2} \w{3,4}, \d\d:\d\d\. Today's is different:/;
const approve = (h: TempHome, { id, gate }: Refund): ReturnType<typeof realm> =>
  realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve');
const read = (file: string): string => fs.readFileSync(join(shop, file), 'utf8');
const who = (order: string): unknown[] => paidFor(order).map((r) => r.code);
/** The last command in what Realm printed, to be typed as it is. */
const printed = (said: string): string[] | undefined =>
  [...said.matchAll(/realm (run [a-z]+ [^\n]*?)(?: runs it.*|\.)?$/gm)].at(-1)?.[1]?.split(' ');

it('check 1: a refund that failed on a bug is paid once, by the corrected code, with only the commands Realm prints; the same in the app that was open all along', async () => {
  const h = await shopThatPays();
  const good = read('pay.ts');
  const line = '  const linked =';
  put(
    'shop/pay.ts',
    good.replace(line, `  if (Date.now() > 0) throw new Error('no field');\n${line}`),
  );
  const call = await app(h);
  const [typed, inApp] = [
    await waiting(call, 'refund', 'typed'),
    await waiting(call, 'refund', 'in-app'),
  ];
  await approve(h, typed);
  await realm(h, 'run', 'advance', typed.id);
  await yes(call, inApp);
  expect((await stored(h, typed.id)).failed_steps).toEqual(['pay']);
  put('shop/pay.ts', good.replaceAll("code: 'old'", "code: 'corrected'"));

  const { code, said } = await realm(h, 'run', 'move', typed.id);
  // (1) red when the workflow's version alone says "already"; (2) prints the preview.
  expect([code, said]).toEqual([0, expect.stringMatching(KEPT)]);
  expect(said).toContain('different:\n    changed: pay.ts\nIt fits. Nothing was changed.');
  const typedAfter: string[] = [];
  for (let next = printed(said); next !== undefined && who('typed').length === 0;) {
    typedAfter.push(next.join(' ').replace(typed.id, '<run>'));
    next = printed((await realm(h, ...next)).said);
  }
  expect(typedAfter).toEqual([
    'run move <run> --force',
    'run resume <run> --from pay',
    'run advance <run>',
  ]);
  const moved = await realm(h, 'run', 'move', inApp.id, '--force');
  await realm(h, ...printed(moved.said)!);
  await call('advance_run', { run_id: inApp.id });
  // (1) red when the move leaves the code; (2) prints which code paid each.
  expect([who('typed'), who('in-app')]).toEqual([['corrected'], ['corrected']]);
  const { definition, moves, project_code } = await stored(h, typed.id);
  const { from, to } = moves![0]!;
  expect([definition?.origin, from === to, moves![0]!.project_code!.to]).toEqual([
    'start',
    true,
    project_code,
  ]);
  expect((await realm(h, 'run', 'move', inApp.id)).said).toContain("can't be moved");
}, 120_000);

it('check 2: the workflow and the code changed while the question was open, and the new version pays by a file that is new: moved, the yes pays by it, in a terminal and in the app', async () => {
  const h = await shopThatPays();
  const call = await app(h);
  const typed = await waiting(call, 'refund', 'typed');
  const inApp = await waiting(call, 'refund', 'in-app');
  // Its workflow names the new handler already: the yes finds no `euros`, and the step is blocked.
  const early = read('refund.yaml').replace('handler: pay\n', 'handler: euros\n');
  put('shop/early.yaml', early.replace('id: refund\n', 'id: early\n'));
  await realm(h, 'workflow', 'register', 'early.yaml');
  const blocked = await waiting(call, 'early', 'blocked');
  await yes(call, blocked);
  const old = read('pay.ts');
  put('shop/repay.ts', old.replaceAll("code: 'old'", "code: 'euros'"));
  realmYaml(
    './pay.ts#pay',
    '  euros:\n    use: ./repay.ts#pay\n    config:\n      password: ${secret:PAY_PASSWORD}\n',
  );
  put('shop/refund.yaml', read('refund.yaml').replace('handler: pay\n', 'handler: euros\n'));
  await realm(h, 'workflow', 'register', 'refund.yaml');
  const { said } = await realm(h, 'run', 'move', typed.id);
  expect(said).toContain('    changed: realm.yaml\n    new: repay.ts\n');
  for (const { id } of [typed, inApp]) await realm(h, 'run', 'move', id, '--force');
  await approve(h, typed);
  const advanced = await realm(h, 'run', 'advance', typed.id);
  await yes(call, inApp);
  // (1) red when only the version moves (its code has no `euros`); (2) prints who paid, and why not.
  expect([who('typed'), who('in-app'), advanced.said]).toEqual([
    ['euros'],
    ['euros'],
    expect.any(String),
  ]);
  const { capability_blocks } = await stored(h, blocked.id);
  expect(capability_blocks).toHaveProperty('pay'); // fixture: it was blocked
  const moved = await realm(h, 'run', 'move', blocked.id, '--force');
  // (1) red when the move leaves "handler 'euros' was not registered"; (2) prints what it said.
  expect(moved.said).toContain(`to run it: realm run advance ${blocked.id}`);
  expect((await stored(h, blocked.id)).capability_blocks).toBeUndefined();
  await realm(h, ...printed(moved.said)!);
  expect(who('blocked')).toEqual(['euros']);
}, 120_000);

it('check 3: --workflow judges four refunds: old code moves, today’s code and one that follows have nothing to move, one being paid is refused; the preview writes nothing', async () => {
  const h = await shopThatPays();
  const text = read('refund.yaml');
  const register = (yaml: string): ReturnType<typeof realm> => {
    put('shop/refund.yaml', yaml);
    return realm(h, 'workflow', 'register', 'refund.yaml');
  };
  const call = await app(h);
  const old = await waiting(call, 'refund', 'old');
  const busy = await waiting(call, 'refund', 'slow-busy');
  await register(text.replace('id: refund\n', 'id: refund\nopen_runs: follow\n'));
  const follows = await waiting(call, 'refund', 'follows');
  await register(text);
  saved('new', 'USD ');
  const todays = await waiting(await app(h), 'refund', 'todays');
  await approve(h, busy);
  const now = await h.home.workflowStore.get('refund');
  await h.home.runStore.claimStep(busy.id, 'pay', now);

  const all = [old, todays, follows, busy];
  const state = async (): Promise<unknown> => [
    await Promise.all(all.map(({ id }) => stored(h, id))),
    under(codeIn(h)),
  ];
  const before = await state();
  // A file that no copy has yet: a preview that keeps one would show.
  saved('newer', 'USD ');
  const preview = await realm(h, 'run', 'move', '--workflow', 'refund');
  saved('new', 'USD ');
  // (1) red when the preview writes a run or keeps a copy; (2) prints what changed.
  expect(await state()).toEqual(before);
  expect(preview.said).toContain('2 of 4 runs fit. 1 had nothing to move. Nothing was changed.');
  const { said } = await realm(h, 'run', 'move', '--workflow', 'refund', '--force');
  const about = (one: Refund): string =>
    said.split('\n\n').find((part) => part.includes(one.id)) ?? 'nothing';
  // (1) red when a run on today's code or one that follows is moved, or one being paid is.
  expect(all.map(about)).toEqual([
    expect.stringMatching(/changed: amount\.ts, pay\.ts\nMoved\.\n/),
    `Run ${todays.id} is already on the newest version, with today's code.`,
    `Run ${follows.id} follows the newest version by itself (open_runs: follow).`,
    expect.stringContaining("'pay' is being worked on now"),
  ]);
  expect(said).toContain('1 of 4 runs was moved. 2 had nothing to move.');
  expect(hashOf(await stored(h, old.id))).toBe(hashOf(await stored(h, todays.id)));
}, 120_000);

it('check 4: a yes in a form pays an old refund in the same call, also when realm.yaml got a new handler meanwhile; nothing says that the code is different, and the new handler’s password is hidden', async () => {
  const h = await shopThatPays();
  let shown = 0;
  let answer: (choice: string) => void = () => undefined;
  const call = await app(h, async () => {
    shown += 1;
    return new Promise((done) => (answer = done));
  });
  const reply = call('start_run', {
    workflow_id: 'refund',
    params: { order: 'form label-pass-1' },
  });
  const desk = await app(h);
  const typed = await waiting(desk, 'refund', 'typed');
  const agent = await waiting(desk, 'refund', 'agent');
  await until(() => shown === 1);
  saved('new', 'USD ');
  put('shop/.env', 'PAY_PASSWORD=pay-pass-111\nLABEL_PASSWORD=label-pass-1\n');
  realmYaml(
    './pay.ts#pay',
    '  label:\n    use: ./pay.ts#pay\n    config:\n      password: ${secret:LABEL_PASSWORD}\n',
  );
  answer('approve');
  const inForm = JSON.stringify(await reply);
  await approve(h, typed);
  const advanced = (await realm(h, 'run', 'advance', typed.id)).said;
  await approve(h, agent);
  const attached = (await realm(h, 'agent', '--run-id', agent.id, ...AGENT)).said;
  // (1) red when paths or hashes of the copy are compared: the form's call then stops before paying.
  expect(inForm).toContain('receipt');
  expect([who('form label-pass-1'), who('typed'), who('agent')]).toEqual(
    Array(3).fill([['old']][0]),
  );
  // (2) prints the place that calls the refund's own code another one.
  for (const said of [inForm, call.log(), attached])
    expect(said).not.toMatch(/code identity|is not the code|cannot be compared/);
  expect(advanced).toContain("project code: same as the run's last record");
  expect(advanced).toMatch(
    new RegExp(
      `with the project code of ${shop} as it was on \\d{1,2} \\w{3,4}, \\d\\d:\\d\\d, in this`,
    ),
  );
  const id = runIn(inForm);
  const { extension_identity } = await stored(h, id);
  const last = extension_identity!.at(-1)!;
  // (1) red when no entry is written because the code is the same; (2) prints the names on the record.
  expect(last.secret_names).toEqual(['LABEL_PASSWORD', 'PAY_PASSWORD']);
  expect(JSON.stringify(extension_identity)).not.toContain(codeIn(h));
  const inspected = await realm(h, 'run', 'inspect', id);
  expect(inspected.said).not.toContain('label-pass-1');
}, 120_000);

it('check 5: the kept copy was deleted by hand: the refusal names the move, the move works, and today’s code pays', async () => {
  const h = await shopThatPays();
  const refund = await waiting(await app(h), 'refund', 'lost');
  const [copy] = copies(h);
  saved('new', 'USD ');
  fs.rmSync(join(codeIn(h), copy!), { recursive: true });
  const refused = await approve(h, refund);
  // (1) red when the way out is missing; (2) prints the refusal.
  expect(refused.said).toContain(
    `put the project's code back as it was, or go on with today's: realm run move ${refund.id}.`,
  );
  const preview = await realm(h, 'run', 'move', refund.id);
  expect(preview.said).toContain(
    "  Its old code is no longer in Realm's folder, so the files can't be compared. It goes on with today's.",
  );
  await realm(h, 'run', 'move', refund.id, '--force');
  await approve(h, refund);
  await realm(h, 'run', 'advance', refund.id);
  expect(who('lost')).toEqual(['new']);
}, 60_000);
