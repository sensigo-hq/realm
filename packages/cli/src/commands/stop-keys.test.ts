// stop-keys.test.ts — Ctrl+C and Ctrl+D while no question is open (`realm workflow run`), and a
// stop that cuts a cleanup (`realm agent`). Each case drives the BUILT CLI in a real terminal, in a
// fresh home. Every wait is for text on the screen. A slow step takes 6 seconds, so "stopped at
// once" is told from "waited for the step" by a bound of 4 seconds.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const PROVIDER_BASE = pathToFileURL(
  fileURLToPath(new URL('../../dist/agent/providers/llm-provider.js', import.meta.url)),
).href;
const AT_ONCE_MS = 4000;

/**
 * The terminal: runs `cmd` in a pseudo-terminal and follows `actions` — `wait` for text after the
 * last one waited for, `send` keys, `spawn` another command beside it. As under a shell, the command
 * is a job of its own and the terminal's leader stays: were the command the leader, its end would
 * hang the terminal up and kill what it started, whatever it signalled. Prints the screen, the exit
 * code (negative: the signal), the time from the last keys to the end, and whether a program a step
 * said it started is still running, as JSON.
 */
const TERMINAL = `import json, os, pty, re, select, signal, subprocess, sys, time
spec = json.loads(sys.argv[1])
ended, report = os.pipe()
pid, fd = pty.fork()
if pid == 0:
    signal.signal(signal.SIGTTOU, signal.SIG_IGN)
    job = os.fork()
    if job == 0:
        os.setpgid(0, 0)
        os.tcsetpgrp(0, os.getpid())
        signal.signal(signal.SIGTTOU, signal.SIG_DFL)
        os.chdir(spec['cwd'])
        os.execvp(spec['cmd'][0], spec['cmd'])
    _, st = os.waitpid(job, 0)
    os.write(report, str(st).encode())
    time.sleep(120)
    os._exit(0)
os.close(report)
buf = b''
seen = 0
sent = None
status = None
others = []
end = time.monotonic() + 60
def pump():
    global buf, status
    r, _, _ = select.select([fd], [], [], 0.05)
    if r:
        try: data = os.read(fd, 65536)
        except OSError: data = b''
        buf += data
    if status is None and select.select([ended], [], [], 0)[0]:
        status = (int(os.read(ended, 64)), time.monotonic())
missed = None
for kind, value in spec['actions']:
    if kind == 'send':
        os.write(fd, value.encode()); sent = time.monotonic()
    elif kind == 'spawn':
        run = re.search(rb'Run ID: (\\S+)', buf).group(1).decode()
        others.append(subprocess.Popen([a.replace('{run}', run) for a in value], cwd=spec['cwd'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    else:
        while value.encode() not in buf[seen:]:
            if status is not None or time.monotonic() > end: missed = value; break
            pump()
        if missed: break
        seen = buf.index(value.encode(), seen) + len(value.encode())
while status is None and time.monotonic() < end:
    pump()
for _ in range(10): pump()
def running(program):
    try: return open('/proc/%s/stat' % program).read().rsplit(') ', 1)[1][0] != 'Z'
    except OSError: return False
program = re.search(rb'program (\\d+) running', buf)
alive = None
if program:
    number = int(program.group(1))
    until = time.monotonic() + 2
    while running(number) and time.monotonic() < until: time.sleep(0.02)
    alive = running(number)
    if alive: os.kill(number, signal.SIGKILL)
os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
for other in others: other.kill(); other.wait()
print(json.dumps({
    'screen': buf.decode('utf-8', 'replace').replace('\\r', ''),
    'code': os.waitstatus_to_exitcode(status[0]) if status else None,
    'ms': int((status[1] - sent) * 1000) if status and sent else None,
    'missed': missed,
    'alive': alive,
}))
`;

const HANDLERS = `import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// Slow the first time only, so that the command which finishes the work is quick.
const slow = (name, before) => ({ id: name, execute: async () => {
  const mark = join(process.env.STOP_MARKS, name);
  if (!existsSync(mark)) {
    writeFileSync(mark, '');
    before?.();
    console.log(name + ' started');
    await new Promise((resolve) => setTimeout(resolve, 6000));
  }
  return { data: { ok: true } };
} });
const quick = { id: 'quick', execute: async () => ({ data: { ok: true } }) };
// A program the step starts, as a deploy script would be.
const startProgram = () => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  console.log('program ' + child.pid + ' running');
};
export default { handlers: { quick, slow_tidy: slow('slow_tidy'), slow_work: slow('slow_work', startProgram) } };
`;

