// run-state-code-source-withheld-828.test.ts — #828 unit 3a-ii (prompt
// feat-828-u3a-ii-run-state-code-source.md rev 2.3, check 7): when the server cannot read the declared
// values (`load_failed`), the door withholds every value, and a failure's `code_source` arrives as its
// shape, as the attempt's does under `steps`. The receipt's `shaped` names the failure's member, its
// `replaces_built_in` arrives as `‹boolean›`, and the reply still fits the published schema, so the
// wire floor lets it out as an ordinary result. The run is planted: a failed attempt of a project's
// `check_quotes`, whose entry records the code that replaced Realm's own. Each cell names (a) the break
// that turns it red and (b) what it prints when it fails.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  type RunRecord,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { createRealmMcpServer } from '../server.js';
import { makeTempHome, seedRun, type TempHome } from '../test-support/temp-home.js';

type Json = Record<string, unknown>;
interface Result {
  content: Array<{ text: string }>;
  structuredContent?: Json;
  isError?: boolean;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
/** The published schema of `get_run_state`'s reply, as committed. */
const PUBLISHED = JSON.parse(
  readFileSync(join(ROOT, 'docs/reference/mcp/run-state.schema.json'), 'utf8'),
) as Json;
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';

const FLOW: WorkflowDefinition = {
  id: 'u3aii-withheld',
  name: 'Withheld',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    quote_check: {
      description: 'Check the quotes.',
      execution: 'auto',
      depends_on: [],
      handler: 'check_quotes',
    },
  },
} as WorkflowDefinition;

/** The code the failed attempt chose: a project's module in place of Realm's `check_quotes`. */
const CODE = {
  kind: 'handler',
  name: 'check_quotes',
  from: {
    source: 'project',
    declared: './ext/cq.mjs',
    via: 'override_flag',
    entry_hash: 'a'.repeat(64),
    folder_tree_hash: 'b'.repeat(64),
  },
  replaces_built_in: true,
};

const RUN = {
  id: 'u3aii-withheld-run',
  workflow_id: FLOW.id,
  workflow_version: 1,
  version: 1,
  params: {},
  run_phase: 'failed',
  completed_steps: [],
  in_progress_steps: [],
  failed_steps: ['quote_check'],
  skipped_steps: [],
  terminal_state: true,
  created_at: T0,
  updated_at: T1,
  evidence: [
    {
      step_id: 'quote_check',
      started_at: T0,
      completed_at: T1,
      duration_ms: 1000,
      input_summary: {},
      output_summary: {},
      evidence_hash: 'f'.repeat(64),
      status: 'error',
      error: "Handler 'check_quotes' threw: the fictional ledger is locked",
      error_code: 'ENGINE_HANDLER_FAILED',
      error_category: 'ENGINE',
      agent_action: 'stop',
      stop_reason: 'no_retry_policy',
      attempt: 1,
      code_source: CODE,
    },
  ],
} as unknown as RunRecord;

let home: TempHome;
const clients: Client[] = [];
/** A client of `server` that has listed the tools (the SDK client validates only after that). */
async function connect(server: ReturnType<typeof createRealmMcpServer>): Promise<Client> {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'u3aii-withheld', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  await client.listTools();
  clients.push(client);
  return client;
}

beforeAll(async () => {
  home = await makeTempHome();
  await home.stores.workflowStore.register(FLOW);
  await seedRun(home.stores.runStore, RUN);
}, 120_000);
afterAll(async () => {
  for (const c of clients) await c.close();
  await home?.cleanup();
});

describe('#828 unit 3a-ii, check 7 — a failure’s code_source when values are withheld', () => {
  it('the receipt names it, replaces_built_in arrives as ‹boolean›, and the reply fits the published schema', async () => {
    const failing = await connect(
      createRealmMcpServer({
        ...home.stores,
        disclosureProvider: async () => {
          throw new Error('fixture: the declared values do not load');
        },
      }),
    );
    const r = (await failing.callTool({
      name: 'get_run_state',
      arguments: { run_id: RUN.id },
    })) as Result;
    const twin = r.structuredContent ?? {};
    const receipt = (twin['disclosure'] ?? {}) as Json;
    const member = ((twin['failures'] as Json[] | undefined)?.[0]?.['code_source'] ?? {}) as {
      source?: Json;
    };
    const verdict = new AjvJsonSchemaValidator().getValidator(PUBLISHED)(twin);
    // (a) red when `replaces_built_in` is written as a plain boolean in the schema (the floor then
    //     sends an error result), or the failure's member is not walked as a bounded value; (b)
    //     prints the receipt's words and paths, the member's flag, the result's kind and the verdict.
    expect({
      declared: receipt['declared_cause'],
      values: receipt['values'],
      shaped: receipt['shaped'],
      replaces: member.source?.['replaces_built_in'],
      isError: r.isError,
      fits: verdict.valid ? true : verdict.errorMessage,
    }).toEqual({
      declared: 'load_failed',
      values: 'withheld',
      shaped: expect.arrayContaining(['failures[0].code_source']),
      replaces: '‹boolean›',
      isError: undefined,
      fits: true,
    });
  });

  it('CONTROL: with the declared values read, the same failure carries its recorded code_source as data', async () => {
    const reading = await connect(createRealmMcpServer({ ...home.stores }));
    const r = (await reading.callTool({
      name: 'get_run_state',
      arguments: { run_id: RUN.id },
    })) as Result;
    const twin = r.structuredContent ?? {};
    // (a) red when the member is shaped although the values were read, or is missing; (b) prints the
    //     member and the receipt's paths.
    expect({
      member: (twin['failures'] as Json[] | undefined)?.[0]?.['code_source'],
      shaped: ((twin['disclosure'] ?? {}) as Json)['shaped'],
      isError: r.isError,
    }).toEqual({ member: { source: CODE }, shaped: undefined, isError: undefined });
  });
});
