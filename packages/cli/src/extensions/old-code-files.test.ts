// old-code-files.test.ts — which code files old code sees. The case behind it: Maria's shop keeps one
// file per step in a folder and loads whatever is in it. Refunds wait for the manager while files are
// added, renamed and deleted there; each is paid by the files it began with, or refused and told which
// file is in the way. As TypeScript, ES modules and CommonJS, through the BUILT `realm`.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  app,
  type App,
  ASK,
  beginShop,
  codeIn,
  copies,
  endShop,
  link,
  machine,
  put,
  realm,
  REPO,
  shop,
  stored,
  under,
} from '../test-support/marias-shop.js';
import { ledger, type Refund, waiting, yes } from '../test-support/shop-that-pays.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

type Kind = 'TypeScript' | 'ES modules' | 'CommonJS';
const ending = (kind: Kind): string => (kind === 'TypeScript' ? 'ts' : 'js');
/** Saves a code file of the shop, given as an ES module and with `.X` for the ending. */
function code(kind: Kind, file: string, text: string): void {
  let t = text.replaceAll('.X', `.${ending(kind)}`);
  if (kind === 'TypeScript') t = t.replace(/\bfound = \{\}/g, 'found: Record<string, any> = {}');
  if (kind === 'CommonJS')
    t = t
      .replace(/import (\{[^}]*\}) from ('[^']*');/g, 'const $1 = require($2);')
      .replace(/export const (\w+)/g, 'const $1 = exports.$1')
      .replaceAll('import.meta.dirname', '__dirname')
      .replaceAll('await import(', 'require(');
  put(file.replace('.X', `.${ending(kind)}`), t);
}
const paying = (by: string, amount: number): string =>
  `let paid = 0;\nexport const pay = () => ({ code: '${by}', amount: ${amount}, nth: ++paid });\n`;
const LIMIT = `export const limit = (order) => { if (order.startsWith('big')) throw new Error('over the limit'); };\n`;
/** The shop's steps: they load what is in `handlers` with the code, what is in `late` when they pay. */
const STEPS = `import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const here = import.meta.dirname, handlers = join(here, 'handlers'), found = {};
const notes = () => readdirSync(handlers).filter((f) => f.endsWith('.txt')).map((f) => readFileSync(join(handlers, f), 'utf8')).join(' + ');
const atLoad = notes();
for (const e of readdirSync(handlers, { withFileTypes: true }))
  if (!e.name.endsWith('.txt')) Object.assign(found, await import(join(handlers, e.name, e.isDirectory() ? 'index.X' : '')));
if (existsSync(join(here, 'extra.X'))) Object.assign(found, await import(join(here, 'extra.X')));
const write = (order, row) => { appendFileSync(join(here, 'ledger.txt'), JSON.stringify({ order, ...row }) + '\\n'); return { receipt: order }; };
const step = (id, does) => () => ({ id, async execute(_, { run_params: { order } }) { return { data: await does(order) }; } });
export const pay = step('pay', async (order) => { found.limit(order); const { rate } = await import('./rate.X'); return write(order, { ...found.pay(), rate, notes: [atLoad, notes()] }); });
export const late = step('late', async (order) => {
  const found = {}, folder = join(here, 'late');
  for (const file of readdirSync(folder)) Object.assign(found, await import(join(folder, file)));
  found.limit(order);
  return write(order, found.pay());
});
const plan = join(here, 'out', 'plan.X');
export const make = step('make', async (order) => { mkdirSync(join(here, 'out'), { recursive: true }); writeFileSync(plan, PLAN(order)); return {}; });
export const use = step('use', async (order) => write(order, { plan: (await import(plan)).plan }));
export const tries = step('tries', async (order) => { let plan = 'standard'; try { plan = (await import(join(here, 'out', 'plan.X'))).plan; } catch (err) { plan += ' ' + err.code; } return write(order, { plan }); });
`;
const HANDLERS = ['pay', 'late', 'make', 'use', 'tries'];
const auto = (id: string, after?: string): string =>
  `  ${id}:\n    description: ${id}.\n    execution: auto\n    handler: ${id}\n${after !== undefined ? `    depends_on: [${after}]\n` : ''}`;