const PROVIDER = `import { LlmProvider } from '${PROVIDER_BASE}';
export default new (class extends LlmProvider {
  async callStep() { return { answer: 'yes' }; }
})();
`;

const gate = (extra: string): string[] => [
  '  approve:',
  '    description: Decide.',
  '    execution: auto',
  '    handler: quick',
  '    trust: human_confirmed',
  `    gate: { ${extra}choices: [ship, hold] }`,
];
const cleanup = [
  '  tidy:',
  '    description: Clean.',
  '    execution: finalizer',
  '    on_outcome: always',
  '    handler: slow_tidy',
  '    timeout_seconds: 8',
  '  notify:',
  '    description: Tell.',
  '    execution: finalizer',
  '    on_outcome: always',
  '    handler: quick',
];
const WORKFLOWS: Record<string, string[]> = {
  answered: [...gate(''), ...cleanup],
  expired: [...gate('timeout_seconds: 2, on_expiry: abort, '), ...cleanup],
  ordinary: [
    '  work:',
    '    description: Work.',
    '    execution: auto',
    '    handler: slow_work',
    ...gate(''),
    '    depends_on: [work]',
  ],
  agent: [
    '  ask:',
    '    description: Ask.',
    '    execution: agent',
    '    input_schema: { type: object, properties: { answer: { type: string } } }',
    ...cleanup,
  ],
};

let root: string;
let terminalScript: string;
let homes = 0;

interface Place {
  cwd: string;
  env: NodeJS.ProcessEnv;
}
/** A fresh home with nothing registered, and the workflow's folder. */
function place(name: string): Place {
  const at = join(root, `${name}-${++homes}`);
  const cwd = join(at, 'wf');
  mkdirSync(join(at, 'marks'), { recursive: true });
  mkdirSync(cwd);
  writeFileSync(
    join(cwd, 'workflow.yaml'),
    [
      `id: stop-${name}`,
      `name: stop ${name}`,
      'version: 1',
      'extensions: ./handlers.mjs',
      'steps:',
      ...WORKFLOWS[name]!,
      '',
    ].join('\n'),
  );
  writeFileSync(join(cwd, 'handlers.mjs'), HANDLERS);
  writeFileSync(join(cwd, 'provider.mjs'), PROVIDER);
  return { cwd, env: { ...process.env, HOME: at, STOP_MARKS: join(at, 'marks') } };
}

interface Seen {
  screen: string;
  code: number | null;
  ms: number | null;
  missed: string | null;
  alive: boolean | null;
  run: string;
}
type Action = ['wait', string] | ['send', string] | ['spawn', string[]];
function terminal(p: Place, args: string[], actions: Action[]): Seen {
  const spec = { cwd: p.cwd, cmd: [process.execPath, CLI, ...args], actions };
  const done = spawnSync('python3', [terminalScript, JSON.stringify(spec)], {
    env: p.env,
    encoding: 'utf8',
    timeout: 90_000,
  });
  const seen = JSON.parse(done.stdout) as Seen;
  expect(seen.missed, `text never shown; screen:\n${seen.screen}`).toBeNull();
  return { ...seen, run: /Run ID: (\S+)/.exec(seen.screen)?.[1] ?? '' };
}
const run = (p: Place, actions: Action[]): Seen =>
  terminal(p, ['workflow', 'run', './workflow.yaml'], actions);

