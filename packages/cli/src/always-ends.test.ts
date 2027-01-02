// always-ends.test.ts — every program of Realm switches two of Node's compilers off before all else, so
// that its end cannot wait for ever on one of them (nodejs/node#64274; the why is in lib/always-ends.ts).
import { fork, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { init, parse } from 'es-module-lexer';
import { afterAll, describe, expect, it } from 'vitest';

const dist = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const REALM = dist('cli/dist/index.js');
const REALM_MCP = dist('mcp-server/dist/bin.js');
const PROJECT_CODE = dist('cli/dist/extensions/old-code-process.js');
const SWITCHES = [dist('cli/dist/lib/always-ends.js'), dist('mcp-server/dist/always-ends.js')];

const dir = mkdtempSync(join(tmpdir(), 'realm-always-ends-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, text: string): string => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};
const env = { PATH: process.env['PATH'] ?? '', HOME: dir };

/** Loaded before the program: from its first switch on, V8 prints each compile that it starts. */
const TRACE = pathToFileURL(
  file(
    'trace.mjs',
    `import v8 from 'node:v8';
import { syncBuiltinESMExports } from 'node:module';
const set = v8.setFlagsFromString;
v8.setFlagsFromString = (flag) => {
  set(flag);
  set('--trace-opt');
  set('--trace-baseline');
};
syncBuiltinESMExports();
`,
  ),
).href;
const WORKFLOW = file(
  'workflow.yaml',
  'id: one\nname: one\nversion: 1\nsteps:\n  s:\n    description: One step.\n    execution: agent\n',
);

const started = (program: string, args: string[]): string => {
  const ended = spawnSync(process.execPath, ['--import', TRACE, program, ...args], {
    cwd: dir,
    env,
    input: '',
    encoding: 'utf8',
  });
  expect(ended.status).toBe(0);
  return ended.stdout;
};

/** The program for a project's code, told to load a file and then left, as `realm` does at its end. */
const projectCode = (): Promise<string> => {
  const child = fork(PROJECT_CODE, [], {
    execArgv: ['--import', TRACE],
    env,
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  let out = '';
  child.stdout!.on('data', (text: Buffer) => (out += text.toString()));
  child.on('message', () => child.disconnect());
  child.send({ id: 1, path: file('pay.mjs', 'export default { handlers: {} };\n'), label: 'pay' });
  return new Promise((done) => child.stdout!.on('end', () => done(out)));
};

describe('a program of Realm always ends', () => {
  // Node 22 has both off, and from 26.15.1 on they stay on.
  it.runIf(process.versions.node.startsWith('24.')).each([
    ['realm', () => started(REALM, ['workflow', 'validate', WORKFLOW])],
    ['realm-mcp', () => started(REALM_MCP, [])],
    ["the program for a project's code", projectCode],
  ])(
    'on Node 24, %s compiles nothing in the background after the switch',
    async (_, run) => {
      const trace = await run();
      expect(trace.match(/compiling method .*MAGLEV.*/g)).toBeNull();
      // Not `… Off Thread] … installed`: that is the end of a compile that began before the switch.
      expect(trace.match(/\[Concurrent Sparkplug\] compiling.*/g)).toBeNull();
      // It did trace: the second compiler still works, in the program's own thread.
      expect(trace).toContain('(target BASELINE)');
    },
    60_000,
  );

  it.each([REALM, REALM_MCP, PROJECT_CODE])(
    'the switch is the first thing that %s imports, and it imports only Node',
    async (program) => {
      await init;
      const imports = (path: string) =>
        parse(readFileSync(path, 'utf8'))[0].map((i) => i.specifier);
      expect(imports(program)[0]).toMatch(/^\.{1,2}\/(lib\/)?always-ends\.js$/);
      for (const path of SWITCHES) expect(imports(path)).toEqual(['node:v8']);
    },
  );

  it('switches on every Node without the fix, and on none that has it', () => {
    const versions =
      '22.22.3 24.24.0 25.9.0 26.9.0 26.15.0 26.15.1 26.16.0 27.0.0 27.0.0-nightly2026';
    const ended = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        ASK,
        versions,
        ...SWITCHES.map((s) => pathToFileURL(s).href),
      ],
      { encoding: 'utf8', timeout: 20_000 },
    );
    const both = '--no-maglev --no-concurrent-sparkplug';
    const each = {
      '22.22.3': both,
      '24.24.0': both,
      '25.9.0': both,
      '26.9.0': both,
      '26.15.0': both,
      '26.15.1': '',
      '26.16.0': '',
      '27.0.0': '',
      '27.0.0-nightly2026': '',
    };
    expect(JSON.parse(ended.stdout)).toEqual([each, each]);
  }, 30_000);
});

/** What each switch does when Node says that it is another version. */
const ASK = `import v8 from 'node:v8';
import { syncBuiltinESMExports } from 'node:module';
const [versions, ...switches] = process.argv.slice(1);
let said = [];
v8.setFlagsFromString = (flag) => said.push(flag);
syncBuiltinESMExports();
const all = [];
for (const path of switches) {
  const each = {};
  for (const node of versions.split(' ')) {
    Object.defineProperty(process, 'versions', { value: { ...process.versions, node }, configurable: true });
    said = [];
    await import(path + '?' + node);
    each[node] = said.join(' ');
  }
  all.push(each);
}
console.log(JSON.stringify(all));
`;
