# @sensigo/realm-mcp

`@sensigo/realm-mcp` — the Realm MCP server. Exposes up to 12 workflow tools (11 without an answer tool: under `withheld`, and under the default `asked` in an app that shows no forms) over stdio or HTTP for AI agent connections (VS Code Copilot, Cursor, Claude, and any MCP-compatible agent).

## Installation

```
# Standalone binary (for AI agent MCP config)
npm install -g @sensigo/realm-mcp

# Embedded library (for custom application integration)
npm install @sensigo/realm-mcp
```

## Usage — Standalone MCP server

Add `realm-mcp` to your MCP client configuration (VS Code, Claude Desktop, Cursor, etc.):

```json
{
  "mcpServers": {
    "realm": {
      "command": "realm-mcp"
    }
  }
}
```

Requires workflows to be registered first via `realm workflow register`.

`realm-mcp` takes no flags and refuses any: set the gate-answers value, or the form wait, in the entry's `env` block (`"env": { "REALM_MCP_GATE_ANSWERS": "withheld" }`, `REALM_MCP_FORM_WAIT_SECONDS`), or run `realm mcp --gate-answers <value>`. It judges both variables before it starts, and prints its start line on stderr.

## Usage — Embedded MCP server

Create and connect a Realm MCP server inside your own application using any MCP-compatible transport.

```ts
import { createRealmMcpServerOnHome } from '@sensigo/realm-mcp/home';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const { server } = await createRealmMcpServerOnHome();
await server.connect(new StdioServerTransport());
```

This opens Realm's home (`~/.realm`, or the `home` you pass) and its SQLite store once for this process — the same store every `realm` command uses — and needs Node 22.22.3 or a later 22.x release, or Node 24.15.0 or later. To supply your own stores instead, call `createRealmMcpServer` with the four stores: the library then loads no SQLite and runs on any Node 22.

`createRealmMcpServer` has no default store: a JavaScript caller that omits one of the four is refused by name, before anything is opened.

## API Reference

| Symbol                                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createRealmMcpServer(options)`                  | Creates the MCP server with its tools registered. A client is listed 12 tools under `permitted`, and under `asked` in a session whose client shows forms (never with `statelessHttp`); else 11. Under `asked` `present_question` is registered, and a session whose client shows forms enables it. Returns `McpServer` — takes the four stores; no default.                                                                                                                                                                                                                                                                                              |
| `createRealmMcpServerOnHome(options?)`           | From `@sensigo/realm-mcp/home`; opens the Realm home's store and returns `{ server, close }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `createDefaultRegistry()`                        | Returns an `ExtensionRegistry` pre-populated with built-in adapters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `generateProtocol(workflow)`                     | Generates a structured protocol description for a workflow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `RealmMcpServerOptions`                          | Type — the four stores, required: `runStore`, `workflowStore`, `traceBufferStore`, `failedAttemptStore`; optional config: `registry?`, `secrets?`, `gateAnswers?` (`asked`, `permitted` or `withheld`; `offered`, its name until version 0.49.0, still works), `onSessionWithoutForms?` (called once when a session whose client shows no forms starts under `asked`; the library prints nothing), `formWaitSeconds?`, `principal?` (what the transport authenticated, stamped on every answer), `statelessHttp?` (pass `true` when a server is built per HTTP request, or a per-session transport with `enableJsonResponse`: no form can be held open). |
| `RealmMcpServerOptions.deprecationNotifications` | Declare the `logging` capability and send deprecation warnings as log notifications (the stdio server sets it; `realm serve` does not).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `WorkflowProtocol`, `ProtocolStep`               | Types — output shape of `generateProtocol`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `effectiveGateAnswers(options?)`                 | The gate-answers value a server built with these options runs with (`asked`, `permitted` or `withheld`), where it came from, and every other value set — for an embedder's log. Added after version 0.47.0.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `routePhraseOf(route)`, `renderOutcome(outcome)` | The MCP door's words for an answer's route, and for how a question was settled. Added after version 0.47.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## A module your program loads itself: `projectSourceOf(module)`

`projectSourceOf(module)` returns where a module your program imports itself came from, for `ExtensionRegistry.register`'s fourth argument: `{ source: 'project', declared, via: 'host_stated', entry_hash, folder_tree_hash }`. `declared` is the module's real path, `entry_hash` the sha256 of its file, and `folder_tree_hash` the hash Realm takes of its folder. `module` is a path, a `URL` or a `file:` URL string; a relative path is from the working directory, not from the file that calls it. The hashes are of the files as they are at its first call for that path, and later calls return the same result, so call it right after importing the module. It throws (`RESOURCE_FETCH_FAILED`) on a missing file, a folder or a file it cannot read. Added after version 0.50.0.

```ts
import { createDefaultRegistry } from '@sensigo/realm';
import { projectSourceOf } from '@sensigo/realm-mcp';

const url = new URL('./handlers.js', import.meta.url);
const { checkOrder } = await import(url.href);
const registry = createDefaultRegistry();
registry.register('handler', 'check_order', checkOrder, projectSourceOf(url));
```

## MCP tools exposed

- `list_workflows` — list registered workflows
- `get_workflow_protocol` — get step-by-step protocol for a workflow
- `get_workflow_schema` — the JSON Schema of `workflow.yaml` for this version of Realm, whole or one part, for an assistant that writes workflow files
- `start_run` — start a new workflow run
- `start_run_batch` — start many runs of one workflow in a single call
- `execute_step` — submit agent output for a step and advance the run
- `submit_human_response` — resolve a human gate (listed under `permitted` only; under `asked` in a session whose client shows forms, `present_question` takes its place and sends the waiting question to the user's app as a form — added after version 0.47.0; under `withheld`, and under `asked` in a session whose client shows no forms, neither is listed — changed after version 0.49.0)
- `get_run_state` — check current run state
- `advance_run` — run what a run owes the engine: an expired question's declared `on_expiry`, then its guards and `auto` steps
- `abandon_run` — end a non-terminal run without completing it
- `create_workflow` — dynamically register and start a workflow in one call
- `append_trace` — add trace entries during a step, before submitting it

## Full documentation

Full documentation: https://github.com/sensigo-hq/realm
