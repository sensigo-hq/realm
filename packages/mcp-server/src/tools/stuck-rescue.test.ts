// stuck-rescue.test.ts — a run that cannot go on because its workflow has a mistake, over MCP: the
// reply names the command a person runs once the workflow is corrected, and after it the app's
// advance_run brings the run to its end. A real MCP client, and the built `realm` for the command.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ExtensionRegistry, loadWorkflowFromString } from '@sensigo/realm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createRealmMcpServer } from '../server.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '../../../cli/dist/index.js');
let h: TempHome;
beforeEach(async () => {
  h = await makeTempHome();
});
afterEach(() => h.cleanup());

it.each([
  [
    'an input_schema that refuses what its input_map builds',
    (right: boolean) =>
      `    handler: pay\n    input_map: { amount: run.params.amount }\n    input_schema:\n      type: object\n      properties:\n        amount: { type: ${right ? 'number' : 'string'} }\n`,
  ],
  ['the wrong handler', (right: boolean) => `    handler: ${right ? 'pay' : 'pya'}\n`],
])(
  'check 2: %s: the reply names the move, a person runs it, and advance_run ends the run',
  async (_mistake, step) => {
    const register = (right: boolean) =>
      h.stores.workflowStore.register(
        loadWorkflowFromString(
          `id: refund\nname: refund\nversion: 1\nsteps:\n  pay:\n    description: Pay Maria.\n    execution: auto\n${step(right)}`,
        ),
      );
    const registry = new ExtensionRegistry();
    registry.register('handler', 'pay', {
      id: 'pay',
      execute: async () => ({ data: { paid: true } }),
    });
    const server = createRealmMcpServer({ ...h.stores, registry });
    const [mine, theirs] = InMemoryTransport.createLinkedPair();
    const app = new Client({ name: 'stuck-rescue', version: '0' });
    await Promise.all([server.connect(theirs), app.connect(mine)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const reply = await app.callTool({ name, arguments: args });
      return JSON.parse((reply.content as Array<{ text: string }>)[0]!.text) as {
        run_id: string;
        context_hint: string;
      };
    };

    await register(false);
    const started = await call('start_run', { workflow_id: 'refund', params: { amount: 50 } });
    const command = /have someone run `(realm run move [^`]+)`/.exec(started.context_hint)?.[1];
    await register(true);
    // (1) red when the reply says to correct and register only, or names another command; (2)
    // prints the command it named.
    expect(command).toBe(`realm run move ${started.run_id} --force`);

    const person = spawnSync(process.execPath, [CLI, ...command!.split(' ').slice(1)], {
      env: { PATH: process.env['PATH'] ?? '', HOME: h.root, NO_COLOR: '1' },
      encoding: 'utf8',
    });
    await call('advance_run', { run_id: started.run_id });
    // (1) red when the command as printed does not bring the run to the corrected workflow; (2)
    // prints its exit code and the run's phase.
    expect({
      exit: person.status,
      phase: (await h.stores.runStore.get(started.run_id)).record.run_phase,
    }).toEqual({ exit: 0, phase: 'completed' });
  },
  30_000,
);
