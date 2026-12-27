// get_run_state's run_health field + the run-health-presence warning line (issue #221).
//
// A minimal hand-rolled RunStore double — handleGetRunState only ever calls `.get()`, so the
// double only needs to implement that faithfully; every other method throws if reached, proving
// it never is (mirrors get-run-state-fidelity-gate.test.ts's own double).
import { declared } from '../test-support/declared.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  DEFAULT_IDLE_THRESHOLD_MS,
  executeStep,
  storedCopyFaultError,
} from '@sensigo/realm';
import type { RunRecord, RunStore, WorkflowDefinition, WorkflowRegistrar } from '@sensigo/realm';
import { plantRegistryRow } from '@sensigo/realm-store-sqlite/test-support';
import { handleGetRunState } from './get-run-state.js';
import {
  snap,
  doubleClock,
  noSettle,
  neverPurges,
  notScanned,
} from '../test-support/snapshot-double.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

function makeRun(over: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'r1',
    workflow_id: 'wf',
    workflow_version: 1,
    completed_steps: [],
    in_progress_steps: [],
    failed_steps: [],
    skipped_steps: [],
    run_phase: 'running',
    version: 1,
    params: {},
    evidence: [],
    created_at: '2024-01-01T00:00:00.000Z',
    updated_at: '2024-01-01T00:00:00.000Z', // far in the past — idle by default
    terminal_state: false,
    ...over,
  };
}

/** A fully-declaring store (no fidelity gate ever fires) — isolates run_health behavior from the
 *  store-fidelity caveats already covered by get-run-state-fidelity-gate.test.ts. */
function makeFullFidelityStore(run: RunRecord): RunStore {
  return declared({
    clock: doubleClock,
    settleStep: noSettle,
    persistsClaims: true,
    persistedRunRecordFields: new Set([
      'capability_blocks',
      'workflow_context_snapshots',
      'extension_identity',
    ]),
    async get() {
      return snap(run);
    },
    async create() {
      throw new Error('not exercised by get_run_state');
    },
    async update() {
      throw new Error('not exercised by get_run_state');
    },
    scan: notScanned,
    ...neverPurges,
    async claimStep() {
      throw new Error('not exercised by get_run_state');
    },
  });
}

const basicDef: WorkflowDefinition = {
  id: 'wf',
  name: 'WF',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    draft: { description: 'd', execution: 'agent' },
  },
};

