// remembered-drivers-g3u1bii.test.ts — gap 3, unit 1b-ii, check 8 (realm workflow run and realm run
// respond): the line each prints for an entry that remembered nothing (Words 3). `realm workflow
// run` prints it on the stream of its `✓` lines, after the lines of the call that wrote the entry;
// `realm run respond` after its `Responded:` line.
//
// In-process through the real command, with `node:readline/promises` mocked (the #447 harness).
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = vi.hoisted(() => ({ question: vi.fn(), close: vi.fn() }));
vi.mock('node:readline/promises', () => ({
  createInterface: vi.fn(() => ({ question: mocks.question, close: mocks.close })),
}));

import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  ExtensionRegistry,
  advanceRun,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { runCommand } from './run.js';
import { respondToGate } from './respond.js';
import { clearProjectExtensionsCache } from '../extensions/load-project-extensions.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const LINE = "Step 'writer' remembered nothing in 'customer': its key 'id' was not there.";

describe('gap 3 (1b-ii), check 8 — realm workflow run', () => {
  let h: TempHome & { readonly root: string };
  let dir: string;
  let savedHome: string | undefined;
  let savedTTY: boolean | undefined;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    clearProjectExtensionsCache();
    h = await makeTempHome();
    dir = mkdtempSync(join(tmpdir(), 'realm-g3u1bii-run-'));
    savedHome = process.env['HOME'];
    process.env['HOME'] = h.root;
    savedTTY = process.stdin.isTTY;
    process.stdin.isTTY = true;
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((): never => {
      throw new Error('process.exit');
    }) as never);
  });
  afterEach(async () => {
    if (savedTTY === undefined) delete (process.stdin as { isTTY?: boolean }).isTTY;
    else process.stdin.isTTY = savedTTY;
    if (savedHome === undefined) delete process.env['HOME'];
    else process.env['HOME'] = savedHome;
    await h.cleanup();
    rmSync(dir, { recursive: true, force: true });
    mocks.question.mockReset();
    vi.restoreAllMocks();
  });

  it('a handler writer chained after a typed step: its line prints after the typed step’s ✓ line', async () => {
    mocks.question.mockResolvedValue('');
    const ext = join(dir, 'ext.mjs');
    writeFileSync(
      ext,
      "export default { handlers: { w: { id: 'w', async execute() { return { data: { ok: true } }; } } } };\n",
      'utf8',
    );
    writeFileSync(
      join(dir, 'workflow.yaml'),
      [
        'id: g3u1bii-run',
        'name: g3u1bii-run',
        'version: 1',
        'steps:',
        '  ask:',
        '    description: Ask.',
        '    execution: agent',
        '    depends_on: []',
        '  writer:',
        '    description: Writer.',
        '    execution: auto',
        '    depends_on: [ask]',
        '    handler: w',
        '    remember:',
        '      as: customer',
        '      key:',
        '        id: context.resources.writer.id',
        '      keep_days: 30',
        '',
      ].join('\n'),
      'utf8',
    );
    let code = 0;
    try {
      await runCommand.parseAsync([join(dir, 'workflow.yaml'), '--extensions-module', ext], {
        from: 'user',
      });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== 'process.exit') throw err;
      code = Number(exitSpy.mock.calls[0]?.[0]);
    }
    const logged: string[] = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const done = logged.findIndex((l) => l.startsWith('  ✓ →'));
    const at = logged.map((l, i) => [i, l] as const).filter(([, l]) => l.includes('remembered'));
    // (a) red when the line prints only for the named step's entry (a chained writer gets none), or
    //     before the ✓ line; (b) prints the exit code, the line and where it is.
    expect({
      code,
      lines: at.map(([, l]) => l),
      afterDone: at.every(([i]) => done !== -1 && i > done),
    }).toEqual({ code: 0, lines: [`  ${LINE}\n`], afterDone: true });
  });
});

describe('gap 3 (1b-ii), check 8 — realm run respond', () => {
  it('a gated writer whose answer remembered nothing: the line after Responded:', async () => {
    const h = await makeTempHome();
    try {
      const def = {
        id: 'g3u1bii-respond',
        name: 'g3u1bii-respond',
        version: 1,
        schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
        steps: {
          writer: {
            description: 'W.',
            execution: 'auto',
            handler: 'w',
            trust: 'human_confirmed',
            depends_on: [],
            gate: { choices: ['approve', 'reject'] },
            remember: { as: 'customer', key: { id: 'run.params.id' }, keep_days: 30 },
          },
        },
      } as unknown as WorkflowDefinition;
      await h.home.workflowStore.register(def);
      const registry = new ExtensionRegistry();
      registry.register('handler', 'w', { id: 'w', execute: async () => ({ data: { ok: true } }) });
      const { record } = await h.home.runStore.create({
        workflowId: def.id,
        workflowVersion: 1,
        params: {},
      });
      await advanceRun(h.home.runStore, def, { runId: record.id, registry });
      const gate = (await h.home.runStore.get(record.id)).record.pending_gate!.gate_id;
      const out = await respondToGate(
        record.id,
        { gate, choice: 'approve' },
        h.home.runStore,
        h.home.workflowStore,
        registry,
      );
      const lines = out.lastLine.split('\n');
      // (a) red when respond prints no line for the answer it recorded, or prints it elsewhere;
      //     (b) prints the command's last lines.
      expect({ first: lines[0]!.startsWith('Responded: '), second: lines[1] }).toEqual({
        first: true,
        second: LINE,
      });
    } finally {
      await h.cleanup();
    }
  });
});
