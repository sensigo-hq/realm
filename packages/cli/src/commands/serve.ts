// realm serve — starts the Realm MCP server over HTTP for hosted agent platforms.
// A caller sends REALM_SERVE_TOKEN or one of the server's named keys (#625 PR-2b, `realm serve key`)
// as a Bearer token; --dev turns the check off for local development.
import { createServer, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Command } from 'commander';
import { GATE_ANSWERS_VALUES, realmHomePath } from '@sensigo/realm';
import type {
  WorkflowDefinition,
  Attributed,
  Clock,
  LookAtProgram,
  PriceSource,
} from '@sensigo/realm';
import { createRealmMcpServer, type RealmMcpServerOptions } from '@sensigo/realm-mcp';
import { cliOperatorRoute } from './ways-renderer.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { makeProjectProviders } from '../extensions/load-project-extensions.js';
import { lookAtProgram } from '../extensions/program-look.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { serverRefusal, setSettingsDoor } from '../lib/settings-in.js';
import { hostRefusalLine } from '../lib/host-refusal-line.js';
import { openCliHome, type CliHome } from '../lib/home.js';
import { parseHost, parseWholeNumber } from '../lib/option-parsers.js';
import {
  trackConnections,
  type ConnectionTracker,
  type StopOutcome,
} from '../lib/graceful-stop.js';
import { answerHealth } from '../lib/health-address.js';
import { bindFailureLine } from '../lib/bind-failure.js';
import { cliDisclosureProvider, writerCtx, writerInstalled } from '../output/writer.js';
import { warnDeprecated } from '../output/deprecations.js';
import {
  checkValueLine,
  failureTextCheckLine,
  failureTextStartLine,
  gateAnswersStartLine,
  offeredGivenToProgram,
  readBinDoorSettings,
  DEV_MODE_ANSWER_WARNING,
  OFFERED_DEPRECATION_ID,
} from '../lib/gate-answers-door.js';
import { measureSeparation, renderSeparation, systemProbes } from '../lib/separation-check.js';
import {
  findServeKey,
  keyEnded,
  keyFileOpenWarning,
  keyPath,
  readServeKeys,
  serveKeysPath,
  type ServeKeyLimits,
  type ServeKeysRead,
} from '../lib/serve-keys.js';
import { addServeKeyCommands } from './serve-key.js';

const MAX_BODY_BYTES = 1 * 1024 * 1024; // 1 MiB

/** #625 named keys unit 2: a key's limits, as the server's `limits` option takes them. */
function limitsOfKey(
  name: string,
  limits: ServeKeyLimits,
): NonNullable<RealmMcpServerOptions['limits']> {
  return {
    caller: name,
    ...(limits.watch === true ? { watch: true as const } : {}),
    ...(limits.read_only === true ? { readOnly: true as const } : {}),
    ...(limits.tools !== undefined ? { tools: limits.tools } : {}),
    ...(limits.workflows !== undefined ? { workflows: limits.workflows } : {}),
  };
}

/**
 * Checks an Authorization header's Bearer token using timing-safe comparison.
 * Returns true only if the header is present, has the Bearer scheme, and the
 * token matches byte-for-byte. Prevents timing side-channel attacks.
 */
