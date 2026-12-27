# Connect an MCP client

<!-- description: Connect an AI assistant to Realm's MCP server so that it can run your workflows and is held to their rules, and see the calls it makes to drive a run. -->

This guide connects an AI assistant to Realm, so that the assistant can run your workflows and is held to their rules. At the end, the assistant sees Realm's tools, and you know the calls it makes to drive a run.

Realm speaks the Model Context Protocol (MCP). Any assistant that can use MCP servers can connect: Claude Code, Claude Desktop, Cursor, or your own program.

## Before you start

You need the `realm` command installed and at least one registered workflow. See [Install and first run](../start/install-and-first-run.md).

## 1. Add Realm to the assistant

An assistant starts an MCP server by running a command. For Realm the command is `realm mcp`. In clients that are configured with a JSON file, add this entry:

```json
{
  "mcpServers": {
    "realm": {
      "command": "realm",
      "args": ["mcp"]
    }
  }
}
```

In Claude Code, add it from the terminal:

```bash
claude mcp add realm -- realm mcp
```

Restart the assistant, or reload its MCP servers.

To choose how gate answers are handled, put the flag in the same config. For example, to keep every assistant from answering a gate:

```json
{
  "mcpServers": {
    "realm": {
      "command": "realm",
      "args": ["mcp", "--gate-answers", "withheld"]
    }
  }
}
```

```bash
claude mcp add realm -- realm mcp --gate-answers withheld
```

Set it here, or in the entry's `env` block as `REALM_MCP_GATE_ANSWERS`: a variable you export in a shell may not reach a server the assistant starts (the MCP SDK's client starts servers with a reduced environment). By default, no agent gets a tool that records a gate answer through Realm's MCP server: in an app that shows forms the person answers in the app's form; elsewhere a person answers in a terminal on the server's machine with `realm run respond`. See [Gate answers over MCP](../reference/mcp/gate-answers.md). Added after version 0.47.0.

## 2. Check what the assistant sees