const ask = (after: string): string =>
  ASK.replace('    gate:', `    depends_on: [${after}]\n    gate:`);
const FLOWS = {
  refund: ASK + auto('pay', 'ask'),
  slow: ASK + auto('late', 'ask'),
  planned: auto('make') + ask('make') + auto('use', 'ask'),
  tried: auto('make') + ask('make') + auto('tries', 'ask'),
  once: auto('make') + auto('use', 'make'),
};

async function listingShop(kind: Kind): Promise<TempHome> {
  for (const folder of ['shop', 'outside'])
    put(`${folder}/package.json`, JSON.stringify(kind === 'CommonJS' ? {} : { type: 'module' }));
  if (kind === 'TypeScript')
    fs.cpSync(join(REPO, 'node_modules/jiti'), join(shop, 'node_modules/jiti'), {
      recursive: true,
    });
  const plan = `(order) => "${kind === 'CommonJS' ? 'exports.plan =' : 'export const plan ='} 'for " + order + "';"`;
  code(kind, 'shop/steps.X', STEPS.replace('PLAN(order)', `(${plan})(order)`));
  for (const folder of ['handlers', 'late']) {
    code(kind, `shop/${folder}/pay.X`, paying('old', 5000));
    code(kind, `shop/${folder}/limit.X`, LIMIT);
  }
  code(kind, 'shop/rate.X', `export const rate = 'old';\n`);
  put('shop/handlers/a.txt', 'first');
  const uses = HANDLERS.map((h) => `  ${h}:\n    use: ./steps.${ending(kind)}#${h}\n`);
  put('shop/realm.yaml', `version: 1\nhandlers:\n${uses.join('')}`);
  const h = await machine();
  for (const [id, steps] of Object.entries(FLOWS)) {
    put(`shop/${id}.yaml`, `id: ${id}\nname: ${id}\nversion: 1\nsteps:\n${steps}`);
    const { code, said } = await realm(h, 'workflow', 'register', `${id}.yaml`);
    if (code !== 0) throw new Error(said);
  }
  return h;
}

/** The manager's yes in a terminal, and the payment it leads to. Answers with what was printed. */
async function typed(h: TempHome, { id, gate }: Refund): Promise<string> {
  const yes = await realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve');
  return yes.said + (await realm(h, 'run', 'advance', id)).said;
}
const rows = (): Array<Record<string, unknown>> => ledger() as never;
const row = (order: string): Record<string, unknown> => {
  const { order: _, ...rest } = rows().find((r) => r['order'] === order) ?? { order };
  return rest;
};
const several = async (call: App, workflow: string, orders: string[]): Promise<Refund[]> => {
  const out: Refund[] = [];
  for (const order of orders) out.push(await waiting(call, workflow, order));
  return out;
};

