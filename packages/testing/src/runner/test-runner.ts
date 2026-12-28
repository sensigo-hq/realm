// Test runner — drives a workflow to completion per fixture and reports results.
import {
  loadWorkflowFromFile,
  findEligibleSteps,
  ExtensionRegistry,
  assertRegistryLine,
  createDefaultRegistry,
  executeChain,
  advanceRun,
  propagateSkips,
  describePending,
  judgedSnapshotOf,
  withFullStop,
  type EngineReply,
  type Snapshot,
  type WorkflowDefinition,
  type ExtensionManifest,
  type StepHandler,
  type Processor,
  composeWaysAt,
  cannotGoOnUntilCorrected,
  libraryCannotRunWords,
  listedFilesKeeperOf,
  persistsField,
  setListedFilesKeeper,
  startIdentityEntry,
} from '@sensigo/realm';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { InMemoryStore } from '../store/in-memory-store.js';
import { loadFixturesFromDir, type TestFixture } from '../fixtures/fixture-loader.js';
import { rememberedRunsOf } from '../fixtures/remembered.js';
import { MockServiceRecorder } from '../mocks/mock-service.js';
import { createAgentDispatcher } from '../mocks/mock-agent.js';
import { createGateResponder } from '../mocks/mock-gate.js';
import { createTripwireAdapter } from '../mocks/tripwire-adapter.js';
import { assertFinalState } from '../assertions/evidence.js';

/** Result of a single fixture test run. */
export interface TestResult {
  /** Fixture name. */
  name: string;
  passed: boolean;
  /** Error message if passed === false. */
  error?: string;
}

/** Options for runFixtureTests. */
export interface RunFixtureTestsOptions {
  /** Path to workflow.yaml or to the directory containing workflow.yaml. */
  workflowPath: string;
  /** Path to a directory containing *.yaml fixture files. */
  fixturesPath: string;
  /**
   * Optional ExtensionRegistry. If provided, handlers and adapters registered
   * here are available as a fallback in the dispatcher. If omitted, a new empty
   * registry is created per fixture run.
   */
  registry?: ExtensionRegistry;
  /**
   * Project extensions loaded for the workflow (registry + manifest from the CLI loader).
   * Extension HANDLERS and PROCESSORS merge REAL into the fixture registry — testing custom
   * handlers is the point. Extension ADAPTER names the fixture does not mock get a tripwire
   * adapter (throws instead of hitting a real service) in BOTH leak paths: the execution-loop
   * registry lookup and the mock-agent dispatcher fallback.
   */
  extensions?: { registry: ExtensionRegistry; manifest: ExtensionManifest };
  /**
   * An ALREADY-LOADED workflow definition (issue #450). When provided, the runner uses it
   * verbatim and performs NO load of its own — which also means it prints no load-time warnings,
   * because the caller that loaded it owns surfacing them.
   *
   * This exists because `realm workflow test` loaded the same file the runner did, so every
   * loader warning printed twice. The CLI now loads once, prints once, and hands the definition
   * down.
   *
   * When ABSENT the runner loads as it always has — the published contract for direct callers is
   * unchanged, and pinned.
   *
   * `workflowPath` stays REQUIRED and simply becomes load-inert when this is supplied (its only
   * consumer is that load). Keeping it required avoids turning this interface into a union for a
   * field every caller already has to hand.
   */
  definition?: WorkflowDefinition;
}

/**
 * Builds the per-fixture registries. Exported for direct testing of the fail-if-unmocked
 * guarantees — the tripwire must be present in BOTH leak paths.
 *
 * - `fixtureRegistry`: defaults + fixture mocks (+ extension handlers/processors real,
 *   + tripwires for unmocked extension adapters). Used by the execution loop.
 * - `fallbackRegistry`: the mock-agent dispatcher fallback — caller-provided entries plus
 *   the same extension handlers/processors and tripwires.
 * @internal
 */
