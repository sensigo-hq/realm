// run-python.test.ts — a step's Python script runs with the packages and the Python that the run began
// with. The case behind it: a refund waits for the manager; its step starts a script that uses a package of
// the project's `.venv`. Before the yes, somebody upgrades the package, and Python too. Through the BUILT
// `realm`, in a terminal and in an AI app.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  app,
  type App,
  beginShop,
  codeIn,
  copies,
  endShop,
  link,
  machine,
  mariasShop,
  put,
  realm,
  shop,
  T,
  under,
} from '../test-support/marias-shop.js';
import type { TempHome } from '../test-support/temp-home.js';

beforeEach(beginShop);
afterEach(endShop);

/** The payment: it starts the script by the environment's Python, then two commands of the package. */
const PAY = `import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
export const pay = () => ({ id: 'pay', async execute({ params: { scripts, venv } }, { run_params }) {
  const start = (file, ...args) => String(execFileSync(join(venv, 'bin', file), args)).trim();
  const row = [run_params.order, start('python', join(scripts, 'refund.py')), start('fees'), start('fees-long')];
  appendFileSync(join(import.meta.dirname, 'paid.txt'), JSON.stringify(row) + '\\n');
  return { data: { paid: true } };
} });
`;
const WORKFLOW = `id: refund
name: refund
version: 1
workflow_context:
  scripts: { source: { path: ./scripts } }
  venv: { source: { path: ./.venv } }
steps:
  ask:
    description: Ask the manager.
    execution: auto
    trust: human_confirmed
    gate: { choices: [approve, refuse], message: Refund? }
  pay:
    description: Pay by the script.
    execution: auto
    depends_on: [ask]
    handler: pay
    input_map: { scripts: workflow.context.scripts.path, venv: workflow.context.venv.path }
`;
const SCRIPT = `import sys, fees
print('python %d.%d, fees %s' % (sys.version_info[0], sys.version_info[1], fees.V))
`;
/** The two forms in which `pip` and `uv` write a command: the second one for a long path or one with spaces. */
const commands = (venv: string, isScript = false): void => {
  const python = join(venv, 'bin/python');
  const long = `#!/bin/sh\n'''exec' "${python}" "$0" "$@"\n' '''\n${SCRIPT}`;
  // macOS starts no command whose first line leads to another script, as the small Python here is.
  const first = isScript && process.platform === 'darwin' ? long : `#!${python}\n${SCRIPT}`;
  put('shop/.venv/bin/fees', first);
  put('shop/.venv/bin/fees-long', long);
  for (const name of ['fees', 'fees-long']) fs.chmodSync(join(venv, 'bin', name), 0o755);
};

/**
 * A small folder that looks like a portable Python, as `uv` installs it: its program says its version and
 * that of the package beside the link it was started by. `uv`'s link leads to the newest one.
 */
const python = (version: string): void => {
  const folder = `pythons/cpython-${version}`;
  put(
    `${folder}/bin/python3.12`,
    `#!/bin/sh\nif [ "$5" = compileall ]; then\n  for lib; do :; done\n  mkdir "$lib/python3.12/__pycache__"\n  exec touch "$lib/python3.12/__pycache__/fees.cpython-312.pyc"\nfi\necho "python ${version}, fees $(cat "$(dirname "$0")/../lib/python3.12/site-packages/fees.py")"\n`,
  );
  fs.chmodSync(join(T, folder, 'bin/python3.12'), 0o755);
  link(`${folder}/bin/python3`, 'python3.12');
  put(`${folder}/lib/python3.12/_sysconfigdata_x.py`, "v = {'PYTHON_BUILD_STANDALONE': 1}\n");
  put(`${folder}/include/python3.12/patchlevel.h`, `#define PY_VERSION "${version}"\n`);
  fs.rmSync(join(T, 'pythons/cpython-3.12'), { force: true });
  link('pythons/cpython-3.12', `cpython-${version}`);
};
/** The project's `.venv` on that Python, with version `v` of the package. */
const portableVenv = (v: string): void => {
  fs.rmSync(join(shop, '.venv'), { recursive: true, force: true });
  const home = join(T, 'pythons/cpython-3.12/bin');
  put('shop/.venv/pyvenv.cfg', `home = ${home}\nversion_info = 3.12.1\n`);
  link('shop/.venv/bin/python', join(home, 'python3.12'));
  link('shop/.venv/bin/python3', 'python');
  put('shop/.venv/lib/python3.12/site-packages/fees.py', v);
  commands(join(shop, '.venv'), true);
};

