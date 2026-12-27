// @sensigo/realm-testing — testing utilities for Realm workflows

// Store
export { InMemoryStore } from './store/in-memory-store.js';
export type { EarlierRun } from './store/in-memory-store.js';
export {
  perRunArtifactStoreContract,
  ARTIFACT_STORE_LAWS,
} from './store/per-run-artifact-store-contract.js';
export type {
  ArtifactStoreLaw,
  ArtifactStoreContractCase,
  PerRunArtifactStoreContractAdapter,
} from './store/per-run-artifact-store-contract.js';
export {
  runStoreFidelityContract,
  RUN_STORE_FIDELITY_LAWS,
} from './store/run-store-fidelity-contract.js';
// issue #620 PR-C: keeping a store's release-line declaration true.
export { storeReleaseLineLaw } from './store/store-release-line-law.js';
export type {
  RunStoreFidelityLaw,
  RunStoreFidelityContractCase,
  RunStoreFidelityContractAdapter,
} from './store/run-store-fidelity-contract.js';
export {
  fencedTraceBufferContract,
  FENCED_TRACE_BUFFER_LAWS,
} from './store/fenced-trace-buffer-contract.js';
export { createFenceRunSource, fenceTestRun } from './store/fence-run-source.js';
export type {
  FenceRunSource,
  FenceRunControl,
  FenceRunPark,
  ParkedRead,
} from './store/fence-run-source.js';
export type {
  FencedTraceBufferLaw,
  FencedTraceBufferContractCase,
  FencedTraceBufferContractAdapter,
} from './store/fenced-trace-buffer-contract.js';
export {
  settlementContract,
  defaultSettlementFixture,
  SETTLEMENT_LAWS,
} from './store/settlement-contract.js';
export type {
  SettlementLaw,
  SettlementContractCase,
  SettlementContractAdapter,
  SettlementFixture,
} from './store/settlement-contract.js';

// issue #715 (a) (D6-36): the store's time laws, as their own family.
export { storeClockContract, STORE_CLOCK_LAWS } from './store/store-clock-contract.js';
export type {
  StoreClockLaw,
  StoreRoute,
  StoreClockContractAdapter,
  StoreClockContractCase,
} from './store/store-clock-contract.js';

// issue #729, the claim window (CW-1): the laws of a store's claim leases, and a lease port in memory.
export { leasePortContract, LEASE_PORT_LAWS } from './store/lease-port-contract.js';
export type {
  LeasePortLaw,
  LeasePortContractAdapter,
  LeasePortContractCase,
  LeaseTestHome,
  LeaseHolder,
  LeaseHomeFiles,
} from './store/lease-port-contract.js';
export { createLeaseDouble } from './store/lease-double.js';
export type { LeaseDouble, LeaseDoubleState } from './store/lease-double.js';
// issue #729, the claim window (CW-1b): the laws that every run a store with leases returns carries
// its claims' lease facts.
export { leaseFactsContract, LEASE_FACTS_LAWS } from './store/lease-facts-contract.js';
export type {
  LeaseFactsLaw,
  LeaseFactsContractAdapter,
  LeaseFactsContractCase,
  LeaseFactsTestStore,
} from './store/lease-facts-contract.js';
// issue #729, the claim window (CW-2a): the laws of a claim taken under a lease its caller holds.
export { leasedClaimContract, LEASED_CLAIM_LAWS } from './store/leased-claim-contract.js';
export type {
  LeasedClaimLaw,
  LeasedClaimContractAdapter,
  LeasedClaimContractCase,
  LeasedClaimTestStore,
} from './store/leased-claim-contract.js';
// issue #729, the claim window (CW-3b): the laws of the engine's automatic take-back of a step whose
// lease no program holds.
export { takeBackContract, TAKE_BACK_LAWS } from './store/take-back-contract.js';
export type {
  TakeBackLaw,
  TakeBackContractAdapter,
  TakeBackContractCase,
  TakeBackTestStore,
} from './store/take-back-contract.js';
// issue #597, D1a: the laws of a store's outbound ledger (`RunStore.outbound`).
export { outboundLedgerContract, OUTBOUND_LEDGER_LAWS } from './store/outbound-ledger-contract.js';
export type {
  OutboundLedgerLaw,
  OutboundLedgerContractAdapter,
  OutboundLedgerContractCase,
} from './store/outbound-ledger-contract.js';
// The laws of a store's unsaved tries (`RunStore.unsavedTries`).
export { unsavedTriesContract, UNSAVED_TRIES_LAWS } from './store/unsaved-tries-contract.js';
export type {
  UnsavedTriesLaw,
  UnsavedTriesContractAdapter,
  UnsavedTriesContractCase,
} from './store/unsaved-tries-contract.js';
// R1.3 callback A1a and A1b: the laws of a store's callback store (`RunStore.callbacks`), the door
// side and the sender side.
export { callbackStoreContract, CALLBACK_STORE_LAWS } from './store/callback-store-contract.js';
export type {
  CallbackStoreLaw,
  CallbackStoreContractAdapter,
  CallbackStoreContractCase,
} from './store/callback-store-contract.js';

// Clocks and test locations (issue #715 (a); D5 §6, D6-1, D6-20, D6-54)
export { settableClock, steppingClock, countingClock } from './clock/settable-clock.js';
export type { SettableClock, SettableClockOptions } from './clock/settable-clock.js';
export { createTestLocation } from './clock/test-location.js';
export type { TestLocation } from './clock/test-location.js';
// #616 PR-2c c10a-0: a test home for the SQLite store (no `runs/`).
export { createTestHome } from './clock/test-home.js';
export type { TestHome } from './clock/test-home.js';

// Fixtures
export {
  loadFixtureFromFile,
  loadFixtureFromString,
  loadFixturesFromDir,
} from './fixtures/fixture-loader.js';
export type { TestFixture, MockOperations } from './fixtures/fixture-loader.js';
export type { RememberedEntry } from './fixtures/remembered.js';

// Mocks
export { MockServiceRecorder } from './mocks/mock-service.js';
export type { RecordedCall } from './mocks/mock-service.js';
export { createAgentDispatcher } from './mocks/mock-agent.js';
export { createGateResponder } from './mocks/mock-gate.js';

// Assertions
export {
  assertFinalState,
  assertStepSucceeded,
  assertStepFailed,
  assertStepOutput,
  assertEvidenceHash,
} from './assertions/evidence.js';

// Unit test helpers
export { testStepHandler } from './helpers/test-step-handler.js';
export { testProcessor } from './helpers/test-processor.js';
export { testAdapter } from './helpers/test-adapter.js';

// Runner
export { runFixtureTests } from './runner/test-runner.js';
export type { TestResult, RunFixtureTestsOptions } from './runner/test-runner.js';

// Servers
export { startGitHubMockServer } from './servers/github-mock-server.js';
export type { GitHubMockServerHandle } from './servers/github-mock-server.js';

export { VERSION } from './version.js';
