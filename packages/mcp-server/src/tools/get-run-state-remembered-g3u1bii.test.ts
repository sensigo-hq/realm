// get-run-state-remembered-g3u1bii.test.ts — gap 3, unit 1b-ii, check 6: get_run_state's step view
// on the MCP wire. A reply carrying cases 1, 2 and 4 passes the published schema and the strict
// floor (the result is the twin, never the floor's error result), and a declared secret used as a
// key part is masked in the reply as any step text is.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints. Fake values only.
import { afterEach, describe, expect, it } from 'vitest';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  buildDisclosureSet,
  type RunRecord,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { createRealmMcpServer } from '../server.js';
import { makeTempHome, seedRun, type TempHome } from '../test-support/temp-home.js';
import { runStateSchemaFile } from './run-state-schema.js';

const FAKE = 'CANARY-declared-g3u1bii-5c0d-0123456789';
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const REMEMBER = { as: 'customer', key: { id: 'run.params.id' }, keep_days: 30 };
const agent = (extra: Record<string, unknown> = {}) => ({
  description: 'A step.',
  execution: 'agent',
  depends_on: [],
  remember: REMEMBER,
  ...extra,
});
const DEF = {
  id: 'g3u1bii-wire',
  name: 'g3u1bii-wire',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    kept: agent(),
    missed: agent(),
    old: agent(),
    asked: agent({ trust: 'human_confirmed' }),
  },
} as unknown as WorkflowDefinition;
const entry = (step_id: string, extra: Record<string, unknown> = {}) => ({
  step_id,
  kind: 'execution',
  status: 'success',
  started_at: T0,
  completed_at: T1,
  duration_ms: 1,
  input_summary: {},
  output_summary: {},
  evidence_hash: `h-${step_id}`,
  ...extra,
});
const RUN = {
  id: 'g3u1bii-wire-1',
  workflow_id: DEF.id,
  workflow_version: 1,
  completed_steps: ['kept', 'missed', 'old', 'asked'],
  in_progress_steps: [],
  failed_steps: [],
  skipped_steps: [],
  run_phase: 'completed',
  version: 2,
  params: { id: FAKE },
  evidence: [
    entry('kept', {
      remembered: {
        as: 'customer',
        key: { id: FAKE },
        value: { note: 'kept in the export only' },
        expires_at: '2026-01-31T00:00:01.000Z',
      },
    }),
    entry('missed', {
      remembered: { as: 'customer', not_remembered: 'key_absent', key_name: 'id' },
    }),
    entry('old'),
    entry('asked'),
    entry('asked', {
      kind: 'gate_response',
      started_at: T1,
      completed_at: T2,
      input_summary: { choice: 'approve' },
      output_summary: { choice: 'approve' },
      responded_by: 'timeout',
      resolution: 'expired_default',
    }),
  ],
  created_at: T0,
  updated_at: T2,
  terminal_state: true,
} as unknown as RunRecord;

const homes: TempHome[] = [];
afterEach(async () => {
  for (const h of homes.splice(0)) await h.cleanup();
});

describe('gap 3 (1b-ii), check 6 — get_run_state on the wire', () => {
  it('a reply with cases 1, 2 and 4 passes the schema and the floor; a key part holding a declared secret is masked', async () => {
    const h = await makeTempHome();
    homes.push(h);
    await h.stores.workflowStore.register(DEF);
    await seedRun(h.stores.runStore, RUN);
    const set = buildDisclosureSet({
      env: {},
      declared: { CUSTOMER_TOKEN: FAKE },
      declaredState: 'resolved',
      audience: 'agent',
    }).set;
    const server = createRealmMcpServer({ ...h.stores, disclosureProvider: async () => set });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'g3u1bii', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const result = (await client.callTool({
      name: 'get_run_state',
      arguments: { run_id: RUN.id, include_steps: true },
    })) as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: unknown };
    await client.close();
    const text = result.content[0]!.text;
    const reply = JSON.parse(text) as {
      steps: Record<string, { attempts: Array<Record<string, unknown>>; answers?: unknown[] }>;
    };
    const fits = new AjvJsonSchemaValidator().getValidator(runStateSchemaFile())(reply);
    const pick = (v: unknown) => {
      const o = v as Record<string, unknown>;
      return {
        ...(o['remembered'] !== undefined ? { remembered: o['remembered'] } : {}),
        ...(o['remembered_absent'] !== undefined
          ? { remembered_absent: o['remembered_absent'] }
          : {}),
      };
    };
    // (a) red when the zod view describes `remembered.key` as a string (the floor refuses the reply:
    //     an error result), when the fields are not on the view, or when `key` is classed a fact
    //     (the secret goes out); (b) prints the result's kind, the facts and whether the text holds
    //     the secret.
    expect({
      isError: result.isError === true,
      twin: result.structuredContent !== undefined,
      fits: fits.valid,
      kept: pick(reply.steps['kept']!.attempts[0]),
      missed: pick(reply.steps['missed']!.attempts[0]),
      old: pick(reply.steps['old']!.attempts[0]),
      asked: {
        attempt: pick(reply.steps['asked']!.attempts[0]),
        answer: pick(reply.steps['asked']!.answers![0]),
      },
      leaked: text.includes(FAKE),
      value_shown: text.includes('kept in the export only'),
    }).toEqual({
      isError: false,
      twin: true,
      fits: true,
      kept: {
        remembered: {
          as: 'customer',
          key: { id: '[REDACTED]' },
          expires_at: '2026-01-31T00:00:01.000Z',
        },
      },
      missed: { remembered: { as: 'customer', not_remembered: 'key_absent', key_name: 'id' } },
      old: { remembered_absent: 'not_recorded' },
      asked: { attempt: {}, answer: { remembered_absent: 'settled_by_expiry' } },
      leaked: false,
      value_shown: false,
    });
  });
});
