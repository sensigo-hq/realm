// realm mcp — starts the global Realm MCP server.
// Serves all workflows registered via `realm workflow register`.
// Workflows that declare `extensions:` get their project extension modules resolved
// per-definition via the registryProvider (process-lifetime cache — restart to pick up
// module content changes).
import { Command } from 'commander';
import { GATE_ANSWERS_VALUES } from '@sensigo/realm';
import { createRealmMcpServer } from '@sensigo/realm-mcp';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { makeProjectProviders } from '../extensions/load-project-extensions.js';
import { lookAtProgram } from '../extensions/program-look.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import { serverRefusal, setSettingsDoor } from '../lib/settings-in.js';
import { hostRefusalLine } from '../lib/host-refusal-line.js';
import { openCliHome } from '../lib/home.js';
import { cliOperatorRoute } from './ways-renderer.js';
import { channelStdout, cliDisclosureProvider, writerCtx } from '../output/writer.js';
import { warnDeprecated } from '../output/deprecations.js';
import {
  checkValueLine,
  failureTextCheckLine,
  failureTextStartLine,
  gateAnswersConnectLine,
  gateAnswersStartLine,
  offeredGivenToProgram,
  readBinDoorSettings,
  OFFERED_DEPRECATION_ID,
} from '../lib/gate-answers-door.js';
import { measureSeparation, renderSeparation, systemProbes } from '../lib/separation-check.js';

/**
 * Starts the Realm MCP server using the global workflow store (~/.realm/workflows/).
 * All workflows registered via `realm workflow register` are immediately available.
 * Built-in adapters (FileSystemAdapter etc.) are included automatically; per-workflow
 * project extensions load through the registryProvider.
 */
