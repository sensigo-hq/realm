// #715 (b) (04 §A.1, §B) — test support: THE clock census, every clock read in the production source
// with its class and reason. Read by the census test (`commands/clock-census-715b.test.ts`, both
// directions) and by the lint's mirror cell (`commands/lint-clock-715b.test.ts`: the clock rule's
// allowed sites are exactly the `outside` rows' functions).
import type { ClockReadClass } from '@sensigo/realm';

export type Entry = readonly [count: number, cls: ClockReadClass, why: string];

const SYSTEM_CLOCK =
  'the system clock itself — the one place a store on an ordinary folder reads the wall';
const REQUEST_START =
  "request_start: minted in the provider, before any store is in scope (the provider bills on its own day); beyond that day, compared only with another request's start (the gap before a missed request, on its stated basis; never a safety fact: nothing destructive or order-bearing gates on it)";
const MONOTONIC = 'a duration on the monotonic clock (elapsed, a budget, a timeout)';
const TRY_SENT_AT =
  "watcher W1b: a failed model try's sent_at, minted in the provider's retry loop before any store is in scope; compared only with its request's request_start and its other tries' sent_at (the step view's earliest start), never a safety fact: nothing destructive or order-bearing gates on it";

/**
 * THE LIST: every clock read in the production source. A row is
 * `<package path>#<enclosing function>#<kind>`: [how many in that function, class, why].
 */
