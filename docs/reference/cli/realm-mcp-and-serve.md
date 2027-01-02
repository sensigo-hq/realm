# `realm mcp` and `realm serve`

<!-- description: Reference for realm mcp and realm serve, the two ways to start Realm's MCP server: their flags, what each prints, and how each refuses a request. -->

`realm mcp` and `realm serve` start the same MCP server, the one an AI assistant calls to run workflows. They differ in how the assistant reaches it. This page lists the flags of each, what each prints, and how each handles a request it refuses. Every output shown came from a run of the command.

| Command       | The assistant reaches it                           | Started by                               | Who may call it             |
| ------------- | -------------------------------------------------- | ---------------------------------------- | --------------------------- |
| `realm mcp`   | Over the standard input and output of the process. | The assistant's client, on your machine. | The client that started it. |
| `realm serve` | Over HTTP.                                         | You.                                     | Anyone who has the token.   |

Both serve the 12 tools listed in [MCP tools](../mcp/tools.md) (`advance_run` was added after version 0.46.0, which serves 10; `get_workflow_schema` after version 0.50.0), for every workflow registered in the Realm home's store, and both keep runs there (`~/.realm/realm.db`). Which answer tool is among them follows the server's gate-answers value and the client: `submit_human_response` under `permitted`, `present_question` under `asked` with a forms client of `realm mcp` (never on `realm serve`, which sends no forms), and neither under `withheld`, or under `asked` with a client that shows no forms, which serve 11. See [Gate answers over MCP](../mcp/gate-answers.md). Added after version 0.47.0; changed after version 0.49.0: before, `asked` listed `submit_human_response` for a client that shows no forms. For setting up a client, see [Connect an MCP client](../../guides/connect-an-mcp-client.md).

## `realm mcp`

```text
realm mcp [--project <dir>] [--extensions-module <path>] [--gate-answers <value>] [--form-wait-seconds <seconds>] [--failure-text <value>] [--check]
```

| Flag                            | Default | What it does                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--project <dir>`               | None    | The project whose `realm.yaml` applies to workflows that have no project of their own.                                                                                                                                                                                                                                                                                                                                          |
| `--extensions-module <path>`    | None    | Loads this code file in place of the files named by every workflow's `extensions`.                                                                                                                                                                                                                                                                                                                                              |
| `--gate-answers <value>`        | `asked` | How the server handles gate answers: `asked`, `permitted` or `withheld`. `offered`, its name until version 0.49.0, still works. With `REALM_MCP_GATE_ANSWERS` also set, the most restrictive wins. Added after version 0.47.0.                                                                                                                                                                                                  |
| `--form-wait-seconds <seconds>` | `240`   | The longest a form waits for the person, from 30 to 3600. With `REALM_MCP_FORM_WAIT_SECONDS` also set, the smaller wins. Refused at start under `withheld` or `permitted`, which send no form. Added after version 0.47.0.                                                                                                                                                                                                      |
| `--failure-text <value>`        | `shown` | Whether an assistant sees a failure's words in `get_run_state` and in the replies to its own calls: `shown`, or `hidden`, which shows the step, its code, category or class and its kind where the record has them, and in place of the words their length (`‹string, N characters›`); a copy a step writes into its own output still shows. With `REALM_MCP_FAILURE_TEXT` also set, `hidden` wins. Added after version 0.50.0. |
| `--check`                       | Off     | Prints the gate-answers and failure-text values the server would start with and the separation check, then exits without starting. Added after version 0.47.0; the failure-text value after version 0.50.0.                                                                                                                                                                                                                     |

`--project` and `--extensions-module` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.

When it starts, `realm mcp` prints one line to standard error: the gate-answers value it runs with, where it came from, and what that means (added after version 0.47.0, which printed nothing). Under `asked`, when an app that shows no forms connects, it prints one more: `Gate answers over MCP: this app shows no forms, so the agent cannot answer gates on this server and the person cannot answer in the app. A person answers in a terminal on this machine with realm run respond; to let the agent answer, set --gate-answers permitted.` A value given as `offered`, as the flag or the variable, prints `Warning: [REALM-D001] The gate-answers value offered was given. It is now called permitted, and works the same. Write permitted in its place. offered keeps working: no removal is scheduled.` once, as every [deprecation](../compatibility.md#deprecations) does. Both were added after version 0.49.0. Under the failure-text value `hidden`, the start line is followed by one more: `Failure text over MCP: hidden (from --failure-text). In get_run_state and in the replies to its own calls, an assistant sees the step and its code, category or class, not the failure's words, except where a step copies them into its own output; realm run inspect still shows them.`, naming where the value came from as the gate-answers line does; under `shown` there is none. Added after version 0.50.0. Its standard output carries the MCP messages, so nothing else may be written there. It runs until its input is closed, then exits with code 0. A gate-answers or form-wait value that is not valid stops it before it starts, with one line on standard error and exit code 1. So does a failure-text value other than `shown` or `hidden` (added after version 0.50.0).

