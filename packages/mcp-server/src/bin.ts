#!/usr/bin/env node
// bin.ts — the `realm-mcp` program (issue #616 PR-2a, unit ii-a): realm's MCP server on stdio, over the
// Realm home on `~/.realm`, through the library's home entry. A plain program: importing this file starts
// the server, so nothing imports it; the library is `server.ts`, reached through the package's index.
// npm and npx start it through a bin shim (a symlink); it carries no "was I run as main" check, so a
// symlink runs it as the file itself does.
import './always-ends.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { describeThrown, setClockErrorSink } from '@sensigo/realm';
import { closeEveryStore } from '@sensigo/realm-store-sqlite';
import { composeBinIdentity } from './bin-identity.js';
import {
  failureTextStartLine,
  gateAnswersConnectLine,
  gateAnswersStartLine,
  offeredGivenToProgram,
  readBinDoorSettings,
  OFFERED_DEPRECATION_ID,
} from './bin-settings.js';
import { warnDeprecated } from './deprecations.js';
import { createRealmMcpServerOnHome } from './home-server.js';
import { logMasked } from './render-reply.js';
import { REALM_MCP_TAKES_NO_FLAGS } from './server.js';

// Store-close: this program's copy of the `realm` CLI's stop fallback (cli lib/stop-fallback.ts), here
// and nowhere in the library. Neither this program nor the MCP SDK listens for a stop signal, and Node
// emits no `exit` on a death by signal, so the store would stay with its two side files. Prepended
// first, it acts only when every listener on the signal is itself or signal-exit's (version 3, loaded
// through proper-lockfile and counted on `process.__signal_exit_emitter__`; version 4, which a project
// module may load, counted on the global `Symbol.for('signal-exit emitter')`; each acts only when
// signal-exit's are alone): it closes every store, removes itself and sends the same signal again, so
// the process dies by the signal as it does today.
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const stopFallback = (signal: NodeJS.Signals): void => {
  const v3 = (process as { __signal_exit_emitter__?: { count?: unknown } }).__signal_exit_emitter__;
  const v4 = (globalThis as { [key: symbol]: { count?: unknown } | undefined })[
    Symbol.for('signal-exit emitter')
  ];
  let signalExitCopies = 0;
  for (const emitter of [v3, v4])
    if (typeof emitter?.count === 'number') signalExitCopies += emitter.count;
  if (process.listenerCount(signal) - 1 - signalExitCopies > 0) return;
  closeEveryStore();
  for (const each of STOP_SIGNALS) process.removeListener(each, stopFallback);
  process.kill(process.pid, signal);
};
for (const each of STOP_SIGNALS) process.prependListener(each, stopFallback);

if (process.argv.length > 2) {
  console.error(REALM_MCP_TAKES_NO_FLAGS);
  process.exit(1);
}

// Correction 2 (4.1): the variables judged as `realm mcp` judges its flags — a refusal is one line
// naming the variable and exit 1, never a stack trace.
const settings = readBinDoorSettings('realm-mcp', {}, process.env);
if (!settings.ok) {
  console.error(settings.line);
  process.exit(1);
}
// The gate-answers default (2026-11-14; PR #1167 correction 1, item 11): the old name `offered`, from
// this program's own reading of its variable, through the MCP server's deprecation door (CP-W) — once.
if (offeredGivenToProgram(settings.answers)) warnDeprecated(OFFERED_DEPRECATION_ID);
// This program's name, which may itself refuse with one line.
const driver = composeBinIdentity();
// #715 (b) (03 §A.1, D-22): the program's waiter-error sink — a waiter on the store's clock that fails
// is one masked line on stderr (stdout carries the protocol). An embedded server sets none: it is a
// library, and core's loud default applies.
setClockErrorSink((err: unknown): void => {
  logMasked(`realm-mcp: ${err instanceof Error ? err.message : String(err)}`);
});
// #627 W (§5.8): the stdio transport authenticates no one, so this program's answers name no
// principal. #616 PR-2c c10b-2: everything the open and the build throw is one masked line on stderr
// and exit 1 — the store's or core's own sentence, never a stack, and nothing on stdout — as
// `realm mcp`'s `hostRefusalLine` does.
let server: McpServer;
let toldNoForms = false;
try {
  // The handle's `close` is not kept: the process's exit ends the handle.
  ({ server } = await createRealmMcpServerOnHome({
    ...(driver !== undefined ? { driver } : {}),
    principal: { absent: 'door_authenticates_no_principal' },
    // The gate-answers default (2026-11-14): under asked, a session whose app shows no forms is told
    // once on stderr (one stdio session per process; a repeated `initialized` prints nothing more).
    onSessionWithoutForms: () => {
      if (toldNoForms) return;
      toldNoForms = true;
      console.error(gateAnswersConnectLine('realm-mcp', settings.answers));
    },
    // CP-W: deprecation warnings also go to the client as the protocol's log notification.
    deprecationNotifications: true,
  }));
} catch (err) {
  logMasked(`realm-mcp: ${describeThrown(err).replace(/\s*\n\s*/g, ' ')}`);
  process.exit(1);
}
// The start line — stderr, since stdout carries the protocol — only once the store has opened and the
// server is built: a refusal never follows a "started" line.
console.error(gateAnswersStartLine(settings.answers, false, 'realm-mcp'));
// Gap 2, unit (iv-b1): under `hidden` only, the failure-text line, after the gate-answers line.
const failureTextLine = failureTextStartLine(settings.failureText);
if (failureTextLine !== undefined) console.error(failureTextLine);
const transport = new StdioServerTransport();
await server.connect(transport);
