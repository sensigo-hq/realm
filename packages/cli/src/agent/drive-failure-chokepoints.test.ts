// drive-failure-chokepoints.test.ts — the four places a failed drive gets written down (#401).
//
// Chokepoint (3) is the one that mattered most in review: a run created, then dying in MCP init
// before any step ran, used to leave a record that looked perfectly healthy for 24 hours. Nothing
// in the suite pinned those throws, so the cells below ARE the contract — including the re-throw,
// which `runAgent`'s callers depend on.
import { describe, it, expect, vi } from 'vitest';
import { InMemoryStore, createLeaseDouble } from '@sensigo/realm-testing';
import { ExtensionRegistry, classifyRunHealth } from '@sensigo/realm';
import type { WorkflowDefinition, RunRecord } from '@sensigo/realm';
import { runAgent } from './run-agent.js';
import { inspectRun } from '../commands/inspect.js';
import { agentCommand } from '../commands/agent.js';
import { LlmProvider, ToolCapableLlmProvider } from './providers/llm-provider.js';
import type { AgentDeps } from './run-agent.js';
import { driveCreate, type LlmClock, type WireCounters } from './providers/agent-utils.js';
import { snap, scanning } from '../test-support/snapshot-double.js';
import { writtenSnapshot } from '@sensigo/realm';
import { runsOf } from '../test-support/temp-home.js';

/**
 * Extends the real base class rather than shaping an object literal: the base supplies
 * `capabilities()` and the rest of the contract, and a hand-rolled double silently misses them.
 */
class TestProvider extends LlmProvider {
  readonly calls = { value: 0 };
  constructor(private readonly behaviour: unknown = { summary: 'ok' }) {
    super();
  }
  async callStep(): Promise<Record<string, unknown>> {
    this.calls.value++;
    if (this.behaviour instanceof Error) throw this.behaviour;
    return this.behaviour as Record<string, unknown>;
  }
}

function makeDeps(over: Partial<AgentDeps> = {}): AgentDeps {
  return {
    store: new InMemoryStore({ leases: createLeaseDouble() }),
    workflowStore: {
      register: async () => {},
      get: async () => {
        throw new Error('not registered');
      },
      list: async () => [],
    },
    provider: new TestProvider(),
    registry: new ExtensionRegistry(),
    ...over,
  } as unknown as AgentDeps;
}

/** A workflow whose step references a server the workflow never declares. */
const UNDECLARED_SERVER_WF = {
  id: 'undeclared-wf',
  name: 'Undeclared',
  version: 1,
  schema_version: 1,
  mcp_servers: [{ id: 'declared', transport: 'stdio', command: 'node', args: [] }],
  steps: {
    ask: {
      description: 'Ask',
      execution: 'agent',
      depends_on: [],
      tools: ['ghost:do_thing'],
      input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
    },
  },
} as unknown as WorkflowDefinition;

async function onlyRun(store: InMemoryStore): Promise<RunRecord> {
  const runs = (await runsOf(store)).map((s) => s.record);
  return (await store.get(runs[0]!.id)).record;
}

describe('#401 chokepoint (3) — the last-resort catch', () => {
  it('3a — an undeclared-server reference RE-THROWS and still records the failure', async () => {
    // The class-killer. Built with an inline definition because the loader refuses this shape at
    // load time since #390 — which is exactly why the throw survives only on this path.
    //
    // The placement mutant (narrowing the try to the `while` loop) reds this cell: the MCP-init
    // throw happens before the loop is ever entered.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({ store });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(runAgent(deps, { definition: UNDECLARED_SERVER_WF, params: {} })).rejects.toThrow(
      "references unknown MCP server 'ghost'",
    );

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    const entry = run.drive_failures!.entries[0]!;
    expect(entry.error_class).toBe('other');
    // '' is EXPECTED here: nothing had been selected yet when this threw.
    expect(entry.step).toBe('');
    expect(entry.message).toContain('unknown MCP server');
    vi.restoreAllMocks();
  });

  it('3b — a tool-declaring workflow on a non-tool-capable provider re-throws AND records', async () => {
    // Nothing else in the suite pins this throw, so this cell is its whole contract.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const wf = {
      ...UNDECLARED_SERVER_WF,
      id: 'tool-incapable-wf',
      steps: {
        ask: {
          ...(UNDECLARED_SERVER_WF.steps['ask'] as unknown as Record<string, unknown>),
          tools: ['declared:do_thing'],
        },
      },
    } as unknown as WorkflowDefinition;
    const deps = makeDeps({
      store,
      mcpClientFactory: () =>
        ({
          connect: async () => {},
          disconnect: async () => {},
          getTools: async () => [],
        }) as never,
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(runAgent(deps, { definition: wf, params: {} })).rejects.toThrow(
      'does not support tool calling',
    );

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    expect(run.drive_failures!.entries[0]!.step).toBe('');
    vi.restoreAllMocks();
  });
});