describe.each<Kind>(['TypeScript', 'ES modules', 'CommonJS'])('the shop in %s', (kind) => {
  const file = (name: string): string => join(shop, name.replace('.X', `.${ending(kind)}`));

  const cameLater = (name: string, run: string): string =>
    `'${file(name)}' came after this run began, and this run keeps the code it began with, so the file was not run. ` +
    `Ways out: realm run move ${run} (today's code), 'open_runs: follow' in the workflow file, or writing such files outside the project's folder.`;
  const isGone = (name: string, other: string, run: string): string =>
    `'${file(name)}' is gone since this run began, and the code may count on it, so '${file(other)}' was not run. Ways out: realm run move ${run} (`;
  const paid = (by: string, amount: number, more: object = {}): object => ({
    code: by,
    amount,
    nth: 1,
    ...more,
  });
  /** (1) red when jiti keeps what it compiled in a copy; (2) prints the files that Realm did not keep. */
  const noStrangers = (h: TempHome): void =>
    expect(
      copies(h).flatMap((name) => {
        const copy = join(codeIn(h), name);
        const { files } = JSON.parse(fs.readFileSync(join(copy, 'code.json'), 'utf8')) as {
          files: Array<{ path: string }>;
        };
        const kept = new Set([...files.map(({ path }) => copy + path), join(copy, 'code.json')]);
        return under(copy).filter((f) => !kept.has(f));
      }),
    ).toEqual([]);

  it('checks 1 to 3: files added later, renamed, deleted: an old refund is paid by its old code, a big one still meets the limit; text files are today’s', async () => {
    const h = await listingShop(kind);
    const [call, second] = [await app(h), await app(h)];
    const [a, b, c, d, big, bigger] = await several(call, 'refund', [
      'added, terminal',
      'added, app',
      'renamed, terminal',
      'renamed, app',
      'big, terminal',
      'big, app',
    ]);
    code(kind, 'shop/handlers/za.X', paying('a file', 50));
    code(kind, 'outside/zb.X', paying('a link', 50));
    link(`shop/handlers/zb.${ending(kind)}`, `../../outside/zb.${ending(kind)}`);
    code(kind, 'shop/handlers/zc/index.X', paying('a folder', 50));
    if (kind === 'TypeScript') put('shop/handlers/zd.tsx', paying('a .tsx file', 50));
    await typed(h, a!);
    await yes(call, b!);
    await yes(call, await waiting(call, 'refund', 'new'));
    const notes = { rate: 'old', notes: ['first', 'first'] };
    // (1) red when old code is given today's folder, or a kind of entry that leads to code isn't seen
    //     as code; (2) prints which file paid each refund, how much, and the text files it saw.
    expect(['added, terminal', 'added, app', 'new'].map(row)).toEqual([
      paid('old', 5000, notes),
      paid('old', 5000, notes),
      paid(kind === 'TypeScript' ? 'a .tsx file' : 'a folder', 50, notes),
    ]);

    fs.rmSync(join(shop, 'handlers'), { recursive: true });
    code(kind, 'shop/handlers/payment.X', paying('renamed', 50));
    code(kind, 'shop/rate.X', `export const rate = 'new';\n`);
    put('shop/handlers/a.txt', 'changed');
    put('shop/handlers/b.txt', 'added');
    const said = [await typed(h, big!), await yes(second, bigger!)];
    await typed(h, c!);
    await yes(second, d!);
    const todays = { rate: 'old', notes: ['changed + added', 'changed + added'] };
    // (1) red when only what was added is hidden: the renamed file pays, or nothing sets a limit.
    expect(['renamed, terminal', 'renamed, app', 'big, terminal', 'big, app'].map(row)).toEqual([
      paid('old', 5000, todays),
      paid('old', 5000, todays),
      {},
      {},
    ]);
    expect(said.map((text) => text.includes('over the limit'))).toEqual([true, true]);
    const { evidence } = await stored(h, c!.id);
    // (1) red when a file that the code imports by its name, changed since, brings a warning.
    expect(evidence.find((e) => e.step_id === 'pay')).not.toHaveProperty('warn');
    noStrangers(h);
  }, 120_000);

  it('check 4: a new file that the code asks for by its name while loading is refused and named, and nothing is paid; the file goes away and the same app pays', async () => {
    const h = await listingShop(kind);
    const call = await app(h);
    const [a, b] = await several(call, 'refund', ['terminal', 'app']);
    code(kind, 'shop/extra.X', paying('extra', 50));
    code(kind, 'shop/rate.X', `export const rate = 'new';\n`);
    const said = [await typed(h, a!), await yes(call, b!)];
    // (1) red when the file is run, or the refusal loses its reason; (2) prints what each place said.
    expect(said[0]).toContain(cameLater('extra.X', a!.id));
    expect(said[1]).toContain(cameLater('extra.X', b!.id));
    expect(rows()).toEqual([]);
    expect((await stored(h, b!.id)).pending_gate?.gate_id).toEqual(b!.gate);
    fs.rmSync(file('extra.X'));
    await yes(call, b!);
    await typed(h, a!);
    // (1) red when the process that failed to load is asked again; (2) prints who was paid.
    expect(rows().map((r) => [r['order'], r['code']])).toEqual([
      ['app', 'old'],
      ['terminal', 'old'],
    ]);
    noStrangers(h);
  }, 120_000);

  it('check 5: a folder that is listed only when the step pays: a new file in it, or a deleted limit, is refused and named, never paid', async () => {
    const h = await listingShop(kind);
    const call = await app(h);
    const [first, a, b, c, d, last] = await several(call, 'slow', [
      'first',
      'limit gone, terminal',
      'limit gone, app',
      'file added, terminal',
      'file added, app',
      'last',
    ]);
    code(kind, 'shop/handlers/pay.X', paying('new', 50));
    await yes(call, first!);
    fs.rmSync(file('late/limit.X'));
    const gone = [await typed(h, a!), await yes(call, b!)];
    code(kind, 'shop/late/limit.X', LIMIT);
    code(kind, 'shop/late/za.X', paying('added', 50));
    const added = [await typed(h, c!), await yes(call, d!)];
    fs.rmSync(file('late/za.X'));
    await yes(call, last!);
    // (1) red when a file that came later is run, or when what `require` holds is thrown away (the
    //     last refund would be the first again); (2) prints who was paid, by what, and as which
    //     payment of that process.
    expect(rows()).toEqual([
      { order: 'first', ...paid('old', 5000) },
      { order: 'last', ...paid('old', 5000, { nth: 2 }) },
    ]);
    // (1) red when nobody looks for the missing file, or `require` answers from memory: the step is
    //     not told why; (2) prints what each place said.
    expect(gone[0]).toContain(isGone('late/limit.X', 'late/pay.X', a!.id));
    expect(gone[1]).toContain(isGone('late/limit.X', 'late/pay.X', b!.id));
    expect(added[0]).toContain(cameLater('late/za.X', c!.id));
    expect(added[1]).toContain(cameLater('late/za.X', d!.id));
    noStrangers(h);
  }, 120_000);

  it('check 6: a step loads a file that an earlier step of its run wrote', async () => {
    const h = await listingShop(kind);
    const call = await app(h);
    await call('start_run', { workflow_id: 'once', params: { order: 'one command' } });
    expect(row('one command')).toEqual({ plan: 'for one command' });

    const wrote = async (workflow: string, order: string): Promise<Refund> => {
      fs.rmSync(join(shop, 'out'), { recursive: true });
      return waiting(call, workflow, order);
    };
    const later = await wrote('planned', 'later');
    const said = await typed(h, later);
    const inApp = await yes(call, await wrote('planned', 'later, app'));
    // (1) red when the file is run in a later command: Realm can't tell who wrote it.
    expect(said).toContain(cameLater('out/plan.X', later.id));
    expect(inApp).toContain('came after this run began');
    expect(row('later')).toEqual({});

    const flow = fs.readFileSync(join(shop, 'planned.yaml'), 'utf8');
    put('shop/planned.yaml', flow.replace('steps:', 'open_runs: follow\nsteps:'));
    await realm(h, 'workflow', 'register', 'planned.yaml');
    await realm(h, 'run', 'move', later.id, '--force');
    await realm(h, 'run', 'resume', later.id, '--from', 'use');
    await realm(h, 'run', 'advance', later.id);
    // The last run to write the file was the one in the app.
    expect(row('later')).toEqual({ plan: 'for later, app' });

    const tried = await wrote('tried', 'tried');
    await typed(h, tried);
    const kept = await waiting(call, 'tried', 'rewritten');
    await typed(h, kept);
    const missing = kind === 'ES modules' ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND';
    // (1) red when an optional file stops the step, or the copy's file isn't the one that is used.
    expect([row('tried'), row('rewritten')]).toEqual([
      { plan: `standard ${missing}` },
      { plan: 'for tried' },
    ]);
    const warning = async (id: string): Promise<unknown> =>
      (await stored(h, id)).evidence.find((e) => e.step_id === 'tries')?.warn;
    // (1) red when the step's record doesn't say so; (2) prints what it has.
    const waysOut = cameLater('', tried.id).replace(/^.*(?=Ways out)/, '');
    expect([await warning(tried.id), await warning(kept.id)]).toEqual([
      `'${file('out/plan.X')}' came after this run began and was not used. ${waysOut}`,
      `'${file('out/plan.X')}' has changed since this run began; this step used the file from then.`,
    ]);
    noStrangers(h);
  }, 120_000);
});