export function checkBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader?.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7);
  const a = Buffer.from(provided);
  const b = Buffer.from(expectedToken);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * #616 PR-2a (iii): the four stores every server this process builds is handed — all four, or none
 * (then the starter opens realm's home through the one door). Tests pass the four of a temp home.
 */
type ServeStores =
  | Pick<CliHome, 'workflowStore' | 'runStore' | 'traceBufferStore' | 'failedAttemptStore'>
  | {
      workflowStore?: never;
      runStore?: never;
      traceBufferStore?: never;
      failedAttemptStore?: never;
    };

export type StartServerOptions = ServeStores & {
  port: number;
  host: string;
  devMode: boolean;
  token: string | undefined;
  /**
   * Per-definition registry resolution (project extensions). Backed by the process-lifetime
   * loader cache — module content changes require a server restart.
   */
  registryProvider?: RealmMcpServerOptions['registryProvider'];
  /** Issue #600 caching PR P: per-definition prices for `get_run_state` (`makeProjectProviders`). */
  priceSourceProvider?: (definition: WorkflowDefinition) => Promise<PriceSource>;
  /** The look at a program that a workflow lists, for `get_run_state`. */
  lookAtProgram?: LookAtProgram;
  /** What a person should know of a workflow's project, for the reply that starts or goes on with a run. */
  noticesFor?: RealmMcpServerOptions['noticesFor'];
  /**
   * Issue #625 (holder slice): the program this server runs as (channel `mcp-http`) — made ONCE at
   * startup and handed to every per-request MCP server. One shared bearer secret authenticates a
   * session, never a caller: this names the PROGRAM, as stated at startup.
   */
  driver?: Attributed;
  /** #627 W: the `--gate-answers` flag's value, passed to every per-request server (source `flag`). */
  gateAnswersFlag?: string;
  /** Gap 2, unit (iv-b1): the `--failure-text` flag's value, passed to every per-request server. */
  failureTextFlag?: string;
  /**
   * Issue #960: called with the server once it is built, before it listens, so the caller can
   * attach what must see every connection (the stop's tracker, `graceful-stop.ts`).
   */
  beforeListen?: (server: Server) => void;
  /**
   * #960 U2: whether this server is stopping (from the first Ctrl+C or `SIGTERM`), read per request
   * by the health address. The caller owns it; absent, the server is never stopping.
   */
  isStopping?: () => boolean;
  /**
   * #625 PR-2b, named keys: the key file read on every request the shared token does not settle
   * (outside dev mode), and the cause of the file warning already printed at start, if any. Absent,
   * no request is checked against named keys.
   */
  keys?: { path: string; warnedCause?: string };
};

/**
 * Creates and starts the HTTP MCP server. Resolves once the server is listening.
 * The caller is responsible for calling server.close() when done.
 *
 * Each HTTP request gets a fresh MCP server + stateless transport. The MCP SDK's
 * Protocol.connect() does not allow reconnecting a server to a new transport, so
 * per-request isolation is the correct pattern for stateless HTTP mode.
 *
 * issue #620 PR-C: one server is built with the same options BEFORE anything listens, so a
 * construction refusal (a store or registry from another realm) rejects the returned promise and
 * nothing listens — it would otherwise fail every request behind a `listening` line. That server
 * is discarded, never connected.
 */
export async function startHttpMcpServer(options: StartServerOptions): Promise<Server> {
  const {
    port,
    host,
    devMode,
    token,
    registryProvider,
    priceSourceProvider,
    lookAtProgram: look,
    noticesFor,
    driver,
    gateAnswersFlag,
    failureTextFlag,
  } = options;

  // #616 PR-2a (iii): ONE home per process — the door opened once, at startup, before anything
  // listens (when no stores are injected). The startup server below and every per-request server
  // are handed these same four objects. Every read goes to the store, so reusing them across
  // requests serves no stale workflow: a re-registered workflow is picked up on the next read.
  const stores: Pick<
    CliHome,
    'workflowStore' | 'runStore' | 'traceBufferStore' | 'failedAttemptStore'
  > = options.runStore !== undefined ? options : await openCliHome();
  const serverOptions: RealmMcpServerOptions = {
    workflowStore: stores.workflowStore,
    runStore: stores.runStore,
    traceBufferStore: stores.traceBufferStore,
    failedAttemptStore: stores.failedAttemptStore,
    ...(registryProvider !== undefined ? { registryProvider } : {}),
    ...(priceSourceProvider !== undefined ? { priceSourceProvider } : {}),
    ...(look !== undefined ? { lookAtProgram: look } : {}),
    ...(noticesFor !== undefined ? { noticesFor } : {}),
    ...(driver !== undefined ? { driver } : {}),
    // #729 PR-0 (P-6): the CLI's renderer as the operator route — an operator's command reaches
    // only the block addressed to the person.
    operatorRoute: cliOperatorRoute('realm serve'),
    // #729 PR-3 (M-3): under the CLI's writer, every reply is masked with this process's set,
    // declared part included; embedded without it, the server's own default applies.
    ...(writerInstalled() ? { disclosureProvider: cliDisclosureProvider } : {}),
    // #627 W: one stateless request per server — it sends no forms, so under `asked` no client gets a
    // way to answer here (the start line says so; no connect line is passed).
    statelessHttp: true,
    ...(gateAnswersFlag !== undefined ? { gateAnswersFlag } : {}),
    ...(failureTextFlag !== undefined ? { failureTextFlag } : {}),
    // #627 W (§5.8): the principal this door authenticates — the shared token names no one; dev mode
    // authenticates nothing. Stamped by the door on every answer it records.
    principal: devMode
      ? ({ absent: 'door_authentication_disabled' } as const)
      : ({ kind: 'shared_token' } as const),
  };
  // The startup construction: a throw here rejects this async function's promise.
  createRealmMcpServer(serverOptions);

  // #625 PR-2b, named keys: the shared token is compared only when it is a non-empty string, the
  // test the start rule uses; then the named keys. Every refusal, and any error in the check, ends
  // in the same 401: a server on keys alone never stops on a request it refuses.
  const tokenSet = typeof token === 'string' && token !== '';
  const channel = driver?.channel ?? 'mcp-http';
  const keyFile = options.keys?.path;
  /** The cause of the file warning last printed: once when the state begins, again on a new cause. */
  let warnedCause = options.keys?.warnedCause;
  /** The options of a server for one request let in by a named key, or undefined to refuse it. */
  function admitKey(presented: string, file: string): RealmMcpServerOptions | undefined {
    // Read for every request, so an added, removed or ended key counts from the next request.
    const read = readServeKeys(file);
    if (read.state === 'invalid') {
      if (read.cause !== warnedCause) {
        warnedCause = read.cause;
        console.warn(
          `Warning: the named keys in ${keyPath(file)} cannot be read (${read.cause}). ` +
            (tokenSet
              ? 'Every request with a named key is refused until it is fixed; REALM_SERVE_TOKEN still works.'
              : 'This server refuses every request until it is fixed.'),
        );
      }
      return undefined;
    }
    warnedCause = undefined;
    if (read.state === 'absent') return undefined;
    const key = findServeKey(read.keys, presented);
    if (key === undefined || keyEnded(key, stores.runStore.clock.now())) return undefined;
    // A server built for this request from its own options: the shared object is never changed.
    return {
      ...serverOptions,
      driver: { by: key.name, by_source: 'key', channel },
      principal: { kind: 'api_key', id: key.name },
      // Unit 2: the key's limits, checked by every tool before it does anything.
      ...(key.limits !== undefined ? { limits: limitsOfKey(key.name, key.limits) } : {}),
    };
  }
  /** The options to serve a request with, or undefined when it is refused with the 401. */
  function admit(header: string | undefined): RealmMcpServerOptions | undefined {
    try {
      if (!header?.startsWith('Bearer ')) return undefined;
      if (tokenSet && checkBearerToken(header, token)) return serverOptions;
      return keyFile === undefined ? undefined : admitKey(header.slice(7), keyFile);
    } catch {
      return undefined;
    }
  }

  const isStopping = options.isStopping ?? (() => false);
  const httpServer = createServer(async (req, res) => {
    // #960 U2: the health address (`GET`/`HEAD` `/health`), before the token: a load balancer asks
    // it without credentials. It never throws (this is outside the `try` below).
    if (answerHealth(req, res, isStopping)) return;

    // Auth gate — evaluated before any MCP logic.
    let requestOptions = serverOptions;
    if (!devMode) {
      const admitted = admit(req.headers['authorization']);
      if (admitted === undefined) {
        res.writeHead(401, {
          'WWW-Authenticate': 'Bearer',
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      requestOptions = admitted;
    }

    try {
      // Collect the request body before handing off to the transport.
      let totalBytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        totalBytes += (chunk as Buffer).length;
        if (totalBytes > MAX_BODY_BYTES) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request body too large' }));
          req.destroy();
          return;
        }
        chunks.push(chunk as Buffer);
      }
      const rawBody = Buffer.concat(chunks).toString('utf-8');

      let parsedBody: unknown;
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON in request body' }));
          return;
        }
      }

      // The per-request MCP server shares the process-lifetime stores (#616 PR-2a (iii): all four)
      // and registryProvider — extension registries (and their rate-limiter buckets) stay
      // stable across requests. An error while a request is handled is logged below (a registry
      // a tool resolves per call is checked inside that tool, which answers with the refusal).
      const mcpServer = createRealmMcpServer(requestOptions);
      // Omitting sessionIdGenerator enables stateless mode (SDK default when absent).
      const transport = new StreamableHTTPServerTransport({});
      // @ts-expect-error — SDK type mismatch under exactOptionalPropertyTypes:
      // StreamableHTTPServerTransport.onclose is (() => void) | undefined but
      // Transport.onclose expects () => void. Runtime behaviour is correct.
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      // issue #620 PR-C: the reason a request failed is logged — a store or registry refused at
      // the hand-off would otherwise be a bare 500 with the cause nowhere.
      console.error(hostRefusalLine('serve', err));
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal server error' }));
      } else {
        res.destroy(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });

  return new Promise((resolve, reject) => {
    let isListening = false;

    httpServer.on('error', (err) => {
      if (!isListening) {
        reject(err);
      } else {
        console.error('Realm MCP server error:', err);
        httpServer.close(() => process.exit(1));
      }
    });

    options.beforeListen?.(httpServer);
    httpServer.listen(port, host, () => {
      isListening = true;
      resolve(httpServer);
    });
  });
}

/** A Node `listen` failure (`EADDRINUSE`, `EACCES`): read inside a `try`, so it is total. */
function isListenFailure(err: unknown): boolean {
  try {
    return (err as { syscall?: unknown } | null)?.syscall === 'listen';
  } catch {
    return false;
  }
}

/**
 * `serve`'s start line. An IPv6 host (one holding a `:`) is written in brackets, so the line is a
 * URL that can be pasted (`http://[::1]:3001/`); a zone id is kept as it is, not percent-encoded.
 */
export function serveStartLine(host: string, port: number): string {
  const hostInUrl = host.includes(':') ? `[${host}]` : host;
  return `Realm MCP server listening on http://${hostInUrl}:${port}/`;
}

/**
 * #625 PR-2b, named keys: how many keys of a valid key file work at the home's clock (an entry whose
 * end has not passed).
 */
function workingKeyCount(read: ServeKeysRead, clock: Clock): number {
  if (read.state !== 'valid') return 0;
  const now = clock.now();
  return read.keys.filter((key) => !keyEnded(key, now)).length;
}

/**
 * `realm serve` — starts the Realm MCP server over HTTP.
 * Designed for hosted agent platforms (OpenClaw, Claude.ai, custom backends) that
 * cannot spawn a local stdio subprocess.
 *
 * #625 PR-2b, named keys: a factory. `topLevelCommands`, which realm-cloud's CLI registers, holds an
 * instance with no `key` subcommand ({@link serveCommand}); `buildRealmProgram` makes its own instance
 * with `realm serve key …` (`keys: true`), so realm-cloud's CLI gains no command. The start refusal
 * names `realm serve key add` only on the instance that has it.
 */
export function makeServeCommand(options: { keys?: boolean } = {}): Command {
  const serve = new Command('serve')
    .description(
      'Start the Realm MCP server over HTTP (for hosted agent platforms that cannot use stdio)',
    )
    // issues #944, #949: `--port` and `--host` are checked when the command line is read
    // (`option-parsers.ts`), so a mistyped value is refused before anything is built or bound.
    .option(
      '--port <number>',
      'Port to listen on: a whole number from 0 to 65535; 0 lets the system pick',
      parseWholeNumber('--port', 0, 65535),
      3001,
    )
    .option('--host <address>', 'Bind address', parseHost('--host'), '127.0.0.1')
    // issue #960: checked when the command line is read, like `--port`.
    .option(
      '--shutdown-grace <seconds>',
      'Seconds that requests being answered get to finish after Ctrl+C or SIGTERM, a whole number from 0 to 2147483. When it runs out they are cut and the exit code is 1; 0 cuts them at once.',
      parseWholeNumber('--shutdown-grace', 0, 2_147_483),
      30,
    )
    // #960 U2: checked when the command line is read, like `--shutdown-grace`.
    .option(
      '--shutdown-drain <seconds>',
      'Seconds the program keeps serving, with /health answering 503, after Ctrl+C or SIGTERM before the stop begins and it stops accepting connections; a whole number from 0 to 2147483. 0 begins the stop at once.',
      parseWholeNumber('--shutdown-drain', 0, 2_147_483),
      0,
    )
    .option('--dev', 'Disable authentication (for local development only)')
    .option(
      '--extensions-module <path>',
      "CODE override: module that REPLACES every workflow's declared 'extensions' modules (repair tool)",
    )
    .option(
      '--project <dir>',
      'CONFIG anchor: deployment root whose realm.yaml applies to definitions without a stored trust_root (default: current directory — serve is operator-launched)',
    )
    .option(
      '--gate-answers <value>',
      'How this server handles gate answers: asked (the default), permitted or withheld. The most restrictive of this flag and REALM_MCP_GATE_ANSWERS wins.',
    )
    .option(
      '--form-wait-seconds <seconds>',
      'Refused here: this server sends no forms (accepted by realm mcp)',
    )
    .option(
      '--failure-text <value>',
      "Whether the assistant sees a failure's words in get_run_state and in the replies to its own calls: shown (the default) or hidden (a copy a step writes into its own output still shows). The most restrictive of this flag and REALM_MCP_FAILURE_TEXT wins.",
    )
    .option(
      '--check',
      'Print the gate-answers and failure-text values this server would start with and the separation check, then exit without starting',
    )
    .action((opts: Record<string, unknown>) => serveAction(opts, options.keys === true));
  if (options.keys === true) addServeKeyCommands(serve);
  return serve;
}

/** The `serve` command realm-cloud's CLI registers: no `realm serve key` (see {@link makeServeCommand}). */
export const serveCommand = makeServeCommand();

/** The start, for both instances; `keyCommands`: this instance has `realm serve key` (its refusal names it). */
async function serveAction(options: Record<string, unknown>, keyCommands: boolean): Promise<void> {
  // #627 W (§5.1): the settings, read as the server will read them; a bad value, or a form wait on
  // this door that sends no forms (W-s9), refuses the start before anything is bound.
  const settings = readBinDoorSettings(
    'serve',
    {
      gateAnswers: options.gateAnswers as string | undefined,
      formWaitSeconds: options.formWaitSeconds as string | undefined,
      failureText: options.failureText as string | undefined,
    },
    process.env,
  );
  if (!settings.ok) {
    console.error(settings.line);
    process.exit(1);
  }
  const project = (options.project as string | undefined) ?? process.cwd();
  const refusal = await serverRefusal(project, true);
  if (refusal !== undefined) {
    console.error(`Error: ${refusal}`);
    process.exit(1);
  }
  setSettingsDoor('says');
  // The gate-answers default (2026-11-14; PR #1167 correction 1, item 11): the old name
  // `offered`, given as the flag or the variable, through the deprecation channel (CP-W) — once
  // per command, at start and under --check.
  if (offeredGivenToProgram(settings.answers)) warnDeprecated(OFFERED_DEPRECATION_ID);
  if (options.check === true) {
    // W-s6 and the separation check (Part K): nothing is started.
    console.log(checkValueLine(settings.answers, (v) => writerCtx().word(v, GATE_ANSWERS_VALUES)));
    // Gap 2, unit (iv-b1): the failure-text value, beside the gate-answers value.
    console.log(failureTextCheckLine(settings.failureText));
    const evidence = await measureSeparation({
      probes: systemProbes(),
      value: { value: settings.answers.value, source: settings.answers.source },
      roots: [project],
      // Correction 1 (D3, D5): the code file this command line names, and this door.
      extensionsModule: options.extensionsModule as string | undefined,
      door: 'serve',
    });
    console.log(renderSeparation(evidence, writerCtx()).join('\n'));
    process.exit(0);
  }
  // issue #625 (holder slice): this program's name, made once outside the per-request handler,
  // before anything is bound. A name that cannot be used prints one line and exits 1.
  const driver = resolveProgramIdentity('mcp-http');
  const port = options.port as number;
  const host = options.host as string;
  const devMode = options.dev === true || process.env.REALM_DEV === '1';
  const token = process.env.REALM_SERVE_TOKEN;
  const tokenSet = token !== undefined && token !== '';
  // issue #600 caching PR P: the registry and the prices share one load per definition call.
  const { registryProvider, priceSourceProvider, noticesFor } = makeProjectProviders(
    options.extensionsModule as string | undefined,
    project,
  );

  // #625 PR-2b, named keys (outside dev mode, which reads no key file): the key file at start. It
  // starts with the token, or with at least one key that works; otherwise the start is refused, its
  // first line naming the case.
  const keyFile = devMode ? undefined : serveKeysPath(realmHomePath());
  const keysRead: ServeKeysRead | undefined =
    keyFile === undefined ? undefined : readServeKeys(keyFile);
  const refuseStart = (first: string): never => {
    console.error(
      `${first}\nSet it to a secret token, ${keyCommands ? "add a key with 'realm serve key add <name>', " : ''}or use --dev / REALM_DEV=1 for local development only.`,
    );
    process.exit(1);
  };
  if (keyFile !== undefined && keysRead !== undefined) {
    if (keysRead.state !== 'absent' && keysRead.openMode !== undefined)
      console.warn(keyFileOpenWarning(keyFile, keysRead.openMode));
    if (!tokenSet && keysRead.state === 'invalid')
      refuseStart(
        `Error: REALM_SERVE_TOKEN is not set and the named keys in ${keyPath(keyFile)} cannot be read (${keysRead.cause}).`,
      );
    if (
      !tokenSet &&
      (keysRead.state === 'absent' || (keysRead.state === 'valid' && keysRead.keys.length === 0))
    )
      refuseStart('Error: REALM_SERVE_TOKEN is not set and there is no named key.');
  }

  if (devMode) {
    console.warn(
      'Warning: Running in dev mode — authentication is disabled. ' +
        'Do not expose this to a network.',
    );
  }

  // issue #620 PR-C: a server that cannot be built is one line on stderr and exit 1 — never a
  // `listening` line over a server that fails every request (a release-line refusal there means
  // this command's own install is split: `hostRefusalLine` says so). Issue #949: a failure to
  // listen (the port in use, permission denied, an address that is not this machine's, a name
  // that does not resolve) is first told as such, in one line naming the host and the port; a
  // listen failure it does not know still propagates.
  let httpServer: Server;
  let tracker: ConnectionTracker | undefined;
  // #960 U2: set in the first signal's turn (below); the health address reads it per request.
  let stopping = false;
  // #625 PR-2b, named keys: how many keys work at start, judged by the home's clock.
  let working = 0;
  try {
    // Outside dev mode the home is opened here, before the server is built, for its clock.
    const home = devMode ? undefined : await openCliHome();
    let warnedCause: string | undefined;
    if (keyFile !== undefined && keysRead !== undefined && home !== undefined) {
      working = workingKeyCount(keysRead, home.runStore.clock);
      if (!tokenSet && working === 0)
        refuseStart(
          `Error: REALM_SERVE_TOKEN is not set and every named key in ${keyPath(keyFile)} has ended.`,
        );
      if (tokenSet && keysRead.state === 'invalid') {
        warnedCause = keysRead.cause;
        console.warn(
          `Warning: the named keys in ${keyPath(keyFile)} cannot be read (${keysRead.cause}). Every request with a named key is refused until it is fixed; REALM_SERVE_TOKEN still works.`,
        );
      }
    }
    httpServer = await startHttpMcpServer({
      ...(home !== undefined
        ? {
            workflowStore: home.workflowStore,
            runStore: home.runStore,
            traceBufferStore: home.traceBufferStore,
            failedAttemptStore: home.failedAttemptStore,
          }
        : {}),
      ...(keyFile !== undefined
        ? { keys: { path: keyFile, ...(warnedCause !== undefined ? { warnedCause } : {}) } }
        : {}),
      port,
      host,
      devMode,
      token,
      registryProvider,
      priceSourceProvider,
      lookAtProgram,
      noticesFor,
      ...(driver !== undefined ? { driver } : {}),
      ...(options.gateAnswers !== undefined
        ? { gateAnswersFlag: options.gateAnswers as string }
        : {}),
      ...(options.failureText !== undefined
        ? { failureTextFlag: options.failureText as string }
        : {}),
      beforeListen: (server) => {
        tracker = trackConnections(server);
      },
      isStopping: () => stopping,
    });
  } catch (err) {
    const line = bindFailureLine(err, host, port);
    if (line !== undefined) {
      console.error(line);
      process.exit(1);
    }
    if (isListenFailure(err)) throw err;
    console.error(hostRefusalLine('serve', err));
    process.exit(1);
  }
  // The port the server is on: with `--port 0` the system picked it, and the start line says
  // which (a TCP server's `address()` is an object; a pipe path or a closed server falls back to
  // the requested port).
  const address = httpServer.address();
  const listeningPort = typeof address === 'object' && address !== null ? address.port : port;
  console.log(serveStartLine(host, listeningPort));
  if (keyFile !== undefined) {
    // "Named keys" only when at least one key works.
    console.log(
      working === 0
        ? 'Authentication: Bearer token (REALM_SERVE_TOKEN)'
        : tokenSet
          ? `Authentication: Bearer token (REALM_SERVE_TOKEN, and named keys in ${keyPath(keyFile)})`
          : `Authentication: Bearer token (named keys in ${keyPath(keyFile)})`,
    );
  }
  // #627 W: the start line (stdout on this door), and W-s5 when dev mode leaves the answer tool open
  // (under `permitted` only: no other value lists it).
  console.log(gateAnswersStartLine(settings.answers, true));
  // Gap 2, unit (iv-b1): under `hidden` only, the failure-text line, on this door's stdout.
  const failureTextLine = failureTextStartLine(settings.failureText);
  if (failureTextLine !== undefined) console.log(failureTextLine);
  if (devMode && settings.answers.value === 'permitted') console.warn(DEV_MODE_ANSWER_WARNING);

  // Issue #960: on Ctrl+C or SIGTERM `/health` answers 503 at once (U2); with `--shutdown-drain N`
  // the server goes on serving for N seconds; then it stops accepting, and each open connection
  // is ended by its state (`graceful-stop.ts`): requests being answered get `--shutdown-grace`
  // seconds. A second signal cuts everything at once, the drain included. The exit code is 0 when
  // no request was cut, else 1, after one line saying how many were.
  const graceSeconds = options.shutdownGrace as number;
  const drainSeconds = options.shutdownDrain as number;
  const stopper = tracker!;
  let drainTimer: NodeJS.Timeout | undefined;
  const finish = ({ cut, because }: StopOutcome): void => {
    if (cut > 0) {
      console.error(
        because === 'second_signal'
          ? `realm serve: a second signal arrived. Requests cut: ${cut}.`
          : `realm serve: --shutdown-grace ${graceSeconds} ran out. Requests cut: ${cut}.`,
      );
    }
    process.exit(cut > 0 ? 1 : 0);
  };
  const onSignal = (): void => {
    if (stopping) {
      if (drainTimer !== undefined) {
        clearTimeout(drainTimer);
        drainTimer = undefined;
        void stopper.cutAll().then(finish);
      } else {
        void stopper.cutAll();
      }
      return;
    }
    stopping = true;
    if (drainSeconds === 0) {
      void stopper.stop(graceSeconds * 1000).then(finish);
      return;
    }
    console.error(
      `realm serve: --shutdown-drain ${drainSeconds} started. /health answers 503 now; connections are accepted until the drain ends. A second Ctrl+C ends it at once.`,
    );
    drainTimer = setTimeout(() => {
      drainTimer = undefined;
      void stopper.stop(graceSeconds * 1000).then(finish);
    }, drainSeconds * 1000);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}