describe('#401 chokepoint (2) — the LLM call', () => {
  it('records the failure with the STEP name, and returns failed without retrying', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const provider = new TestProvider(new Error('provider exploded'));
    const deps = makeDeps({ store, provider });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const wf = {
      id: 'simple-wf',
      name: 'Simple',
      version: 1,
      schema_version: 1,
      steps: {
        classify: {
          description: 'Classify',
          execution: 'agent',
          depends_on: [],
          input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
        },
      },
    } as unknown as WorkflowDefinition;

    const result = await runAgent(deps, { definition: wf, params: {} });
    expect(result).toBe('failed');
    expect(provider.calls.value).toBe(1);

    const run = await onlyRun(store);
    const entry = run.drive_failures!.entries[0]!;
    expect(entry.step).toBe('classify');
    expect(entry.message).toContain('provider exploded');
    expect(entry.provider.length).toBeGreaterThan(0);
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #600 PR 1a (D9) — money already spent survives a drive that threw
//
// A drive can burn two billed requests and still end up recorded as though nothing had ever been
// sent: chokepoint (2) mints a DriveFailureRecord from whatever the provider attached to the
// thrown error, and before this PR nothing in that path carried `usage` at all. This drives the
// REAL production path (run-agent's chokepoint, buildEntry, pickPayload, the persisted RunRecord,
// and inspect's render) with a provider double that attaches `driveCall.usage` the exact way every
// in-repo provider now does — proving the plumbing, not a hand-built fixture.
// =================================================================================================
describe('#401 chokepoint (2) — issue #600 PR 1a (D9): usage on a thrown drive survives to inspect', () => {
  it('two billed requests, then a throw — the usage the provider reported reaches the persisted record and the operator screen', async () => {
    const billedThenThrown = Object.assign(
      new Error('Anthropic returned non-JSON content after retry'),
      {
        driveCall: {
          usage: [
            {
              request_index: 0,
              request_start: '2026-01-01T00:00:00.000Z',
              prompt_tokens: 1200,
              output_tokens: 30,
            },
            {
              request_index: 1,
              request_start: '2026-01-01T00:00:02.000Z',
              prompt_tokens: 1210,
              output_tokens: 25,
            },
          ],
        },
      },
    );
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const provider = new TestProvider(billedThenThrown);
    const deps = makeDeps({ store, provider });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const wf = {
      id: 'usage-wf',
      name: 'Usage',
      version: 1,
      schema_version: 1,
      steps: {
        classify: {
          description: 'Classify',
          execution: 'agent',
          depends_on: [],
          input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
        },
      },
    } as unknown as WorkflowDefinition;

    const result = await runAgent(deps, { definition: wf, params: {} });
    expect(result).toBe('failed');

    const run = await onlyRun(store);
    const entry = run.drive_failures!.entries[0]!;
    // Persisted as the provider reported it — buildEntry's array-typed pick, not a reshaping — with
    // one addition: the identity realm mints for each request where the thrown usage enters its
    // records (#715 (R), D6-28). (a) red when `buildEntry` does not mint; (b) prints the stored
    // usage (counts, times and the ids).
    expect(entry.usage).toEqual(
      billedThenThrown.driveCall.usage.map((r) => ({
        ...r,
        request_in_call: billedThenThrown.driveCall.usage.indexOf(r),
        request_id: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ),
      })),
    );

    const out = await inspectRun(
      run.id,
      { get: async () => snap(run), scan: scanning(() => [run]) } as never,
      {
        get: async () => {
          throw new Error('not registered');
        },
        register: async () => {},
        list: async () => [],
      } as never,
    );
    // First request's prompt size, output tokens SUMMED across both billed requests — the money
    // an operator staring at a failed run needs, on the same screen as the error.
    expect(out).toContain('2 requests billed before the throw');
    // SUMMED, not sampled: this line answers a cost question ("billed before the throw") and a retry
    // re-sends the prompt, so 1200 + 1210 is what was charged.
    expect(out).toContain('2410 prompt tokens');
    expect(out).toContain('55 output tokens');
    vi.restoreAllMocks();
  });

  it('a throw with NO driveCall at all discloses nothing about usage — absent, not a fabricated zero', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const provider = new TestProvider(new Error('connection reset'));
    const deps = makeDeps({ store, provider });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const wf = {
      id: 'no-usage-wf',
      name: 'NoUsage',
      version: 1,
      schema_version: 1,
      steps: {
        classify: {
          description: 'Classify',
          execution: 'agent',
          depends_on: [],
          input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
        },
      },
    } as unknown as WorkflowDefinition;

    await runAgent(deps, { definition: wf, params: {} });
    const run = await onlyRun(store);
    expect(run.drive_failures!.entries[0]!.usage).toBeUndefined();

    const out = await inspectRun(
      run.id,
      { get: async () => snap(run), scan: scanning(() => [run]) } as never,
      {
        get: async () => {
          throw new Error('not registered');
        },
        register: async () => {},
        list: async () => [],
      } as never,
    );
    expect(out).not.toContain('usage:');
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #401 — cell 3c: chokepoint (3)'s DOWNSTREAM extent
//
// 3a proves the try opens early enough to catch an MCP-init throw. This proves it stays open
// across the drive loop, and that the mint carries the CURRENT step rather than the empty string.
// Mutants: hardcoding `''` at the last-resort mint, or deleting the `currentStepName = stepName`
// assignment at step selection, reds exactly this cell — 3a and 3b both EXPECT `''`, so neither
// would notice.
// =================================================================================================
describe('#401 chokepoint (3) — the mid-loop throw carries the current step', () => {
  it('3c — a store read failing mid-drive records the SELECTED step, never the empty string', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const original = store.get.bind(store);
    const wf = {
      id: 'midloop-wf',
      name: 'Mid Loop',
      version: 1,
      schema_version: 1,
      steps: {
        classify: {
          description: 'Classify',
          execution: 'agent',
          depends_on: [],
          input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
        },
      },
    } as unknown as WorkflowDefinition;

    const { record: created } = await store.create({
      workflowId: 'midloop-wf',
      workflowVersion: 1,
      params: {},
    });

    // Throws once, on the first store read AFTER the drive has selected `classify` — keyed on the
    // selection itself, never on a count of reads (issue #625 PR-2a: the loop top reads more than it
    // did, and the next added read must not move this cell). The drive reads a step's own model
    // clock (`llm_timeout_seconds`) only once that step is selected, after `currentStepName` is set
    // and before its per-attempt version read; nothing at the loop top, and nothing in core, reads
    // it. A non-enumerable getter observes that read without changing the definition anything
    // serializes. The fence's OWN re-read must still succeed (the throw is one-shot), or the entry
    // degrades to the console lostLine and there is nothing to assert.
    let selected = false;
    let thrown = false;
    Object.defineProperty(wf.steps['classify']!, 'llm_timeout_seconds', {
      enumerable: false,
      get() {
        selected = true;
        return undefined;
      },
    });
    store.get = async (id: string) => {
      if (selected && !thrown) {
        thrown = true;
        throw new Error('store read exploded mid-loop');
      }
      return original(id);
    };

    const deps = makeDeps({ store });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      runAgent(deps, { existingRunId: created.id, definition: wf, params: {} }),
    ).rejects.toThrow('store read exploded mid-loop');

    store.get = original;
    const { record: run } = await store.get(created.id);
    expect(run.drive_failures?.entries).toHaveLength(1);
    expect(run.drive_failures!.entries[0]!.step).toBe('classify');
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #401 chokepoint (1) — the TOOLS catch records
//
// Deleting the mint at chokepoint (1) survived the entire suite before this cell. Distinct from
// the tools VALIDATION cell below: this is the catch, that is the disposition table.
// =================================================================================================
class ToolProvider extends ToolCapableLlmProvider {
  // Extends the tool-capable BASE deliberately: `isToolCapable` is an `instanceof` check, not a
  // capability flag, so a hand-shaped object with the right methods is still rejected.
  readonly calls = { value: 0 };
  constructor(
    private readonly behaviour: unknown,
    private readonly toolCalls: unknown[] = [],
  ) {
    super();
  }
  async callStep(): Promise<Record<string, unknown>> {
    return {};
  }
  async callStepWithTools(): Promise<never> {
    this.calls.value++;
    if (this.behaviour instanceof Error) throw this.behaviour;
    return { output: this.behaviour, toolCalls: this.toolCalls } as never;
  }
}

/** An MCP client double that exposes exactly the tools it is given. */
function toolClient(names: string[]) {
  return () =>
    ({
      connect: async () => {},
      disconnect: async () => {},
      getTools: async () =>
        names.map((name) => ({
          name,
          description: name,
          inputSchema: { type: 'object', properties: {} },
        })),
    }) as never;
}

const TOOLS_WF = {
  id: 'tools-wf',
  name: 'Tools WF',
  version: 1,
  schema_version: 1,
  mcp_servers: [{ id: 'srv', transport: 'stdio', command: 'node', args: [] }],
  steps: {
    ask: {
      description: 'Ask',
      execution: 'agent',
      depends_on: [],
      tools: ['srv:op'],
      output_schema: {
        type: 'object',
        properties: { summary: { type: 'string' } },
        required: ['summary'],
      },
    },
  },
} as unknown as WorkflowDefinition;

describe('#401 chokepoint (1) — the tools catch', () => {
  it('a throwing tools call is recorded WITH the step name, and the printed line carries the message', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const errors: string[] = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m));
    });

    const deps = makeDeps({
      store,
      provider: new ToolProvider(new Error('tools call exploded')),
      mcpClientFactory: toolClient(['op']),
    });

    const result = await runAgent(deps, { definition: TOOLS_WF, params: {} });
    expect(result).toBe('failed');

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    expect(run.drive_failures!.entries[0]!.step).toBe('ask');
    expect(run.drive_failures!.entries[0]!.message).toContain('tools call exploded');

    const printed = errors.join('\n');
    expect(printed).toContain("✗ Step 'ask' (tools) failed:");
    expect(printed).toContain('tools call exploded');
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #401 chokepoint (4) — the error-exit disposition table, KEYED ON ERROR CODE
//
// The table's stated mutant — keying the mint on `repairsUsed > 0` instead of on the error code —
// reddened NOTHING before these cells. Every construction that reaches the table with a rejection
// arrives with `repairsUsed === 0`, which is precisely why the mint must not be keyed on it. That
// mutant reds this cell AND every sibling below; never "exactly this one".
// =================================================================================================
function autoHandlerWorkflow(handlerName: string): WorkflowDefinition {
  return {
    id: 'handler-wf',
    name: 'Handler WF',
    version: 1,
    schema_version: 1,
    steps: { enrich: { description: 'Enrich', execution: 'auto', handler: handlerName } },
  } as unknown as WorkflowDefinition;
}

describe('#401 chokepoint (4) — codes that mint NOTHING', () => {
  it('ENGINE_HANDLER_NOT_REGISTERED ⇒ no entry — the capability_block finding owns this', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({ store, registry: new ExtensionRegistry() });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runAgent(deps, { definition: autoHandlerWorkflow('enricher'), params: {} });

    const run = await onlyRun(store);
    // Recoverably blocked, not burned — and NOT double-reported: two findings for one fact is noise.
    expect(run.terminal_state).toBe(false);
    expect(run.drive_failures).toBeUndefined();
    vi.restoreAllMocks();
  });

  it('ENGINE_ADAPTER_NOT_REGISTERED ⇒ no entry, for the same reason', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const wf = {
      id: 'adapter-wf',
      name: 'Adapter WF',
      version: 1,
      schema_version: 1,
      services: { crm: { adapter: 'salesforce', config: {} } },
      steps: {
        push: {
          description: 'Push',
          execution: 'auto',
          uses_service: 'crm',
          service_method: 'create',
          operation: 'lead',
        },
      },
    } as unknown as WorkflowDefinition;
    const deps = makeDeps({ store, registry: new ExtensionRegistry() });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runAgent(deps, { definition: wf, params: {} });

    const run = await onlyRun(store);
    expect(run.terminal_state).toBe(false);
    expect(run.drive_failures).toBeUndefined();
    vi.restoreAllMocks();
  });

  it('EVERY OTHER CODE ⇒ no entry — the step SETTLED, and failed_steps plus evidence carry it', async () => {
    // A registered handler that throws. The observable that matters: the run is NOT terminal (a
    // second, independent step is still pending) and the step settled — so the visibility already
    // exists and an entry would duplicate it. Two steps deliberately: a single-step construction
    // SEALS the run, and the fence's terminal-skip would then mask a mint-on-everything mutant.
    // Gap 2 (ii-b3): the drive goes on after `first` fails, so `second` is a step this program has
    // no handler for (a capability block, which mints nothing, #401): the drive stops there with the
    // run still open. A second throwing step would fail too and end the run.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const registry = new ExtensionRegistry();
    registry.register('handler', 'boom', {
      execute: async () => {
        throw new Error('handler exploded');
      },
    } as never);
    const wf = {
      id: 'two-step-wf',
      name: 'Two Step',
      version: 1,
      schema_version: 1,
      steps: {
        first: { description: 'First', execution: 'auto', handler: 'boom' },
        second: {
          description: 'Second',
          execution: 'auto',
          handler: 'not_registered',
          depends_on: [],
        },
      },
    } as unknown as WorkflowDefinition;
    const deps = makeDeps({ store, registry });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runAgent(deps, { definition: wf, params: {} });

    const run = await onlyRun(store);
    expect(run.failed_steps).toEqual(['first']);
    expect(run.terminal_state).toBe(false);
    expect(run.drive_failures).toBeUndefined();
    vi.restoreAllMocks();
  });
});

/** ~540 characters — long enough to push the fixed-template error message past the cap. */
const LONG_STEP = 'overflow_'.repeat(60);

describe('#401 chokepoint (4) — validation rejections DO mint', () => {
  it('a tools-path OUTPUT_SCHEMA rejection with recorded tool calls mints validation_rejected', async () => {
    // The step omits `input_schema` deliberately: Step 2b validates INPUT before Step 2c validates
    // output, so an input schema here would make the code INPUT_SCHEMA and this cell's name a lie.
    // Recorded tool calls defeat the repair gate, so this arrives with repairsUsed === 0.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({
      store,
      provider: new ToolProvider({ wrong: 'shape' }, [
        { server_id: 'srv', tool: 'op', args: {}, result: 'x', duration_ms: 1 },
      ]),
      // The double must EXPOSE the declared tool: an empty list makes the tool-reference check
      // throw first, and the entry then records THAT — observed while building this cell, and a
      // green-for-the-wrong-reason it would otherwise have shipped.
      mcpClientFactory: toolClient(['op']),
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runAgent(deps, { definition: TOOLS_WF, params: {} });

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    expect(run.drive_failures!.entries[0]!.error_class).toBe('validation_rejected');
    expect(run.drive_failures!.entries[0]!.step).toBe('ask');
    vi.restoreAllMocks();
  });

  it('an INPUT_SCHEMA rejection mints too — and a huge step name is CAPPED at 500', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const wf = {
      id: 'input-validation-wf',
      name: 'Input Validation',
      version: 1,
      schema_version: 1,
      steps: {
        // The ONLY lever on message length here: `result.errors` is one fixed-template string that
        // embeds the step id and nothing else (the Ajv rows travel in error.facts, never in
        // errors), so a long step NAME is what pushes the message past the cap.
        [LONG_STEP]: {
          description: 'Ask',
          execution: 'agent',
          depends_on: [],
          input_schema: {
            type: 'object',
            properties: { summary: { type: 'string' } },
            required: ['summary'],
          },
        },
      },
    } as unknown as WorkflowDefinition;
    const deps = makeDeps({
      store,
      provider: new TestProvider({ wrong: 'shape' }),
      schemaRetries: 0,
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runAgent(deps, { definition: wf, params: {} });

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    const entry = run.drive_failures!.entries[0]!;
    expect(entry.error_class).toBe('validation_rejected');
    // Capped through the SHARED constant, not a second literal that could drift from it.
    expect(entry.message.length).toBe(500);
    // The step field carries the long name untruncated — the cap is on the message alone.
    expect(entry.step).toBe(LONG_STEP);
    vi.restoreAllMocks();
  });

  it("an AUTO step's validation rejection mints — the wedge is identical to an agent step's", async () => {
    // The schema MUST carry `required`: runAgent passes `{}` for an auto step, and a
    // properties-only schema happily ACCEPTS `{}` — the cell would pass without validating
    // anything. Output validation is agent-only, so this is the INPUT_SCHEMA path.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const registry = new ExtensionRegistry();
    registry.register('handler', 'noop', { execute: async () => ({ ok: true }) } as never);
    const wf = {
      id: 'auto-validation-wf',
      name: 'Auto Validation',
      version: 1,
      schema_version: 1,
      steps: {
        enrich: {
          description: 'Enrich',
          execution: 'auto',
          handler: 'noop',
          input_schema: {
            type: 'object',
            properties: { must_have: { type: 'string' } },
            required: ['must_have'],
          },
        },
      },
    } as unknown as WorkflowDefinition;
    const deps = makeDeps({ store, registry });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runAgent(deps, { definition: wf, params: {} });

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    expect(run.drive_failures!.entries[0]!.error_class).toBe('validation_rejected');
    expect(run.drive_failures!.entries[0]!.step).toBe('enrich');
    vi.restoreAllMocks();
  });

  it('a repair-EXHAUSTED rejection mints (default schemaRetries: 2 ⇒ three rejections)', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const wf = {
      id: 'exhausted-wf',
      name: 'Exhausted',
      version: 1,
      schema_version: 1,
      steps: {
        ask: {
          description: 'Ask',
          execution: 'agent',
          depends_on: [],
          input_schema: {
            type: 'object',
            properties: { summary: { type: 'string' } },
            required: ['summary'],
          },
        },
      },
    } as unknown as WorkflowDefinition;
    const deps = makeDeps({ store, provider: new TestProvider({ wrong: 'shape' }) });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runAgent(deps, { definition: wf, params: {} });

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    expect(run.drive_failures!.entries[0]!.error_class).toBe('validation_rejected');
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #401 — a HOSTILE thrown value must not let the mint out-throw the failure it records
// =================================================================================================

/**
 * Throws a value whose `name` getter explodes but whose `toString` is safe.
 *
 * The safe `toString` used to be load-bearing: both pre-mint console lines interpolated
 * `String(err)` directly, so a poisoned `toString` out-threw at the PRINT, before the mint ever
 * ran. Issue #401 closed that too — those lines now route through `safeErrorText`, and the
 * companion cell below drives a value that is hostile at BOTH points.
 *
 * A dedicated double rather than TestProvider: TestProvider's `behaviour instanceof Error` gate
 * RETURNS a non-Error value instead of throwing it, so it cannot produce this case at all.
 */
class HostileProvider extends LlmProvider {
  static readonly hostile: unknown = {
    get name(): string {
      throw new Error('hostile getter');
    },
    toString(): string {
      return 'hostile thrown value';
    },
  };
  async callStep(): Promise<Record<string, unknown>> {
    throw HostileProvider.hostile;
  }
}

const HOSTILE_WF = {
  id: 'hostile-wf',
  name: 'Hostile',
  version: 1,
  schema_version: 1,
  steps: {
    classify: {
      description: 'Classify',
      execution: 'agent',
      depends_on: [],
      input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
    },
  },
} as unknown as WorkflowDefinition;

describe('#401 — the mint survives a hostile thrown value', () => {
  it('chokepoint (2): returns failed with ONE degraded entry, rather than escalating', async () => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({ store, provider: new HostileProvider() });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await runAgent(deps, { definition: HOSTILE_WF, params: {} });
    expect(result).toBe('failed');

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    const entry = run.drive_failures!.entries[0]!;
    expect(entry.message).toBe('unrenderable thrown value');
    expect(entry.error_class).toBe('other');
    expect(entry.step).toBe('classify');
    vi.restoreAllMocks();
  });

  it('chokepoint (3): the ORIGINAL hostile value propagates, unreplaced', async () => {
    // The point of hardening the mint: whatever reaches the caller must be the operator's actual
    // failure, not a secondary error the recording machinery generated on top of it.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const hostile = HostileProvider.hostile;
    const deps = makeDeps({
      store,
      mcpClientFactory: () => {
        throw hostile;
      },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const toolsWf = {
      ...HOSTILE_WF,
      id: 'hostile-tools-wf',
      mcp_servers: [{ id: 'srv', transport: 'stdio', command: 'node', args: [] }],
      steps: {
        classify: {
          ...(HOSTILE_WF.steps['classify'] as unknown as Record<string, unknown>),
          tools: ['srv:op'],
        },
      },
    } as unknown as WorkflowDefinition;

    await expect(runAgent(deps, { definition: toolsWf, params: {} })).rejects.toBe(hostile);

    const run = await onlyRun(store);
    expect(run.drive_failures?.entries).toHaveLength(1);
    expect(run.drive_failures!.entries[0]!.message).toBe('unrenderable thrown value');
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #401 PR-2 — the budget, end to end through the drive
// =================================================================================================

/** Fully hostile: the `name` getter AND `toString` both explode. */
const FULLY_HOSTILE: unknown = {
  get name(): string {
    throw new Error('hostile getter');
  },
  toString(): string {
    throw new Error('poisoned toString');
  },
};

class FullyHostileProvider extends LlmProvider {
  async callStep(): Promise<Record<string, unknown>> {
    throw FULLY_HOSTILE;
  }
}

/** The same hostile value, thrown on the TOOLS route — the other print site. */
class HostileToolsProvider extends ToolCapableLlmProvider {
  async callStep(): Promise<Record<string, unknown>> {
    throw FULLY_HOSTILE;
  }
  async callStepWithTools(): Promise<never> {
    throw FULLY_HOSTILE;
  }
}

/** Throws whatever it is given, unchanged — the transport for a real driveCreate product. */
class ThrowingProvider extends LlmProvider {
  constructor(private readonly toThrow: unknown) {
    super();
  }
  async callStep(): Promise<Record<string, unknown>> {
    throw this.toThrow;
  }
}

/**
 * Records the clock, then fails THROUGH driveCreate, so what lands in the record is a real budget
 * payload. The ceiling is shrunk here (and only the ceiling) so the cell finishes in
 * milliseconds — the smallest ceiling any authored value can derive is 64.5 seconds, dominated by
 * the download allowance. The declared value, which is what these cells assert, is untouched.
 */
class BudgetingClockSpy extends LlmProvider {
  readonly clocks: Array<LlmClock | undefined> = [];
  async callStep(
    _p: string,
    _s?: Record<string, unknown>,
    _a?: string,
    opts?: { llmClock?: LlmClock },
  ): Promise<Record<string, unknown>> {
    this.clocks.push(opts?.llmClock);
    if (opts?.llmClock === undefined) throw new Error('clock did not arrive at callStep');
    return driveCreate(
      () => new Promise(() => undefined),
      {},
      { ...opts.llmClock, ceilingMs: 30 },
      { attempts: 0 },
    );
  }
}

/** Records the clock it was handed, then fails, so precedence is observable from the outside. */
class ClockSpyProvider extends LlmProvider {
  readonly clocks: Array<LlmClock | undefined> = [];
  /** The declared per-attempt value of each clock seen — absent where nothing was declared. */
  get seen(): Array<number | undefined> {
    return this.clocks.map((c) => c?.declaredPerAttemptMs);
  }
  async callStep(
    _p: string,
    _s?: Record<string, unknown>,
    _a?: string,
    opts?: { llmClock?: LlmClock },
  ): Promise<Record<string, unknown>> {
    this.clocks.push(opts?.llmClock);
    throw new Error('stop here');
  }
}

const budgetWf = (llmTimeoutSeconds?: number): WorkflowDefinition =>
  ({
    id: 'budget-wf',
    name: 'Budget',
    version: 1,
    schema_version: 1,
    steps: {
      classify: {
        description: 'Classify',
        execution: 'agent',
        depends_on: [],
        ...(llmTimeoutSeconds !== undefined ? { llm_timeout_seconds: llmTimeoutSeconds } : {}),
        input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
      },
    },
  }) as unknown as WorkflowDefinition;

describe('#401 PR-2 — which clock the step drives under', () => {
  it("the step's OWN key wins over the CLI flag", async () => {
    const provider = new ClockSpyProvider();
    const deps = makeDeps({ provider, llmTimeoutSeconds: 45 } as Partial<AgentDeps>);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runAgent(deps, { definition: budgetWf(12), params: {} });
    expect(provider.seen).toEqual([12_000]); // authored ⇒ DECLARED, and recorded as such
    expect(provider.clocks[0]?.perAttemptSource).toBe('step');
    vi.restoreAllMocks();
  });

  it('the flag fills in for a step that authored nothing', async () => {
    const provider = new ClockSpyProvider();
    const deps = makeDeps({ provider, llmTimeoutSeconds: 45 } as Partial<AgentDeps>);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runAgent(deps, { definition: budgetWf(), params: {} });
    // A flag IS a declaration — somebody typed it. Present, like the step key.
    expect(provider.seen).toEqual([45_000]);
    expect(provider.clocks[0]?.perAttemptSource).toBe('flag');
    vi.restoreAllMocks();
  });

  it('neither authored nor flagged ⇒ ten minutes per attempt, DECLARED BY NOBODY', async () => {
    // The ceiling is real and derived from 600s; the DECLARATION is absent, because nobody made
    // one. Recording 600000 here would have the run claim a per-attempt value its author never
    // chose — a fallback is what happens when there is no declaration, not a quiet one.
    const provider = new ClockSpyProvider();
    const deps = makeDeps({ provider });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runAgent(deps, { definition: budgetWf(), params: {} });
    expect(provider.seen).toEqual([undefined]);
    expect(provider.clocks[0]?.perAttemptSource).toBe('default');
    expect(provider.clocks[0]?.ceilingMs).toBe(1_861_500); // 600s x 3 + 1.5s + 60s
    vi.restoreAllMocks();
  });

  it('the ATTACH leg carries the clock too, not just the create leg', async () => {
    // Both `realm agent` invocation legs thread the flag; a clock wired on only one of them would
    // leave every re-attached run unbounded, which is the longer-lived half of the population.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const provider = new ClockSpyProvider();
    const deps = makeDeps({ store, provider, llmTimeoutSeconds: 45 } as Partial<AgentDeps>);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const created = await store.create({
      workflow_id: 'budget-wf',
      workflow_version: 1,
      params: {},
    } as never);
    await runAgent(deps, { existingRunId: created.record.id, definition: budgetWf(), params: {} });
    expect(provider.seen).toEqual([45_000]);
    vi.restoreAllMocks();
  });
});

describe('#401 PR-2 — a fired ceiling as the operator meets it', () => {
  it('the recorded entry carries the lever, the class, and every discriminator', async () => {
    // The abort object is built by the REAL driveCreate against a create that never settles; only
    // the transport is doubled, because what is under test is what the drive DOES with it.
    const counters: WireCounters = { attempts: 1, lastStatus: 429, lastRetryAfterMs: 7_200_000 };
    const aborted = await driveCreate(
      () => new Promise(() => undefined),
      {},
      { ceilingMs: 25, declaredPerAttemptMs: 10 },
      counters,
    ).catch((e: unknown) => e);

    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({ store, provider: new ThrowingProvider(aborted) });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await runAgent(deps, { definition: budgetWf(30), params: {} });
    expect(result).toBe('failed');

    const entry = (await onlyRun(store)).drive_failures!.entries[0]!;
    expect(entry.error_class).toBe('aborted_by_budget');
    expect(entry.message).toContain('llm_timeout_seconds');
    expect(entry.message).toContain('--llm-timeout');
    expect(entry.declared_per_attempt_ms).toBe(10);
    expect(entry.derived_ceiling_ms).toBe(25);
    expect(typeof entry.elapsed_ms).toBe('number');

    // ...and it reaches the two places an operator actually looks. A record nobody can read is
    // not a record, and the lever text has to survive BOTH renders, not just the store.
    const run = await onlyRun(store);
    // Creation is backdated by a second, and ONLY creation: an in-memory run is created and fails
    // inside the same millisecond, and the finding's floor is the creation instant, so the real
    // failure does not sort after it (see the note at run-health.ts's floor comparison). The
    // entry under test is untouched.
    const finding = classifyRunHealth(
      writtenSnapshot(
        {
          ...run,
          created_at: new Date(Date.parse(run.created_at) - 1000).toISOString(),
        },
        new Date(),
      ),
    ).find((f) => f.kind === 'drive_failing');
    expect(finding?.reason).toContain('aborted_by_budget');
    expect(finding?.reason).toContain('llm_timeout_seconds');

    const rendered = await inspectRun(run.id, store, deps.workflowStore);
    expect(rendered).toContain('llm_timeout_seconds');
    expect(rendered).toContain('--llm-timeout');
    expect(rendered).toContain('(declared 10ms)');
    expect(rendered).toContain('(ceiling 25ms)');
    vi.restoreAllMocks();
  });
});

describe('#401 PR-2 — the print no longer out-throws the failure', () => {
  it('the TOOLS print is hardened too — the other half of the same fix', async () => {
    // Two prints, two chokepoints. Pinning only the non-tools one leaves a reversion at the tools
    // line entirely free, and that line is the one a tools-bearing step goes through.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({
      store,
      provider: new HostileToolsProvider(),
      mcpClientFactory: () => ({
        connect: async () => {},
        getTools: async () => [{ name: 'op', description: 'd', inputSchema: { type: 'object' } }],
        callTool: async () => ({ content: [] }),
        disconnect: async () => {},
      }),
    } as unknown as Partial<AgentDeps>);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await runAgent(deps, { definition: toolsWf(), params: {} });
    expect(result).toBe('failed');
    expect(errSpy.mock.calls.flat().join(' ')).toContain('unrenderable thrown value');
    expect((await onlyRun(store)).drive_failures!.entries[0]!.message).toBe(
      'unrenderable thrown value',
    );
    vi.restoreAllMocks();
  });

  it('a value hostile at BOTH the print and the mint still returns failed, recorded', async () => {
    // Before the prints were made total, this value took the process out at the console line —
    // ahead of the (already hardened) mint. Now both are total, so the failure is recorded and
    // the drive ends the way every other failed drive ends.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({ store, provider: new FullyHostileProvider() });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await runAgent(deps, { definition: budgetWf(), params: {} });
    expect(result).toBe('failed');

    const entry = (await onlyRun(store)).drive_failures!.entries[0]!;
    expect(entry.message).toBe('unrenderable thrown value');
    expect(errSpy.mock.calls.flat().join(' ')).toContain('unrenderable thrown value');
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #401 — the clock's OTHER two thread sites, and the base delegation
//
// run-agent hands the clock to three different call sites depending on the step. Only one of them
// was pinned; a clock dropped at either of the others would leave a whole route unbounded with
// nothing to show for it. Each cell below reds under its OWN site's drop-mutant.
// =================================================================================================

/** A tool-capable double that records the clock it was handed on the tools route. */
class ToolsClockSpy extends ToolCapableLlmProvider {
  clock: LlmClock | undefined;
  async callStep(): Promise<Record<string, unknown>> {
    throw new Error('not the tools route');
  }
  async callStepWithTools(
    _p: string,
    _t: unknown,
    _e: unknown,
    options: { llmClock?: LlmClock },
  ): Promise<never> {
    this.clock = options.llmClock;
    throw new Error('stop here');
  }
}

/** Overrides callStepWithMeta, like both real providers do — the DECLARED-step route. */
class MetaClockSpy extends LlmProvider {
  clock: LlmClock | undefined;
  async callStep(): Promise<Record<string, unknown>> {
    throw new Error('not the declared route');
  }
  override async callStepWithMeta(
    _p: string,
    _s?: Record<string, unknown>,
    _a?: string,
    opts?: { structuredOutputStrict?: boolean; llmClock?: LlmClock },
  ): Promise<never> {
    this.clock = opts?.llmClock;
    throw new Error('stop here');
  }
}

/**
 * Does NOT override callStepWithMeta, so run-agent's declared-step route reaches it through the
 * BASE class delegation — the hop that serves every third-party provider.
 */
class BaseDelegationProvider extends LlmProvider {
  async callStep(
    _p: string,
    _s?: Record<string, unknown>,
    _a?: string,
    opts?: { llmClock?: LlmClock },
  ): Promise<Record<string, unknown>> {
    if (opts?.llmClock === undefined) throw new Error('clock did not arrive at callStep');
    // The CEILING is shrunk here, in the double, so the cell finishes in milliseconds: the real
    // one derived from a 7-second key is 82.5s, dominated by the download allowance, and no
    // authored value can produce a sub-second ceiling. What is asserted downstream is the
    // DECLARED value, which is untouched and is what proves the clock travelled.
    return driveCreate(
      () => new Promise(() => undefined),
      {},
      { ...opts.llmClock, ceilingMs: 30 },
      { attempts: 0 },
    );
  }
}

const declaredWf = (): WorkflowDefinition =>
  ({
    ...budgetWf(7),
    id: 'declared-budget-wf',
    steps: {
      classify: {
        description: 'Classify',
        execution: 'agent',
        depends_on: [],
        llm_timeout_seconds: 7,
        structured_output: 'strict',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          required: ['summary'],
          properties: { summary: { type: 'string' } },
        },
      },
    },
  }) as unknown as WorkflowDefinition;

const toolsWf = (): WorkflowDefinition =>
  ({
    id: 'tools-budget-wf',
    name: 'Tools Budget',
    version: 1,
    schema_version: 1,
    mcp_servers: [{ id: 'srv', transport: 'stdio', command: 'node', args: [] }],
    steps: {
      classify: {
        description: 'Classify',
        execution: 'agent',
        depends_on: [],
        llm_timeout_seconds: 9,
        tools: ['srv:op'],
        input_schema: { type: 'object', properties: { summary: { type: 'string' } } },
      },
    },
  }) as unknown as WorkflowDefinition;

describe('#401 — the clock reaches all three of run-agents call sites', () => {
  it('(i) the TOOLS route', async () => {
    const provider = new ToolsClockSpy();
    const deps = makeDeps({
      provider,
      mcpClientFactory: () => ({
        connect: async () => {},
        getTools: async () => [{ name: 'op', description: 'd', inputSchema: { type: 'object' } }],
        callTool: async () => ({ content: [] }),
        disconnect: async () => {},
      }),
    } as unknown as Partial<AgentDeps>);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runAgent(deps, { definition: toolsWf(), params: {} });
    expect(provider.clock?.declaredPerAttemptMs).toBe(9_000);
    vi.restoreAllMocks();
  });

  it('(ii) the DECLARED strict route, on a provider that overrides callStepWithMeta', async () => {
    const provider = new MetaClockSpy();
    const deps = makeDeps({ provider });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runAgent(deps, { definition: declaredWf(), params: {} });
    expect(provider.clock?.declaredPerAttemptMs).toBe(7_000);
    vi.restoreAllMocks();
  });

  it('(iii) the BASE delegation carries it through to callStep', async () => {
    // The hop every third-party provider inherits: run-agent calls callStepWithMeta, the base
    // class forwards to callStep. The double throws a NAMED error if the clock did not arrive,
    // so the drop-mutant reds fast and says exactly what went missing instead of hanging.
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    const deps = makeDeps({ store, provider: new BaseDelegationProvider() });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await runAgent(deps, { definition: declaredWf(), params: {} });
    expect(result).toBe('failed');

    const entry = (await onlyRun(store)).drive_failures!.entries[0]!;
    expect(entry.error_class).toBe('aborted_by_budget');
    expect(entry.declared_per_attempt_ms).toBe(7_000);
    vi.restoreAllMocks();
  });
});

// =================================================================================================
// issue #401 DQ5 — the CLI's own default must not fabricate a declaration
//
// `declared_per_attempt_ms` means "somebody chose this". A Commander default on the flag makes
// that unknowable: the drive receives 600 whether an operator typed it or not, so every CLI run
// records a declaration nobody made. The fix is the absence of a default argument, and the fallback
// that keeps 600 working lives in run-agent — which is why the precedence cells above are
// untouched by it.
// =================================================================================================
describe('#401 DQ5 — a flag nobody passed is not a declaration', () => {
  /** Exactly what Commander hands the action for `--llm-timeout` when the flag is absent. */
  const unflaggedValue = (): number | undefined => {
    // The Option's own static defaultValue, not `agentCommand.opts()`: the command is a shared
    // singleton whose last-parsed state other cells in this suite have already mutated (the
    // --schema-retries cell records the same hazard).
    const opt = agentCommand.options.find((o) => o.long === '--llm-timeout');
    expect(opt).toBeDefined();
    return opt?.defaultValue as number | undefined;
  };

  const drive = async (
    llmTimeoutSeconds: number | undefined,
  ): Promise<{ clock: LlmClock | undefined; entry: Record<string, unknown> }> => {
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    // Fails through the REAL driveCreate, not a bare throw: the declared value reaches the RECORD
    // only inside a payload driveCreate builds, so a provider that just throws would make the
    // entry assertions below true for a reason that has nothing to do with provenance.
    const provider = new BudgetingClockSpy();
    const deps = makeDeps({
      store,
      provider,
      ...(llmTimeoutSeconds !== undefined ? { llmTimeoutSeconds } : {}),
    } as Partial<AgentDeps>);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runAgent(deps, { definition: budgetWf(), params: {} });
    vi.restoreAllMocks();
    return {
      clock: provider.clocks[0],
      entry: (await onlyRun(store)).drive_failures!.entries[0]! as unknown as Record<
        string,
        unknown
      >,
    };
  };

  it('NO FLAG — the source is `default` and no declaration is recorded', async () => {
    // The DQ5 construction, executed: the value Commander gives the action when the operator
    // typed nothing is threaded through exactly as `realm agent` threads it. With a default
    // argument on the option this arrives as 600, the source reads 'flag', and the run claims a
    // per-attempt value its operator never chose.
    const { clock, entry } = await drive(unflaggedValue());
    expect(clock?.perAttemptSource).toBe('default');
    expect(clock?.declaredPerAttemptMs).toBeUndefined();
    // A REAL budget payload reached the record — so the absence below is the provenance rule
    // working, not the absence of a payload.
    expect(entry['error_class']).toBe('aborted_by_budget');
    expect(entry['derived_ceiling_ms']).toBe(30);
    expect(entry['declared_per_attempt_ms']).toBeUndefined();
    // The BOUND is unaffected — 600 seconds per attempt, exactly as documented.
    expect(clock?.ceilingMs).toBe(1_861_500);
  });

  it('FLAG PASSED — the source is `flag` and the declaration IS recorded', async () => {
    const { clock, entry } = await drive(45);
    expect(clock?.perAttemptSource).toBe('flag');
    expect(clock?.declaredPerAttemptMs).toBe(45_000);
    expect(entry['error_class']).toBe('aborted_by_budget');
    expect(entry['declared_per_attempt_ms']).toBe(45_000);
  });

  it('the option carries its parser but NO default argument', () => {
    // The one production line this leg changes. Its help text still says "Default 600." and that
    // stays true: run-agent's own fallback supplies it, which is what keeps the precedence cell
    // above ("neither authored nor flagged ⇒ ten minutes per attempt") green.
    const opt = agentCommand.options.find((o) => o.long === '--llm-timeout')!;
    expect(opt.defaultValue).toBeUndefined();
    expect(opt.parseArg).toBeDefined();
    expect(opt.description).toContain('Default 600, or 3600 for');
  });
});

// ═══ issue #715 (R) — the single-shot catch: the thrown usage is minted in `buildEntry` (F1) ═══
describe('#715 (R) — R3b: the single-shot catch records minted ids, and the prepend mints none', () => {
  it('attempt 1 billed 2 and was refused by the schema, the repair call threw with 1 — the entry’s 3 ids are the 3 minted, in order', async () => {
    let n = 0;
    const provider = new (class extends LlmProvider {
      callStep = vi.fn();
      async callStepWithMeta() {
        n += 1;
        if (n === 1)
          return {
            output: { status: 'BAD' },
            usage: [
              { request_index: 0, request_start: '2026-10-28T00:00:00.000Z', prompt_tokens: 10 },
              { request_index: 1, request_start: '2026-10-28T00:00:01.000Z', prompt_tokens: 20 },
            ],
          } as never;
        throw Object.assign(new Error('upstream exploded'), {
          driveCall: {
            usage: [
              { request_index: 0, request_start: '2026-10-28T00:00:02.000Z', prompt_tokens: 30 },
            ],
          },
        });
      }
    })();
    const store = new InMemoryStore({ leases: createLeaseDouble() });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const wf = {
      id: 'r715-single-shot',
      name: 'R715',
      version: 1,
      schema_version: 1,
      steps: {
        draft: {
          description: 'Draft',
          execution: 'agent',
          depends_on: [],
          output_schema: {
            type: 'object',
            properties: { status: { type: 'string', enum: ['OK'] } },
            required: ['status'],
          },
        },
      },
    } as unknown as WorkflowDefinition;
    // The spy sees every UUID minted in the drive, and the stores mint their own
    // (`InMemoryStore.create` a run's id, `claimStep` a claim's; verify-first). So it keeps only
    // the calls made through `mintRequestIds` (read off the call's stack): those must be exactly
    // the requests billed, and the entry's ids those values, in order.
    const minted: string[] = [];
    const real = crypto.randomUUID.bind(crypto);
    const spy = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
      const id = real();
      if (/\bmintRequestIds\b/.test(new Error().stack ?? '')) minted.push(id);
      return id;
    });
    try {
      expect(await runAgent(makeDeps({ store, provider }), { definition: wf, params: {} })).toBe(
        'failed',
      );
    } finally {
      spy.mockRestore();
      vi.restoreAllMocks();
    }
    const run = await onlyRun(store);
    const ids = (run.drive_failures?.entries.at(-1)?.usage ?? []).map((r) => r.request_id);
    const requestMints = minted;
    // (a) red when the funnel is not in `buildEntryUnsafe` (no ids) or the prepend re-mints (more
    //     mints than the 3 requests billed); (b) prints the provider calls, the counts and whether
    //     the ids match.
    expect({
      calls: n,
      requestMints: requestMints.length,
      stored: ids.length,
      sameInOrder: ids.join() === requestMints.join(),
    }).toEqual({ calls: 2, requestMints: 3, stored: 3, sameInOrder: true });
  });
});
