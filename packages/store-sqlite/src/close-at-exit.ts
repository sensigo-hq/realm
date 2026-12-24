// close-at-exit.ts — store-close (2026-12-10): every connection on a store file this process opened
// through the package (`RealmDb`: the home's open, the maintenance verbs' open, the check's open, and
// `readRegisteredWorkflows`'s) is closed when the process ends. Node runs no close of a `DatabaseSync`
// on `process.exit`, and SQLite folds the write-ahead log into `realm.db` and removes `realm.db-wal`
// and `realm.db-shm` only at the last close: without this, a program that ends through an exit call
// leaves the two files beside the store, holding its newest runs.
//
// One passive `exit` listener per process, installed at the first open, closes every connection still
// open. A close that fails is swallowed: the exit's status and output stay as they would be without it,
// and the files stay as they are. A claim lease's connection and `serve-keys.lock`'s are not `RealmDb`s
// and are never closed here. Node emits no `exit` on a death by signal: a program's stop fallback (the
// `realm` CLI's and `realm-mcp`'s entries) calls `closeEveryStore` itself.

/** A store connection open in this process (a `RealmDb`). */
interface OpenConnection {
  close(): void;
}

/** The store connections this process opened and has not closed. */
const open = new Set<OpenConnection>();
let listening = false;

/** Keeps `connection` until its `close()`; the first one installs the process's `exit` listener. */
export function closeAtExit(connection: OpenConnection): void {
  open.add(connection);
  if (!listening) {
    listening = true;
    process.on('exit', closeEveryStore);
  }
}

/** Lets go of `connection`: it was closed, or another `RealmDb` was built over its connection. */
export function forgetAtExit(connection: OpenConnection): void {
  open.delete(connection);
}

/**
 * Closes every store connection this process opened through the package and has not closed, each
 * once; a close that throws is swallowed. A second call closes nothing. The process's `exit` runs it;
 * a program's stop on a signal calls it before the process dies (Node emits no `exit` then).
 */
export function closeEveryStore(): void {
  for (const connection of [...open]) {
    open.delete(connection);
    try {
      connection.close();
    } catch {
      // Nothing about the exit changes: its status and output stay, and the files stay as they are.
    }
  }
}