describe('get_run_state — run_health (issue #221)', () => {
  let h: TempHome;
  let workflowStore: WorkflowRegistrar;

  beforeEach(async () => {
    h = await makeTempHome();
    workflowStore = h.stores.workflowStore;
    await workflowStore.register(basicDef);
  });
  afterEach(async () => {
    await h.cleanup();
  });

  it("wedged fixture (idle, claimless, resolvable-workflow-with-an-eligible-agent-step) ⇒ next_actions_status STAYS 'ok' (status-invariant probe target), run_health present, ONE warning", async () => {
    // in_progress_steps stays EMPTY on purpose: the #101 claim-wedge carve-out in get-run-state.ts
    // only runs `if (run.in_progress_steps.length > 0)`, so this fixture is the one that isolates
    // run_health's own effect on next_actions_status from that pre-existing, unrelated override —
    // 'draft' is eligible and agent-executed, so status resolves 'ok' exactly as it would with no
    // run_health computation at all.
    const run = makeRun(); // default: running, in_progress_steps: [], updated_at far in the past
    const store = makeFullFidelityStore(run);
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store, workflowStore });

    expect(summary.next_actions_status).toBe('ok');
    expect(summary.run_health).toBeDefined();
    expect(summary.run_health).toHaveLength(1);
    expect(summary.run_health![0]).toMatchObject({ kind: 'never_claimed_idle' });
    // issue #221 correction — novel probe N1: pin the threshold-coherence rule (S1) directly, not
    // just the finding's presence. get_run_state takes NO idleThresholdMs override by design
    // (agents don't tune detectors) — this fails loudly if that ever silently changes.
    expect(summary.run_health![0]?.evidence?.['idle_threshold_ms']).toBe(DEFAULT_IDLE_THRESHOLD_MS);
    expect(summary.warnings).toHaveLength(1);
    expect(summary.warnings![0]).toContain('run-health finding');
  });

  it('a failed run held to an earlier version is offered its resume by that version, though the registered one lacks the step', async () => {
    const { runStore } = h.stores;
    const { record } = await runStore.create({
      workflowId: 'wf',
      workflowVersion: 1,
      params: {},
      definition: basicDef,
    });
    await executeStep(runStore, basicDef, {
      runId: record.id,
      command: 'draft',
      input: {},
      dispatcher: async () => {
        throw new Error('no');
      },
    });
    await workflowStore.register({
      ...basicDef,
      version: 2,
      steps: { write: { description: 'w', execution: 'agent' } },
    });
    const state = await handleGetRunState({ run_id: record.id }, { runStore, workflowStore });
    // (a) red when the registered copy is read for the ended run: no resume is offered; (b) prints
    //     the phase and the steps offered.
    expect([state.run_phase, state.resumable?.steps]).toEqual(['failed', ['draft']]);
  });

  it("a stale claim on a running run ⇒ next_actions_status becomes 'claim_stale' via the PRE-EXISTING #101 carve-out (unaffected by run_health — run_health only ADDS the typed finding + warning, it never suppresses or replaces the #101 status override)", async () => {
    const run = makeRun({
      updated_at: new Date().toISOString(), // recent — isolates this fixture from never_claimed_idle
      in_progress_steps: ['work'],
      claims: { work: { deadline: new Date(Date.now() - 60_000).toISOString() } },
    });
    const store = makeFullFidelityStore(run);
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store, workflowStore });

    expect(summary.next_actions_status).toBe('claim_stale');
    expect(summary.run_health).toBeDefined();
    expect(summary.run_health).toHaveLength(1);
    expect(summary.run_health![0]).toMatchObject({ kind: 'stale_claim', step: 'work' });
    expect(summary.warnings).toHaveLength(1);
    expect(summary.warnings![0]).toContain('run-health finding');
  });

  it('an idle, claimless running run with an unresolvable workflow ⇒ run_health present (never_claimed_idle), status STAYS workflow_unresolved', async () => {
    const run = makeRun(); // default: running, in_progress_steps: [], updated_at far in the past
    const store = makeFullFidelityStore(run);
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store }); // no workflowStore

    expect(summary.next_actions_status).toBe('workflow_unresolved');
    expect(summary.run_health).toBeDefined();
    expect(summary.run_health![0]?.kind).toBe('never_claimed_idle');
    expect(summary.warnings).toHaveLength(1);
  });

  it('healthy gated fixture ⇒ NO run_health, status awaiting_human (the B1 negative pin surfaced through get_run_state)', async () => {
    const run = makeRun({
      run_phase: 'gate_waiting',
      in_progress_steps: ['gated'],
      claims: { gated: { deadline: null } },
      pending_gate: {
        gate_id: 'g1',
        step_name: 'gated',
        choices: ['approve'],
        opened_at: new Date().toISOString(),
        preview: {},
      },
    });
    const store = makeFullFidelityStore(run);
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store });

    expect(summary.next_actions_status).toBe('awaiting_human');
    expect(summary.run_health).toBeUndefined();
    expect(summary.warnings).toBeUndefined();
  });

  it("congruence [S2]: run_health's claim + capability findings ≡ stuck_claims + capability_blocks on one fixture", async () => {
    const run = makeRun({
      in_progress_steps: ['sibling'],
      claims: { sibling: { deadline: new Date(Date.now() - 60_000).toISOString() } },
      capability_blocks: {
        enrich: {
          requirement: { kind: 'adapter', name: 'shopify' },
          code: 'ENGINE_ADAPTER_NOT_REGISTERED',
          at: new Date().toISOString(),
        },
      },
    });
    const store = makeFullFidelityStore(run);
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store });

    expect(summary.stuck_claims).toBeDefined();
    expect(summary.capability_blocks).toBeDefined();
    expect(summary.run_health).toBeDefined();

    const claimFindings = summary
      .run_health!.filter((f) => f.kind === 'stale_claim' || f.kind === 'wedged_gate_sibling')
      .map((f) => ({ step: f.step, state: f.evidence?.['state'] }));
    expect(claimFindings).toEqual(
      summary.stuck_claims!.map((c) => ({ step: c.step, state: c.state })),
    );

    const capabilityFindings = summary
      .run_health!.filter((f) => f.kind === 'capability_block')
      .map((f) => ({ step: f.step, requirement: f.evidence?.['requirement'] }));
    expect(capabilityFindings).toEqual(
      summary.capability_blocks!.map((b) => ({ step: b.step, requirement: b.requirement })),
    );
  });

  it('run_health never alters next_actions_status on the gate path (status-invariant, deliverable-2 mandate)', async () => {
    // A gate_waiting run with a wedged NON-gated sibling — run_health fires (wedged_gate_sibling)
    // but status MUST stay awaiting_human (drivers key on it).
    const run = makeRun({
      run_phase: 'gate_waiting',
      in_progress_steps: ['gated', 'branch_b'],
      claims: {
        gated: { deadline: null },
        branch_b: { deadline: new Date(Date.now() - 60_000).toISOString() },
      },
      pending_gate: {
        gate_id: 'g1',
        step_name: 'gated',
        choices: ['approve'],
        opened_at: new Date().toISOString(),
        preview: {},
      },
    });
    const store = makeFullFidelityStore(run);
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store });

    expect(summary.next_actions_status).toBe('awaiting_human');
    expect(summary.run_health).toBeDefined();
    expect(summary.run_health![0]).toMatchObject({ kind: 'wedged_gate_sibling', step: 'branch_b' });
  });

  it('the claims-field fidelity caveat fires when the store declares persistsClaims: false', async () => {
    const run = makeRun({ updated_at: new Date().toISOString() }); // recent — isolate from run_health
    const store: RunStore = declared({
      clock: doubleClock,
      settleStep: noSettle,
      persistsClaims: false,
      persistedRunRecordFields: new Set([
        'capability_blocks',
        'workflow_context_snapshots',
        'extension_identity',
      ]),
      async get() {
        return snap(run);
      },
      async create() {
        throw new Error('not exercised');
      },
      async update() {
        throw new Error('not exercised');
      },
      scan: notScanned,
      ...neverPurges,
      async claimStep() {
        throw new Error('not exercised');
      },
    });
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store });
    expect(summary.warnings).toBeDefined();
    expect(summary.warnings!.some((w) => w.includes("'claims'"))).toBe(true);
  });

  it('the claims-field fidelity caveat stays silent when the store declares persistsClaims: true', async () => {
    const run = makeRun({ updated_at: new Date().toISOString() }); // recent — isolate from run_health
    const store = makeFullFidelityStore(run);
    const summary = await handleGetRunState({ run_id: 'r1' }, { runStore: store });
    expect(summary.warnings).toBeUndefined();
  });
});

