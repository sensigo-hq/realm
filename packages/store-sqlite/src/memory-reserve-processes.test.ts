// memory-reserve-processes.test.ts — gap 3 (memory across runs), the reservation, check 1's second
// half: two real programs on one home ask for the same customers at the same moment. The real case:
// Maria writes twice, and `realm listen` and `realm agent` each drive one of her two runs. Each key
// must go to exactly one of the two, and the other must be told which run holds it. The laws every
// store is held to are the store kit's (`MEMORY_RESERVED_BY_ONE_RUN`); one process cannot show this.
//
// Each program is a separate process on the built `dist` (turbo's test task builds this package
// first), with its own connection. Both open the home and are then given one moment to start at. Each
// asks for customer number n at that moment plus n times 5 ms, so the two ask for each at once:
// without it one runs ahead, and a store that looks too early lost only 2 of 300.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { memoryKeyHashOf, type MemoryReserveAnswer } from '@sensigo/realm';
import { afterEach, describe, expect, it } from 'vitest';
import { openRealmHome } from './index.js';

const DIST = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js'),
).href;
const KEYS = Array.from({ length: 300 }, (_, i) =>
  memoryKeyHashOf({ customer_email: `customer-${i}@example.test` }),
);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** One program: says `ready`, reads the moment to start at, asks for every key, prints the answers. */
const PROGRAM = `
import { openRealmHome } from ${JSON.stringify(DIST)};
const { home, run_id, keys } = JSON.parse(process.env.ASK);
const h = await openRealmHome({ home });
process.stdout.write('ready\\n');
const start = await new Promise((go) => process.stdin.once('data', (d) => go(Number(d))));
const answers = [];
for (const [n, key_hash] of keys.entries()) {
  while (Date.now() < start + n * 5);
  const now = new Date();
  answers.push(await h.runStore.memory.reserve({
    workflow_id: 'support', asked_by: 'support', memory: 'offers', key_hash, run_id,
    saving_steps: ['send'], now,
    since: new Date(now.getTime() - 86400000), until: new Date(now.getTime() + 86400000),
  }));
}
h.close();
process.stdout.write(JSON.stringify(answers));
process.exit(0);
`;

function startProgram(home: string, run_id: string) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', PROGRAM], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env['PATH'] ?? '', ASK: JSON.stringify({ home, run_id, keys: KEYS }) },
    timeout: 60_000,
  });
  let out = '';
  let err = '';
  let isReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => (isReady = resolve));
  child.stdout.on('data', (d: Buffer) => {
    out += d.toString();
    if (out.startsWith('ready\n')) isReady();
  });
  child.stderr.on('data', (d: Buffer) => (err += d.toString()));
  const answers = new Promise<MemoryReserveAnswer[]>((resolve, reject) => {
    child.on('close', (status, signal) => {
      if (status === 0) resolve(JSON.parse(out.slice('ready\n'.length)) as MemoryReserveAnswer[]);
      else reject(new Error(`a program ended with ${status ?? signal}: ${err.slice(0, 500)}`));
    });
  });
  return {
    ready: Promise.race([ready, answers]),
    go: (start: number) => child.stdin.write(`${start}\n`),
    answers,
  };
}

describe('the reservation: two programs on one home', () => {
  it('300 customers asked for by both at once: each goes to exactly one, and the other is told which run holds it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'realm-reserve-'));
    dirs.push(home);
    const h = await openRealmHome({ home });
    const newRun = async () =>
      (await h.runStore.create({ workflowId: 'support', workflowVersion: 1, params: {} })).record
        .id;
    const runs = [await newRun(), await newRun()];
    h.close();
    const programs = runs.map((run) => startProgram(home, run));
    await Promise.all(programs.map((p) => p.ready));
    const start = Date.now() + 200;
    for (const p of programs) p.go(start);
    const [one, two] = await Promise.all(programs.map((p) => p.answers));
    const told = (answer: MemoryReserveAnswer | undefined, holder: string | undefined) =>
      answer?.outcome === 'waiting' && answer.run_id === holder;
    const count = { one_holder: 0, both: 0, other: 0 };
    KEYS.forEach((_, i) => {
      const [a, b] = [one![i], two![i]];
      if (a?.outcome === 'reserved' && b?.outcome === 'reserved') count.both += 1;
      else if (a?.outcome === 'reserved' && told(b, runs[0])) count.one_holder += 1;
      else if (b?.outcome === 'reserved' && told(a, runs[1])) count.one_holder += 1;
      else count.other += 1;
    });
    // (a) red when the store looks at what is held before its write transaction instead of inside it;
    //     (b) prints how many customers went to one program, to both, or neither.
    expect(count).toEqual({ one_holder: KEYS.length, both: 0, other: 0 });
  }, 90_000);
});