async function shopWithScript(): Promise<TempHome> {
  mariasShop();
  put('shop/pay.ts', PAY);
  put('shop/realm.yaml', 'version: 1\nhandlers:\n  pay: { use: ./pay.ts#pay }\n');
  put('shop/refund.yaml', WORKFLOW);
  put('shop/scripts/refund.py', SCRIPT);
  return machine();
}
const register = async (h: TempHome): Promise<string> =>
  (await realm(h, 'workflow', 'register', 'refund.yaml')).said;
/** Starts a refund, which asks the manager at once. */
const asked = async (call: App, order: string): Promise<{ id: string; gate: string }> => {
  const reply = await call('start_run', { workflow_id: 'refund', params: { order } });
  const text = JSON.stringify(await call('advance_run', { run_id: reply['run_id'] }));
  return { id: String(reply['run_id']), gate: /"gate_id":"([^"]+)"/.exec(text)?.[1] ?? text };
};
type Asked = Awaited<ReturnType<typeof asked>>;
const inTerminal = async (h: TempHome, { id, gate }: Asked): Promise<string> => {
  await realm(h, 'run', 'respond', id, '--gate', gate, '--choice', 'approve');
  return (await realm(h, 'run', 'advance', id)).said;
};
const inApp = async (call: App, { id, gate }: Asked): Promise<string> => {
  await call('submit_human_response', { run_id: id, gate_id: gate, choice: 'approve' });
  return JSON.stringify(await call('advance_run', { run_id: id }));
};
/** What the script and the two commands said, by order. */
const paid = (): Record<string, string[]> =>
  fs.existsSync(join(shop, 'paid.txt'))
    ? Object.fromEntries(
        fs
          .readFileSync(join(shop, 'paid.txt'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as [string, ...string[]])
          .map(([order, ...rest]) => [order, rest]),
      )
    : {};
const three = (said: string): string[] => [said, said, said];

it('check 1: the package gets a new version and its portable Python is replaced by a newer one and removed: refunds that wait are paid with the old package on the old Python, by `bin/python` and by both forms of a command, in the terminal and in the app; a later one with the new', async () => {
  const h = await shopWithScript();
  python('3.12.1');
  portableVenv('1');
  const said = await register(h);
  const call = await app(h);
  const [a, b] = [await asked(call, 'terminal'), await asked(call, 'app')];
  python('3.12.2');
  fs.rmSync(join(T, 'pythons/cpython-3.12.1'), { recursive: true });
  portableVenv('2');
  const why = [await inTerminal(h, a), await inApp(call, b)];
  await inApp(call, await asked(call, 'later'));
  // (1) red when Python isn't kept, a link or an address in `bin/` isn't changed, or only a command's first
  //     line is; (2) prints what each refund's script and commands said, and why one failed.
  expect(paid(), why.join('\n')).toEqual({
    terminal: three('python 3.12.1, fees 1'),
    app: three('python 3.12.1, fees 1'),
    later: three('python 3.12.2, fees 2'),
  });
  // (1) red when register doesn't say so; (2) prints what it said.
  expect(said).toMatch(
    /^Kept with each run: scripts \(1 file, .*\), \.venv \(4 files, .*\) with its Python 3\.12\.1$/m,
  );
}, 120_000);

it("check 2: on this machine's Python: the packages are kept, no line of them is run before the step, and register says that Python is not kept, with the command that fits, and names the linked package", async () => {
  const h = await shopWithScript();
  const version = String(
    execFileSync('python3', ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])']),
  ).trim();
  const packages = `shop/.venv/lib/python${version}/site-packages`;
  const venv = (v: string, by = 'python3'): void => {
    fs.rmSync(join(shop, '.venv'), { recursive: true, force: true });
    execFileSync(by, ['-m', 'venv', '--without-pip', join(shop, '.venv')]);
    put(`${packages}/fees.py`, `V = ${v}\n`);
    put(`${packages}/run.pth`, `import fees, pathlib; pathlib.Path('${join(T, 'ran')}').touch()\n`);
    put(
      `${packages}/mine-0.1.0.dist-info/direct_url.json`,
      JSON.stringify({ url: `file://${T}/mine`, dir_info: { editable: true } }),
    );
    commands(join(shop, '.venv'));
  };
  venv('1');
  const said = await register(h);
  put('shop/uv.lock', '');
  // Its links in `bin/` have other names when it is made by `python3.12` than by `python3`.
  venv('1', `python${version}`);
  const inUv = await register(h);
  const program = fs.realpathSync(join(shop, '.venv/bin/python'));
  const notKept = `Python itself is not kept: .venv uses this machine's ${version} (${program}), and an open run uses it as it is that day. To keep it too: `;
  const linked = `Linked into .venv, so an open run uses today's: mine (${T}/mine).`;
  // (1) red when a sentence is missing, a folder is named in the program's place, or a command is that of
  //     the other kind of project; (2) prints what register said, without and with a `uv.lock`.
  expect([said, inUv]).toEqual([
    expect.stringContaining(
      `${notKept}uv venv --clear --managed-python --python ${version} .venv, then install your packages again\n${linked}\n`,
    ),
    expect.stringContaining(
      `${notKept}uv sync --managed-python --python ${version}\n${linked} To keep it too: uv sync --no-editable\n`,
    ),
  ]);
  const call = await app(h);
  const a = await asked(call, 'a');
  const kept = under(codeIn(h)).filter((file) => !file.startsWith(join(codeIn(h), 'files')));
  // (1) red when the environment's own link makes the caches, the caches are not made, or the program is
  //     copied in; (2) prints whether a package's line ran, the caches, and the Pythons that are files.
  expect({
    ran: fs.existsSync(join(T, 'ran')),
    caches: kept.filter((file) => /__pycache__\/fees\..*\.pyc$/.test(file)).length,
    programs: kept.filter((file) => /\/bin\/python/.test(file)),
  }).toEqual({ ran: false, caches: 1, programs: [] });
  venv('2');
  const why = await inTerminal(h, a);
  // (1) red when the packages of today are used; (2) prints what the script and the commands said.
  expect(paid(), why).toEqual({ a: three(`python ${version}, fees 1`) });
}, 120_000);