export const CENSUS: Record<string, Entry> = {
  'cli/src/agent/auto-prices.ts#settleAutoFromPriceFile#new Date()': [
    1,
    'outside',
    'Amendment 6: the price row in force on the UTC day the next request is billed on; reads no RunRecord instant; nothing is stored with it; a price file is a real-world fact',
  ],
  'cli/src/agent/model-look.ts#hasPassed#new Date()': [
    1,
    'outside',
    "whether the day a vendor plans to stop a model has passed: compared with the vendor's day, never with a run's instant; nothing is stored with it",
  ],
  'cli/src/agent/model-wait.ts#ModelWait.answered#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/agent/model-wait.ts#ModelWait.failed#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/agent/drive-failure.ts#buildEntry#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/agent/drive-failure.ts#buildEntryUnsafe#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/agent/earlier-runs.ts#readEarlierRuns#clock.now()': [
    1,
    'read',
    "the start of the read's window, compared with updated_at, the store's own stamp",
  ],
  'cli/src/agent/gate/slack-gate-notifier.ts#at#clock.now()': [
    1,
    'read',
    "#964: a question reminder's or escalation's waiter, reading the store's clock once when it fires: compared with the occurrence instants, opened_at and expires_at (startGateReminderTimers), to compose its age and to skip what a later due occurrence or the question's expiry replaces",
  ],
  'cli/src/agent/gate/slack-gate-notifier.ts#retry#clock.now()': [
    1,
    'read',
    "#597 D1b: a reminder's one retry after a held lease or an unmarked post, when the refusal carried no lease deadline: it waits OUTBOUND_LEASE_SECONDS from the store's clock's reading",
  ],
  'cli/src/agent/gate/slack-gate-server.ts#startSlackGateServer#Date.now()': [
    1,
    'outside',
    "Slack's request-signature window (Slack's clock against the host's)",
  ],
  // Gap 2, unit (i-b): createOnce is driveCreate's former body (its two reads); the retry loop's
  // reads time the cap of one model request with its tries and waits (correction 1: the request's
  // time, which a fired cap and every failed end of a request record, is read in requestElapsed).
  'cli/src/agent/providers/agent-utils.ts#beforeDeadline#performance.now()': [
    1,
    'duration',
    MONOTONIC,
  ],
  'cli/src/agent/providers/agent-utils.ts#createOnce#performance.now()': [2, 'duration', MONOTONIC],
  'cli/src/agent/providers/agent-utils.ts#parseRetryAfterMs#Date.now()': [
    1,
    'outside',
    "Retry-After's HTTP date, against the host's clock",
  ],
  'cli/src/agent/providers/agent-utils.ts#requestElapsed#performance.now()': [
    1,
    'duration',
    MONOTONIC,
  ],
  // Per-step models, piece 9: the time of one request with its pauses.
  'cli/src/agent/providers/agent-utils.ts#sendWaiting#performance.now()': [
    2,
    'duration',
    MONOTONIC,
  ],
  // Watcher W1b: a failed try's `sent_at`, taken right before its send.
  'cli/src/agent/providers/agent-utils.ts#trySendTime#new Date()': [1, 'outside', TRY_SENT_AT],
  'cli/src/agent/providers/agent-utils.ts#tryModelRequest#performance.now()': [
    3,
    'duration',
    MONOTONIC,
  ],
  'cli/src/agent/providers/anthropic-provider.ts#AnthropicProvider.callStepWithToolsInternal#performance.now()':
    [3, 'duration', MONOTONIC],
  'cli/src/agent/providers/anthropic-provider.ts#bounded#new Date()': [2, 'outside', REQUEST_START],
  'cli/src/agent/providers/anthropic-provider.ts#makeRequest#new Date()': [
    2,
    'outside',
    REQUEST_START,
  ],
  'cli/src/agent/providers/openai-provider.ts#OpenAIProvider.callStepWithToolsInternal#performance.now()':
    [3, 'duration', MONOTONIC],
  'cli/src/agent/providers/openai-provider.ts#bounded#new Date()': [1, 'outside', REQUEST_START],
  'cli/src/agent/providers/openai-provider.ts#makeRequest#new Date()': [
    1,
    'outside',
    REQUEST_START,
  ],
  'cli/src/agent/providers/openai-provider.ts#timedCreate#new Date()': [
    1,
    'outside',
    REQUEST_START,
  ],
  'cli/src/agent/providers/openai-reasoning-provider.ts#makeRequest#new Date()': [
    1,
    'outside',
    REQUEST_START,
  ],
  'cli/src/agent/run-agent.ts#onStep#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/agent/run-agent.ts#driveRun#performance.now()': [5, 'duration', MONOTONIC],
  'cli/src/agent/run-agent.ts#driveRun#clock.now()': [
    5,
    'event',
    "a drive failure's instant (drive_failures[].at), written with the entry (02 §D.2)",
  ],
  'cli/src/agent/run-agent.ts#at#clock.now()': [
    1,
    'read',
    'per-step models, piece 9: the time of day until which a step waits for its model, for the line it says',
  ],
  'cli/src/agent/run-agent.ts#stopOnModels#clock.now()': [
    1,
    'event',
    "a drive failure's instant (drive_failures[].at), written with the entry (02 §D.2)",
  ],
  'cli/src/agent/run-agent.ts#sidecarStamp#new Date()': [
    1,
    'outside',
    "the failed-attempt sidecar line's own stamp (a log), compared with nothing on the run",
  ],
  'cli/src/agent/run-agent.ts#validationWedgeEntry#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/agent/startup-failure.ts#markSignalDeath#clock.now()': [
    1,
    'event',
    "Q1 (#592) unit c: listen's startup mark's instant (drive_failures[].at), written with the entry (02 §D.2)",
  ],
  'cli/src/agent/startup-failure.ts#markSignalDeath#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/agent/startup-failure.ts#recordStartupFailure#clock.now()': [
    1,
    'event',
    "Q1 (#592) unit c: the worker's startup mark's instant (drive_failures[].at), written with the entry (02 §D.2)",
  ],
  'cli/src/agent/step-cache-choices.ts#chooseStepCaches#Date.now()': [
    1,
    'outside',
    "the end of a step's last gap, standing for the next request's start; compared only with an earlier request's start",
  ],
  'cli/src/agent/step-try.ts#earlierTriesLines#clock.now()': [
    1,
    'read',
    "an earlier try's age in the line printed before its step runs again, compared with the row's saved_at, the store's own stamp",
  ],
  'cli/src/commands/drain.ts#runDrainAction#clock.now()': [
    1,
    'event',
    "`drain --void`'s evidence instant, written with the evidence",
  ],
  'cli/src/commands/export.ts#<module>#new Date()': [
    1,
    'outside',
    "the export bundle's own stamp (when it was exported), compared with nothing",
  ],
  'cli/src/commands/export.ts#buildExportBundle#new Date()': [
    1,
    'outside',
    "the export bundle's own stamp (a parameter default kept: an outside instant)",
  ],
  'cli/src/commands/listen-reminders.ts#makeReminderPass#performance.now()': [
    1,
    'duration',
    MONOTONIC,
  ],
  'cli/src/commands/listen-reminders.ts#spent#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/commands/listen-reminders.ts#remindOne#clock.now()': [
    4,
    'read',
    "#597 D3b: the reminder sender's readings of the store's clock for one question: the reading the due item is judged at (against opened_at, the post's ts and the ledger's lease deadlines), the reading a failed probe's next probe counts from, the reading the reminder is composed at (its true age), and the reading the outcome's pause or next probe counts from",
  ],
  'cli/src/commands/listen.ts#handle#clock.now()': [
    1,
    'event',
    "agent_started_at, on the store's clock (03 §A.4)",
  ],
  'cli/src/commands/listen.ts#handle#performance.now()': [1, 'duration', MONOTONIC],
  // Gap 3 unit 2b: the import's one reading per file, given to save() for the remembered entries.
  'cli/src/commands/run-import-core.ts#importFile#clock.now()': [
    1,
    'read',
    "the instant an imported run's remembered entries' expires_at is judged at: an entry already past it is not kept as memory",
  ],
  'cli/src/commands/run.ts#recordChange#performance.now()': [2, 'duration', MONOTONIC],
  'cli/src/commands/watch.ts#registerFile#new Date()': [1, 'outside', "a watch log line's stamp"],
  'cli/src/commands/watch.ts#renderProfilesGone#new Date()': [
    1,
    'outside',
    "a watch log line's stamp",
  ],
  'cli/src/extensions/extension-identity.ts#computeExtensionIdentity#new Date()': [
    1,
    'outside',
    'captured_at: minted when the project code loads, before any store (D6-67)',
  ],
  'cli/src/extensions/extension-identity.ts#errorExtensionIdentityEntry#new Date()': [
    1,
    'outside',
    'captured_at: minted when the project code loads, before any store (D6-67)',
  ],
  'cli/src/extensions/project-code.ts#take#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/extensions/old-copies.ts#markUsed#new Date()': [
    1,
    'outside',
    "the time a copy of project code or a kept Node was last used, set as its file's time; no run record",
  ],
  'cli/src/extensions/old-copies.ts#age#Date.now()': [
    1,
    'outside',
    "how old a file of a copy of project code is: its file time against the host's clock; no run record",
  ],
  'cli/src/lib/cacheability.ts#buildCacheabilityReport#new Date()': [
    1,
    'outside',
    "validate sizes a step's prompt with no run store; the instant only fills a context snapshot the render discards",
  ],
  'cli/src/lib/callback/delivery-pass.ts#makeCallbackPass#performance.now()': [
    1,
    'duration',
    MONOTONIC,
  ],
  'cli/src/lib/callback/delivery-pass.ts#spent#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/lib/callback/signature.ts#webhookTimestamp#Date.now()': [
    1,
    'outside',
    "callback C3a: a callback try's webhook-timestamp, whole seconds at the send, compared by the receiver with its own clock; reads no RunRecord instant; nothing is stored with it",
  ],
  'cli/src/lib/dedup-store.ts#FileDedupStore.check#Date.now()': [
    1,
    'outside',
    "the dedup window's bucket and TTL (#177): a delivery's age, no run record",
  ],
  'cli/src/lib/dedup-store.ts#FileDedupStore.cleanup#Date.now()': [
    1,
    'outside',
    "the dedup window's bucket and TTL (#177): a delivery's age, no run record",
  ],
  'cli/src/lib/dedup-store.ts#FileDedupStore.cleanup#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/lib/dedup-store.ts#FileDedupStore.record#Date.now()': [
    1,
    'outside',
    "the dedup window's bucket and TTL (#177): a delivery's age, no run record",
  ],
  'cli/src/lib/dedup-store.ts#InMemoryDedupStore.check#Date.now()': [
    1,
    'outside',
    "the dedup window's bucket and TTL (#177): a delivery's age, no run record",
  ],
  'cli/src/lib/dedup-store.ts#InMemoryDedupStore.evictExpired#Date.now()': [
    1,
    'outside',
    "the dedup window's bucket and TTL (#177): a delivery's age, no run record",
  ],
  'cli/src/lib/dedup-store.ts#InMemoryDedupStore.record#Date.now()': [
    1,
    'outside',
    "the dedup window's bucket and TTL (#177): a delivery's age, no run record",
  ],
  // #625 PR-2b, named keys: the home's clock, read once per command or request, judges a key's end.
  'cli/src/commands/serve-key.ts#serveKeyAdd#clock.now()': [
    1,
    'event',
    "a named key's making: its created_at, the instant its end is counted from, and the UTC day a last day (YYYY-MM-DD) must come after and be at most 3650 days from",
  ],
  'cli/src/commands/serve-key.ts#serveKeyList#clock.now()': [
    1,
    'read',
    "the instant each key's expires_at is judged at, for the list's (ended)",
  ],
  'cli/src/commands/serve.ts#admitKey#clock.now()': [
    1,
    'read',
    "the instant a request's named key's expires_at is judged at: an ended key is refused",
  ],
  'cli/src/commands/serve.ts#workingKeyCount#clock.now()': [
    1,
    'read',
    "serve's start: the instant each key's expires_at is judged at, for the start rule and the start line",
  ],
  'cli/src/lib/graceful-stop.ts#armGrace#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/lib/graceful-stop.ts#armYoung#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/lib/graceful-stop.ts#onConnection#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/lib/graceful-stop.ts#stop#performance.now()': [1, 'duration', MONOTONIC],
  // R1.2: a wait's own time, from its start to its end (the `waited_ms` of its line).
  'cli/src/lib/result-wait.ts#finish#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/lib/result-wait.ts#waitForRun#performance.now()': [1, 'duration', MONOTONIC],
  // R1.1: the read address's 1-second answer of a running or waiting run's phase from memory.
  'cli/src/lib/run-read-address.ts#monotonicNow#performance.now()': [1, 'duration', MONOTONIC],
  'cli/src/lib/settings-yes.ts#writeAnswers#new Date()': [
    1,
    'outside',
    "the day a person said yes or no to a folder's .env, shown by `realm trust --list`: compared with nothing",
  ],
  'cli/src/lib/webhook-verifiers.ts#verifyHmac#Date.now()': [
    1,
    'outside',
    "a webhook signature's window (the sender's clock against the host's)",
  ],
  'cli/src/lib/webhook-verifiers.ts#verifyStripe#Date.now()': [
    1,
    'outside',
    "a webhook signature's window (the sender's clock against the host's)",
  ],
  'cli/src/store/replay-store.ts#JsonFileReplayStore.save#new Date()': [
    1,
    'outside',
    "a replay file's own stamp",
  ],
  'core/src/adapters/adapter-utils.ts#parseRetryAfterHeader#Date.now()': [
    1,
    'outside',
    "Retry-After's HTTP date, against the host's clock",
  ],
  'core/src/adapters/token-bucket.ts#TokenBucketRateLimiter.constructor#performance.now()': [
    1,
    'duration',
    MONOTONIC,
  ],
  'core/src/engine/execution-loop.ts#advanceLoop#clock.now()': [
    1,
    'event',
    "a guard's evidence instant, read where the guard runs",
  ],
  'core/src/engine/execution-loop.ts#drainFinalizers#clock.now()': [
    4,
    'event',
    "a cleanup step's started/completed instants, written with its evidence",
  ],
  'core/src/engine/execution-loop.ts#elapsedCapMs#performance.now()': [1, 'duration', MONOTONIC],
  'core/src/engine/execution-loop.ts#executeStepBody#clock.now()': [
    8,
    'event',
    "a step's evidence instants (started, completed, settled, the abort, the model failure's, the compensating unclaim), written with them, and the instant a step asks again for the memory key it reserved, just before its call",
  ],
  'core/src/engine/execution-loop.ts#executeStepBody#performance.now()': [1, 'duration', MONOTONIC],
  // Reading in turns: how long this one has read, so that the others wait 20 ms at most.
  'core/src/engine/in-turns.ts#inTurns#performance.now()': [3, 'duration', MONOTONIC],
  'core/src/engine/workflow-context-loader.ts#keepNewTexts#clock.now()': [
    2,
    'event',
    "a text's loaded_at, when a file the run had not read is read, and the moment a listed program was looked at after that, written with the run (A.9)",
  ],
  'core/src/engine/workflow-context-loader.ts#workflowContextToStart#clock.now()': [
    2,
    'event',
    "a text's loaded_at, when a run is about to be created, and the moment a listed program was looked at after that, written with the run (A.9)",
  ],
  'core/src/store/take-reading.ts#takeRawReading#clock.now()': [
    1,
    'read',
    "THE store's reading: every write's instant and every read's `at` (01 §B)",
  ],
  'core/src/store/trace-buffer-store.ts#InMemoryTraceBufferStore.appendUnlocked#Date.now()': [
    1,
    'outside',
    'a trace buffer batch stamp (a log), compared with nothing on the run',
  ],
  'core/src/utils/clock.ts#arm#new Date()': [1, 'outside', SYSTEM_CLOCK],
  'core/src/utils/clock.ts#now#new Date()': [1, 'outside', SYSTEM_CLOCK],
  'core/src/utils/clock.ts#tick#new Date()': [1, 'outside', SYSTEM_CLOCK],
  'mcp-server/src/door.ts#McpDoor.constructor#performance.now()': [1, 'duration', MONOTONIC],
  'mcp-server/src/json-trace-buffer-store.ts#JsonTraceBufferStore.appendWithinCS#Date.now()': [
    2,
    'outside',
    'a trace buffer batch stamp (a log), compared with nothing on the run',
  ],
  'mcp-server/src/tools/execute-step.ts#emitFailedAttemptTelemetry#new Date()': [
    1,
    'outside',
    "a telemetry line's stamp",
  ],
  // #616 unit 8: how long the write path has waited for a busy store (its budget).
  'store-sqlite/src/connection.ts#RealmDb.#withLockAndBusyWait#performance.now()': [
    1,
    'duration',
    MONOTONIC,
  ],
  'testing/src/store/run-store-fidelity-contract.ts#run#Date.now()': [
    4,
    'outside',
    "the TCK brackets a system-clock store's stamp with the wall (01 §E)",
  ],
  // Gap 3, unit 2c: the memory laws' entries are written at the store's own reading.
  'testing/src/store/run-store-fidelity-contract.ts#memoryEntryTimes#clock.now()': [
    1,
    'event',
    "the memory laws stamp a remembered entry's completed_at with the store's own reading, as the engine stamps a step's, so a store that judges expiry by its clock at write still owes every row",
  ],
  // Gap 3, unit 2c correction 1: the import law dates its run from the store's own reading.
  'testing/src/store/run-store-fidelity-contract.ts#memoryImportRecord#clock.now()': [
    1,
    'event',
    "the import law's reading: the now it gives save, its entries written 30 whole days before it, so a store that fills a missing now from its own clock fails whatever that clock reads",
  ],
  // Gap 3, unit 3: the read law dates its entries, and the now it asks with, from the store's own reading.
  'testing/src/store/run-store-fidelity-contract.ts#memoryReadStart#clock.now()': [
    1,
    'event',
    "the read law's start: its entries and the now it gives rowsForKey are whole days from it, so a store that judges a row's time by its own clock, not the caller's now, fails whatever that clock reads",
  ],
  // Gap 3, the reservation: its law counts its days from the store's own reading.
  'testing/src/store/run-store-fidelity-contract.ts#offerRuns#clock.now()': [
    1,
    'event',
    "the reservation law's start: the now, since and until it gives reserve are whole days from it, so a store that judges a reservation by its own clock, not the caller's now, fails whatever that clock reads",
  ],
  'testing/src/store/settlement-contract.ts#run#clock.now()': [
    1,
    'read',
    "the TCK reads the store's own clock to state what the store must have read",
  ],
};

/** The `<package path>#<function>` sites of the `outside` rows — the clock rule's allowed sites. */
export function outsideSites(): string[] {
  return [
    ...new Set(
      Object.entries(CENSUS)
        .filter(([, [, cls]]) => cls === 'outside')
        .map(([k]) => k.slice(0, k.lastIndexOf('#'))),
    ),
  ].sort();
}