The assistant now has eleven tools under `withheld` (the value step 1's example sets), and under the default `asked` in an app that shows no forms; twelve under `asked` in an app that shows forms, and under `permitted` (`advance_run` was added after version 0.46.0, which has ten). The table lists the twelve of `permitted`:

| Tool                    | What it does                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `list_workflows`        | Lists the registered workflows.                                                                                                       |
| `get_workflow_protocol` | Returns the briefing for one workflow: its steps, schemas and rules.                                                                  |
| `get_workflow_schema`   | Returns the JSON Schema of `workflow.yaml` for this version of Realm, whole or one part, for an assistant that writes workflow files. |
| `start_run`             | Starts a run.                                                                                                                         |
| `start_run_batch`       | Starts several runs of one workflow at once.                                                                                          |
| `execute_step`          | Submits the answer to an agent step. An automatic step is the engine's: `advance_run` runs it.                                        |
| `advance_run`           | Runs the guards and automatic steps a run owes (when named).                                                                          |
| `submit_human_response` | Records a person's answer to a gate.                                                                                                  |
| `get_run_state`         | Returns where a run stands and what to do next.                                                                                       |
| `abandon_run`           | Ends a run that should not continue.                                                                                                  |
| `create_workflow`       | Lets the assistant define a small workflow of its own and start it.                                                                   |
| `append_trace`          | Lets the assistant record notes while it works on a step.                                                                             |

`submit_human_response` is listed under `permitted` only. Under the default `asked`, in an app that shows forms, `present_question` takes its place; in an app without forms, and under `withheld`, neither is listed (added after version 0.47.0; changed after version 0.49.0: before, the agent kept `submit_human_response` in an app without forms).

Ask the assistant to list the Realm workflows. With one workflow registered, `list_workflows` returns:

```json
{
  "status": "ok",
  "workflows": [
    {
      "id": "article",
      "name": "Write a short article",
      "version": 1,
      "check": {
        "standing": "passes",
        "realm": "0.52.0",
        "verdict": "pass",
        "findings": [],
        "not_run": [],
        "checked_at": "…"
      }
    }
  ],
  "unreadable": [],
  "warnings": [],
  "hint": "Call get_workflow_protocol with a workflow_id before calling start_run. If no workflow matches your task, use create_workflow to define and start your own plan.",
  "disclosure": {
    "declared": "resolved",
    "environment": "swept",
    "hidden": { "declared": 0, "environment": 0, "pattern": 0 },
    "unchecked": 0,
    "unmaskable": 0,
    "too_deep": 0
  }
}
```

Every reply in JSON ends with `disclosure`: what Realm hid from the reply before the assistant read it. `declared` says whether Realm knew the secrets declared by the deployment manifest of the project the reply is about: `resolved`, as here, where the workflow's project has no `realm.yaml` and so declares none; `partial`, with `declared_cause: manifest_changed`, when the run's manifest no longer refers to a secret the run recorded, or its `secrets` block changed since the run recorded it; or `unknown`, with `declared_cause: load_failed` when the manifest or a secret it names could not be read, or `no_manifest` when the workflow has no project. A reply about several workflows, such as `list_workflows`, gives the weakest of theirs. `environment: swept` says the server's environment variables were checked; `hidden` counts what was replaced with `[REDACTED]` by this reply's own mask, by kind (a value hidden before a template's filters ran, in a step's prompt or a gate's instructions, shows its marker and is not counted here); `too_deep` counts the values shown as their type and size because they lie more than 64 levels deep. When a reply shows a gate's question, `question: declared_only` says the question hides only the declared secrets, except a failure's message the question reads through `$settlement.<step>.message`, in which every secret Realm knows of was hidden when the question opened; when a `realm` command other than `realm mcp` and `realm serve` opened the question, your home folder and user name were not among them (added after version 0.50.0). When Realm cannot read the declared secrets, because the manifest cannot be read (`load_failed`) or changed since the run recorded it (`manifest_changed`), the reply shows its values as their type and size and its question as `withheld (…)`, and says `values: withheld` (and why, in `values_cause`) and `question: withheld`.

Notice that only registered workflows appear. If yours is missing, run `realm workflow register` on it.

## 3. Ask the assistant to run a workflow

Tell the assistant which workflow to run and give it the inputs, for example: "Run the article workflow in Realm on the topic human gates." The assistant then makes these calls:

1. `get_workflow_protocol` reads the briefing for the workflow.
2. `start_run` starts the run. Realm runs any automatic steps that come first, and replies with the first agent step: its task and the schema its answer must fit.
3. `execute_step` submits the answer. Realm accepts it and names the next step, or refuses it and says why.
4. The assistant repeats step 3 until the reply has nothing left to do.

Every reply carries `next_actions`, which names the next call to make. An assistant that follows `next_actions` stays on the workflow's path.

When an answer is refused, the reply says what was wrong and tells the assistant to try again:

```text
status: error
error_code: VALIDATION_INPUT_SCHEMA
/category must be equal to one of the allowed values
agent_action: provide_input
```

## 4. What happens at a human gate

When the run reaches a gate, the reply has `status: confirm_required`, the text to show you, and the choices. What happens next follows the server's [gate-answers value](../reference/mcp/gate-answers.md):

- By default, no agent gets a tool that records a gate answer through Realm's MCP server: in an app that shows forms the person answers in the app's form; elsewhere a person answers in a terminal on the server's machine with `realm run respond`.
- Under `permitted`, the briefing instructs the assistant to show you that text, wait for your choice, and pass it on with `submit_human_response`. `offered`, its name until version 0.49.0, still works.
- Under `withheld`, you answer from a terminal: `realm run inspect <run_id>`, then `realm run respond <run_id> --gate <gate_id> --choice <choice>`.

Where it has the answer tool, the assistant answers by copying the call in `next_actions[0].instruction.call_with` and filling in the choice. That call includes the `claim_token` of the reply that opened the gate, which shows the answer comes from the conversation that opened it. It is never required.

Realm records the choice it is given. It does not check that you made it. If the assistant must not be able to approve its own work, see [Human gates and trust levels](../concepts/gates-and-trust.md#who-can-answer).

After a gate is answered, a guard step that the answer makes ready is decided in the same call, and the reply names it in `guards`. An answer that passes back the `claim_token` runs the `auto` steps that follow in the same call, until a step opens a question, fails or ends the run, and starts none later than 240 seconds after the call began (added after version 0.50.0). So does a form's answer when the form was sent by the call that opened the question, and no step starts after the form wait's time is spent. After any other answer — a form sent by `present_question`, by a later call or from another session among them — the `auto` steps that follow do not start by themselves. The reply names them, `Owed to the engine: '<step>' — call advance_run.`, and its `next_actions` holds `advance_run`, which runs them until a step opens a question, fails or ends the run (with more than one owed, the sentence says so: `… — call advance_run; it runs them until a step opens a question, fails or ends the run.`). If the run does not finish, tell the assistant to call what `next_actions` names: `execute_step` for an agent step, `advance_run` for the engine's.

## Connecting over HTTP

Some platforms cannot start a local command. For those, run Realm as an HTTP server:

```bash
REALM_SERVE_TOKEN=choose-a-long-secret realm serve --port 3001
```

It prints:

```text
Realm MCP server listening on http://127.0.0.1:3001/
Authentication: Bearer token (REALM_SERVE_TOKEN)
Gate answers over MCP: asked (the default). No tool on this server records a gate answer, and this server sends no forms. To answer a waiting question, a person runs, in a terminal on this machine as the user that runs this server: realm run inspect <run_id>, then realm run respond <run_id> --gate <gate_id> --choice <choice>; the agent tells the user the run id. Another Realm server or CLI on the same store can still record answers. To let the agent answer, set --gate-answers permitted.
```

Point the platform at that address and give it the token as a Bearer token. A request without the token gets `401`.

Three things to know:

- **The token is one shared secret.** Everyone who has it can use every tool, and Realm cannot tell apart the callers that use it. To tell callers apart, give each its own [named key](../reference/cli/realm-mcp-and-serve.md#named-keys).
- **It listens on this machine only**, unless you set `--host`.
- **`--dev` turns the token check off.** It prints `Warning: Running in dev mode — authentication is disabled. Do not expose this to a network.` Use it only on your own machine.

## Other clients

Codex keeps only the first and the last part of a long tool reply unless that tool's limit is raised: set `mcp_servers.<id>.tools.<tool>.output_token_limit` in its config (checked against Codex's source at 73bdd06f, 2026-10-27). The limit is set per tool as `output_token_limit`, in tokens; without it, Codex applies its own default, as little as 10,000 bytes. Realm keeps a reply at or under 40,000 characters when shortening its lists can make it fit (four tools shorten nothing yet — see [The reply](../reference/mcp/tools.md#the-reply)).

## Workflows that use your own code or secrets

A workflow registered from a project folder remembers that folder. When an assistant runs it, Realm loads the project's `realm.yaml` and its code from there, with nothing more to set up.

## If you see something else

- **`Error: REALM_SERVE_TOKEN is not set and there is no named key.`** `realm serve` refuses to start without a token or a named key. Set `REALM_SERVE_TOKEN`, add a key with `realm serve key add <name>`, or use `--dev` on your own machine.
- **The assistant says it has no Realm tools.** The client did not start `realm mcp`, or had not connected to it yet when it asked the model. Check that `realm` is on the path the client uses, and restart the client. In a scripted session, such as `claude -p`, send the request only once the client reports the Realm server as connected.

## See also

- [MCP tools reference](../reference/mcp/tools.md) covers every tool, its arguments and the reply format.
- [`realm mcp` and `realm serve` reference](../reference/cli/realm-mcp-and-serve.md)
- [Who drives a run](../concepts/who-drives-a-run.md) compares an MCP client with the other ways to drive a run.
