# Testing package

<!-- description: Reference for @sensigo/realm-testing, the package for testing workflows, handlers, adapters and stores: every value and type it exports. -->

`@sensigo/realm-testing` is the package for testing workflows, handlers, adapters and stores from your own test files. It exports 52 values and 62 types. This page lists every one, with its signature and what it returns. The lists come from the package's built `index.js` and `index.d.ts`, and every output shown came from a call to the built package.

```bash
npm install --save-dev @sensigo/realm-testing
```

This page describes the package on the `main` branch. Version 0.45.0 exports 23 values. Version 0.46.0 added seven: `createFenceRunSource`, `fenceTestRun`, `storeReleaseLineLaw`, and the four lists of law names `RUN_STORE_FIDELITY_LAWS`, `SETTLEMENT_LAWS`, `ARTIFACT_STORE_LAWS` and `FENCED_TRACE_BUFFER_LAWS`. It also added four types, `FenceRunSource`, `FenceRunControl`, `FenceRunPark` and `ParkedRead`: version 0.45.0 has 19 types. The adapter that `fencedTraceBufferContract` takes changed with them (`fenceRuns` and `fenceRunPark` are new, and `fenceForm` has other values).

Nothing in the package depends on a test framework. A function that checks something throws an `Error` when the check fails, which any framework reports as a failed test.

To test a workflow from the command line, with no test file, see [Test a workflow](../guides/test-a-workflow.md).

## The exports

