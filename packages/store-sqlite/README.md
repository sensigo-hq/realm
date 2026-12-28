# @sensigo/realm-store-sqlite

SQLite-backed stores for Realm: runs, duplicate-webhook ids, workflow definitions, failed attempts, replays and trace buffers, in one `realm.db` file in the Realm home. Realm's own store package: `@sensigo/realm-cli` and `@sensigo/realm-mcp` install it for you; a program that opens the Realm home's store itself, as the `@sensigo/realm` quick start does, installs it beside `@sensigo/realm`.

## Opening a home

`openRealmHome({ home, clock })` opens a Realm home and resolves to a handle with `runStore`, `dedupStoreFor`, `workflowStore`, `failedAttemptStore`, `replayStore`, `traceBufferStore`, `purge`, `listMemory`, `countMemoryOfRuns`, `runsWithKeptCode`, `previewMemoryPurge`, `purgeMemory`, `previewMemoryForget`, `forgetMemory` and `close()`. Callers in one process that open the same home share one handle and one connection, so a `close()` by any of them ends it for all. A home that cannot be opened — the old JSON folders still there, a folder Realm cannot write to, a Node below the floor — rejects the promise with the store's typed error (`WorkflowError`): catch it; the `realm-mcp` command prints one masked line for it.

## The store file

Realm keeps run records in one SQLite file, `realm.db`, in the Realm home. Never delete, move or separate `realm.db-wal` and `realm.db-shm` from `realm.db`, whether or not a Realm is running, and never replace `realm.db` while one is. When the process ends through an exit (`process.exit`, the end of its work, or an uncaught error), the package closes every store it opened, and the two side files go unless another process still has the store open. A process that dies by a signal it does not handle, or is killed, closes nothing: the side files stay, still holding saved runs, until the next Realm other than a check opens the store and ends. A program that handles its stop signals and exits gets the close.

Text of a deleted run may stay readable in `realm.db`'s free pages and in `realm.db-wal` until the file is vacuumed and checkpointed (the home's purge does both when no other process is using the file).

One exception to Realm stamping every time itself: a run deleted by SQL outside Realm is stamped with SQLite's own clock.

Duplicate webhooks: each id is remembered, as a hash, for its window, measured on the store's clock and fixed when it is recorded; each record also clears up to 100 expired ids.

## The workflow registry

The workflow registry stores each distinct definition text once, under its hash, with a pointer per workflow to its current text and a record of every move of that pointer; an identical re-register writes nothing.

`readRegisteredWorkflows({ home? })` reads, for the separation check, the registered workflows' ids with their `trust_root`, `source_dir` and `extensions` where stored — read-only: it writes nothing to the store file (SQLite may create or update its two side files beside it, `realm.db-wal` and `realm.db-shm`), and answers `no_store` or `unreadable` instead of throwing.

## Failed attempts and replays

Failed attempts are kept per run in append order; recording stops once a run's records reach 256 KiB, and recording one never fails the step.
Replays are saved and read by id; a store failure is reported as itself, never as "not found".

## The trace buffer

The trace buffer keeps one row per line, in append order, and a step's read waits for a write in flight.
A fenced write checks the run inside its own write: when another writer is changing the run at that moment, the write waits for that change, then checks the run as it now stands, so it is refused with the fence's own error and writes nothing when the run no longer passes, and goes ahead when it does.

## Concurrent writers

Writers take turns on one lock. A write that cannot get its turn within 5 seconds is refused with `STATE_RUN_BUSY`, which is retryable: nothing is written, and trying again is safe. Realm's own test run prints the commits per second and the busy refusals it saw with 1, 4, 8 and 16 writer processes, in lines that start with `L-THROUGHPUT`, so the log of a run shows what that machine did. The lines are recorded, not asserted, and they are not a promise.

## Where it runs

Realm refuses a home on a network drive or on a filesystem it does not recognise, including WSL's `/mnt/c`, because SQLite's write-ahead log does not work there. Set `REALM_STORE_FS=local` to use such a folder anyway.

The store uses Node's built-in SQLite, which Node 22 labels as in development and Node 24.15.0 and later as a release candidate. Realm needs Node 22.22.3 or a later 22.x release, or Node 24.15.0 or later: the releases that carry the fix for SQLite's WAL-reset bug.

## Test support

`@sensigo/realm-store-sqlite/test-support` exports two functions, `openForeignConnection(home)` — a second, raw connection on a home's `realm.db`, opened through the package's one loader, for tests that need a hostile writer or reader beside the store (a held lock, a foreign write, a raised schema version) — and `plantRegistryRow(home, { id, text })` — a registered copy written as raw text under its hash, the version guard dropped and put back around the write, so a test can give the store a copy it must refuse. Both are test support, not a production API, and may change with any release.
