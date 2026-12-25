// stop-fallback.ts — store-close (2026-12-10): the `realm` program's stop on a signal when nothing else
// of the program handles it. Node emits no `exit` on a death by signal, so the store package's exit
// listener does not close the store then, and SQLite leaves `realm.db-wal` and `realm.db-shm` beside it.
//
// The fallback is prepended on SIGINT, SIGTERM and SIGHUP once, at the start of the program's entry
// (`index.ts`), never by a library module. It acts only when every listener on the signal is itself or
// signal-exit's: every Realm program loads signal-exit 3 (through proper-lockfile), and a project module
// may load signal-exit 4; each acts only when signal-exit's listeners are the only ones. It then closes every
// store, removes itself from the three signals and sends the process the same signal; signal-exit, now
// alone, runs its cleanup and sends it again, so the process dies by the signal, as it does today.
// Another listener (the agent holding a step, `realm serve`'s and `realm listen`'s stop, the relay's
// forwarding, a claim's) decides as today; being first, the fallback never takes a `once` listener's
// place. When that listener sends the signal again with its own removed, the fallback is then alone.
// `realm-mcp`'s entry carries its own copy (packages/mcp-server/src/bin.ts).
import { closeEveryStore } from '@sensigo/realm-store-sqlite';

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * How many copies of signal-exit are loaded: each keeps one listener on every signal it watches.
 * Version 3 counts its copies on `process.__signal_exit_emitter__`, version 4 on the global
 * `Symbol.for('signal-exit emitter')`; version 4 acts only when the listeners equal both counts
 * (correction 1: a project module that uses version 4 loads it inside the program).
 */
function signalExitCopies(): number {
  const v3 = (process as { __signal_exit_emitter__?: { count?: unknown } }).__signal_exit_emitter__;
  const v4 = (globalThis as { [key: symbol]: { count?: unknown } | undefined })[
    Symbol.for('signal-exit emitter')
  ];
  let copies = 0;
  for (const emitter of [v3, v4]) if (typeof emitter?.count === 'number') copies += emitter.count;
  return copies;
}

/** Whether something besides `own`, this fallback and signal-exit listens for `signal`. */
export function anotherListens(signal: NodeJS.Signals, own: NodeJS.SignalsListener): boolean {
  const others = process.listeners(signal).filter((l) => l !== own && l !== stopFallback);
  return others.length - signalExitCopies() > 0;
}

function stopFallback(signal: NodeJS.Signals): void {
  if (process.listenerCount(signal) - 1 - signalExitCopies() > 0) return;
  closeEveryStore();
  for (const each of STOP_SIGNALS) process.removeListener(each, stopFallback);
  process.kill(process.pid, signal);
}

/** Installs the fallback on the three stop signals, first in line; a second call adds nothing. */
export function installStopFallback(): void {
  for (const each of STOP_SIGNALS) {
    if (!process.listeners(each).includes(stopFallback))
      process.prependListener(each, stopFallback);
  }
}