| Group                                                    | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Fixtures](#fixtures)                                    | `loadFixtureFromFile`, `loadFixtureFromString`, `loadFixturesFromDir`, `runFixtureTests`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [Driving a run](#driving-a-run)                          | `InMemoryStore`, `MockServiceRecorder`, `createAgentDispatcher`, `createGateResponder`                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [Assertions](#assertions)                                | `assertFinalState`, `assertStepSucceeded`, `assertStepFailed`, `assertStepOutput`, `assertEvidenceHash`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [Unit helpers](#unit-helpers)                            | `testStepHandler`, `testAdapter`, `testProcessor`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [GitHub stand-in](#github-stand-in)                      | `startGitHubMockServer`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [Clocks and test locations](#clocks-and-test-locations)  | `settableClock`, `steppingClock`, `countingClock`, `createTestLocation`, `createTestHome`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [Store contracts](#store-contracts)                      | `runStoreFidelityContract`, `settlementContract`, `defaultSettlementFixture`, `perRunArtifactStoreContract`, `fencedTraceBufferContract`, `createFenceRunSource`, `fenceTestRun`, `storeReleaseLineLaw`, `RUN_STORE_FIDELITY_LAWS`, `SETTLEMENT_LAWS`, `ARTIFACT_STORE_LAWS`, `FENCED_TRACE_BUFFER_LAWS`, `storeClockContract`, `STORE_CLOCK_LAWS`, `leasePortContract`, `LEASE_PORT_LAWS`, `createLeaseDouble`, `leaseFactsContract`, `LEASE_FACTS_LAWS`, `leasedClaimContract`, `LEASED_CLAIM_LAWS`, `takeBackContract`, `TAKE_BACK_LAWS` |
| [Store contracts](#store-contracts): the outbound ledger | `outboundLedgerContract`, `OUTBOUND_LEDGER_LAWS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [Store contracts](#store-contracts): the callback store  | `callbackStoreContract`, `CALLBACK_STORE_LAWS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [Store contracts](#store-contracts): the unsaved tries   | `unsavedTriesContract`, `UNSAVED_TRIES_LAWS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Version                                                  | `VERSION`, the package's version as a string, for example `"0.46.0"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

The 62 types are named in the group that uses them.

## Fixtures

A fixture is one test of a workflow: the run's parameters, a stand-in reply for each service call and each agent step, and what to expect at the end.

### `TestFixture`

```yaml
name: approved refund
params: { order: A-17 }
mocks:
  orders:
    get_order: { status: 200, data: { total: 40 } }
agent_responses:
  decide: { refund: true }
gate_responses:
  decide: approve
expected:
  final_state: completed
  evidence:
    - { step_id: fetch, status: success }
    - { step_id: decide }
```

| Field                    | Required | Default     | Holds                                                                                                                                            |
| ------------------------ | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`                   | Yes      |             | The test's name. A non-empty string.                                                                                                             |
| `params`                 | No       | `{}`        | The run's parameters.                                                                                                                            |
| `mocks`                  | No       | `{}`        | Replies by service name, then by operation. Each reply is `{ status, data }`. The type is `MockOperations`.                                      |
| `agent_responses`        | No       | `{}`        | The answer each agent step gives, by step name.                                                                                                  |
| `agent_errors`           | No       | None        | By step name, a list of error messages. The step fails with each in turn before it gives its answer.                                             |
| `gate_responses`         | No       | `approve`   | The choice given at each gate, by step name.                                                                                                     |
| `remembered`             | No       | None        | What earlier runs of the workflow saved, in the test's store before its run starts: see [`remembered`](#remembered). Added after version 0.50.0. |
| `expected.final_state`   | Yes      |             | The phase the run must end in.                                                                                                                   |
| `expected.skipped_steps` | No       | Not checked | The exact set of skipped steps.                                                                                                                  |
| `expected.evidence`      | No       | Not checked | Entries the run's record must have: a `step_id`, and optionally a `status` of `success`, `error` or `skipped`.                                   |

`mocks` is keyed by the name of the service in the workflow's `services` block, not by the adapter's name.

### `remembered`

A list of what earlier runs saved with `remember`, for a workflow that looks it up with `recall`. The type of an entry is `RememberedEntry`:

```yaml
remembered:
  - memory: offers
    key: { customer_email: maria@shop.com }
    value: { percent: 20 }
    choice: send
    days_ago: 7
```

| Field      | Required         | Holds                                                                                                                                                                                                                                   |
| ---------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory`   | Yes              | The memory's name: the saving step's `remember.as`.                                                                                                                                                                                     |
| `key`      | Yes              | The saving step's key names, each with its value: text or a number.                                                                                                                                                                     |
| `value`    | Unless `waiting` | What was saved.                                                                                                                                                                                                                         |
| `choice`   | No               | The answer a person chose. Needed when the step that saves it asks a person, and refused when it asks no one.                                                                                                                           |
| `days_ago` | Unless `waiting` | How many days before the test began it was saved: a whole number from 0 to 3650.                                                                                                                                                        |
| `waiting`  | No               | `true`: another run has [reserved](workflow/step-fields.md#make-one-offer-when-two-runs-overlap) the memory under the key and hasn't saved it. It holds it for the whole test. The entry then takes no `value`, `choice` or `days_ago`. |

Each entry is another run of its own. One without `waiting` counts as saved by the first step in the file that could have saved it, and that step gives it its keep time and, for an agent step, `supplied_by: agent`. An entry past its keep time does not come back, and neither does one exactly as old as `within_days` or `keep_days`: to test one that still does, use one day less.

An entry that no other run could have left fails its test before the run starts, with one of these as the `error`:

| The entry                                                   | `error`, after `'remembered' entry 1: `                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Names a memory no step saves                                | `no step in this workflow saves a memory called 'offer'. Saved here: 'offers'.`                                                            |
| Has other key names                                         | `its key uses 'email', but 'offers' is saved under 'customer_email'.`                                                                      |
| Has a key that is blank, over 1 KB, or not text or a number | `its key 'customer_email' was empty.`                                                                                                      |
| Has a value over 32 KB                                      | `its value is over 32 KB, the most a step can save.`                                                                                       |
| Has a value the step's `remember.value` does not name       | `step 'decide' saves no 'discount'; it saves 'percent'.`                                                                                   |
| Has a choice, and the step asks no one                      | `step 'decide' asks no person, so what it saves has no 'choice'.`                                                                          |
| Has no choice, and every step that saves it asks a person   | `step 'decide' saves when a person has answered, so the entry needs the 'choice': 'send', 'drop'.`                                         |
| Has a choice the question does not offer                    | `step 'decide' offers no choice 'sent'; it offers 'send', 'drop'.`                                                                         |
| Has `waiting` and also `value`, `choice` or `days_ago`      | `'waiting' says that another run hasn't saved 'offers' yet, so the entry takes no 'value', 'days_ago'.`                                    |
| Has `waiting`, and no step reserves the memory              | `no step in this workflow reserves 'offers', so no run can be waiting. Add 'reserve' to the step that looks it up, or take the entry out.` |

### `loadFixtureFromFile(filePath)`, `loadFixtureFromString(content)`

Each returns a `TestFixture`, with the defaults filled in:

```js
loadFixtureFromString('name: x\nexpected: { final_state: completed }');
```

```json
{
  "name": "x",
  "params": {},
  "mocks": {},
  "agent_responses": {},
  "expected": { "final_state": "completed" }
}
```

| The fixture                                                                                                                                  | Throws                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Has no `name`, or an empty one                                                                                                               | `Fixture must have a non-empty string "name" field`                               |
| Has no `expected.final_state`                                                                                                                | `Fixture must have an "expected.final_state" string field`                        |
| Has a `remembered` that is not a list, or an entry with a missing, unknown or wrong field                                                    | `Test 'x': 'remembered' entry 1 needs 'days_ago': a whole number from 0 to 3650.` |
| Has a list under a name that looks like a misspelling of `remembered`: `memory`, `memories`, `remember`, `recall`, `recalled` or a close one | `Test 'x': unknown list 'memories'. Did you mean 'remembered'?`                   |

The last two were added after version 0.50.0. No other field is checked, and any other unknown name is ignored.

### `loadFixturesFromDir(dirPath)`

Returns a `TestFixture` for each file in the folder that ends in `.yaml` or `.yml`. Folders inside it are not read. If the folder is not there, it throws `Fixture directory does not exist: nope`.

### `runFixtureTests(options)`

```ts
runFixtureTests(options: RunFixtureTestsOptions): Promise<TestResult[]>
```

Runs the workflow once for each fixture in a folder and returns one `TestResult` for each.

| Option         | Required | Holds                                                                                                                              |
| -------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `workflowPath` | Yes      | The workflow file, or the folder that holds `workflow.yaml`.                                                                       |
| `fixturesPath` | Yes      | The folder of fixture files.                                                                                                       |
| `registry`     | No       | An `ExtensionRegistry` with handlers and adapters of your own, used when a fixture has no stand-in for them.                       |
| `extensions`   | No       | The project code loaded for the workflow. Handlers run as they are. An adapter with no stand-in in the fixture throws when called. |
| `definition`   | No       | A workflow already loaded. With it, `workflowPath` is not read.                                                                    |

| `TestResult` field | Holds                                 |
| ------------------ | ------------------------------------- |
| `name`             | The fixture's name.                   |
| `passed`           | `true` or `false`.                    |
| `error`            | The reason, when `passed` is `false`. |

```js
await runFixtureTests({ workflowPath: 'flow', fixturesPath: 'flow/fixtures' });
```

```json
[
  { "name": "approved refund", "passed": true },
  {
    "name": "expects the wrong ending",
    "passed": false,
    "error": "assertFinalState: expected phase 'failed' but run is in phase 'completed'"
  }
]
```

Each fixture gets a run in a new `InMemoryStore`. Nothing is written to disk. An agent step's input is the fixture's answer for it. An `auto` step gets what the engine gives it in a real run: the run's params when the step has no `depends_on`, and nothing otherwise. A step with a `handler` or a `uses_service` and an `input_map` gets what the map builds. Added after version 0.46.0, which gives every `auto` step nothing, so a fixture whose first `auto` step needs the params fails there with `Invalid input for step '<step>'`. The engine's work — guards, `auto` steps, and an expired question's declared `on_expiry` — runs through `advanceRun` with the fixture's registry, as in a real run: an `auto` step with no handler, no service and no `recall` records what the engine records (the output of the one step it depends on, or the run's params when it depends on none), and the steps run in the engine's order: every step that can run, then one attempt of a step whose handler or adapter has no stand-in. Added after version 0.46.0, which recorded `{}` for such a step when the runner named it, so a fixture whose later step read its output failed where the run completes.

A fixture's `error` for each kind of failure:

| The fixture                                                                                                                                                | `error`                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Expects another ending                                                                                                                                     | `assertFinalState: expected phase 'failed' but run is in phase 'completed'`                                                                  |
| Expects a status the step did not have                                                                                                                     | `Expected evidence for step 'fetch' with status 'error' not found`                                                                           |
| Expects a step that has no entry                                                                                                                           | `Expected evidence for step 'nope' not found`                                                                                                |
| Expects another set of skipped steps                                                                                                                       | `Expected skipped_steps ["fetch"] but got []`                                                                                                |
| Has no answer for an agent step, or one the schema refuses                                                                                                 | `Invalid input for step 'decide'`                                                                                                            |
| Has no stand-in for a service the run calls                                                                                                                | `Adapter 'orders_api' for service 'orders' is not registered. Declare this adapter under 'adapters:' in realm.yaml at your deployment root.` |
| Reaches a point where nothing else can run, with a step refused before its claim: a failed precondition, an invalid `trust` or an input its schema refuses | `Workflow stalled: nothing else can run.`, then one line per step that cannot run (see below). Added after version 0.46.0                    |
| Gives a gate a choice it does not have                                                                                                                     | `Choice 'maybe' is not valid. Expected one of: approve, reject`                                                                              |

A fixture stalled this way fails with `Workflow stalled: nothing else can run.` and one line per step that cannot run, joined by newlines: the step lines `realm workflow run` prints in the same state. It names no command that ends the run, because the run is in the runner's memory and no `realm run` command can reach it. A step whose handler or adapter has no stand-in is not refused before its claim, so on its own it fails the fixture with the engine's message (the table above). When the fixture stops before running it, beside a step that is refused before its claim, the stall lists it too, as `'<step>' cannot run here (capability): …`. For a step whose precondition fails (`error`, from `runFixtureTests`):

```text
Workflow stalled: nothing else can run.
'compute' cannot run (precondition): Precondition failed for step 'compute'. Precondition failed: 'check.ok == true'. Resolved value: false.
```

[`realm workflow test`](cli/realm-workflow.md#test) prints the second and later lines indented under the fixture's `FAIL` line.

Added after version 0.46.0, which fails such a fixture with `Workflow stalled: exceeded maximum loop iterations` when a precondition fails, and with the step's own error otherwise.

`runFixtureTests` itself throws when the workflow file or the fixtures folder is not there.

## Driving a run

These 4 exports let a test file drive a run step by step with the functions of `@sensigo/realm`.

```js
import {
  InMemoryStore,
  MockServiceRecorder,
  createAgentDispatcher,
  createGateResponder,
} from '@sensigo/realm-testing';
import { ExtensionRegistry, loadWorkflowFromFile, executeChain } from '@sensigo/realm';

const definition = loadWorkflowFromFile('flow/workflow.yaml');
const store = new InMemoryStore();
const orders = new MockServiceRecorder('orders_api', {
  get_order: { status: 200, data: { total: 40 } },
});
const registry = new ExtensionRegistry();
registry.register('adapter', 'orders_api', orders);
const dispatcher = createAgentDispatcher(definition, registry, { decide: { refund: true } });

const { record: run } = await store.create({
  workflowId: definition.id,
  workflowVersion: definition.version,
  params: { order: 'A-17' },
});
await executeChain(store, definition, {
  runId: run.id,
  command: 'fetch',
  input: {},
  dispatcher,
  registry,
});
await executeChain(store, definition, {
  runId: run.id,
  command: 'decide',
  input: { refund: true },
  dispatcher,
  registry,
});
await createGateResponder(store, definition, run.id, { decide: 'approve' });
```

| After the call        | `status`           | The run's phase |
| --------------------- | ------------------ | --------------- |
| `executeChain` fetch  | `ok`               | `running`       |
| `executeChain` decide | `confirm_required` | `gate_waiting`  |
| `createGateResponder` | `ok`               | `completed`     |

### `InMemoryStore`

```ts
new InMemoryStore();
new InMemoryStore({ clock });
```

A run store that keeps runs in memory. It has the 10 functions of a run store: `create`, `get`, `update`, `claimStep`, `settleStep`, `stampSeal`, `scan`, `scanListed`, `resolveKey` and `tombstonesSince`, and it purges nothing: `purgesRuns` is `false`, so `resolveKey` answers `held` or `unseen`, never `purged`. It keeps every field of a run's record. It keeps no claim leases unless it is given a lease port, `new InMemoryStore({ leases })` (the lease double, for example); then a run it returns carries `lease_facts` for each in-progress claim that names a lease. It keeps an outbound ledger, `store.outbound`, unless it is built with `new InMemoryStore({ outbound: null })` (added after version 0.49.0). It keeps a callback store, `store.callbacks`, unless it is built with `new InMemoryStore({ callbacks: null })` (added after version 0.50.0). It keeps memory, `store.memory`, unless it is built with `new InMemoryStore({ memory: null })` (added after version 0.50.0); it keeps no record of anything forgotten. It keeps the tries of an agent step that are not on the record yet, `store.unsavedTries`, unless it is built with `new InMemoryStore({ unsavedTries: null })` (added after version 0.51.0). `store.seedMemory(earlier)` puts in it what an earlier run saved, without storing that run: `earlier` is an `EarlierRun`, the run's `id`, `workflow_id`, `workflow_version` and `evidence`. A fixture's [`remembered`](#remembered) list does this for you. See [Core library](core-library.md) for what each function does.

Given a `clock`, it stamps its writes with that clock; without one, with this computer's (added after version 0.48.0). See [A store's clock](core-library.md#a-stores-clock).

Its `resolveKey` and `tombstonesSince` answer `since` as `1970-01-01T00:00:00.000Z`: a store that never deletes a run has forgotten nothing.

### `MockServiceRecorder`

```ts
new MockServiceRecorder(id: string, responses: Record<string, ServiceResponse>)
```

An adapter that returns the reply set for an operation and records each call. It has `fetch`, `create` and `update`, and no `delete`.

| Member                      | Holds                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| `calls`                     | A list of `RecordedCall`: `{ method, operation, params }`, in the order the calls were made. |
| `fetch`, `create`, `update` | Each returns the reply for the operation.                                                    |

```js
await orders.fetch('get_order', { id: 'A-17' }, {});
orders.calls;
```

```json
[{ "method": "fetch", "operation": "get_order", "params": { "id": "A-17" } }]
```

An operation with no reply throws a `WorkflowError`: `MockServiceRecorder: no response configured for operation 'cancel'`. The call is still recorded.

### `createAgentDispatcher`

```ts
createAgentDispatcher(
  definition: WorkflowDefinition,
  registry: ExtensionRegistry,
  agentResponses: Record<string, Record<string, unknown>>,
  fallbackRegistry?: ExtensionRegistry,
  agentErrors?: Record<string, string[]>,
): StepDispatcher
```

Returns the function that `executeChain` takes as `dispatcher`. For each step it is called for:

| The step          | It returns                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| Is an agent step  | The step's entry in `agentResponses`. Before that, one error for each message in `agentErrors` for the step. |
| Names a `handler` | What the handler returns as `data`, with the handler taken from `registry`, then `fallbackRegistry`.         |
| Names a service   | What the adapter's `fetch` returns as `data`.                                                                |
| Is none of these  | `{}`                                                                                                         |

It throws a `WorkflowError` when an agent step has no entry, or the handler or adapter is in neither registry.

### `createGateResponder`

```ts
createGateResponder(
  store: RunStore,
  definition: WorkflowDefinition,
  runId: string,
  gateResponses: Record<string, string>,
  registry?: ExtensionRegistry,
): Promise<EngineReply>
```

Answers the run's open gate with the choice in `gateResponses` for the gate's step, or `approve` if there is none, and returns the engine's reply, an `EngineReply` (added after version 0.47.0, which returned a `ResponseEnvelope`). Pass `registry` if the answer can complete the run and the workflow has cleanup steps. If the run has no open gate, it throws `createGateResponder: run has no pending gate`.

## Assertions

Each takes a run's record, or its `evidence` list, and returns nothing. It throws when the check fails.

| Function                                       | Passes when                                                          | Message when it fails                                                        |
| ---------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `assertFinalState(run, phase)`                 | The run's phase is `phase`.                                          | `assertFinalState: expected phase 'failed' but run is in phase 'completed'`  |
| `assertStepSucceeded(evidence, stepId)`        | The step has an entry with the status `success`.                     | `assertStepSucceeded: no 'success' snapshot found for step 'nope'`           |
| `assertStepFailed(evidence, stepId)`           | The step has an entry with the status `error`.                       | `assertStepFailed: no 'error' snapshot found for step 'fetch'`               |
| `assertStepOutput(evidence, stepId, expected)` | Each key of `expected` has the same value in the step's last output. | `assertStepOutput: step 'fetch' output_summary.total expected 41 but got 40` |
| `assertEvidenceHash(evidence, stepId, hash)`   | The step's last entry has that hash.                                 | `assertEvidenceHash: step 'fetch' expected hash 'abc' but got '78312715…'`   |

`assertFinalState` works out the phase from the record, as Realm's commands do. `assertStepOutput` compares the top-level keys with `===`, so an object or list value never matches. The 4 that take `evidence` ignore the entries that record a gate's answer. `assertStepOutput` and `assertEvidenceHash` throw `no snapshot found for step 'nope'` for a step with no entry.

## Unit helpers

Each calls one function of a thing you wrote, with defaults for the arguments a test seldom cares about.

| Function                                     | Calls                                  | Defaults                                                                                     |
| -------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `testStepHandler(handler, inputs, context?)` | `handler.execute(inputs, context)`     | `context` is `{ run_id: 'test-run', run_params: {}, config: {} }`, with your fields over it. |
| `testAdapter(adapter, operation, params?)`   | `adapter.fetch(operation, params, {})` | `params` is `{}`.                                                                            |
| `testProcessor(processor, content, config?)` | `processor.process(content, config)`   | `config` is `{}`.                                                                            |

```js
await testStepHandler(
  handler,
  { params: {} },
  { config: { unit_price: 2 }, resources: { fetch: { total: 40 } } },
);
```

The handler received this `context`:

```json
{
  "run_id": "test-run",
  "run_params": {},
  "config": { "unit_price": 2 },
  "resources": { "fetch": { "total": 40 } }
}
```

`testStepHandler` passes no signal. `testAdapter` calls `fetch` only.

## GitHub stand-in

### `startGitHubMockServer(fixturePath, port?)`

```ts
startGitHubMockServer(fixturePath: string, port = 0): Promise<GitHubMockServerHandle>
```

Starts a web server on this machine that answers from a JSON file. Point an adapter's `base_url` at it to test GitHub steps without GitHub.

| `GitHubMockServerHandle` member | Holds                                                   |
| ------------------------------- | ------------------------------------------------------- |
| `url`                           | The server's address, such as `http://localhost:49213`. |
| `close()`                       | Stops the server. Returns a promise.                    |

With `port` left out, the system picks a free port. The file maps a method and a path to a reply. A part of the path that starts with `:` matches any text:

```json
{
  "GET /repos/:owner/:repo/pulls/:pr": {
    "status": 200,
    "body": { "number": 7, "title": "Fix the total" }
  },
  "POST /repos/:owner/:repo/issues/:n/comments": { "status": 201, "echo": ["body"] }
}
```

| Entry has | The reply's body                                               |
| --------- | -------------------------------------------------------------- |
| `body`    | That value.                                                    |
| `echo`    | The named fields of the request's JSON body, and nothing else. |

| Request                                                                          | Reply                                         |
| -------------------------------------------------------------------------------- | --------------------------------------------- |
| `GET /repos/acme/shop/pulls/7?per_page=1`                                        | `200` `{"number":7,"title":"Fix the total"}`  |
| `POST /repos/acme/shop/issues/7/comments` with `{"body":"Looks good","extra":1}` | `201` `{"body":"Looks good"}`                 |
| The same `POST` with a body that is not JSON                                     | `400` `{"error":"invalid JSON body"}`         |
| `GET /repos/acme/shop`                                                           | `404` `{"error":"no matching fixture route"}` |

The query string is not matched. The file is read once, when the server starts. A port in use gives `GitHubMockServer: cannot bind to port 4871: listen EADDRINUSE: address already in use 127.0.0.1:4871`.

## Clocks and test locations

Clocks a test moves itself, for a store's `clock` (added after version 0.48.0). See [A store's clock](core-library.md#a-stores-clock).

| Export                                 | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `settableClock(start, options?)`       | A clock that moves only when the test calls `advance(ms)` or `set(time)`. Moving it runs each function given to `at` that is due, one at a time, earliest first, and waits for each to finish.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `steppingClock(start, stepMs)`         | A clock whose time goes up by `stepMs` each time it is read, with a `reads` count. Its `at` throws.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `countingClock(clock)`                 | The same clock, with a `reads` count of its `now()` calls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `createTestLocation({ start, root? })` | A test location: a folder with `runs/` and a `.realm-test-clock` file. Its `clock` moves the time in that file, so a `JsonFileStore` opened on its `runsDir`, in this process or another, reads it. `remove()` deletes the clock file, the `runs/` folder if the location made it, and the other folders the location made above `runs/`, each only if it is then empty; a root you gave keeps everything else in it. A folder the location makes itself, when you give no `root`, is deleted whole. The location's time stamps everything a store opened there records: a run's `created_at` and `updated_at`, a claim's `since` and deadline, and every time `settleStep` records. |
| `createTestHome({ start, root? })`     | A test home for the SQLite store: a folder with a `.realm-test-clock` file and nothing else, so a Realm home opened there with `openRealmHome` reads its time from the file. Its `clock` moves that time. `remove()` deletes the clock file and the folders the call made, each only if then empty; a root you gave keeps everything else in it, the store file included. A folder the call makes itself, when you give no `root`, is deleted whole.                                                                                                                                                                                                                                 |

`createTestLocation` refuses an empty root, and a root that is the working directory or a folder above it, judged by the path as written: a symlink or junction to one is not followed, and the parent of a working directory whose own name starts with `..` is not recognised as a folder above it. It also refuses a root that already holds a clock file; to use that folder as an ordinary store again, delete its `.realm-test-clock` file.

`set` to an earlier time runs nothing and moves the clock back. A function given to `at` sees the clock at its own time, never earlier. An `advance` runs every due function even when some throw, then rejects with their errors.

A test of Realm's own source keeps `createTestLocation` and `createTestHome`, and the clock file's helpers `@sensigo/realm` exports for this package, out of the `.ts` and `.mjs` files in the `src` folders of Realm's five packages, except test files (`*.test.ts`, which create test locations), the files that define or re-export them, the file store's own file (it reads the clock file, and a comment there names it) and this package: no command, server or library there creates a test location or writes a clock file. The file store reads a clock file, only when it sits beside `runs/`.

Types: `SettableClock`, `SettableClockOptions`, `TestLocation`, `TestHome`.

## Store contracts

A store contract is a set of tests for a store you wrote. Each of the 12 contract functions takes an adapter that describes your store and returns a list of cases. A case has a `law`, a `name`, and a `run` function that throws if your store breaks the law.

```js
import { it } from 'vitest';
import { runStoreFidelityContract, InMemoryStore } from '@sensigo/realm-testing';

const makeCases = () =>
  runStoreFidelityContract({ store: new InMemoryStore(), definition, stepName: 'work' });

for (const [i, c] of makeCases().entries()) {
  it(`${c.law}: ${c.name}`, async () => {
    await makeCases()[i].run();
  });
}
```

Build a new adapter and store for each case, as above. Several cases delete or damage what they are given.

| Contract                      | For a store that implements                                                             | Laws | Cases with Realm's own store                   |
| ----------------------------- | --------------------------------------------------------------------------------------- | ---- | ---------------------------------------------- |
| `runStoreFidelityContract`    | `RunStore`                                                                              | 39   | 99, with `InMemoryStore`                       |
| `settlementContract`          | `RunStore` with `settleStep`                                                            | 60   | 154, with `InMemoryStore` (below)              |
| `perRunArtifactStoreContract` | `PerRunArtifactStore`                                                                   | 7    | 7, with `JsonFileFailedAttemptStore`           |
| `fencedTraceBufferContract`   | `TraceBufferStore` with the fenced functions                                            | 12   | 72, with `InMemoryTraceBufferStore`            |
| `storeClockContract`          | `RunStore`, on a clock the test moves                                                   | 12   | 12, with `InMemoryStore`                       |
| `leasePortContract`           | `RunStore.leases`, with holders in other processes                                      | 10   | 10, with `@sensigo/realm-store-sqlite`'s store |
| `leaseFactsContract`          | `RunStore` with `leases`: the lease facts on the runs it returns                        | 8    | 8, with `InMemoryStore` and the lease double   |
| `leasedClaimContract`         | `RunStore` with `leases`: a claim taken under a lease                                   | 5    | 5, with `InMemoryStore` and the lease double   |
| `takeBackContract`            | `RunStore` with `leases`: the engine's take-back of a step whose lease no program holds | 11   | 11, with `InMemoryStore` and the lease double  |
| `outboundLedgerContract`      | `RunStore` with `outbound`: its outbound ledger                                         | 29   | 29, with `InMemoryStore` and the SQLite store  |
| `callbackStoreContract`       | `RunStore` with `callbacks`: its callback store                                         | 27   | 26, with `InMemoryStore` (below)               |
| `unsavedTriesContract`        | `RunStore` with `unsavedTries`: the tries of an agent step not on the record yet        | 8    | 8, with `InMemoryStore` and the SQLite store   |

Every case in the last column passed, except the 2 it reports as skipped for `InMemoryTraceBufferStore` (it supplies neither byte hook), the 1 the settlement contract reports as skipped for `InMemoryStore` (it keeps claims, so the no-claims case does not apply), and the 6 the fidelity contract reports as skipped for `InMemoryStore` (it never deletes a run, so the purge laws' cases are skipped, and this run gives the contract no `save`, so the memory import law's cases are skipped). The store interfaces are in [Core library](core-library.md).

Each of the first four contracts has the law `STORE_RELEASE_LINE_TRUE`: the release line your store declares must be the line of the errors it throws. The case makes your store refuse something (a run that does not exist, an injected failure, a fence that refuses) and compares the two. `storeReleaseLineLaw(store, provokeRefusal)` runs the same check for any store kind: `provokeRefusal` must make the store throw one of its own errors. A test runner that takes its laws from the exported list (below) runs it with no edit; one that lists its laws by hand must list it, or the case is never run. The law and `storeReleaseLineLaw` were added in 0.46.0; the counts above include them.

#### Running every law

Each contract exports the names of its laws as a list, so that a test file does not keep its own copy of them: `RUN_STORE_FIDELITY_LAWS`, `SETTLEMENT_LAWS`, `ARTIFACT_STORE_LAWS` and `FENCED_TRACE_BUFFER_LAWS`, added in 0.46.0, `STORE_CLOCK_LAWS`, added after version 0.48.0, and `LEASE_PORT_LAWS`, `LEASE_FACTS_LAWS` and `LEASED_CLAIM_LAWS`, added after version 0.49.0. `OUTBOUND_LEDGER_LAWS`, added after version 0.49.0 too, lists the outbound ledger's laws. `TAKE_BACK_LAWS`, added after version 0.50.0, lists the take-back laws. `UNSAVED_TRIES_LAWS`, added after version 0.51.0, lists the laws of the unsaved tries. Run the list, minus the laws that the file names in a `NOT_RUN` object with a reason for each:

```js
import { SETTLEMENT_LAWS } from '@sensigo/realm-testing';

const NOT_RUN = {
  ADAPTER_WIRING: 'has a case only when the adapter is mis-wired, and this file wires it',
};
const LAWS = SETTLEMENT_LAWS.filter((law) => !(law in NOT_RUN));
```

A law added to the contract then runs in the file with no edit, and a law the file leaves out is named in the file, with its reason.

### `runStoreFidelityContract(adapter)`

| Adapter field | Holds                                                                                                                                                                                                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`       | The store.                                                                                                                                                                                                                                                                                                                                                 |
| `definition`  | A workflow with one step that can run at once.                                                                                                                                                                                                                                                                                                             |
| `stepName`    | That step's name.                                                                                                                                                                                                                                                                                                                                          |
| `purge`       | A function that deletes one ended run by id and leaves its tombstone, for a store with `purgesRuns: true`; the contract ends the run before it calls it. Leave it out for a store that never deletes a run: the purge laws' cases are then registered as skipped, and `PURGE_CAPABILITY_WIRED` fails a store whose `purgesRuns` disagrees with this field. |
| `save`        | A function that writes one whole run as the store's import does, given the importer's reading `now`, for `MEMORY_IMPORT_SKIPS_EXPIRED`. Leave it out for a store that does not import runs: that law's cases are then registered as skipped.                                                                                                               |

| Law                               | A store passes when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIDELITY_HONESTY`                | Each record field it lists in `persistedRunRecordFields` comes back unchanged after a create, an update and a read. One case for each field.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `SEALED_BY_ROUNDTRIP`             | The record of how a run ended comes back unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `CLAIM_SINGLE_OWNER`              | Of 2 claims of one step made at the same time, exactly 1 succeeds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CLAIM_NAMES_HOLDER`              | A claim made with a program's name reads back with that name as `holder`, and with a `since` between the moment before the call and the moment after it. A claim made without one reads back with `since` and no `holder`. Needs `persistsClaims`; a store that does not declare it gets one case, with `skipped: true` and named `SKIPPED — store does not declare 'persistsClaims': claim holder round-trip`, that does nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `EVIDENCE_KEEPS_DRIVER_AND_PROOF` | An evidence entry written with `driven_by`, a gate answer written with `claim_proof`, and a bare `auto` step's entry written with `output_source` come back with each.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `STORE_RELEASE_LINE_TRUE`         | The release line the store declares is the line of the error it throws for a run that does not exist.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `USAGE_RECORD_ROUNDTRIP`          | A request record written with every field Realm records about what it asked for and what answered (`model`, `cache_requested`, `cache_lifetime_s`, `cache_ttl_sent`, `cache_requested_source`, `cache_requested_by`, `cache_auto`, `provider`, `endpoint`, `cache_split_offered`), in a step's evidence and in a failed drive's `usage`, comes back with each one. It also comes back with its `request_id`, the identity Realm mints for each request (added after version 0.48.0). It also comes back with its `request_in_call`, its place in the call that made it (added after version 0.48.0). Its `cache_auto` comes back with `prices` (added after version 0.48.0). It also comes back with the split's facts: `prefix_sha256`, `prefix_chars`, `prefix_parts`, `cache_marked`, `request_strict_sent`, `cache_controls_rejected` and `cache_key_sent` (added after version 0.48.0). It also comes back with its `reference`, the copy of an earlier request, with every field inside it (added after version 0.48.0). It also comes back with its `response_id`, the id of the answer (added after version 0.48.0). It also comes back with its `cache_diagnostics` (added after version 0.48.0). Added after version 0.47.0. |
| `SUPPLIER_ROUND_TRIPS`            | An evidence entry written with who supplied its input (`supplied_by`) comes back with it, and one written without comes back without one, never with a supplier the store made up.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `EVIDENCE_KEEPS_ANSWER_FACTS`     | A gate answer's entry comes back with how the answer arrived — the route its door declared with what showed the question (`answer`), the program that recorded it (`driven_by`), whether the door asked the user's app to ask the person (`client_prompt_requested`) and the transport's principal (`principal`) — each exactly, typed absences included.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `EVIDENCE_WRITE_ORDER`            | A run's evidence, written in three separate writes, comes back in the order it was written. Added after version 0.48.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `DRIVE_FAILURE_KEEPS_ITS_FENCE`   | A failed drive's entry comes back with the evidence count and the open question's id it was written at, and one written without them comes back without them. Added after version 0.48.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `CREATE_REPORTS_CREATED`          | A create says whether it made a new run. One with no idempotency key, one with a key no run holds, and one with `onTerminalMatch: 'rerun'` over an ended run report `created: true`; the last one makes a new run, with a different id, whose `rerun_of` names the run it replaces, both in the create's result and when `get` reads the new run back. A second create with the same key while the first run is live reports `created: false` and returns that run. A create resolves `{ record, at, created }`: a store that resolves another shape fails the case. One case for each of the four. Added after version 0.48.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SCAN_PAGES_EVERY_RECORD_ONCE`    | Across the pages of one scan, every record present for the whole scan comes back exactly once, in the order of the ids Realm mints; only a full page carries `next_after`; a `pageSize` of 0, more than 1,000 or not a whole number is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SCAN_FILTERS_HOLD`               | Each filter field selects exactly the records it matches — `workflow`, `phase`, `terminal`, `key` (with `workflow`), `created_since`, `updated_since` — and `key` without `workflow` is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `KEY_RESOLVES_THREE_WAYS`         | `resolveKey` answers `unseen`, with an ISO `since`, for a key no run has carried; `held`, with the run's id, for a keyed run; and — on a store with `purgesRuns: true` — `purged`, listing that run and the time it was deleted, after the contract ended the only run carrying the key and the adapter's `purge` removed it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PURGED_RUNS_SCAN_AS_TOMBSTONES`  | On a store with `purgesRuns: true`, after the adapter's `purge` deleted an ended run, a `scan` with `include_purged` yields it as `{ kind: 'purged' }` and not as `{ kind: 'run' }`, and a `scan` without `include_purged` does not yield it at all.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `HORIZON_BELOW_TOMBSTONES`        | On a store with `purgesRuns: true`, `tombstonesSince()` is an ISO instant at or before every `purged_at` a scan or `resolveKey` lists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PURGE_CAPABILITY_WIRED`          | `purgesRuns` is `true` or `false` and agrees with the adapter: `true` with a `purge` supplied, `false` without one. A disagreement fails with a message beginning `ADAPTER_WIRING:`; it never skips.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `LISTING_LEAVES_MODEL_TEXT`       | On a store with `scanListed`, a listing gives a run without its model calls' texts (the `model_text` of each evidence entry and of each failed drive's entry), with every other value as `get` reads it; an `update` with that listed record, on a run that holds an evidence text or a drive-failure text, is refused, and the stored texts stay. Its cases are registered as skipped for a store without `scanListed`, which Realm lists through `scan`. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `EVIDENCE_KEEPS_MODEL_TEXT`       | An evidence entry written with its model calls' texts (`model_text`) comes back with them exactly, a text cut after a multi-byte character and a text holding U+0000 included; one written with the marker that recording was off comes back with it, and one written without the field comes back without it. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `DRIVE_FAILURE_KEEPS_MODEL_TEXT`  | A drive-failure entry written with its model calls' texts (`model_text`) comes back with them exactly, a text cut after a multi-byte character and a text holding U+0000 included; one written with a marker comes back with it, and one written without the field comes back without it. A listing leaves the texts out at every ring position, and lists a run with no drive failures as `get` reads it. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `EVIDENCE_KEEPS_FAILURE_WORDS`    | An evidence entry written with `error_code`, `error_category`, `agent_action` and `stop_reason` comes back with all four unchanged, and one written without them comes back without them, never with a word the store made up. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `RECORD_KEEPS_MODEL_ATTEMPTS`     | An evidence entry and a drive-failure entry written with model_attempts come back with it unchanged, from get and from a listing, and an update that keeps it unchanged is accepted; one written without the field comes back without it, never with a list the store made up. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `EVIDENCE_KEEPS_FAILURE_KIND`     | An evidence entry written with `diagnostics.failure_kind` comes back with it unchanged, from get and from a listing (the listing case is skipped for a store with no `scanListed`), and an update that keeps it unchanged is accepted; one written without the field comes back without it, never with a kind the store made up. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `CLAIM_KEEPS_DEADLINE_CAUSE`      | On a store that keeps claims, a claim on a step Realm cannot time-box reads back with `deadline: null` and why, `deadline_absent`: `step_not_auto` for an agent step, `finalizer_bearing` for an `auto` step of a workflow with finalizer steps; a claim with a string deadline reads back with no `deadline_absent`. The law makes its own three workflows, and is skipped for a store that keeps no claims. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `CLAIM_KEEPS_MODEL_WAIT`          | An `update` that writes `model_wait` on a claim (what a step's program waits for while its model does not answer) reads back with it unchanged, beside the claim's other fields, and one that leaves it out reads back without it. Skipped for a store that keeps no claims. Added after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `CLAIM_HOLDER_KEEPS_KEY_SOURCE`   | A claim taken for a caller that presented one of `realm serve`'s named keys (`by_source: 'key'`) reads back through core's reader with that holder exactly, never as a name that cannot be shown. Needs `persistsClaims`; a store that does not declare it gets one case, with `skipped: true` and named `SKIPPED — store does not declare 'persistsClaims': a key holder's round-trip`, that does nothing. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `EVIDENCE_KEEPS_REMEMBERED`       | An evidence entry written with `remembered` (what a step remembered for later runs, or why it remembered nothing) comes back with it, equal, and one written without it comes back without one. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `EVIDENCE_KEEPS_CODE_SOURCE`      | An evidence entry written with `code_source` comes back with it field for field, from get and from a listing (the listing case is skipped for a store with no `scanListed`), and an update that keeps it unchanged is accepted; one written without the field comes back without it, never with one the store made up. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `RECORD_KEEPS_WORKFLOW_VERSION`   | On a store that lists `definition`, a run created with its definition comes back with `definition` unchanged after the create, a claim, a settle and an update, and the entry the settle wrote comes back with its own `definition_hash`, also when that is not the run's. A claim and a settle that bring another version are refused with `STATE_WORKFLOW_VERSION_MISMATCH` and write nothing, and a run created without a definition is held to the version its first claim brings. A `move_run` change brings the run to another version and comes back in `moves`; one judged at another version of the record is refused with `STATE_SNAPSHOT_MISMATCH` and writes nothing. A store that does not list the field gets the law's case as skipped. Added after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MOVE_RENAMES_STEPS`              | On a store that lists `definition`, a `move_run` change with `renamed` gives the step its new name in the run's own fields and leaves its history entries under the old one, and `moves` comes back with the pairs and with `entries_before` and `failures_before`. A later step that takes the old name again is itself: read with `evidenceToday`, each entry belongs to the step it was written for. The law makes its own workflow. A store that does not list the field gets the law's case as skipped. Added after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `RECORD_KEEPS_PROJECT_CODE`       | On a store that lists `project_code`, a run created with `projectCode` comes back with it unchanged as `project_code` after the create, a claim, a settle and an update, also with a reason this version of Realm does not write. A `move_run` change with `project_code` gives the run other code, or none, and its entry in `moves` says from what to what; one without it leaves the run's code as it was. A store that does not list the field gets the law's case as skipped. Added after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `RECORD_KEEPS_WORKFLOW_CONTEXT`   | On a store that lists `workflow_context_added`, a run created with `workflowContext` comes back with those texts as `workflow_context_snapshots`. A create with `refuseNew` throws that error and writes no run, and one whose idempotency key finds a run returns that run, unchanged. A store that does not list the field gets the law's case as skipped. Added after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `MEMORY_ROW_PER_STAMP`            | A store that keeps memory (`RunStore.memory`) writes exactly one row for each evidence entry that remembered something, even two that share a memory and key, the row core's `memoryRowsOf` derives, and none for an entry that remembered nothing; through `update` and through a settle. A gated step's row names the supplier of the entry its question opened on, and a later write adds only its own rows. Each row names, in `saved_by`, the workflow whose run saved it. `rowsOfRun` gives `[]` for a run the store never held. A store with no `memory` gets the law's cases as skipped. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `MEMORY_OUTLIVES_PURGE`           | A store that keeps memory and deletes runs keeps a purged run's memory rows, read by run and by key: memory outlives the runs. Skipped for a store with no `memory`, or one that never deletes a run. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `MEMORY_IMPORT_SKIPS_EXPIRED`     | A store that keeps memory, given an import's reading (the adapter's `save` with `now`), writes no row for an entry whose keep time had ended by then, and one for every other remembered entry. Without `now`, every remembered entry gets its row. Skipped for a store with no `memory`, or an adapter with no `save`. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `MEMORY_READ_BY_KEY`              | A store that keeps memory answers `rowsForKey` with the rows of one workflow, memory and key hash whose `at` is at or after the window's start and whose `expires_at` is after the caller's `now`, leaving out the run it names: newest first, equal times by run id then entry, and at most `limit`. A row left out as past its time stays stored. A store with no `memory` gets the law's cases as skipped. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `MEMORY_PRIVATE_TO_WORKFLOW`      | A store that keeps memory refuses a `rowsForKey` whose `asked_by` is not its `workflow_id`, with `STATE_MEMORY_NOT_SHARED` and both names in the message, and answers the workflow that owns the memory. A store with no `memory` gets the law's case as skipped. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `MEMORY_RESERVED_BY_ONE_RUN`      | A store whose memory has `reserve` gives a key to one run at a time. Of two runs that ask at once, one is told `reserved` and the other `waiting`, with the run that holds the key. It is free again when the holder's saving step is skipped, when its run ends before that step started, when that step's handler answers `abort` at its only start, and at `until`. A step that started and failed keeps it until then. Once the holder has saved, others are told `made`, for as long as the saved row counts. The law makes its own workflow and claims and settles its steps through the store. Skipped for a store with no `memory`, or whose `memory` has no `reserve`. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

`claimStep` takes the program's name as an optional fourth argument, `claimant`; a store writes it as the claim's `holder`, and stamps `since` on every claim it makes. The two new laws were added in 0.46.0. A store that lists no fields gets one `FIDELITY_HONESTY` case: an identity entry a run is created with (`extension_identity`) must not come back, since the store does not list that field. `CLAIM_SINGLE_OWNER` races 2 calls in one process. It does not show that a store is safe across machines.

Types: `RunStoreFidelityContractAdapter`, `RunStoreFidelityContractCase`, `RunStoreFidelityLaw`.

### `settlementContract(adapter)`

| Adapter field        | Required                      | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`              | Yes                           | The store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `storeName`          | Yes                           | A label used in case names.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `settlementFixture`  | If the store has `settleStep` | Builds the workflows the cases use. `defaultSettlementFixture` suits a store that does not check workflow IDs.                                                                                                                                                                                                                                                                                                                                                              |
| `seedLegacyTerminal` | If the store has `stampSeal`  | Writes an ended run that has no record of how it ended, past the store's own checks, and returns it.                                                                                                                                                                                                                                                                                                                                                                        |
| `route`              | Yes                           | How the cases that move the store's clock build a fresh store on a clock the case sets, as for `storeClockContract`: `{ kind: 'clock', makeStore({ clock }) }` for a store built with a clock it is given, such as `InMemoryStore`; `{ kind: 'location', makeStore({ location }) }` for a store opened on a test location. Without it, each of those cases fails with a message that says the adapter must supply `route`; the other cases run. Added after version 0.48.0. |

| The store                                        | Cases                                        |
| ------------------------------------------------ | -------------------------------------------- |
| Has `settleStep`, and the adapter has no fixture | 1, of the law `ADAPTER_WIRING`, which fails. |
| Has `settleStep` and a fixture                   | All of them.                                 |

The failing case says what to do:

```text
[Mine] settlementContract: adapter.store declares settleStep, but adapter.settlementFixture is undefined — this is a WIRING GAP in the calling test file, not a store defect. Pass 'defaultSettlementFixture' from this module …
```

The 60 laws:

```text
FRESH_APPLICATION, CONDITIONAL_NOOP, CONDITIONAL_NOOP_GRANDFATHERED, OWNERSHIP_REFUSAL,
LEDGER_MINT_ATOMICITY, DRAIN_MARK_DEDUP, TERMINAL_REFUSAL, TERMINAL_STATE_ONLY, CS_PURITY,
NEVER_DOWNGRADE, SETTLE_OUTCOME_INTEGRITY, SETTLED_ORPHAN_OVERWRITE, TRANSFORM_FIDELITY,
RESULT_AS_APPLIED, MARK_MEMBERSHIP, REFUSAL_SWEEP, MINT_FRESH, SELF_IMAGE_IDEMPOTENCE,
TERMINAL_GATE_EXCLUSION, COMPLETE_SEAL_PHASE, WHEN_ROUTED_TERMINALIZATION, G1_GATE_COEXISTENCE,
GATE_OPEN_IDEMPOTENT, GATE_RESOLUTION_CONFLICT, GATE_MISMATCH, GUARD_OUTCOME_DIVERGENCE,
GUARD_WAITS_ON_OPEN_GATE, GUARD_PASS_COMPLETE_OUTCOME, GUARD_ABORT_CASCADE, GUARD_NO_ENTRY,
GUARD_CASCADE_ONE_WRITE, GUARD_CASCADE_TOTAL,
RELEASE_IDEMPOTENT, PHASE_IS_GENERATED, CWFS_FIRES_PER_ARM, CWFS_NEGATIVES,
SEAL_FRESH_WRITE_REFUSED, SEAL_ORPHAN_REFUSED, SEAL_ERASE_REFUSED, SEAL_UNKNOWN_ARM_REFUSED,
STAMP_PRESERVES_UPDATED_AT, STAMP_BUMPS_VERSION_ONCE, STAMP_REFUSES_ON_VERSION_MOVE,
STAMP_RETURNS_NOT_THROWS_PREDICATES, STAMP_IDEMPOTENT, STAMP_CLASSIFIED_ROUNDTRIP,
SEAL_REWRITE_REFUSED, CWFS_SECOND_EPOCH, CWFS_ARRAY_ONCE, CURRENT_BEHAVIOR_PINNED,
EXPIRE_ARM_MATRIX, EXPIRE_ABORT_CASCADE, EXPIRE_DEFAULT_RESOLVE, GATE_PROOF_NEVER_GATES_THE_ANSWER,
ANSWERER_REFUSAL_WRITES_NOTHING, ADAPTER_WIRING, STORE_RELEASE_LINE_TRUE, SEAL_RUN_NEEDS_NO_DEFINITION, SEAL_RUN_KEEPS_ACTOR,
ROUTE_CLOCK_IS_STORE_CLOCK
```

Each case's `name` says in a sentence what the law requires. With `InMemoryStore`, `defaultSettlementFixture`, a `route` that builds an `InMemoryStore` on the case's clock and a `seedLegacyTerminal` that puts the run straight into the store's map of runs, 59 of the laws have cases, 154 in all, and all of them pass. `ADAPTER_WIRING` has one only when the adapter is incomplete. Without `seedLegacyTerminal`, `STAMP_CLASSIFIED_ROUNDTRIP` has no case and a `STAMP_PRESERVES_UPDATED_AT` case fails, saying that the hook is missing: 150 cases.

`GATE_PROOF_NEVER_GATES_THE_ANSWER` was added in 0.46.0. It answers one question: does a token passed with a gate answer change anything but the `claim_proof` on the answer's entry? For each way a token can relate to the claim (`matched`, `absent`, `mismatch`, and each cause of `unverifiable` and `spent`), the record after the answer must equal the record after the same answer with no token, except for that field. It also checks that the verdict survives a guard settled in the same write, that `gateClaim.claim` carries `holder` and `since` and never the token, and that a store declaring `persistsClaims: false` gets `store_keeps_no_claims`. A store's `settleStep` must return the `gateClaim` that `applySettlement` computed, and must pass `storeKeepsClaims: store.persistsClaims === true` to it.

`ANSWERER_REFUSAL_WRITES_NOTHING` was added after version 0.49.0. An answer whose `sender` the question does not let answer (its `owner`, or the project's list for a question that names no one) must be refused `answerer_mismatch`, with the names that may answer and the sender, and must leave the record as it was, version included; the named sender's answer then applies, and its entry records `admitted_by: 'owner'`. A late answer from such a sender carries out the question's expiry instead: a store must judge the expiry first.

`defaultSettlementFixture` has 3 functions: `minimalDefinition(stepNames)`, `withFinalizer(definition, name, onOutcome)` and `withGuard(definition, name, abortUnless, options?)`.

Types: `SettlementContractAdapter`, `SettlementContractCase`, `SettlementFixture`, `SettlementLaw`.

### `perRunArtifactStoreContract(adapter)`

| Adapter field       | Holds                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `store`             | The store.                                                                                   |
| `runIdWithArtifact` | The ID of a run the store holds something for, put there before the case runs.               |
| `runIdAbsent`       | The ID of a run the store holds nothing for.                                                 |
| `injectFailure`     | A function that makes what the store holds for a run unreachable, so that deleting it fails. |
| `reseed`            | A function that puts back what the store holds for `runIdWithArtifact`.                      |

| Law                         | The case's name                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `L1_ABSENCE_RESOLVES`       | deleteAllForRun resolves (never rejects) for a run that owns no artifact                   |
| `L2_IDEMPOTENT`             | deleteAllForRun is idempotent — a second call after a successful delete still resolves     |
| `L3_FAILURE_REJECTS`        | deleteAllForRun rejects when the artifact exists but is genuinely unreachable (non-ENOENT) |
| `L4_TYPED_REJECTION`        | the L3 rejection is a WorkflowError carrying a code and details.failures                   |
| `L5_REPORT_SHAPE`           | both methods report zero for an absent run, and a positive figure for a seeded one         |
| `L6_PREVIEW_EQUALS_RECEIPT` | on an unchanged run, statAllForRun equals the bytes a subsequent delete reports            |
| `STORE_RELEASE_LINE_TRUE`   | the store's declared release line is the line of its own refusal (the L4 injected failure) |

Types: `PerRunArtifactStoreContractAdapter`, `ArtifactStoreContractCase`, `ArtifactStoreLaw`.

### `fencedTraceBufferContract(adapter)`

| Adapter field                                  | Required                 | Holds                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`                                        | Yes                      | For an `'injected-reader'` store, the store built over the `reader` of a run source. For an `'in-transaction'` store, the store itself.                                                                                                                                                                                                               |
| `fenceRuns`                                    | Yes                      | What the cases use to create, change and remove the runs the store reads. For an `'injected-reader'` store, the run source's `control`. For an `'in-transaction'` store, `{ put, remove }`, writing runs where the store reads them. The contract puts each run id at most once and removes only ids it never put, so an insert-only `put` is enough. |
| `makeKey`                                      | Yes                      | A function that returns a new `{ runId, stepId }` on each call.                                                                                                                                                                                                                                                                                       |
| `fenceForm`                                    | Yes                      | `'injected-reader'` for a store that reads runs through a reader it is given, `'in-transaction'` for one that reads them inside its own transaction.                                                                                                                                                                                                  |
| `fenceRunPark`                                 | With `'injected-reader'` | The run source's `park`. The cases use it to hold or fail the store's next read of a run.                                                                                                                                                                                                                                                             |
| `lockProfile`, `bytesOracle`, raw byte readers | No                       | Optional extras. Without one, the checks that need it are skipped: such a case has `skipped: true`, and its name says why. Register it with your test runner's skip.                                                                                                                                                                                  |

An `'in-transaction'` adapter gets as skips every case that needs an injected run read to hold or fail: the racers, the held-key cases, the failing-read case, and the three latch laws. Its own suite must cover each.

The 12 laws: `STRUCTURAL`, `FENCE_REFUSES`, `FENCE_DATA`, `CS_OCCUPANCY`, `PER_KEY_INDEPENDENCE`, `NO_SILENT_LOSS`, `CARRIAGE_ROUND_TRIP`, `SEAL`, `SEAL_BUDGET`, `PER_WRITER_BUDGET`, `VERBATIM`, `STORE_RELEASE_LINE_TRUE`.

Types: `FencedTraceBufferContractAdapter`, `FencedTraceBufferContractCase`, `FencedTraceBufferLaw`.

### `storeClockContract(adapter)`

The laws of the time a run store writes (added after version 0.48.0). Each case builds its own store, on a clock it moves.

| Adapter field         | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storeName`           | A name for the store, at the start of each case's `name`.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `route`               | `{ kind: 'clock', makeStore({ clock }) }` for a store built with a clock it is given, such as `InMemoryStore`; `{ kind: 'location', makeStore({ location }) }` for a store opened on a test location, such as `JsonFileStore` on `location.runsDir`.                                                                                                                                                                                                                                      |
| `seedLegacyTerminal`  | If the store has `stampSeal`: writes an ended run that has no record of how it ended into the store the route built for the case, past the store's own checks, and returns it; without it, the `READS_ONE_READING` case fails, saying that the hook is missing.                                                                                                                                                                                                                           |
| `recordsDeletionTime` | `true` if the store's `deleteAllForRun` stamps the time of the deletion, and so reads the clock once. `READS_ONE_READING` then counts that one reading; it counts readings, and cannot see the time the store records. Leave it out, or set it to `false`, for a store whose delete reads no clock. It is read on the `clock` route only. Set for a store with no `deleteAllForRun`, the `READS_ONE_READING` case fails, saying that the store has no delete. Added after version 0.48.0. |

| Law                                | A case fails when                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WRITE_ONE_READING`                | a `create`, `update` or `claimStep` records a time other than the clock's, or (on the `clock` route) reads the clock other than once when it is applied or refused after it takes its lock, or reads it for a run that does not exist. A call refused before it can take its lock, such as one a busy store refuses, is outside this law: the adapter has no way to hold a lock |
| `READ_AT_CAPPED`                   | a `get` or a page of `scan` of a record stamped more than 5 seconds after the clock does not judge it at the clock's time plus 5 seconds, of one up to 5 seconds after the clock at its own time, or of one behind the clock at the clock's time                                                                                                                                |
| `MONOTONE_CAPPED`                  | a write after the clock stepped back behind a record is not stamped with the record's time, or with the clock's time plus 5 seconds when the record is further ahead                                                                                                                                                                                                            |
| `KEYED_CREATE_ORDERS_AFTER_HOLDER` | a run started again under an idempotency key after the clock stepped back less than 5 seconds is not stamped after the run it replaces. At a step back of exactly 5 seconds the 5-second cap wins: that run is stamped equal to the run it replaces, not after it                                                                                                               |
| `KEYED_CREATE_FLOOR_CAPPED`        | that run's time is lifted more than 5 seconds                                                                                                                                                                                                                                                                                                                                   |
| `READS_ONE_READING`                | `get`, a page of `scan` or `listWithDiagnostics` reads the clock other than once; `stampSeal`, `listRunIds` or `statAllForRun` reads it; `deleteAllForRun` fails, or reads the clock other than once when the adapter sets `recordsDeletionTime`, or at all when it does not (on the `clock` route only)                                                                        |
| `SNAPSHOT_AT_SOUND`                | a `get` reads the clock after it loads the record, so a write at the reading is missing from the record it returns (on the `clock` route only)                                                                                                                                                                                                                                  |
| `SETTLE_ONE_READING`               | a `settleStep` reads the clock other than once, applied or refused, or does not return the reading as `at` and stamp `updated_at` with it                                                                                                                                                                                                                                       |
| `OPEN_GATE_MINTS_AT_AT`            | a gate opened by `settleStep` gets an `opened_at` other than the write's reading, or an `expires_at` other than that reading plus the gate's timeout                                                                                                                                                                                                                            |
| `LATE_ANSWER_ONE_WRITE`            | an answer to a gate whose time is up and that declares `on_expiry` is not refused and the gate's expiry carried out in that same write                                                                                                                                                                                                                                          |
| `SEAL_RUN_ONE_WRITE`               | a `seal_run` change does not seal at the write's reading, leaves a claim or a step in progress when asked to release them, changes the identity entry's `captured_at`, writes over a run that changed, or writes an ended run again                                                                                                                                             |
| `KEYED_FIRST_CREATE_ONE_READING`   | a `create` with a new idempotency key, or one that returns a live run, reads the clock other than once (on the `clock` route only)                                                                                                                                                                                                                                              |

A failing case's message starts with its law's name. On the `location` route the reads cannot be counted, so a file running that route names `READS_ONE_READING`, `KEYED_FIRST_CREATE_ONE_READING` and `SNAPSHOT_AT_SOUND` in its `NOT_RUN`.

Types: `StoreClockContractAdapter`, `StoreClockContractCase`, `StoreClockLaw`, `StoreRoute`.

### `leasePortContract(adapter)`

The laws of a store's claim leases, `RunStore.leases` (added after version 0.49.0). A claim lease is a lock the operating system keeps while the program holding it runs. Each case builds its own homes. For a store with real locks (holder kind `process`), the adapter starts each holder in another process: a case refuses a holder whose process is the test's own, and prints one line, `[lease-law] <law> platform= node= sqlite= holder= prober= -> <what it saw>`.

| Law                                    | What it checks                                                                                                                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `L1_HELD_ACROSS_PROCESSES`             | A lease another program holds reads `held`, in a plain home and in one whose path holds `#`, `%`, `?` and a space.                                                                       |
| `L2_NOT_HELD_AFTER_DEATH`              | A held lease reads `not_held` within ten checks 100 ms apart after its program is killed.                                                                                                |
| `L3_DEAD_LEASE_NEVER_HELD_AGAIN`       | A dead program's lease id is never handed out again, and the dead lease reads `not_held`.                                                                                                |
| `L4_MISSING_ID_ABSENT_NOTHING_CREATED` | An id no program held reads `absent`, and asking creates no file, in both homes.                                                                                                         |
| `L4B_NOT_A_LEASE_UNKNOWN`              | A file at a lease's name that is not a lease, empty or a database with `application_id` 0, reads `unknown` with the reason `not_a_lease`.                                                |
| `L4C_UNWRITABLE_NEVER_NOT_HELD`        | A held lease the test cannot write reads `unknown` with the reason `permission` (`held` for a test running as root), never `not_held`.                                                   |
| `L4D_MODES_AND_CONTENTS`               | A lease file is 0600, the lease folder 0700, and while a lease is held its folder holds only its file.                                                                                   |
| `L5_CLOSE_BY_RECORD`                   | A lease closed with a record that names it on no step reads `absent`; one closed with a record that names it, or with no record, reads `not_held`, to another program and to its holder. |
| `LGC_UNREFERENCED_HOLD_STAYS_HELD`     | A hold its program no longer refers to stays `held` after garbage collection.                                                                                                            |
| `LSELF_OWN_ID_OPENS_NOTHING`           | With its file deleted, the holder's own check of its lease reads `held`, another program's reads `absent`, and the file is not made again.                                               |

`createLeaseDouble()` returns a lease port in memory whose leases a test sets to `live`, `closed_kept`, `removed`, `dead` or `{ forced: fact }`, for the laws that do not need a real lock. A `live` lease reads `held`, a `closed_kept` or `dead` one `not_held`, a `removed` one `absent`, as does an id it never made, and a `{ forced: fact }` one that fact. It runs `L1_HELD_ACROSS_PROCESSES`, `L2_NOT_HELD_AFTER_DEATH`, `L3_DEAD_LEASE_NEVER_HELD_AGAIN` and `L5_CLOSE_BY_RECORD`; the other six laws need a real lock or a file.

Types: `LeaseDouble`, `LeaseDoubleState`, `LeaseHolder`, `LeaseHomeFiles`, `LeasePortContractAdapter`, `LeasePortContractCase`, `LeasePortLaw`, `LeaseTestHome`.

### `leaseFactsContract(adapter)`

The laws of a store with claim leases about the runs it returns: a run with an in-progress claim that names a lease carries `lease_facts`, what the store's lease port found about that lease (added after version 0.49.0). Each case builds its own store through the adapter's `makeStore()`, which gives the store a lease port, a lease another program holds (`heldLease()`; for a store with real locks, a program in another process), and every id its port was asked about (`probed()`). A case writes two leased claims through the store's own `update`: one on the held lease, one on a lease no program held. Each case reads the facts with `leaseFactOf`.

| Law                          | What it checks                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `LF_GET`                     | `get` returns `held` for the claim on the held lease and `absent` for the other.                                                  |
| `LF_SCAN_PAGE`               | A record page of `scan` does the same.                                                                                            |
| `LF_CREATE_KEYED_EXISTING`   | A keyed `create` that returns the run already holding the key does the same.                                                      |
| `LF_UPDATE`                  | `update` does the same.                                                                                                           |
| `LF_CLAIM_STEP`              | `claimStep` of another step does the same.                                                                                        |
| `LF_SETTLE_APPLIED`          | An applied `settleStep` of another step does the same.                                                                            |
| `LF_SETTLE_REFUSED`          | A `settleStep` refused by its predicate, a replayed settle, does the same.                                                        |
| `LF_UNLEASED_PROBES_NOTHING` | A run with no leased claim, the new run a `create` makes, is returned with no `lease_facts`, and the lease port is asked nothing. |

`@sensigo/realm-store-sqlite`'s store runs every law too, with its holder in another process.

Types: `LeaseFactsContractAdapter`, `LeaseFactsContractCase`, `LeaseFactsLaw`, `LeaseFactsTestStore`.

### `leasedClaimContract(adapter)`

The laws of a store with claim leases about a claim taken under a lease its caller holds (added after version 0.49.0). Each case builds its own store through the adapter's `makeStore()`, which gives the store a lease port, and takes its leases from that port (`store.leases.hold()`), as a drive does.

| Law                          | What it checks                                                                                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LC_CLAIM_NAMES_HOLD`        | `claimStep` given a lease writes `lease: { id }` in the claim it takes, with the lease's id.                                                                                 |
| `LC_NO_HOLD_NO_LEASE`        | `claimStep` given no lease writes a claim that names none.                                                                                                                   |
| `LC_ONE_CLAIM_PER_HOLD`      | After a call with a lease wrote a claim, a second call with it, for another step of the run or for a step of another run, throws `ENGINE_INTERNAL`, and neither run changes. |
| `LC_REFUSED_CLAIM_USES_HOLD` | A call refused because its step is already claimed still uses its lease: a later call with it throws `ENGINE_INTERNAL` and writes nothing.                                   |
| `LC_GATE_KEEPS_NO_LEASE`     | A gate opened on a claim taken under a lease keeps the claim without its `lease`: its token and the rest of the claim stay, and the step stays in progress.                  |

`@sensigo/realm-store-sqlite`'s store runs every law too, with its own leases.

Types: `LeasedClaimContractAdapter`, `LeasedClaimContractCase`, `LeasedClaimLaw`, `LeasedClaimTestStore`.

### `takeBackContract(adapter)`

The laws a store keeps for the engine's automatic take-back of a step whose claim's lease no program holds (added after version 0.50.0): the step is taken back once, never while its lease is held, gone or cannot be checked, and never twice before a person reclaims it. `realm agent` takes back an agent step whose claim's lease is not held, if it has a program name (once, until a person reclaims it). Each case builds its own store through the adapter's `makeStore()`, which gives the store the lease double as its lease port and returns that double as `leases`, beside `store`. A case takes its claims' leases from the store's port (`store.leases.hold()`) and sets each lease's state through the double.

| Law                   | What it checks                                                                                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TB_TAKES_NOT_HELD`   | A claim whose lease no program holds is taken back: the step is no longer in progress or claimed, and one entry is written, by the program that took it back, with the reason `lease_not_held`, the prior state `claim_stale`, the prior deadline, when it was taken back, and the claim as it was, without its token. |
| `TB_KEEPS_HELD`       | A claim whose lease is held is not taken back (`lease_held`), and nothing is written.                                                                                                                                                                                                                                  |
| `TB_KEEPS_ABSENT`     | A claim whose lease file is gone is not taken back (`lease_absent`), and nothing is written.                                                                                                                                                                                                                           |
| `TB_KEEPS_UNKNOWN`    | A claim whose lease cannot be checked is not taken back (`lease_unknown`, with the reason `not_checked`), and nothing is written.                                                                                                                                                                                      |
| `TB_RACE_OTHER_WRITE` | When another step's write lands between the take-back's read and its write, the take-back reads the run again, and the same claim, still not held, is taken back once.                                                                                                                                                 |
| `TB_RACE_TAKEN`       | Two take-backs read the same claim: the first takes the step back, and the second answers `not_in_progress`. One entry is written.                                                                                                                                                                                     |
| `TB_RACE_RETAKEN`     | As above, but the step is claimed again before the second take-back writes: the second answers `changed` and leaves the new claim.                                                                                                                                                                                     |
| `TB_CAP`              | A step taken back once is not taken back again (`at_cap`) until a person reclaims it (`reclaimStep`); after that it can be taken back again.                                                                                                                                                                           |
| `TB_KEEPS_UNLEASED`   | A claim that names no lease is never taken back (`unleased`).                                                                                                                                                                                                                                                          |
| `TB_OWN_GATE`         | The step of the open question is not taken back (`open_gate`).                                                                                                                                                                                                                                                         |
| `TB_OTHER_GATE`       | A question open on another step does not stop the take-back.                                                                                                                                                                                                                                                           |

`@sensigo/realm-store-sqlite`'s store runs every law too, with the lease double.

Types: `TakeBackContractAdapter`, `TakeBackContractCase`, `TakeBackLaw`, `TakeBackTestStore`.

### `outboundLedgerContract(adapter)`

The laws of a store's outbound ledger, `RunStore.outbound` (added after version 0.49.0). Each case builds its own store through the adapter's `makeStore({ clock })`, on a clock the case moves and counts, and writes each run it needs through the adapter's `seedRun(record)`, as given: a run with an open question, or one without. `OUTBOUND_LEDGER_LAWS` lists the laws. A law about a deadline or an expiry checks it exactly at that instant and 1 ms before.

| Law                                 | What it checks                                                                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OL_LEASE_CREATES`                  | A lease creates a `pending` row with its key, deadline, `attempts` 1, `created_at` and `of_max`, and no field that is unset; an escalation's row has no `occurrence` or `of_max`. |
| `OL_SECONDS_CLAMP`                  | A `leaseSeconds` above 300 gives a lease of 300 seconds.                                                                                                                          |
| `OL_MALFORMED_THROWS`               | A malformed lease or mark throws, writes nothing and reads no clock.                                                                                                              |
| `OL_OWN_RETRY`                      | The same token again answers `already_leased`, the row unchanged.                                                                                                                 |
| `OL_CONTENTION`                     | Another token answers `lease_held`, with the row without its token.                                                                                                               |
| `OL_CONCURRENT_LEASES`              | Two senders asking for the same reminder at once: one gets the lease, the other `lease_held`.                                                                                     |
| `OL_TAKEOVER`                       | At its deadline another token takes the lease over; the first token's mark is then `lease_lost`.                                                                                  |
| `OL_LATE_MARK`                      | The holder's mark after the deadline applies when nobody took the lease over.                                                                                                     |
| `OL_GATE_NOT_OPEN`                  | No open question, another question, one answered since, a run that does not exist: `gate_not_open`, and nothing written.                                                          |
| `OL_SEALED_RUN`                     | A sealed run that still carries its question answers `gate_not_open`, and nothing is written.                                                                                     |
| `OL_TWO_GATES`                      | One question's reminders never supersede another's.                                                                                                                               |
| `OL_CAP`                            | A reminder past `reminder_max` is `not_eligible`.                                                                                                                                 |
| `OL_EXPIRY_CLOSES`                  | From `expires_at`, a question with `on_expiry` gets no reminder but the final one, and no escalation.                                                                             |
| `OL_FINAL_ELIGIBLE`                 | The final reminder of such a question can still be leased at and after `expires_at`.                                                                                              |
| `OL_NONE_AFTER_THE_FINAL`           | No reminder after the final one can be leased, and a row's `of_max` is its question's own `reminder_max`.                                                                         |
| `OL_FINDING_ONLY`                   | A question with no `on_expiry` is never closed by its expiry.                                                                                                                     |
| `OL_UNREADABLE_EXPIRY`              | An `expires_at` that cannot be read counts as unset.                                                                                                                              |
| `OL_DEFAULT_SCHEDULE`               | A question with no `reminder_seconds` gets one reminder and the escalation.                                                                                                       |
| `OL_DONE`                           | A row marked `sent` or `failed` is not leased again: `outbound_done`.                                                                                                             |
| `OL_ORDER_ELIGIBILITY_BEFORE_DONE`  | `not_eligible` is decided before `outbound_done`.                                                                                                                                 |
| `OL_ORDER_DONE_BEFORE_SUPERSEDED`   | `outbound_done` is decided before `superseded`.                                                                                                                                   |
| `OL_ORDER_SUPERSEDED_BEFORE_LEASED` | `superseded` is decided before `already_leased`.                                                                                                                                  |
| `OL_SUPERSEDED`                     | A later reminder that was sent, or holds a live lease, supersedes an earlier one; the escalation neither supersedes nor is superseded.                                            |
| `OL_MARK`                           | Each answer of a mark: applied (`sent` or `failed`), `already_marked`, `outbound_done`, `lease_lost`; a mark with no row creates none.                                            |
| `OL_OUTCOME_CLOSED`                 | An outcome other than `ok` with `sent`, or `refused:<code>` with `failed`, throws.                                                                                                |
| `OL_CLOCK_ONE_READING`              | `lease` and `mark` each read the clock once, applied or refused, and stamp that reading; `read` and the purge pair read none; with a clock that throws, nothing is written.       |
| `OL_NO_RUN_WRITE`                   | Leases and marks leave the run's `version` and `updated_at` unchanged.                                                                                                            |
| `OL_VIEW`                           | No entry the ledger returns carries `lease_token`; `read` orders the rows by `created_at`, then `entry_key`.                                                                      |
| `OL_PURGE`                          | `statAllForRun` equals what `deleteAllForRun` then reports; the run then has no rows, and another run's rows stay.                                                                |

The ledger's purge pair is a `PerRunArtifactStore` too. `OL_PURGE` holds it to what that interface promises: `statAllForRun` reports what `deleteAllForRun` then reports, a run that does not exist reports zero, and a second delete reports zero. `InMemoryStore` runs every outbound law. `@sensigo/realm-store-sqlite`'s store runs every one too, and its ledger passes the 7 laws of `perRunArtifactStoreContract`.

Types: `OutboundLedgerContractAdapter`, `OutboundLedgerContractCase`, `OutboundLedgerLaw`.

### `callbackStoreContract(adapter)`

The laws of a store's callback store, `RunStore.callbacks` (added after version 0.50.0): one row per run created with a `callback`, kept beside the run record. Each case builds its own store through the adapter's `makeStore({ clock })`, on a clock the case moves and counts. `makeStoreWithoutPort({ clock })`, when the adapter has it, builds a store without a callback store; a store that always keeps one leaves it out and does not run `CB_NO_PORT_REFUSES`. `makeStore` also returns `seedRun(record)`, which writes a run as given, past the store's checks: a case un-finishes a run with it. `removeRun(store, runId)`, when the adapter has it, removes a run and leaves its row, for `CB_DUE_RUN_GONE`. `InMemoryStore` cannot remove a run, so it runs every other law.

| Law                         | What it checks                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CB_CREATE_BOTH_OR_NEITHER` | A create with a `callback` leaves the run and its `pending` row, stamped with the run's `created_at`; a `webhook_id` another row holds throws and leaves no run; an idempotent match writes no row.                                                                                                                                                                                                                     |
| `CB_NO_PORT_REFUSES`        | A store without a callback store refuses a `callback` with `VALIDATION_OPTION_INVALID` and leaves no run; a malformed `callback` throws its own error first.                                                                                                                                                                                                                                                            |
| `CB_MALFORMED_THROWS`       | A `callback` whose `url`, `host` or `webhook_id` is empty, too long or not a uuid throws, reads no clock and leaves nothing. So does a bad token, `limit`, body, `afterSeconds` or `lastStatus` given to `due`, `claim`, `freezeBody` or `mark`, and the row stays as it was.                                                                                                                                           |
| `CB_DUE_CONJUNCTS`          | A row is due only when it is `pending`, its `next_attempt_at` is at or before the clock, and its run has finished; each of the three alone keeps it out.                                                                                                                                                                                                                                                                |
| `CB_DUE_RUN_GONE`           | A row whose run is gone is not due, and a claim of it answers `run_not_finished`.                                                                                                                                                                                                                                                                                                                                       |
| `CB_DUE_FAIRNESS_AND_ORDER` | `due` takes one row per host per round, the oldest first, so a host with many rows does not hold back another; ties go by `host`, then by run id.                                                                                                                                                                                                                                                                       |
| `CB_CLAIM_ONE_WINNER`       | Of two claims at once, one applies and the other is `stale`. The claim counts the try, sets `next_attempt_at` 60 seconds on, and returns the address.                                                                                                                                                                                                                                                                   |
| `CB_CLAIM_NEEDS_TERMINAL`   | A claim on a run that is no longer finished answers `run_not_finished` and leaves the row as it was.                                                                                                                                                                                                                                                                                                                    |
| `CB_FREEZE_ONCE`            | `freezeBody` sets the body once, with the claim's token; a second freeze is `body_set`, and `due` returns the first body.                                                                                                                                                                                                                                                                                               |
| `CB_MARK_CONDITIONAL`       | A mark with another token is `lost_claim` and changes nothing; once a row is `delivered` or `failed`, every mark is `not_pending`.                                                                                                                                                                                                                                                                                      |
| `CB_NULLING_ONE_WRITE`      | `retry` keeps the address and the body; `delivered` and `failed` clear both in the same write, so a `due` beside the mark sees the row with its address or not at all.                                                                                                                                                                                                                                                  |
| `CB_VIEW_HIDES`             | `read` never returns the address, the body, the `claim_token`, the `webhook_id` or the run id, in any state of the row.                                                                                                                                                                                                                                                                                                 |
| `CB_PURGE_PAIR`             | `statAllForRun` equals what `deleteAllForRun` then reports; the run then has no row, and another run's row stays.                                                                                                                                                                                                                                                                                                       |
| `CB_WAITING_COUNT`          | `countWaiting` counts the `pending` rows whose run has finished, a row waiting for a retry too; never the row of a run still running, waiting for a person or resumed, nor a `delivered` or `failed` row. It reads no clock.                                                                                                                                                                                            |
| `CB_OVERDUE_EXPIRES`        | `expireOverdue(limit)` expires, `failed` with `expired`, each `pending` row that is due and whose run finished 3 days ago or more (from the row's `finished_at`, else the run's `updated_at`), exactly then and not 1 ms before, and clears its address and body. It leaves a row under a live claim or waiting for a retry until that ends. It returns what it expired, oldest first, ties by run id, at most `limit`. |
| `CB_CLOCK_READINGS`         | A `callback` adds no reading to a create; `read`, `countPending`, `countWaiting` and the purge pair read none; `due`, `claim`, `expireOverdue` and a `retry` mark read one each, and `freezeBody` and the other marks none.                                                                                                                                                                                             |
| `CBK_MAKE_ONE_KEY`          | Two makers of one pair at once, with two candidates, get one key, and exactly one of them `created: true`; a later make returns it; another host and another workflow get their own.                                                                                                                                                                                                                                    |
| `CBK_ROTATE_ATOMIC`         | A `read` beside an applied `rotate` sees the pair before it or after it, never another; after it the old current is the previous, its text and `created_at` kept, ending `keepSeconds` after the rotate.                                                                                                                                                                                                                |
| `CBK_EXPIRY_AT_STORE_CLOCK` | A previous ends at its `expires_at`, by the store's clock, for every method: 1 ms before, `read` returns it, `rotate` is `previous_live` and `endPrevious` ends it; at that instant `read` omits it, `rotate` applies and `endPrevious` is `no_previous`.                                                                                                                                                               |
| `CBK_ROTATE_REFUSALS`       | No current is `no_current`; a live previous is `previous_live` unless `endPrevious: true`, which drops it; a refused rotate changes nothing.                                                                                                                                                                                                                                                                            |
| `CBK_REPLACE_REFUSALS`      | `replace` with no current is `no_current`, with a readable one `readable`; each changes nothing.                                                                                                                                                                                                                                                                                                                        |
| `CBK_UNREADABLE_STATES`     | With a current the store cannot read: `read` returns it, `make` returns it, `rotate` is `current_unreadable` even beside a live previous, `replace` applies and keeps the previous, `endPrevious` and `delete` work. Needs the adapter's `makeUnreadable(store, workflowId, host, slot, masterFp)`; a store that cannot leaves it out and lists the law in its `NOT_RUN`.                                               |
| `CBK_END_AND_DELETE`        | `endPrevious` without a live previous is `no_previous`, with one it ends it and keeps the current; `delete` answers twice and leaves another pair.                                                                                                                                                                                                                                                                      |
| `CBK_MALFORMED_THROWS`      | An empty or 256-character `workflowId` or `host`, a key that is not 64 lowercase hex characters, a bad `keepSeconds` or `endPrevious`: each method throws, reads no clock, writes nothing, and its message does not repeat the key.                                                                                                                                                                                     |
| `CBK_CLOCK_READINGS`        | `read`, `make`, `rotate`, `endPrevious`, `replace` and `list` read the clock once, applied or refused; `delete` none.                                                                                                                                                                                                                                                                                                   |
| `CBK_KEYS_APART`            | A key's text appears in no run, scan page, callback row or callback result; a run's purge leaves the key, and `delete` of a pair leaves the rows.                                                                                                                                                                                                                                                                       |
| `CBK_LIST`                  | An empty store lists nothing. `list` gives every pair that holds a live key, in UTF-8 byte order of `workflow_id`, then of `host`, each slot as `read` answers it, with its fingerprint and never its key's text; a previous is listed until its `expires_at`. It changes nothing, and two calls at one instant agree.                                                                                                  |

The callback store's purge pair is a `PerRunArtifactStore` too: run `perRunArtifactStoreContract` on `store.callbacks` as well.

Types: `CallbackStoreContractAdapter`, `CallbackStoreContractCase`, `CallbackStoreLaw`.

### `unsavedTriesContract(adapter)`

The laws of a store's unsaved tries, `RunStore.unsavedTries` (added after version 0.51.0): what the tries of an agent step had already done before their result was saved, kept beside the run record. Each case builds its own store through the adapter's `makeStore({ clock })`, on a clock the case moves and counts, and creates its run through the store.

| Law                | What it checks                                                                                                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UT_SAVE_REPLACES` | A second save of a try replaces it whole: a text not given again is gone. The same try id on another step or run is a row of its own.                                                                    |
| `UT_TIMES`         | `started_at` is the store's time at the first save and stays; `saved_at` is its time at each save, also when the clock went back. A save reads the clock once; `clear`, `read` and the purge pair never. |
| `UT_KEEPS_FIVE`    | After a save a step has at most 5 tries: those without a tool call go first, then the oldest, never the one just saved. Another step's tries stay.                                                       |
| `UT_CLEAR`         | `clear` deletes that one try; a try or a run that is not there is fine.                                                                                                                                  |
| `UT_READ_ORDER`    | `read` gives a run's tries by `started_at`, then `step_id`, then `try_id`, and none for a run without any.                                                                                               |
| `UT_KEEPS_FIELDS`  | A field of a tool call the store does not know comes back as it was given, and the texts too.                                                                                                            |
| `UT_NO_RUN`        | A save for a run the store does not have answers `run_not_found` and writes nothing.                                                                                                                     |
| `UT_NO_RUN_WRITE`  | A save, a dropped try and a `clear` leave the run's `version` and `updated_at`.                                                                                                                          |

The purge pair is a `PerRunArtifactStore` too: run `perRunArtifactStoreContract` on `store.unsavedTries` as well.

Types: `UnsavedTriesContractAdapter`, `UnsavedTriesContractCase`, `UnsavedTriesLaw`.

### `createFenceRunSource()`

Returns a `FenceRunSource`: a place to keep runs for the fenced contract, with 3 parts.

| Part      | Type              | Has                                                                                                               |
| --------- | ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| `reader`  |                   | `get(runId)`, which returns a copy of the run, or throws Realm's `Run not found` error.                           |
| `control` | `FenceRunControl` | `put(run)`, `remove(runId)` and `readCount(runId)`, which counts the reads through `reader`.                      |
| `park`    | `FenceRunPark`    | `parkNextRead(runId)`, which returns a `ParkedRead` with `entered` and `release`, and `failNextRead(runId, err)`. |

```js
const source = createFenceRunSource();
source.control.put(fenceTestRun('r1'));
(await source.reader.get('r1')).id; // 'r1'
source.control.readCount('r1'); // 1
source.control.remove('r1');
await source.reader.get('r1'); // throws WorkflowError STATE_RUN_NOT_FOUND: Run not found: r1
```

### `fenceTestRun(runId, overrides?)`

Returns a small run record for those cases: an open run at version 1 with no steps in any list. With `{ terminal: true }` it is a completed run.

```json
{
  "id": "r1",
  "workflow_id": "fenced-tck-workflow",
  "workflow_version": 1,
  "completed_steps": [],
  "in_progress_steps": [],
  "failed_steps": [],
  "skipped_steps": [],
  "run_phase": "running",
  "version": 1,
  "params": {},
  "evidence": [],
  "created_at": "2026-01-01T00:00:00.000Z",
  "updated_at": "2026-01-01T00:00:00.000Z",
  "terminal_state": false
}
```

## See also

- [Test a workflow](../guides/test-a-workflow.md) covers fixture files and `realm workflow test`.
- [Handlers](handlers.md) and [Project extensions](project-extensions.md)
- [Core library](core-library.md) covers the store interfaces the contracts test.
