// issue #558 PR-T (review fold R5) — the agent's discovery surface names what it could not read.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CURRENT_WORKFLOW_SCHEMA_VERSION, VERSION } from '@sensigo/realm';
import type { WorkflowRegistrar } from '@sensigo/realm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRealmMcpServer } from '../server.js';
import { handleListWorkflows } from './list-workflows.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

describe('list_workflows — a healthy registry lists its workflows and names nothing unreadable (issue #558 PR-T, R5)', () => {
  let h: TempHome;
  let store: WorkflowRegistrar;
  const plant = (id: string): Promise<void> =>
    store.register({
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
      id,
      name: id,
      version: 1,
      steps: {},
    });

  beforeEach(async () => {
    h = await makeTempHome();
    store = h.stores.workflowStore;
  });
  afterEach(async () => {
    await h.cleanup();
  });

  it('LW1 a healthy registry: the workflows, an empty unreadable list, and the create_workflow steer', async () => {
    await plant('w1');
    const r = await handleListWorkflows({ workflowStore: store });
    expect(r.status).toBe('ok');
    // CP-3b: `check`, here a copy no version that keeps a record has judged.
    expect(r.workflows).toEqual([
      {
        id: 'w1',
        name: 'w1',
        version: 1,
        check: {
          standing: 'no_record',
          realm: null,
          verdict: null,
          findings: null,
          not_run: null,
          checked_at: null,
        },
      },
    ]);
    expect(r.unreadable).toEqual([]);
    if (r.status !== 'ok') throw new Error('unreachable');
    expect(r.warnings).toEqual([]);
    expect(r.hint).toContain('use create_workflow to define and start your own plan');
  });

  it('CP-3b check 3: each entry carries its copy’s check, on the wire; a key limited to one workflow gets it on that one', async () => {
    await plant('good');
    await plant('bad');
    const judged = { realm: VERSION, not_run: [] };
    await store.recordCheck!('good', { ...judged, verdict: 'pass', findings: [] });
    await store.recordCheck!('bad', { ...judged, verdict: 'fail', findings: ['a new rule'] });
    const listed = async (limits?: { caller: string; workflows: string[] }): Promise<unknown> => {
      const server = createRealmMcpServer({
        ...h.stores,
        ...(limits === undefined ? {} : { limits }),
      });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'cp3b', version: '0' });
      await Promise.all([server.connect(st), client.connect(ct)]);
      const raw = (await client.callTool({ name: 'list_workflows', arguments: {} })) as {
        content: Array<{ text: string }>;
      };
      await client.close();
      const { workflows } = JSON.parse(raw.content[0]!.text) as {
        workflows: Array<{ id: string; check: Record<string, unknown> }>;
      };
      return workflows
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(({ id, check }) => ({
          id,
          check: { ...check, checked_at: typeof check['checked_at'] },
        }));
    };
    const bad = {
      id: 'bad',
      check: {
        standing: 'fails',
        realm: VERSION,
        verdict: 'fail',
        findings: ['a new rule'],
        not_run: [],
        checked_at: 'string',
      },
    };
    // (1) red when an entry lacks `check`, the disclosure table drops or shapes one of its fields, or
    //     a limited key's entry loses it; (2) prints both replies' entries.
    expect({
      full: await listed(),
      limited: await listed({ caller: 'shop', workflows: ['bad'] }),
    }).toEqual({
      full: [
        bad,
        {
          id: 'good',
          check: {
            standing: 'passes',
            realm: VERSION,
            verdict: 'pass',
            findings: [],
            not_run: [],
            checked_at: 'string',
          },
        },
      ],
      limited: [bad],
    });
  });
});

describe('#627 W correction 2 (3.5) — list_workflows’ hint by class', () => {
  it('a copy a later version of Realm registered: class newer, no repair, and the hint names the other-version case', async () => {
    const h = await makeTempHome();
    try {
      await h.stores.workflowStore.register({
        schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION + 1,
        id: 'w1',
        name: 'w1',
        version: 1,
        steps: {},
      });
      const r = await handleListWorkflows({ workflowStore: h.stores.workflowStore });
      if (r.status !== 'ok') throw new Error('fixture: the listing answers');
      // (a) red when the hint promises a repair for every entry (a newer copy carries none) and never
      //     names the other-version case; (b) prints the entry's class, whether it has a repair, and
      //     whether the hint names that case.
      expect({
        class: r.unreadable[0]?.class,
        repair: r.unreadable[0]?.repair,
        hint: r.hint.includes(
          'one an older or a later version of Realm registered, whose reason names the way out',
        ),
      }).toEqual({ class: 'newer', repair: undefined, hint: true });
    } finally {
      await h.cleanup();
    }
  });
});