/** Runs a `realm …` command as printed, in the workflow's folder. */
function realm(p: Place, command: string): { code: number | null; out: string } {
  const done = spawnSync(process.execPath, [CLI, ...command.split(' ').slice(1)], {
    cwd: p.cwd,
    env: p.env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { code: done.status, out: done.stdout + done.stderr };
}
/** The command after a label of the stop lines (`First:     `, `Free it:   `, …). */
function printed(screen: string, label: string): string {
  const line = screen.split('\n').find((l) => l.startsWith(`  ${label}:`)) ?? '';
  return line.slice(line.indexOf('realm '));
}
const stopBlock = (screen: string): string => screen.slice(screen.indexOf('Stopped —')).trimEnd();
const STAMP = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'realm-stop-keys-'));
  terminalScript = join(root, 'terminal.py');
  writeFileSync(terminalScript, TERMINAL);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The cleanup lines, then the printed commands run after the printed time finish the cleanup. */
async function expectCutCleanupAndFinish(p: Place, seen: Seen, phase: string): Promise<void> {
  // Break: no handler for the key (the command waits for the step, or says other lines).
  expect(seen.ms, `ms to the end; screen:\n${seen.screen}`).toBeLessThan(AT_ONCE_MS);
  // Break: the stop goes elsewhere than the process group, or the command exits by itself.
  expect(seen.code, seen.screen).toBe(-2);
  // Break: any of the lines, `First:` above all.
  expect(stopBlock(seen.screen)).toMatch(
    new RegExp(
      [
        `^Stopped — detached from run '${seen.run}' \\(phase: ${phase}\\)\\. The run is saved\\.`,
        `(  Ended: [^\\n]*\n)?  Cleanup not finished: 'tidy' was running and may have done part of its work\\. Not started: 'notify'\\.`,
        `  First:     realm workflow register \\./workflow\\.yaml`,
        `  Clean up:  after ${STAMP}: realm run drain ${seen.run} --force`,
        `  Inspect:   realm run inspect ${seen.run}$`,
      ].join('\n'),
    ),
  );
  const first = realm(p, printed(seen.screen, 'First'));
  expect(first.code, first.out).toBe(0);
  const until = Date.parse(new RegExp(`after (${STAMP}):`).exec(seen.screen)![1]!);
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, until - Date.now()) + 500));
  const drain = realm(p, printed(seen.screen, 'Clean up').replace(/^.*?: (?=realm)/, ''));
  expect(drain.code, drain.out).toBe(0);
  const bundle = join(p.cwd, 'bundle.json');
  expect(realm(p, `realm run export ${seen.run} --out bundle.json`).code).toBe(0);
  const record = JSON.parse(readFileSync(bundle, 'utf8')) as {
    run: { finalizer_ledger: Record<string, { status: string }> };
  };
  const ledger = record.run.finalizer_ledger;
  // Break: a printed command that does not finish the work.
  expect([ledger['tidy']!.status, ledger['notify']!.status]).toEqual(['completed', 'completed']);
}