it("check 3: only Python is upgraded, nothing in `.venv`: the move's preview names the entry, and `--take` brings the new Python", async () => {
  const h = await shopWithScript();
  python('3.12.1');
  portableVenv('1');
  await register(h);
  const a = await asked(await app(h), 'a');
  python('3.12.2');
  const preview = (await realm(h, 'run', 'move', a.id)).said;
  await realm(h, 'run', 'move', a.id, '--take', 'venv', '--force');
  const why = await inTerminal(h, a);
  // (1) red when the Python is not in the copy's name; (2) prints the preview, and what was run.
  expect([preview, paid()], why).toEqual([
    expect.stringContaining("'venv' has changed since."),
    { a: three('python 3.12.2, fees 1') },
  ]);
}, 120_000);

it('check 4: two environments share a Python: it stays when the last run of one is purged, and goes with the other', async () => {
  const h = await shopWithScript();
  python('3.12.1');
  portableVenv('1');
  await register(h);
  const call = await app(h);
  const one = await asked(call, 'one');
  portableVenv('2');
  const two = await asked(call, 'two');
  const names = (): string[] => copies(h).filter((name) => /^[0-9a-f]{64}$/.test(name));
  const listed = (): string[] =>
    names()
      .map(
        (name) =>
          JSON.parse(fs.readFileSync(join(codeIn(h), name, 'code.json'), 'utf8')) as {
            listed?: string;
          },
      )
      .flatMap(({ listed }) => listed ?? [])
      .sort();
  const purged = async (id: string): Promise<{ foreign: boolean; listed: string[] }> => {
    const then = new Date(Date.now() - 25 * 60 * 60 * 1000);
    for (const name of names()) fs.utimesSync(join(codeIn(h), name, 'code.json'), then, then);
    const { said } = await realm(h, 'run', 'purge', id, '--force');
    return { foreign: said.includes("is not Realm's"), listed: listed() };
  };
  const all = listed();
  await inTerminal(h, one);
  const first = await purged(one.id);
  await inTerminal(h, two);
  // (1) red when the clean-up doesn't follow an environment to its Python, or never lets it go; (2) prints
  //     the copies there are at the start and after each purge.
  expect([all, first, await purged(two.id)]).toEqual([
    ['.venv', '.venv', 'cpython-3.12.1', 'scripts'],
    { foreign: false, listed: ['.venv', 'cpython-3.12.1', 'scripts'] },
    { foreign: false, listed: [] },
  ]);
}, 120_000);