A client that connects is told the server's name and version:

```json
{ "name": "realm", "version": "0.52.0" }
```

### Whose `.env` it reads

An assistant opened in one shop's folder pays back an order of another shop. The refund uses the settings of the shop whose workflow runs, once you have said yes to that shop's `.env` with [`realm trust`](realm-trust.md): `realm mcp` never asks, because nobody sits at its terminal. Without the yes it goes on without the file, and the first reply that starts or goes on with a run of that shop says so in its `warnings`, so your assistant can tell you; the log says it too:

```text
Not used: /srv/shop/.env (PAY_URL, PAY_KEY), because Realm wasn't started in its folder. To use it from anywhere, in a terminal: realm trust /srv/shop
```

In a reply a path under your home folder starts with `~/`. The reply of a call that failed because the shop's code couldn't be loaded without the file has the line too. Your yes counts from the next call on: the server that runs needs no restart. An edited `.env` counts when the server is started again.

One server can serve several shops, also at the same time. The code of the first shop whose run needs it runs in the server itself. The code of a shop with other values in its `.env` runs in a process of its own, which is started with its first step, stays until the server ends, and never has the first shop's values. That first step takes about half a second longer, and the process needs about 140 MB of memory. `realm serve` and `realm run drain` do the same.

All the rules are in [Environment and files](../environment-and-files.md#the-env-file-in-the-current-folder).

`realm mcp` doesn't start when the project's `.env` in the folder it is started in has a setting of Realm's own, so that a project can't decide what your assistant may answer. An assistant's app then only shows that Realm's tools are missing; the reason is in the server's log:

```text
Error: REALM_MCP_GATE_ANSWERS is set in /srv/shop/.env. Realm doesn't take its own settings from a .env that it finds. Set it in the shell or in the service's settings. Nothing was started.
```

`realm mcp --check` prints it too and ends with exit code 1. Added after version 0.51.0.

### `--project` has no default

Other commands use the folder they are started in as the project. `realm mcp` does not, because the client chooses that folder: an assistant opened in a folder someone sent you would otherwise make Realm read that folder's `realm.yaml` and load its code. A workflow registered from a folder uses that folder's project whatever `--project` says. See [Deploy a project](../../guides/deploy.md#workflows-that-have-no-project).

### `realm-mcp`

The package `@sensigo/realm-mcp` installs a command `realm-mcp`, which starts the same server. It opens `~/.realm` itself, the same home every `realm` command uses. It takes no flags and refuses any; it reads `REALM_MCP_GATE_ANSWERS`, `REALM_MCP_FORM_WAIT_SECONDS` and `REALM_MCP_FAILURE_TEXT` (the last added after version 0.50.0), and prints its start line on stderr, and the same two lines as `realm mcp` for an app that shows no forms (its remedy naming `REALM_MCP_GATE_ANSWERS`) and for `offered`. Under `hidden` it prints the failure-text line after its start line, as `realm mcp` does (added after version 0.50.0). It loads no project code: a step that needs a handler from a workflow's `extensions` is blocked. `start_run` still creates the run and replies `status: ok`; the block is in its `warnings` (added after version 0.46.0, which replies `status: error`):

```text
Step 'fetch' is blocked: its handler 'fetch_record' is not registered in this runner. The run is NOT terminated — the step remains eligible, so a runner that provides this handler can execute it. …
```

The same run started through `realm mcp` ran the step.

`realm-mcp` reads no `realm.yaml`, so `get_run_state` prices model calls from the installed price list only, and every figure says `no economics file is configured on this server`. `realm mcp` and `realm serve` price from the project's [economics file](../cache-economics.md) first. Added after version 0.47.0.

## `realm serve`

```text
realm serve [--port <number>] [--host <address>] [--shutdown-grace <seconds>] [--shutdown-drain <seconds>] [--dev] [--project <dir>] [--extensions-module <path>] [--gate-answers <value>] [--failure-text <value>] [--check]
```

| Flag                         | Default            | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--port <number>`            | `3001`             | The port to listen on: a whole number from 0 to 65535; 0 lets the system pick, and the start line prints the port it picked. Added after version 0.48.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--host <address>`           | `127.0.0.1`        | The address to listen on. The default accepts connections from the same machine only. An IP address or a host name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `--shutdown-grace <seconds>` | `30`               | How long requests that are being answered get to finish after Ctrl+C or `SIGTERM`: a whole number of seconds from 0 to 2147483. When it runs out, the requests still open are cut and the exit code is 1. 0 cuts them at once. A program that stops `realm serve` on a shorter limit than `--shutdown-drain` plus `--shutdown-grace` ends it first, with `SIGKILL` and no line printed: give it a longer one. systemd waits 90 seconds by default (`TimeoutStopSec=` in the unit sets it). `docker stop` waits for the container's `--stop-timeout` (`docker run --stop-timeout <seconds>`, or `docker stop -t <seconds>`); without one it waits the Docker daemon's default, which Docker's documentation gives as 10 seconds and the daemon's `default-stop-timeout` option can change. Added after version 0.49.0. |
| `--shutdown-drain <seconds>` | `0`                | How long, after Ctrl+C or `SIGTERM`, the program keeps accepting connections and answering requests while `/health` answers 503, before the stop described below begins: a whole number of seconds from 0 to 2147483. 0, the default, begins it at once. Added after version 0.49.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--dev`                      | Off                | Turns the token check off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--project <dir>`            | The current folder | The project whose `realm.yaml` applies to workflows that have no project of their own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--extensions-module <path>` | None               | Loads this code file in place of the files named by every workflow's `extensions`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `--gate-answers <value>`     | `asked`            | As for `realm mcp`. Added after version 0.47.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--failure-text <value>`     | `shown`            | As for `realm mcp`. Added after version 0.50.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--check`                    | Off                | As for `realm mcp`. Added after version 0.47.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`--project` and `--extensions-module` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.

`realm serve` sends no forms, so `--form-wait-seconds`, or `REALM_MCP_FORM_WAIT_SECONDS`, stops it from starting, as it stops `realm mcp` under `withheld` or `permitted`: the setting is refused at start wherever no form is sent. Added after version 0.47.0.

| Environment variable | What it does                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `REALM_SERVE_TOKEN`  | The token a caller may send. Required unless a named key that has not ended exists, or the token check is off. |
| `REALM_DEV`          | Set to `1`, has the same effect as `--dev`.                                                                    |

```bash
REALM_SERVE_TOKEN=choose-a-long-secret realm serve --port 3001
```

```text
Realm MCP server listening on http://127.0.0.1:3001/
Authentication: Bearer token (REALM_SERVE_TOKEN)
Gate answers over MCP: asked (the default). No tool on this server records a gate answer, and this server sends no forms. To answer a waiting question, a person runs, in a terminal on this machine as the user that runs this server: realm run inspect <run_id>, then realm run respond <run_id> --gate <gate_id> --choice <choice>; the agent tells the user the run id. Another Realm server or CLI on the same store can still record answers. To let the agent answer, set --gate-answers permitted.
```

With `--dev`:

```text
Warning: Running in dev mode — authentication is disabled. Do not expose this to a network.
Realm MCP server listening on http://127.0.0.1:3001/
```

After these lines, `realm serve` prints the gate-answers value it runs with, and, in dev mode when that value is `permitted`, `Warning: dev mode — authentication is disabled: any process on this machine can call this server's tools, the gate answer tool included.` (added after version 0.47.0). Under the failure-text value `hidden`, it also prints the failure-text line shown for `realm mcp`, on standard output, after the gate-answers value (added after version 0.50.0). Then it prints nothing for the requests it handles.

### Its settings and the `.env`

Set `REALM_SERVE_TOKEN` in the shell, in the service's settings, or in a file that you name by its full path in `DOTENV_CONFIG_PATH`. Realm doesn't take it from a `.env` that it finds: `realm serve` then doesn't start, and says so as `realm mcp` does [above](#whose-env-it-reads). It doesn't start either in a folder whose `.env` belongs to none of the registered workflows:

```text
Error: Not used: /srv/ops/.env. Realm reads the .env of the project that runs, and no registered workflow is of this folder. Name it by its full path (DOTENV_CONFIG_PATH), or start Realm in another folder, or register its workflow first. Nothing was started.
```

Added after version 0.51.0.

### Requests

A caller sends MCP messages as HTTP `POST` requests with the header `Authorization: Bearer <token>`, where `<token>` is `REALM_SERVE_TOKEN` or one of the server's [named keys](#named-keys). Apart from `GET` and `HEAD` to `/health` (added after version 0.49.0; see [The health address](#the-health-address)), the path is not checked: every path reaches the server. Each request is handled on its own. Nothing is kept in the process between requests, except whether `realm serve` has already warned that the key file cannot be read (see [Named keys](#named-keys)); the key file itself is read again for each request that `REALM_SERVE_TOKEN` does not settle.

`realm serve` serves plain HTTP. To reach it from another machine, put it behind a web server that provides HTTPS.

| Request                                                                                                                                | Reply                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No token or key, or one it refuses (a wrong token; a key that is unknown, removed or ended; any key while the key file cannot be read) | `401` `{"error":"Unauthorized"}`, with the header `WWW-Authenticate: Bearer`                                                                                               |
| A body that is not JSON                                                                                                                | `400` `{"error":"Invalid JSON in request body"}`                                                                                                                           |
| A body larger than 1 MiB                                                                                                               | `413` `{"error":"Request body too large"}`                                                                                                                                 |
| An `Accept` header that does not list both `application/json` and `text/event-stream`                                                  | `406` `{"jsonrpc":"2.0","error":{"code":-32000,"message":"Not Acceptable: Client must accept both application/json and text/event-stream"},"id":null}`                     |
| A batch of more than 100 MCP messages                                                                                                  | `400` `{"jsonrpc":"2.0","error":{"code":-32600,"message":"Invalid Request: Batch must not exceed 100 messages"},"id":null}` (added after version 0.46.0, which answers it) |
| An MCP message                                                                                                                         | `200`, with the MCP reply                                                                                                                                                  |

The token is checked before anything else except the health address (added after version 0.49.0), so a caller without it learns nothing about the request.

### Named keys

Each program or person that calls `realm serve` can have its own key, with a name, beside `REALM_SERVE_TOKEN` or in its place. Added after version 0.50.0.

| Command                                                                                                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `realm serve key add <name> [--expires <when>] [--watch] [--read-only \| --allow <tools>] [--workflows <ids>]` | Makes a key and prints it once, on stdout: `realm_key_` and 64 hexadecimal characters. A name is 1 to 64 characters from `a-z`, `0-9`, `.`, `_` and `-`, starting with a letter or a digit. `--expires` takes a number of days from 1 to 3650 (the key ends that many times 24 hours after it was made), a date after today, at most 3650 days ahead, as `YYYY-MM-DD` (the key works through the end of that day, UTC), or `never`, the default. `--watch`, `--read-only`, `--allow` and `--workflows` limit what the key may do: see [A key's limits](#a-keys-limits).                                                                                                  |
| `realm serve key list`                                                                                         | One line per key, in name order: its name, when it was made, and when it ends or that it does not. An ended key's line then says `(ended)`. A key with limits then shows them: `limits: read-only`, `limits: watch-only (run values hidden)`, `limits: tools <a>, <b>`, `limits: workflows <x>, <y>`, or several of these joined by `; ` (`limits: tools start_run, get_run_state; workflows invoices`). A workflow id that holds anything but ASCII letters, digits, `.`, `_` and `-` is shown in double quotes, as JSON writes it, with each control character, and each character that overrides or isolates the text's direction, written out as a backslash escape. |
| `realm serve key remove <name>`                                                                                | Removes the key. A request with it is refused from the next request on; a running server needs no restart.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

A caller sends its key as `Authorization: Bearer <key>`. The keys live in `serve-keys.json` in Realm's home (`~/.realm`), readable by your account only (mode 600). The file holds each key's name, the SHA-256 of its text, when it was made, when it ends and its limits, never the key's text. Run the key commands as the user that runs `realm serve`: the file is in that user's home. Two key commands that change the file at once take turns: the second waits up to about 5 seconds, then refuses with `Error: another 'realm serve key' command is changing <path>. No key was changed. Try again.`

`realm serve` starts when `REALM_SERVE_TOKEN` is set, or when the file holds a key that has not ended. When a key in the file works at start, its `Authentication:` line names the file: `Bearer token (REALM_SERVE_TOKEN, and named keys in <path>)` with the token, `Bearer token (named keys in <path>)` without it. Otherwise the line stays `Bearer token (REALM_SERVE_TOKEN)`. It reads the file for every request the token does not settle, so a key that is added, removed or ended counts from the next request. Dev mode reads no key file.

What a request with a key does is recorded under the key's name, with how the name is known, `from the server's key`: on the steps it runs and the claims it takes (`{ "by": "<name>", "by_source": "key", "channel": "mcp-http" }`), on an `abandon_run` (`Ended by: the assistant's abandon_run tool, by <name> (from the server's key)`), and on an answer, whose principal is `{ "kind": "api_key", "id": "<name>" }`: `realm run inspect` shows it `recorded by mcp-http, for <name> (from the server's key)` and `authenticated by API key <name>`. A request with `REALM_SERVE_TOKEN` is recorded as before.

A file that cannot be read, or is not a valid key file, refuses every request with a key; `REALM_SERVE_TOKEN` still works. `realm serve` says so once when that begins, and again if the cause changes: `Warning: the named keys in <path> cannot be read (<cause>).`, then, with `REALM_SERVE_TOKEN` set, that every request with a key is refused until it is fixed, and without it, that the server refuses every request until it is fixed. Every key command refuses such a file. Fix it by hand, or delete it to remove every key. To change the file by hand, save a new file in the home and move it over the old one, never edit it in place: while a file edited in place is being written, every key is refused. A file open to other users gets `Warning: <path> is open to other users (mode <NNNN>). Fix that with: chmod 600 <path>` from `realm serve` at start, and from a key command that leaves it so.

#### A key's limits

A key can be limited when it is made. Added after version 0.50.0.

- `--read-only`: the key may call only the reading tools, `list_workflows`, `get_workflow_protocol`, `get_run_state` and `get_workflow_schema` (the tools marked read-only). A reading tool added in a later release is included.
- `--watch`: the key only watches runs, for a dashboard or a teammate who checks progress. It may call only the reading tools. Every reply it gets shows each run's shape and none of its data: the run's ids, status and times, each step's attempts, times and costs, and each failure's kind and code stay readable. The run's parameters, a gate's preview of a step's output, a failure's words and the prompt fingerprints show only as their type and size (a list or an object as one shape), the approval question reads `withheld (this key only watches runs)`, and the reply's receipt says `values_cause: watch_key`. The workflows themselves, as `list_workflows` and `get_workflow_protocol` show them, stay readable. With `--allow`, it takes reading tools only; with `--workflows`, it watches only those workflows' runs.
- `--allow <tools>`: the key may call only these tools, comma-separated, from the tools `realm serve` offers: `list_workflows`, `get_workflow_protocol`, `start_run`, `start_run_batch`, `execute_step`, `advance_run`, `submit_human_response`, `get_run_state`, `get_workflow_schema`, `abandon_run`, `create_workflow` and `append_trace`.
- `--workflows <ids>`: the key may reach only these workflows and their runs, for reading as for starting and driving. A workflow need not be registered when the key is made. Such a key cannot call `create_workflow`, whose new workflow's id is made by the call.

`--read-only` and `--allow` cannot be used together, nor can `--watch` and `--read-only`; beside `--watch`, `--allow` takes reading tools only; and `--allow create_workflow` cannot be used with `--workflows`. A tool realm serve does not offer, and an empty item in a list, are refused too. Each refusal says `No key was changed.` To change a key's limits, remove the key and add a new one.

Every tool the server offers stays listed for a limited key. A call outside its limits is refused before the tool does anything, with the error code `CALL_OUTSIDE_LIMITS` and one sentence that names the key and the limit:

- `Key '<name>' may not call <tool>: it may call only the reading tools (list_workflows, get_workflow_protocol, get_run_state, get_workflow_schema). Ask the server's operator for a key that allows it.`
- `Key '<name>' may not call <tool>: it only watches runs, so it may call only the reading tools (list_workflows, get_workflow_protocol, get_run_state, get_workflow_schema). Ask the server's operator for a key that allows it.`
- `Key '<name>' may not call <tool>: it may call only <tools>. Ask the server's operator for a key that allows it.`
- `Key '<name>' may not use workflow '<id>': it may reach only the workflows <ids>. Ask the server's operator for a key that allows it.`
- `Key '<name>' may not reach run '<run_id>': it may reach only the runs of the workflows <ids>. Ask the server's operator for a key that allows it.`
- `Key '<name>' may not create workflows: it may reach only the workflows <ids>. Ask the server's operator for a key that allows it.`

A `--workflows` key gets the same reply for a run that does not exist, a run of another workflow and a run that cannot be read; only the run id it repeats differs. `list_workflows` lists, names and counts only the key's workflows. `REALM_SERVE_TOKEN` and dev mode apply no limits.

A key file in which any key has a limit is format 2; a file whose keys have no limits stays format 1.

`realm db backup` does not copy the key file: after a restore onto another machine, add the keys again.

### The health address

`GET` and `HEAD` requests to `/health` are answered without a token or a signature, so a load balancer or a monitor can ask whether the program is accepting connections: `200` with `{"status":"ok"}`. From the moment it is asked to stop (Ctrl+C or `SIGTERM`) it answers `503` with `{"status":"shutting_down"}` and `Connection: close`. The body says nothing else. With the default `--shutdown-drain 0` the program stops accepting connections at once, so a poller usually sees a refused connection, not the `503`; set `--shutdown-drain` for the `503` to be seen. The address tells you the program is running and not stopping; it does not look at the store, so it does not tell you that a request would succeed. Do not use it as a check that restarts the program: it fails on purpose while the program stops. This section was added after version 0.49.0.

After version 0.49.0, `GET` and `HEAD` requests to `/health` no longer reach the MCP endpoint; a client that used that path as its address must use another.

### Stopping and exit codes

From Ctrl+C or `SIGTERM`, `/health` answers `503`; the program keeps accepting connections until `--shutdown-drain` has ended, and the stop below begins then. When the stop begins, `realm serve` stops accepting requests. A connection that is waiting between requests is closed at once. A connection that has not sent a request yet is given up to 5 seconds from the moment it connected, and a request that arrives on it in that time is answered. Requests being answered get `--shutdown-grace` seconds (30 by default) to finish; each answer written from then on says `Connection: close`, and a connection is closed once its answer is finished. A stream that a client opened only to wait for the server's messages (an MCP client's `GET` stream) is closed at once; that is not a cut request. A second Ctrl+C or `SIGTERM` ends everything still open at once.

After Ctrl+C or `SIGTERM`, `/health` answers `503` at once. With `--shutdown-drain N` the program then goes on accepting connections and answering every other request as usual for N seconds, so that a load balancer that checks `/health` sees the `503` and stops sending requests before the program stops accepting them. When N seconds have passed, the stop described above begins. Set N to at least the time the balancer needs to notice: its check interval times the number of failed checks it needs (a balancer that checks every 30 seconds and needs 2 failures: 60). Kubernetes starts taking a stopping pod out of a Service's list at the same moment it starts the pod's shutdown, so a few seconds of drain can also cover the time that takes to reach every router. A second Ctrl+C or `SIGTERM` during the drain ends the drain and the grace at once. The program that stops `realm serve` must wait longer than N plus `--shutdown-grace` seconds.

With `--shutdown-drain` above 0, `realm serve` prints one line to stderr at the first signal. With `--shutdown-drain 3`:

```text
realm serve: --shutdown-drain 3 started. /health answers 503 now; connections are accepted until the drain ends. A second Ctrl+C ends it at once.
```

When it had to cut requests, `realm serve` prints one line to stderr and exits with code 1. With `--shutdown-grace 1` and a request whose body never finished:

```text
realm serve: --shutdown-grace 1 ran out. Requests cut: 1.
```

After a second signal the line is `realm serve: a second signal arrived. Requests cut: 1.`

A request cut while it ran an `auto` step leaves that step taken by `realm serve`: `realm run inspect <run>` shows it in progress, and `realm run list --stuck` does not list the run while that claim is healthy (`realm run reclaim <run>` shows it healthy, with its deadline and the command that frees it). That command, run as printed, frees it, after saying that its deadline is ahead and the step runs twice if its program is still running (changed after version 0.50.0: the command carries the claim's time, `--claimed-at <time>`, and `realm run reclaim <run> --step <step> --force` without it is refused inside the claim's window); `realm run inspect` then shows the step owed, with the `realm run advance <run>` that runs it again.

Every paragraph above in this section was added or changed after version 0.49.0.

| Code | When                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | It was stopped by Ctrl+C or `SIGTERM` and cut no request (changed after version 0.49.0).                                                       |
| 1    | It could not start, or it was stopped and had to cut requests that were still being answered (the second case was added after version 0.49.0). |

It does not start in these cases:

| Case                                                                                                      | Message                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No token, no named key, and the token check is on                                                         | `Error: REALM_SERVE_TOKEN is not set and there is no named key.` then `Set it to a secret token, add a key with 'realm serve key add <name>', or use --dev / REALM_DEV=1 for local development only.` (changed after version 0.50.0) |
| No token, and every named key has ended (added after version 0.50.0)                                      | `Error: REALM_SERVE_TOKEN is not set and every named key in <path> has ended.` then the same second line                                                                                                                             |
| No token, and the key file cannot be read (added after version 0.50.0)                                    | `Error: REALM_SERVE_TOKEN is not set and the named keys in <path> cannot be read (<cause>).` then the same second line                                                                                                               |
| The port is in use (changed after version 0.48.0)                                                         | `Error: cannot listen on 127.0.0.1:3001: the port is already in use. Stop the program using it, or choose another --port.`                                                                                                           |
| `--port` is not a whole number from 0 to 65535 (added after version 0.48.0)                               | `error: option '--port <number>' argument 'abc' is invalid. --port must be a whole number from 0 to 65535.`                                                                                                                          |
| `--host` is empty, holds a space or starts with `-` (added after version 0.48.0)                          | `error: option '--host <address>' argument 'a b' is invalid. --host must be an IP address or a host name.`                                                                                                                           |
| `--shutdown-grace` is not a whole number from 0 to 2147483 (added after version 0.49.0)                   | `error: option '--shutdown-grace <seconds>' argument '-1' is invalid. --shutdown-grace must be a whole number from 0 to 2147483.`                                                                                                    |
| `--shutdown-drain` is not a whole number from 0 to 2147483 (added after version 0.49.0)                   | `error: option '--shutdown-drain <seconds>' argument '-1' is invalid. --shutdown-drain must be a whole number from 0 to 2147483.`                                                                                                    |
| The port needs rights `realm serve` does not have, or the system reserves it (added after version 0.48.0) | `Error: cannot listen on 127.0.0.1:80: permission denied. A port below 1024 usually needs extra rights, and on Windows the system can reserve a port. Choose another --port.`                                                        |
| `--host` is not an address of this machine (added after version 0.48.0)                                   | `Error: cannot listen on 192.0.2.1:3001: 192.0.2.1 is not an address of this machine. Check --host.`                                                                                                                                 |
| `--host` is a name that cannot be resolved (added after version 0.48.0)                                   | `Error: cannot listen on no-such-host.invalid:3001: the name no-such-host.invalid cannot be resolved. Check --host.`                                                                                                                 |

### A store or registry from another realm version

`createRealmMcpServer` refuses a store that declares no realm release line (`ENGINE_RELEASE_LINE_UNDECLARED`) or belongs to another realm version (`ENGINE_RELEASE_LINE_MISMATCH`). `realm serve` builds one server before it listens: when that is refused it prints one line to stderr and exits with code 1, and nothing listens; with `--dev`, its dev-mode warning prints first. `realm mcp` prints one line to stderr and exits with code 1, with nothing on stdout. These two commands hand the server only stores they build themselves, so a release-line refusal there means the command's own packages are at different versions, and the line says so (here, a global install of 0.46.0 whose realm-mcp carries its own `@sensigo/realm`, a copy of 0.46.0 given the version number 0.46.1 for this example; realm's packages pin each other to one exact version, so npm does not install such a mix by itself, and this one was put together by hand):

```text
realm serve: this realm command's own packages disagree: its realm-mcp runs @sensigo/realm 0.46.1 (/usr/lib/node_modules/@sensigo/realm-cli/node_modules/@sensigo/realm-mcp/node_modules/@sensigo/realm) and was handed a workflow store from @sensigo/realm 0.46.0 (/usr/lib/node_modules/@sensigo/realm-cli/node_modules/@sensigo/realm). Reinstall @sensigo/realm-cli so every @sensigo package it installs is one version (npm ls -g @sensigo/realm lists the copies of a global install; npm ls @sensigo/realm in a project).
```

`realm mcp` prints the same line beginning `realm mcp:`. Any other error that stops the server from being built is printed as `realm serve: <message>` or `realm mcp: <message>`. A registry is also checked when a tool resolves it for a call: a registry from another realm version that the server's registry provider returned is refused in that tool's reply, with `error_code` `ENGINE_RELEASE_LINE_MISMATCH` and a message that begins `The registry the server's registry provider returned for start_run` (or `start_run_batch`, `execute_step`, `submit_human_response`, `get_run_state`, `advance_run`). Any other error while a request is handled is logged as `realm serve: <message>` and the request is answered with `500`; the server keeps running. A program that builds the server itself must catch the refusal: an `http` request handler that throws ends the process. When the `@sensigo/realm` the workflow's code imports is not the version the command runs, both commands print [`REALM_RELEASE_LINE_MISMATCH`](../workflow/loader-diagnostics.md#warning-codes) to stderr once per copy and go on. This was added in 0.46.0.

## What both read when a tool is called

- **Workflows** are read from the store at each call. A workflow registered while the server runs is available at once.
- **Project code** is loaded the first time a workflow needs it and kept for the life of the process. After you change a handler or an adapter, restart `realm serve`, or reconnect the client so that it starts `realm mcp` again.

## The `realm` command itself

```text
realm [--version] [--help] <command>
```

`realm --version` prints the installed version, such as `0.46.0`. `realm --help`, and `--help` after any command, print that command's flags. `realm` has seven commands: `workflow`, `run`, `db`, `agent`, `listen`, `mcp` and `serve`. A seventh name, `webhook`, is kept only to say that it was removed:

```text
`realm webhook` has been removed. Use `realm listen` with a `trigger:` block (auth.mode: github + a params_map for the PR fields) in your workflow instead. See `realm listen --help`.
```

## See also

- [Connect an MCP client](../../guides/connect-an-mcp-client.md)
- [MCP tools](../mcp/tools.md)
- [Deploy a project](../../guides/deploy.md)
- [`realm workflow`](realm-workflow.md), [`realm run`: commands that read](realm-run-reading.md), [`realm run`: commands that act](realm-run-acting.md), [`realm db`](realm-db.md), [`realm agent`](realm-agent.md), [`realm listen`](realm-listen.md)