describe.skipIf(process.platform === 'win32')('a stop with no question open', () => {
  it('Ctrl+C during the cleanup after an answer says what is left, and the commands finish it', async () => {
    const p = place('answered');
    const seen = run(p, [
      ['wait', 'Mock output'],
      ['send', '\r'],
      ['wait', 'Choice ['],
      ['send', 'ship\r'],
      ['wait', 'slow_tidy started'],
      ['send', '\x03'],
    ]);
    await expectCutCleanupAndFinish(p, seen, 'completed');
  }, 90_000);

  // Break: the timer's cleanup is not counted as this command's own call.
  it("Ctrl+C during the cleanup after the question's time ran out says the same", async () => {
    const p = place('expired');
    const seen = run(p, [
      ['wait', 'Mock output'],
      ['send', '\r'],
      ['wait', 'slow_tidy started'],
      ['send', '\x03'],
    ]);
    await expectCutCleanupAndFinish(p, seen, '[a-z_]+');
  }, 90_000);

  it.each([
    // Break: only the command's own process is signalled (the program lives on).
    ['Ctrl+C', '\x03', -2],
    // Break: only Ctrl+C is handled (a crash at the next question).
    ['Ctrl+D', '\x04', 1],
  ])(
    '%s during an ordinary step stops the step and its program, and the commands carry the run on',
    async (_name, key, code) => {
      const p = place('ordinary');
      const seen = run(p, [
        ['wait', 'Mock output'],
        ['send', '\r'],
        ['wait', 'slow_work started'],
        ['send', key],
      ]);
      expect(seen.ms, `ms to the end; screen:\n${seen.screen}`).toBeLessThan(AT_ONCE_MS);
      expect(seen.code, seen.screen).toBe(code);
      expect(stopBlock(seen.screen)).toMatch(
        new RegExp(
          [
            `^Stopped — detached from run '${seen.run}' at step 'work' \\(phase: running\\)\\. The run is saved\\.`,
            `  Cut off:   'work' was running and may have done part of its work\\. Realm keeps it marked as running until you free it\\.`,
            `  First:     realm workflow register \\./workflow\\.yaml`,
            `  Free it:   realm run reclaim ${seen.run} --step work --claimed-at ${STAMP} --force`,
            `  Then:      realm run advance ${seen.run}`,
            `  Inspect:   realm run inspect ${seen.run}$`,
          ].join('\n'),
        ),
      );
      // Break: the program the step started is left running.
      expect(seen.alive, 'the program the step started is still running').toBe(false);
      for (const label of ['First', 'Free it', 'Then']) {
        const done = realm(p, printed(seen.screen, label));
        expect(done.code, `${label}: ${done.out}`).toBe(0);
      }
      const after = realm(p, `realm run inspect ${seen.run}`).out;
      // Break: the printed commands do not carry the run to its next question.
      expect(after).toContain('gate_waiting');
    },
    60_000,
  );

  // Break: the keyboard is released between questions, so the terminal keeps the early text.
  it('text typed before a question appears does not answer it', () => {
    const seen = run(place('ordinary'), [
      ['wait', 'Mock output'],
      ['send', '\r'],
      ['wait', 'slow_work started'],
      ['send', 'ship\r'],
      ['wait', 'Choice ['],
      ['send', '\x03'],
    ]);
    expect(seen.screen).toContain('Prompt cancelled — detached from run');
    expect(seen.code, seen.screen).toBe(1);
  }, 60_000);

  it('realm agent: Ctrl+C during the cleanup after its AI step ends it at once with the cleanup lines', async () => {
    const p = place('agent');
    const seen = terminal(
      p,
      ['agent', '--workflow', './workflow.yaml', '--provider-module', './provider.mjs'],
      [
        ['wait', 'slow_tidy started'],
        ['send', '\x03'],
      ],
    );
    // Breaks: the 5-second wait for a save already in the record (`ms`); no lines (the block).
    await expectCutCleanupAndFinish(p, seen, 'completed');
  }, 90_000);

  // Break: the step is judged by the record alone.
  it('a step another program runs is not said to be cut, and no command to free it is offered', () => {
    const p = place('ordinary');
    expect(realm(p, 'realm workflow register ./workflow.yaml').code).toBe(0);
    const seen = run(p, [
      ['wait', 'Mock output'],
      ['spawn', [process.execPath, CLI, 'run', 'advance', '{run}']],
      ['wait', 'to 60s'],
      ['send', '\x03'],
    ]);
    const block = stopBlock(seen.screen);
    expect(seen.code, seen.screen).toBe(-2);
    expect(block).toContain(
      `Go on:     once 'work' is no longer in flight, realm run advance ${seen.run}`,
    );
    expect([block.includes('Cut off'), block.includes('reclaim')], block).toEqual([false, false]);
  }, 60_000);

  // Break: another headline or line at a question.
  it('Ctrl+C at a question prints what it printed before, and exits 1', () => {
    const p = place('answered');
    expect(realm(p, 'realm workflow register ./workflow.yaml').code).toBe(0);
    const seen = run(p, [
      ['wait', 'Mock output'],
      ['send', '\r'],
      ['wait', 'Choice ['],
      ['send', '\x03'],
    ]);
    const gateId = /gate_id: (\S+)/.exec(seen.screen)![1]!;
    const after = seen.screen.slice(seen.screen.indexOf('Prompt cancelled')).trimEnd();
    expect(after).toBe(
      [
        `Prompt cancelled — detached from run '${seen.run}' at step 'approve' (phase: gate_waiting). The run is saved.`,
        `  Respond:   realm run respond ${seen.run} --gate ${gateId} --choice <one of: ship, hold>`,
        `  Inspect:   realm run inspect ${seen.run}`,
      ].join('\n'),
    );
    expect(seen.code).toBe(1);
  }, 60_000);
});