export function buildFixtureRegistries(
  fixture: TestFixture,
  definition: WorkflowDefinition,
  options: Pick<RunFixtureTestsOptions, 'registry' | 'extensions'>,
): { fixtureRegistry: ExtensionRegistry; fallbackRegistry: ExtensionRegistry | undefined } {
  // #828 unit 2b correction 1: a caller's registry of another Realm release is refused on both paths,
  // with `extensions` or without (where it would be the dispatcher's fallback), before any use.
  assertRegistryLine(options.registry, 'the registry handed to runFixtureTests', ExtensionRegistry);
  // Build per-fixture registry: start from built-in adapters, then overlay
  // mock adapters so fixture mocks take precedence over the real ones.
  const fixtureRegistry = createDefaultRegistry();
  // A step that is handed the place of a listed file gets a copy, as in a run.
  const keep = listedFilesKeeperOf(options.extensions?.registry ?? options.registry);
  if (keep !== undefined) setListedFilesKeeper(fixtureRegistry, keep);
  const mockedAdapterNames = new Set<string>();
  const unmatchedMockKeys: string[] = [];
  for (const [serviceName, mockOps] of Object.entries(fixture.mocks)) {
    const serviceDef = definition.services?.[serviceName];
    if (serviceDef !== undefined) {
      const recorder = new MockServiceRecorder(serviceDef.adapter, mockOps);
      fixtureRegistry.register('adapter', serviceDef.adapter, recorder);
      mockedAdapterNames.add(serviceDef.adapter);
    } else {
      // A mock naming no service in the workflow — surfaced in the tripwire error.
      unmatchedMockKeys.push(serviceName);
    }
  }

  // Project extensions: real handlers/processors in, tripwires for unmocked adapters.
  let fallbackRegistry = options.registry;
  if (options.extensions !== undefined) {
    const ext = options.extensions;
    // Preserve any caller-provided fallback entries underneath the extension material. #828 unit 2b:
    // each is copied with its source (`built_in` included), never re-registered as the runner's own.
    const extFallback = new ExtensionRegistry();
    if (options.registry !== undefined) {
      const caller = options.registry;
      for (const n of caller.names('adapter')) extFallback.copyEntry(caller, 'adapter', n);
      for (const n of caller.names('handler')) extFallback.copyEntry(caller, 'handler', n);
      for (const n of caller.names('processor')) extFallback.copyEntry(caller, 'processor', n);
    }
    // Real extension handlers/processors merge in — testing them is the point.
    // EXCEPT secret-bearing handlers (manifest config contains ${secret:} refs): they were
    // constructed with SENTINEL credentials — executing them would exercise fake-credential
    // I/O. The runner FAILS the fixture the first time such a handler executes.
    const secretBearing = new Set(ext.manifest.secret_bearing_handlers ?? []);
    for (const name of ext.manifest.handlers) {
      if (secretBearing.has(name)) {
        const poisoned: StepHandler = {
          id: name,
          execute: async () => {
            throw new Error(
              `handler '${name}' is secret-bearing; fixture tests cannot exercise it — ` +
                `adapter-mediate its I/O or exclude the step.`,
            );
          },
        };
        fixtureRegistry.register('handler', name, poisoned);
        extFallback.register('handler', name, poisoned);
        continue;
      }
      if (ext.registry.has('handler', name)) {
        fixtureRegistry.copyEntry(ext.registry, 'handler', name);
        extFallback.copyEntry(ext.registry, 'handler', name);
      }
    }
    const secretBearingProcessors = new Set(ext.manifest.secret_bearing_processors ?? []);
    for (const name of ext.manifest.processors) {
      if (secretBearingProcessors.has(name)) {
        const poisoned: Processor = {
          id: name,
          process: async () => {
            throw new Error(
              `processor '${name}' is secret-bearing; fixture tests cannot exercise it — ` +
                `keep processors pure or exclude the step.`,
            );
          },
        };
        fixtureRegistry.register('processor', name, poisoned);
        extFallback.register('processor', name, poisoned);
        continue;
      }
      if (ext.registry.has('processor', name)) {
        fixtureRegistry.copyEntry(ext.registry, 'processor', name);
        extFallback.copyEntry(ext.registry, 'processor', name);
      }
    }
    // Fail-if-unmocked: every extension-provided adapter name without a fixture mock trips
    // in BOTH leak paths — never silently real.
    for (const name of ext.manifest.adapters) {
      if (mockedAdapterNames.has(name)) continue;
      const tripwire = createTripwireAdapter(name, unmatchedMockKeys);
      fixtureRegistry.register('adapter', name, tripwire);
      extFallback.register('adapter', name, tripwire);
    }
    fallbackRegistry = extFallback;
  }

  return { fixtureRegistry, fallbackRegistry };
}