describe('get_run_state — definition_unresolvable carries the composed sentence (issue #558 PR-T, R12)', () => {
  it('#616 PR-2c c5c: a damaged copy with NO file (a database row) — the finding names the re-register act alone, never a file to remove', async () => {
    const h = await makeTempHome();
    try {
      const ws = h.stores.workflowStore;
      const err = storedCopyFaultError('wf', { kind: 'not_a_workflow', fault: 'no_steps' });
      vi.spyOn(ws, 'get').mockRejectedValue(err);
      const summary = await handleGetRunState(
        { run_id: 'r1' },
        { runStore: makeFullFidelityStore(makeRun()), workflowStore: ws },
      );
      const f = summary.run_health?.find((x) => x.kind === 'definition_unresolvable');
      // (a) red when core's pathless branch is reverted: "; if it was never registered from a
      //     source, remove the file (rm ) instead." ends the finding the agent polls; (b) prints the
      //     status and the finding's reason.
      expect({ status: summary.next_actions_status, reason: f?.reason }).toEqual({
        status: 'workflow_unresolved',
        reason:
          `${err.message}. To end the run: realm run abandon r1. To repair: re-register the ` +
          'workflow from its source (realm workflow register <path-to-workflow>), then retry.',
      });
    } finally {
      vi.restoreAllMocks();
      await h.cleanup();
    }
  });

  // The real case: a run is under way when something other than Realm damages its workflow's stored
  // copy. The agent polling the run must be told what happened and how to end the run, and must not be
  // told to repair a copy the store cannot say how to repair.
  it("#616 PR-2c c10b-2b: the pointer arm on the real store (a run's copy planted as not JSON after the run began) — the finding is the store's pointer sentence and the way to end the run, with no repair clause", async () => {
    const h = await makeTempHome();
    try {
      await h.stores.workflowStore.register(basicDef);
      const { record: run } = await h.stores.runStore.create({
        workflowId: 'wf',
        workflowVersion: 1,
        params: {},
      });
      await plantRegistryRow(h.path, { id: 'wf', text: '{ not json' });

      const summary = await handleGetRunState(
        { run_id: run.id },
        { runStore: h.stores.runStore, workflowStore: h.stores.workflowStore },
      );
      const f = summary.run_health?.find((x) => x.kind === 'definition_unresolvable');
      // (1) red when the pointer arm is rendered with a repair act (a "To repair:" clause, `repairActFor`),
      //     when the store's pointer sentence changes, or when the way to end the run goes; (2) prints the
      //     status and the finding's reason.
      expect({ status: summary.next_actions_status, reason: f?.reason }).toEqual({
        status: 'workflow_unresolved',
        reason:
          "The registered copy of workflow 'wf' is missing from the store or is not JSON: something other than Realm changed the database. Register the workflow again from its source; if this message comes back, restore the database from a backup. " +
          `To end the run: realm run abandon ${run.id}.`,
      });
    } finally {
      await h.cleanup();
    }
  });
});