export const mcpCommand = new Command('mcp')
  .description('Start the Realm MCP server (serves all registered workflows via stdio)')
  .option(
    '--extensions-module <path>',
    "CODE override: module that REPLACES every workflow's declared 'extensions' modules (repair tool)",
  )
  .option(
    '--project <dir>',
    'CONFIG anchor: deployment root whose realm.yaml applies to definitions without a stored trust_root. NO default: the mcp stdio cwd is CLIENT-controlled, so the manifest loads ONLY when --project is typed by the operator (in the MCP client config).',
  )
  .option(
    '--gate-answers <value>',
    'How this server handles gate answers: asked (the default), permitted or withheld. The most restrictive of this flag and REALM_MCP_GATE_ANSWERS wins.',
  )
  .option(
    '--form-wait-seconds <seconds>',
    'The longest a form waits for the person, in seconds from 30 to 3600 (default 240). The smallest of this flag and REALM_MCP_FORM_WAIT_SECONDS wins.',
  )
  .option(
    '--failure-text <value>',
    "Whether the assistant sees a failure's words in get_run_state and in the replies to its own calls: shown (the default) or hidden (a copy a step writes into its own output still shows). The most restrictive of this flag and REALM_MCP_FAILURE_TEXT wins.",
  )
  .option(
    '--check',
    'Print the gate-answers and failure-text values this server would start with and the separation check, then exit without starting',
  )
  .action(
    async (options: {
      extensionsModule?: string;
      project?: string;
      gateAnswers?: string;
      formWaitSeconds?: string;
      failureText?: string;
      check?: boolean;
    }) => {
      // #627 W (§5.1): the two settings, read as the server will read them — a bad value refuses the
      // start (W-s4, W-s8) before anything else happens.
      const settings = readBinDoorSettings(
        'mcp',
        {
          gateAnswers: options.gateAnswers,
          formWaitSeconds: options.formWaitSeconds,
          failureText: options.failureText,
        },
        process.env,
      );
      if (!settings.ok) {
        console.error(settings.line);
        process.exit(1);
      }
      const refusal = await serverRefusal(options.project, false);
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
        console.log(
          checkValueLine(settings.answers, (v) => writerCtx().word(v, GATE_ANSWERS_VALUES)),
        );
        // Gap 2, unit (iv-b1): the failure-text value, beside the gate-answers value.
        console.log(failureTextCheckLine(settings.failureText));
        const evidence = await measureSeparation({
          probes: systemProbes(),
          value: { value: settings.answers.value, source: settings.answers.source },
          roots: options.project !== undefined ? [options.project] : [],
          // Correction 1 (D3, D5): the code file this command line names, and this door.
          extensionsModule: options.extensionsModule,
          door: 'mcp',
        });
        console.log(renderSeparation(evidence, writerCtx()).join('\n'));
        process.exit(0);
      }
      // issue #625 (holder slice): this program's name, made once, before the transport opens. A name
      // that cannot be used prints one line to stderr and exits 1 — a stdio server prints nothing on
      // stdout before the client's first message, and this does not either.
      const driver = resolveProgramIdentity('mcp-stdio');
      // SECURITY (recorded decision): unlike serve/agent/run there is NO cwd default here —
      // an MCP client opening a cloned repo must not cause its realm.yaml to resolve secrets
      // and import code. Do not "improve" this.
      // issue #620 PR-C: a construction refusal (a store or registry from another realm) is printed
      // as one line and the command exits 1 — never Node's uncaught-exception stack. A release-line
      // refusal here means this command's own install is split: `hostRefusalLine` says so.
      let server: ReturnType<typeof createRealmMcpServer>;
      let toldNoForms = false;
      try {
        // #616 PR-2a (i, iii): the one door, opened inside the handler, so an unusable home or a
        // copied test location prints `realm mcp: …`. The library takes all four of its stores.
        const home = await openCliHome();
        // issue #600 caching PR P: the registry and the prices share one load per definition call.
        const { registryProvider, priceSourceProvider, noticesFor } = makeProjectProviders(
          options.extensionsModule,
          options.project,
        );
        server = createRealmMcpServer({
          workflowStore: home.workflowStore,
          runStore: home.runStore,
          traceBufferStore: home.traceBufferStore,
          failedAttemptStore: home.failedAttemptStore,
          registryProvider,
          priceSourceProvider,
          lookAtProgram,
          noticesFor,
          ...(driver !== undefined ? { driver } : {}),
          // #729 PR-0 (P-6): the CLI's renderer as the operator route — an operator's command reaches
          // only the block addressed to the person.
          operatorRoute: cliOperatorRoute('realm mcp'),
          // #627 W: the flags as the bins pass them (source `flag`); the stdio transport
          // authenticates no one, so its answers name no principal (§5.8's table).
          ...(options.gateAnswers !== undefined ? { gateAnswersFlag: options.gateAnswers } : {}),
          ...(options.formWaitSeconds !== undefined
            ? { formWaitSecondsFlag: options.formWaitSeconds }
            : {}),
          // Gap 2, unit (iv-b1): the flag as the bins pass it (source `flag`).
          ...(options.failureText !== undefined ? { failureTextFlag: options.failureText } : {}),
          principal: { absent: 'door_authenticates_no_principal' },
          // #729 PR-3 (M-3): every reply is masked with this process's set, declared part included.
          disclosureProvider: cliDisclosureProvider,
          // The gate-answers default (2026-11-14): under asked, a session whose app shows no forms
          // is told once on stderr (one stdio session per process).
          onSessionWithoutForms: () => {
            if (toldNoForms) return;
            toldNoForms = true;
            console.error(gateAnswersConnectLine('mcp', settings.answers));
          },
          // CP-W: deprecation warnings also go to the client as the protocol's log notification.
          deprecationNotifications: true,
        });
      } catch (err) {
        console.error(hostRefusalLine('mcp', err));
        process.exit(1);
      }
      // #627 W: the start line — stderr, since stdout carries the protocol.
      console.error(gateAnswersStartLine(settings.answers, false));
      // Gap 2, unit (iv-b1): under `hidden` only, the failure-text line, after the gate-answers line.
      const failureTextLine = failureTextStartLine(settings.failureText);
      if (failureTextLine !== undefined) console.error(failureTextLine);
      // #729 PR-3 (L-1): the channel is built on the ORIGINAL stdout write; every other stdout write
      // in this process goes to the masked stderr.
      const transport = new StdioServerTransport(process.stdin, channelStdout());
      await server.connect(transport);
    },
  );