async function runSingleFixture(
  fixture: TestFixture,
  definition: WorkflowDefinition,
  options: RunFixtureTestsOptions,
): Promise<TestResult> {
  try {
    // Gap 3, unit 3c: what earlier runs saved. An entry no step could have saved fails the test here.
    const earlier = rememberedRunsOf(definition, fixture.remembered ?? []);
    if ('problem' in earlier) return { name: fixture.name, passed: false, error: earlier.problem };

    const store = new InMemoryStore();

    const { fixtureRegistry, fallbackRegistry } = buildFixtureRegistries(
      fixture,
      definition,
      options,
    );

    const dispatcher = createAgentDispatcher(
      definition,
      fixtureRegistry,
      fixture.agent_responses,
      fallbackRegistry,
      fixture.agent_errors,
    );

    const made = await store.create({
      workflowId: definition.id,
      workflowVersion: definition.version,
      definition,
      params: fixture.params,
      // #729 PR-3 correction 5 (J-5): a run of a project the CLI loader loaded is born with that
      // project's identity; a registry with none writes none.
      ...(startIdentityEntry(options.extensions?.registry) !== undefined &&
      persistsField(store, 'extension_identity')
        ? { extensionIdentity: [startIdentityEntry(options.extensions?.registry)!] }
        : {}),
    });
    const run = made.record;
    const runId = run.id;
    for (const saved of earlier.at(made.at)) store.seedMemory(saved);
    // A run that reserved a memory and isn't finished: an open run of the workflow that did as much.
    for (const asks of earlier.waiting) {
      const other = await store.create({
        workflowId: definition.id,
        workflowVersion: definition.version,
        definition,
        params: {},
      });
      await store.memory!.reserve!(asks(other.record, made.at));
    }

    const maxIterations = Object.keys(definition.steps).length * 2 + 10;
    let iterations = 0;
    // #715 (b) (D6-17): the reading `currentRun` was read or written at — its view is judged there.
    // #729 CW-1b part 2: held as one snapshot (its lease facts too); `currentRun` and `currentAt`
    // are set only through `hold`.
    let currentSnap: Snapshot = made;
    let currentRun = made.record;
    let currentAt = made.at;
    const hold = (next: Snapshot): void => {
      currentSnap = next;
      currentRun = next.record;
      currentAt = next.at;
    };
    // Tracks how many times each step has been resumed after a mock error.
    const stepResumeCount: Record<string, number> = {};
    // #715 (b) (D6-17, Amendment 4): after an engine call, the snapshot the engine judged its reply
    // on becomes the held one — the run is never read again for it. A reply that carries none
    // loaded no run (an error reply): the fixture fails with the engine's own words.
    const holdJudged = (reply: EngineReply): string | undefined => {
      const judged = judgedSnapshotOf(reply);
      if (judged === undefined) {
        return reply.errors[0] ?? reply.context_hint;
      }
      hold(judged);
      return undefined;
    };

    while (!currentRun.terminal_state) {
      if (iterations++ >= maxIterations) {
        return {
          name: fixture.name,
          passed: false,
          error: 'Workflow stalled: exceeded maximum loop iterations',
        };
      }

      const eligibleSteps = findEligibleSteps(definition, currentRun);
      if (eligibleSteps.length === 0 && currentRun.pending_gate === undefined) {
        return {
          name: fixture.name,
          passed: false,
          error: `Workflow stalled: no eligible steps in phase '${currentRun.run_phase}'`,
        };
      }

      // If a gate is open, respond to it and continue.
      if (currentRun.pending_gate !== undefined) {
        const gateResult = await createGateResponder(
          store,
          definition,
          runId,
          fixture.gate_responses ?? {},
        );
        if (gateResult.status === 'error') {
          return {
            name: fixture.name,
            passed: false,
            error: gateResult.errors[0] ?? 'Unknown gate response error',
          };
        }
        const gateHeld = holdJudged(gateResult);
        if (gateHeld !== undefined) return { name: fixture.name, passed: false, error: gateHeld };
        continue;
      }

      // issue #625 PR-2a (decisions C70, C75): when nothing else can run here — no question open,
      // no act, no agent step ready, nothing in flight — and a step is refused before its claim (an
      // engine step for trust, precondition or input schema; an agent step for trust or precondition,
      // decision C82), the fixture fails naming each step that cannot
      // run and its check, in core's own clause, instead of running to the iteration cap. Never a
      // run-level way out (`realm run advance` / `abandon`): this run lives in the runner's memory
      // and no command reaches it. A step whose handler or adapter this fixture's registry lacks
      // does not stop the fixture here on its own: the engine's call below (`advanceRun`) attempts
      // it, and the fixture fails with the engine's own message, as a chained step that needs it does. Beside a step
      // refused before its claim, it is named here too, with the other steps that cannot run.
      const viewAt = currentAt;
      const pending = describePending(definition, currentSnap, fixtureRegistry);
      // #729 PR-0 (Part C, F10): the runner is a library door — it reads the run's ways, composed by
      // core, and words them with the library's words (`libraryCannotRunWords`).
      // Read as a run held to no version, so the words name no `realm run move` for it either.
      const { definition: _held, ...unheld } = currentRun;
      const ways = composeWaysAt(unheld, viewAt, {
        definition,
        registry: fixtureRegistry,
        persistsClaims: store.persistsClaims === true,
        lease_facts: currentSnap.lease_facts,
      });
      if (cannotGoOnUntilCorrected(ways)) {
        return {
          name: fixture.name,
          passed: false,
          error: [
            'Workflow stalled: nothing else can run.',
            ...ways.unavailable
              .map((u) => (u.verb === 'run_step' ? libraryCannotRunWords(u) : undefined))
              .filter((words): words is string => words !== undefined)
              .map((words) => withFullStop(words)),
          ].join('\n'),
        };
      }

      // F10 (review G5-1): the engine's work — an expired question's declared `on_expiry`, the guards
      // and the `auto` steps it owes — runs through the one call production makes for it,
      // `advanceRun`, with this fixture's registry, so a bare step records what the engine records
      // (its one dependency's output, or the run's params) and never `{}` named by the runner; a
      // fixture passes or fails as production does. Its order is production's: every step that can
      // run, then the one attempt of a step whose handler or adapter this registry lacks (decision
      // C23), which fails the fixture with the engine's own message — never a spin to the iteration
      // cap.
      const capabilityAttempt = pending.engine_runnable.some((e) => e.refused_by === 'capability');
      if (pending.owed.length > 0 || capabilityAttempt) {
        const advanced = await advanceRun(store, definition, { runId, registry: fixtureRegistry });
        if (advanced.status === 'error') {
          return {
            name: fixture.name,
            passed: false,
            error: advanced.errors[0] ?? 'Unknown error from step execution',
          };
        }
        const advanceHeld = holdJudged(advanced);
        if (advanceHeld !== undefined) {
          return { name: fixture.name, passed: false, error: advanceHeld };
        }
        continue;
      }

      // An agent step: the first one the run's view offers (decision C82: an agent step refused
      // before its claim is never offered), with the fixture's pre-built answer as its input, so the
      // engine's input_schema validation passes before the dispatcher runs — through `executeChain`,
      // whose chain runs what the answer makes owed, as before.
      const nextStep = pending.agent_steps[0];
      if (nextStep === undefined) {
        return {
          name: fixture.name,
          passed: false,
          error: `Workflow stalled: no eligible steps in phase '${currentRun.run_phase}'`,
        };
      }
      const stepInput = (fixture.agent_responses[nextStep] ?? {}) as Record<string, unknown>;
      const envelope = await executeChain(store, definition, {
        runId,
        command: nextStep,
        input: stepInput,
        dispatcher,
        registry: fixtureRegistry,
      });

      if (envelope.status === 'error') {
        // If this step has mock errors configured and we haven't exhausted them yet,
        // simulate `realm run resume --from <step>`: remove the step from failed_steps
        // to make it eligible again, then continue the loop.
        const mockErrors = fixture.agent_errors?.[nextStep];
        const resumesDone = stepResumeCount[nextStep] ?? 0;
        if (mockErrors !== undefined && resumesDone < mockErrors.length) {
          stepResumeCount[nextStep] = resumesDone + 1;
          const { record: failedRun } = await store.get(runId);
          // issue #367: `sealed_by` joins the strip — this simulated resume flips the run live
          // again, so the seal fact must leave in the same write (the ORPHANED boundary clause
          // would otherwise refuse the update below).
          const { terminal_reason: _tr, sealed_by: _sb, ...rest } = failedRun;
          const newFailedSteps = rest.failed_steps.filter((s) => s !== nextStep);
          // Recompute skipped_steps: the old skips were derived with nextStep in
          // failed_steps. Re-derive from scratch so steps that were only skipped
          // because of this failure become eligible again on the retry.
          const tempRun = { ...rest, failed_steps: newFailedSteps, skipped_steps: [] as string[] };
          // #111: propagateSkips' return shape changed from string[] to { skipped, details } —
          // this caller is outside the issue #111 prompt's stated damage rails (packages/testing
          // is not in the touch-only file list) but was found to be a real 9th call site during
          // implementation (grep found it; the prompt's anchors counted only 8: the 7 in
          // execution-loop.ts + resume.ts). Left as a same-behavior destructure — no skip_details
          // handling added here, since nothing in packages/testing reads that field. Flagged in
          // the implementation report as a discovered anchor discrepancy.
          const { skipped: newSkippedSteps } = propagateSkips(tempRun, definition);
          // #715 (b): the held snapshot is the write's own — never a read after it.
          hold(
            await store.update({
              ...rest,
              failed_steps: newFailedSteps,
              skipped_steps: newSkippedSteps,
              terminal_state: false,
            }),
          );
          continue;
        }
        return {
          name: fixture.name,
          passed: false,
          error: envelope.errors[0] ?? 'Unknown error from step execution',
        };
      }

      const chainHeld = holdJudged(envelope);
      if (chainHeld !== undefined) return { name: fixture.name, passed: false, error: chainHeld };
    }

    // Assert final phase.
    assertFinalState(currentRun, fixture.expected.final_state);

    // Assert skipped_steps when declared — exact set equality.
    if (fixture.expected.skipped_steps !== undefined) {
      const actualSkipped = [...currentRun.skipped_steps].sort();
      const expectedSkipped = [...fixture.expected.skipped_steps].sort();
      if (JSON.stringify(actualSkipped) !== JSON.stringify(expectedSkipped)) {
        throw new Error(
          `Expected skipped_steps ${JSON.stringify(expectedSkipped)} but got ${JSON.stringify(actualSkipped)}`,
        );
      }
    }

    // Assert expected evidence entries if provided.
    if (fixture.expected.evidence !== undefined) {
      for (const expected of fixture.expected.evidence) {
        const snap = currentRun.evidence.find(
          (e) =>
            e.step_id === expected.step_id &&
            e.kind !== 'gate_response' &&
            (expected.status === undefined || e.status === expected.status),
        );
        if (snap === undefined) {
          const statusClause =
            expected.status !== undefined ? ` with status '${expected.status}'` : '';
          throw new Error(
            `Expected evidence for step '${expected.step_id}'${statusClause} not found`,
          );
        }
      }
    }

    return { name: fixture.name, passed: true };
  } catch (err) {
    return {
      name: fixture.name,
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Runs all fixture tests for the workflow.
 * Returns TestResult[] (one per fixture).
 */
export async function runFixtureTests(options: RunFixtureTestsOptions): Promise<TestResult[]> {
  const workflowFilePath =
    options.workflowPath.endsWith('.yaml') || options.workflowPath.endsWith('.yml')
      ? options.workflowPath
      : existsSync(join(options.workflowPath, 'workflow.yaml'))
        ? join(options.workflowPath, 'workflow.yaml')
        : options.workflowPath;

  // issue #450: the caller's definition wins, and skips the load entirely.
  const definition = options.definition ?? loadWorkflowFromFile(workflowFilePath);
  const fixtures = loadFixturesFromDir(options.fixturesPath);

  return Promise.all(fixtures.map((fixture) => runSingleFixture(fixture, definition, options)));
}

/** Result of a single fixture test run. */
