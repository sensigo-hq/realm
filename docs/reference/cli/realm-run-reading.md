# `realm run`: commands that read

<!-- description: Reference for the realm run subcommands that only read (list, inspect, attempts, diff, replay and export): their flags, output and exit codes. -->

`realm run` has seventeen subcommands. This page covers the six that only read: they change no run. The other eleven are in [`realm run`: commands that act](realm-run-acting.md). Every output shown came from a run of the command.

| Subcommand              | What it does                                                  |
| ----------------------- | ------------------------------------------------------------- |
| [`list`](#list)         | Lists runs, newest first.                                     |
| [`inspect`](#inspect)   | Prints everything recorded about one run.                     |
| [`attempts`](#attempts) | Lists the answers to agent steps that were refused.           |
| [`diff`](#diff)         | Compares two runs, or two saved replays, step by step.        |
| [`replay`](#replay)     | Checks a run's preconditions again with changed step outputs. |
| [`export`](#export)     | Writes everything Realm holds about one run to one JSON file. |

All six read the store in `~/.realm/`. A run ID that is not in the store gets `Run not found: <id>` and exit code 1, except from `attempts`.

## `list`

```text
realm run list [--workflow <id>] [--status <phase>]
realm run list --stuck [--older-than <duration>] [--workflow <id>]
```

Prints one line for each run, newest change first.

| Flag                      | What it does                                                                                                                                                                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--workflow <id>`         | Lists only runs of this workflow.                                                                                                                                                                                                                                            |
| `--status <phase>`        | Lists only runs in this phase: `running`, `gate_waiting`, `completed`, `failed`, `abandoned`, `aborted`.                                                                                                                                                                     |
| `--stuck`                 | Lists only runs that have a health finding. These findings do not select a run: `completed_with_failed_steps`, `structured_output_downgraded`, `guard_awaiting_settlement`, `trust_value_invalid`, `record_stamped_ahead`. Cannot be combined with `--status`.               |
| `--older-than <duration>` | With `--stuck`: how long a run must have been unchanged to be listed for the two age-gated findings, `never_claimed_idle` (default `24h`) and `owed_undriven` (default `1m`, added after version 0.50.0); one value sets both. Every other finding lists its run at any age. |

`--workflow` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.

A duration is a whole number followed by `d`, `h` or `m`: `7d`, `6h`, `30m`. Write zero as `0m`.

```bash
realm run list
```

```text
2b2fd502-f418-4b67-838d-6838b8dd4fa1  triage v1  running  2026-10-01T22:52:37.611Z  0 step(s)
fd894510-2017-4018-8087-1b1f357b6dfd  triage v1  gate_waiting  2026-10-01T22:52:36.904Z  2 step(s)  gate: draft opened 0s ago (2026-10-01T22:52:36Z)  reminders: none recorded
1620765a-51a0-4ceb-8017-657aafcf14e1  triage v1  running  2026-10-01T22:52:34.218Z  1 step(s)
419c3c51-c4e7-4066-970f-8f877844709a  triage v1  completed  2026-10-01T22:52:32.775Z  3 step(s)
```

Each line holds, in order:

| Part                        | Holds                                                                                                                                                                                                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run ID                      | The run's ID.                                                                                                                                                                                                                                                           |
| Workflow                    | The workflow's `id` and `version`.                                                                                                                                                                                                                                      |
| Phase                       | One of the six phases.                                                                                                                                                                                                                                                  |
| Time                        | When the run last changed, as the run stores it, in UTC (until version 0.48.0, in the local time and format of the machine).                                                                                                                                            |
| `N step(s)`                 | How many steps have a record in the run.                                                                                                                                                                                                                                |
| `gate: <step> opened <age>` | On a run in `gate_waiting`: the step whose gate is open, how long ago it opened and the instant (`opened 4m ago (2026-10-27T14:03:07Z)`). When its time is up, `EXPIRED <how long> ago (<deadline>)` follows; with authored reminders, the next one scheduled and when. |

On a run in `gate_waiting`, the line then says what `realm agent` recorded of the question's Slack reminders and escalation, in the words of `realm run inspect` below: `reminders: …` and, when there is one, `escalation: …` (added after version 0.49.0).

A step that waits for a model that does not answer adds `<step> waits for its model until <time>` to the line, or `<step> waits for its model, on its last try` once that time has passed (added after version 0.51.0).

With `--stuck`, a first line gives the limits (the one value `--older-than` gave, as below, or both defaults: `threshold 24h; owed work 1m`, added after version 0.50.0), each line has `idle:` and how long ago the run last changed, with the instant, and the end of the line names what was found:

```text
Stuck runs (threshold 0m):
b773eb50-728d-40e1-945c-096244c88a36  w2-crown v1  running  2026-10-16T10:53:51.204Z  1 step(s)  idle: 0s ago (2026-10-16T10:53:51Z)  publish=cannot_go_on(input_schema) (realm run inspect b773eb50-728d-40e1-945c-096244c88a36)
3b4c2b57-9b87-4bb6-88a1-e0c553f4970f  triage v1  running  2026-10-01T21:26:36.418Z  0 step(s)  idle: 1h 29m ago (2026-10-01T21:26:36Z)  classify=drive_failing(connection_error)
07125815-e69c-40e2-8af1-afff99a7b7d9  price2 v1  running  2026-10-01T20:15:33.090Z  1 step(s)  idle: 2h 40m ago (2026-10-01T20:15:33Z)  total: needs handler 'order_totl'
8814edbd-f187-4e95-a83b-5a0529fb55d0  price v1  running  2026-10-01T20:15:03.551Z  1 step(s)  idle: 2h 40m ago (2026-10-01T20:15:03Z)
```

A line with nothing after `idle:` is an open run with no step in progress that has not changed for the limit or longer: the limit applies to that finding and to `owed_undriven`, whose own default is one minute (added after version 0.50.0); every other finding lists its run at any age, with its label. A run that cannot go on is listed the moment it cannot, with `<step>=cannot_go_on(<check>)` and `realm run inspect <run-id>`, which prints the refusal and the ways out (added after version 0.47.0). A run whose next work is the engine's, and that has not changed for the limit, ends its line with `<step>=owed_undriven (realm run advance <run-id>)` (added after version 0.50.0). A run whose last drive failed ends its line with `<step>=drive_failing(<kind>)`; a failure that named no step ends it with `drive_failing(<kind>)` alone, as `startup_failure` does when `realm agent` stopped at its own startup checks or `realm listen`'s child was killed before it wrote anything (added after version 0.50.0). [Run state and health findings](../mcp/run-state-and-health.md) lists every finding.

When nothing matches, `list` prints one of:

```text
No runs found.
No runs found for workflow 'nope'.
No stuck runs found (threshold 24h).
No stuck runs found for workflow 'nope' (threshold 0m).
```

**Exit code:** 0, also when nothing matches. 1 for a flag that cannot be used:

```text
Invalid --status value 'done'. Valid values: running, gate_waiting, completed, failed, abandoned, aborted
Invalid duration '0'. Use format: <number>(d|h|m), e.g. 30d, 6h, 10m
--older-than is only valid with --stuck.
--stuck cannot be combined with --status.
```

## `inspect`

```text
realm run inspect <run-id> [--verbose] [--check-drift] [--accept-partial-disclosure]
```

Prints the run's record: where it stands, then one entry for each step that ran.

The outputs in this section are from version 0.46.0, except the lines marked as added after it and the `Answer:` line of an answer the gate's expiry wrote, which 0.46.0 prints as `(no one answered)`. Version 0.45.0 prints the `Diagnostics` line as `~10 tokens | no preconditions`: it has no `(estimate, step input)`, no measured token figures and no cache part. It also prints no `cost` line, and no `usage` line under a drive failure.

| Flag                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--verbose`                   | Under each tool call, also prints the arguments it was given and what it returned. Under each attempt of an agent step and under each drive failure, prints the text of its model requests: each message once, numbered, what each request sent and got back, its tool list, the cut and masking marks, and whether its system text, prompt and tool list are the ones that were sent, as far as Realm's hashes reach (a prompt built from a template, up to its first run value); or says why there is no text (added after version 0.50.0). |
| `--check-drift`               | Compares the project's code files as they are now with the hashes recorded when the run last loaded them.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--accept-partial-disclosure` | Prints the run's stored values when Realm cannot read every declared secret of the run, masked with what is known. Added after version 0.47.1.                                                                                                                                                                                                                                                                                                                                                                                                |

This example comes from a separate run of the `triage` workflow, so its run ID is not the one in the other examples on this page.

```bash
realm run inspect cb0e8545-ce3e-436f-b95c-fbd24f78a59b
```

```text
Run: cb0e8545-ce3e-436f-b95c-fbd24f78a59b
Workflow: triage v1
Version: not recorded.
Phase: completed  ✓
Sealed by: complete
Cause: Workflow completed.
Completed: classify, draft, send
In Progress: (none)
Failed: (none)
Skipped: (none)
Created: 2026-10-05T22:31:22.823Z
Updated: 2026-10-05T22:31:22.963Z

Evidence (3 steps):

  1. classify               success   0ms   hash: 09a1b61c
     Taken by: ops@server-1 (from the OS user, via mcp-stdio)
     Input:  {"category":"billing","confidence":0.9}
     Output: {"category":"billing","confidence":0.9}
     Diagnostics: ~10 tokens (estimate, step input) | no preconditions
     cost: not recorded — realm has no usage figures for this attempt (for example: its model request failed before an answer came, an outside agent over MCP made it, a person typed its answer at a realm workflow run prompt, or realm 0.45.0 or earlier recorded it)

  2. draft                  success   0ms   hash: 626ebbef
     Question opened through: ops@server-1 (from the OS user, via mcp-stdio)
     Input:  {"reply":"We have refunded the charge."}
     Output: {"reply":"We have refunded the charge."}
     Diagnostics: ~10 tokens (estimate, step input) | preconditions: classify.confidence >= 0.7 → true (0.9)
     cost: not recorded — realm has no usage figures for this attempt (for example: its model request failed before an answer came, an outside agent over MCP made it, a person typed its answer at a realm workflow run prompt, or realm 0.45.0 or earlier recorded it)
     Answer: send · answered by (not stated) · through Realm's MCP answer tool (as its door declared), recorded by mcp-stdio, running as ops@server-1 (from the OS user) · given at 2026-11-12T10:02:14Z · the claim token matched the reply that opened this question
  …
```

### The lines at the top

| Line                                                      | Printed                                                                                                                                             | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Run`, `Workflow`, `Phase`                                | Always                                                                                                                                              | The run's ID, the workflow's `id` and `version`, and the phase.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [`Version`](#version)                                     | Always                                                                                                                                              | Which version of its workflow the run is on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Moved from … to …`                                       | Once for each time the run was moved to another version                                                                                             | The two versions, when, the program that moved it and, for each step the move gave a new name, `<old name> is now <new name>`. See [`Version`](#version).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Cost`                                                    | When a request the run made recorded the model that answered                                                                                        | What the run's model calls cost, in US dollars, worked out when the run is read from the prices the runner pays or from the price list: the figure, where the prices came from, whether they are the prices at the call's date or the current price, the note when a list figure came through an endpoint other than the provider's own, how many requests were priced, and what caching saved or cost. `≥` when the figure leaves something out: a request that could not be priced, a tool-calling attempt that realm 0.48.0 or earlier recorded (`not measured`), an attempt realm has no usage figures for, an attempt whose usage cannot be read, a failed drive on the record with no usage figures, or a failed drive no longer on the record. See [Cache economics file](../cache-economics.md). Added after version 0.47.0. |
| `Rerun of`                                                | When the run replaced an earlier one                                                                                                                | The ID of the run it replaced. See [Idempotency and batches](../../guides/idempotency-and-batches.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Sealed by`                                               | When the run has ended                                                                                                                              | What ended it, such as `complete`, `step_failure` or `handler_abort (total)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Ended by`                                                | When the run's record names the program that ended it: `realm run abandon`, the assistant's `abandon_run` tool or `realm run cleanup` knew its name | That program and the command or tool, such as `Ended by: realm run abandon, by ops@server-1 (from the OS user)`, `Ended by: the assistant's abandon_run tool, on the Realm server running as ops@server-1 (from the OS user)`, for a caller with one of `realm serve`'s named keys `Ended by: the assistant's abandon_run tool, by ana-laptop (from the server's key)`, or `Ended by: realm run cleanup, run by ops@server-1 (from REALM_OPERATOR)`; for a program that named no command or tool, `Ended by: ops@server-1 (from the OS user, via mcp-stdio)`. A name that cannot be printed reads `a recorded name that cannot be printed (control characters, or not a name with its source)`. Added after version 0.50.0.                                                                                                          |
| `Cause`                                                   | When the run has ended                                                                                                                              | The same, as a sentence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Aborted at`                                              | When a guard or a handler aborted the run                                                                                                           | The step, and its message in quotes, such as `Aborted at: 'check': "The ticket is not open."`. A message longer than 500 characters as written reads `‹N characters, not kept›`. Added after version 0.47.1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Resumable`                                               | When the run ended with a failed step `realm run resume` takes                                                                                      | Those steps (never a cleanup step, which `realm run resume --from` refuses), and the `realm run resume` command that makes one runnable again. Added after version 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `Cleanup step left pending`, `Cleanup steps left pending` | When the run ended with cleanup steps left `pending`                                                                                                | Those steps, in the order the engine runs them, and the command that runs them: `— to run it with code that has its handler: realm run drain <id> --force`. Added after version 0.46.0. While another drainer's lease on one of them has not passed: `— held by another drainer's lease until <time> (realm cannot tell whether it is still running) — after <time>: realm run drain <id> --force` (added after version 0.46.0).                                                                                                                                                                                                                                                                                                                                                                                                     |
| `Completed`, `In Progress`, `Failed`, `Skipped`           | Always                                                                                                                                              | The names of the steps in each state. Under `Skipped`, one line for each skipped step gives the reason.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Defaulted (settled by default)`                          | When a step was given its default output                                                                                                            | The names of those steps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Created`, `Updated`                                      | Always                                                                                                                                              | When the run was started and when it last changed, in UTC.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `Gate`, `Choices`                                         | When the run is in `gate_waiting`                                                                                                                   | The step, the gate's ID, how long it has been open, and the choices it accepts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `Question open on '<step>'`                               | When steps wait for the open question's answer                                                                                                      | Those steps: `Question open on '<step>': '<a>' waits for its answer.` — ready by what they depend on, held while the question is open; nothing is owed to the engine until it is answered. Added after version 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Owed to the engine`                                      | When guards or `auto` steps are owed, or an expired question's `on_expiry`                                                                          | The steps (or `the expired question on '<step>' (its declared <on_expiry>)`), and the `realm run advance` command that runs them, followed, for more than one, by where that call stops: ` runs them until a step opens a question, fails or ends the run`, or, for an expired question's declared default, ` carries it out, then runs what that leaves owed until a step opens a question, fails or ends the run`. Added after version 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                     |
| `An agent step is ready`, `Agent steps are ready`         | When an agent step is ready on a run with no open question                                                                                          | The steps, and the `realm agent` command that drives them, in the words `realm run advance` uses. Added after version 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Cannot run`, `Could not run`                             | When an owed `auto` step, or an agent step, is refused before its claim                                                                             | The step, the check that refused it, and why. Added after version 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Run <id> stays open`                                     | When the run cannot go on until its workflow is corrected                                                                                           | The way out: correct the workflow, register it again, then `realm run move` and `realm run advance`; or `realm run abandon`. Added after version 0.46.0, `realm run move` after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

In the `Owed to the engine` line, when an owed step needs a handler or adapter other than the `filesystem` adapter and the `check_quotes` handler, which every Realm program has, `from a program that has handler '<name>'` (or `adapter '<name>'`; ten at most, then ` and <N> more`) comes before the command: `inspect` loads no project code, so it cannot check. Added after version 0.48.0.

Under `In Progress`, one line for each step in progress says who took it, how long ago (with the instant, in UTC), and how Realm knows the name. Added in 0.46.0:

```text
In Progress: classify, review
  classify: taken by ops@server-1 (from the OS user, via agent), 0s ago (2026-10-01T22:52:36Z)
  review: question opened through ops@server-1 (from the OS user, via mcp-stdio), 0s ago (2026-10-01T22:52:36Z)
```

Under a step whose program waits for a model that does not answer, a line says so, since when, why and until when (added after version 0.51.0). See [Wait for an overloaded model](../workflow/retry-and-timeouts.md#wait-for-an-overloaded-model).

```text
In Progress: answer
  answer: taken by ops@server-1 (from the OS user, via agent), 12m ago (2026-12-29T13:32:01Z)
    waiting for its model since 2026-12-29T13:32:04Z (HTTP 529), until 2026-12-29T14:32:04Z at the latest
```

For a claim that names a lease, the line ends `; <what the lease check found>` when no lines under the step say it: on a run that has ended, or whose workflow cannot be read (added after version 0.50.0).

The name is the program's, not a person's: `from the OS user` is the OS user and host name, `from REALM_OPERATOR` is that variable, `as stated` is a name an embedding program gave, and `from the server's key` is the name of the `realm serve` key the caller presented (added after version 0.50.0). `via` names the door the program came through: `agent`, `run`, `advance`, `mcp-stdio`, `mcp-http`. A step whose question is open reads `question opened through`, and says nothing about anyone working on it now. When a claim has no name, the line says why instead: `no program name was recorded on this claim`, `claimed before program names were recorded`, `no claim is recorded for this step` or `this run store keeps no claims`. A name that cannot be shown keeps the verb: `taken by a recorded name that cannot be printed (control characters, or not a name with its source)`. A name longer than 200 characters is shown cut at 200 characters, ending in `…[truncated]`.

Under a step another program holds come the lines [`realm run reclaim <run-id>`](realm-run-acting.md#reclaim) prints for it, indented four spaces: for a step past its deadline `Its deadline passed at <time>; no result is recorded for it.` first, then each condition that holds, then `To free it, run: <command>` (`To free it anyway, run:` while its deadline is ahead), the command with the time the claim was taken, to the millisecond. A step whose claim names a lease is read by that lease: one whose lease no program held when it was checked leads with `No program held the claim's lease when it was checked; no result is recorded for it.`, one whose program held it has `Its program held the claim's lease when it was checked; if that program is still running, the step runs twice.` among its conditions, then `To free it anyway, run:`; and one whose lease is absent, or could not be checked, has what the check found among its conditions (in the words [`realm run reclaim`](realm-run-acting.md#reclaim) lists), then `To free it, run:`. For an agent step whose claim's lease no program held, and which `realm agent` has not taken back since a person last reclaimed it, the lines end with `Or let realm agent --run-id <run> --provider <provider> --model <model> take it back and run it (this step's one automatic take-back until a person reclaims it).` (added after version 0.50.0). When the run's workflow cannot be read, one line takes their place: `Its workflow definition cannot be read here; realm run reclaim <run-id> lists each held step's command.` Added after version 0.50.0.

A failed step has a line of its own under `Failed:` (added after version 0.50.0): the error code and its category, why Realm stopped retrying, the failure's kind (`transient` or `permanent`) when the step took its failure path after a failed model request, the action word on its entry, the attempt, and the error's message, with `; code: <which code>` before the message when the entry would print a Code line under Evidence — `fetch: SERVICE_RATE_LIMITED (SERVICE) — stopped: attempts; next: report_to_user (attempt 3); code: the project's ./registry.mjs (entry file sha256 3c9e5a1f7b20) — upstream returned 503`. A run written by Realm 0.50.0 or earlier shows the message and `(words not recorded: written by Realm 0.50.0 or earlier)`, then the `; code:` clause when there is one.

A skipped step's reason looks like this:

```text
Skipped: total, confirm
  total: handler_abort
  confirm: trigger_rule_unsatisfiable: all_success, dep total skipped
```

An agent step that is ready, and a run that ended with a step `realm run resume` takes, from two runs (added after version 0.46.0):

```text
An agent step is ready: 'write' — drive it with realm agent --run-id 3c9f1e27-8b4d-4a60-9d15-e2f7a0c4b839 --provider <provider> --model <model>
Resumable: 'fetch' — realm run resume 6a1d5b03-c2e8-4f97-a41b-0d9e3c7f2a56 --from fetch
```

For an abandoned run, the `Resumable:` line goes on `— resuming erases this ending and its reason, and records no one and no reason for the undo` (added after version 0.50.0, which said `the operator's ending`). No other surface offers `realm run resume` for such a run.

What the engine owes, and steps that cannot run, from three runs (these lines were added after version 0.46.0). `inspect` loads no extensions, so a missing handler or adapter is judged by the run's record of the last attempt and said in the past tense (`Could not run`), with the way out — a program that has it runs the step:

```text
Owed to the engine: 'process', 'notify' — from a program that has handler 'stamp': realm run advance b178179a-998d-457e-85e6-6d38439d0585 runs them until a step opens a question, fails or ends the run
Cannot run 'compute' (input_schema): Invalid input for step 'compute': the input must have required property 'n'
Could not run 'process' (capability): handler 'stamp' was not registered in the runner that last attempted it — from a program that has it: realm run advance 31ddb305-989b-42bf-8b63-fcb558ed1c23
```

When nothing else in the run can go on, the way on for a name the workflow has wrong follows (added after version 0.51.0; `adapter` for an adapter). For a run that keeps [its own copy of the project's code](../project-extensions.md#which-code-a-run-runs), a handler added to `realm.yaml` arrives only by a move: the `Could not run` line ends before the dash, and a line for that comes first:

```text
If realm.yaml doesn't have 'stamp' yet: add it, then realm run move 31ddb305-989b-42bf-8b63-fcb558ed1c23 --force and realm run advance 31ddb305-989b-42bf-8b63-fcb558ed1c23
If the workflow names the wrong handler: correct it, register it again, then realm run move 31ddb305-989b-42bf-8b63-fcb558ed1c23 --force and realm run advance 31ddb305-989b-42bf-8b63-fcb558ed1c23
```

A step that has not been attempted is listed as owed. When it needs a handler or adapter other than the `filesystem` adapter and the `check_quotes` handler, which every Realm program has, that handler or adapter is named before the command, as the paragraph after the table says. Added after version 0.48.0.

When nothing else can run — no agent step ready, nothing owed that can run, nothing in flight — and a step is refused before its claim (an invalid `trust`, a failed precondition, an input its schema refuses), the way out follows the `Cannot run` lines — correct the workflow and register it again for a refused `trust` or precondition, and each step's own way for an input its schema refuses (a new run with params that fit, or a corrected `input_schema`; for a step that builds its input with an `input_map`, a corrected `input_map` or `input_schema`, or a new run with params that fit when the key its schema refuses is built from `run.params`):

```text
Cannot run 'compute' (input_schema): Invalid input for step 'compute': the input must have required property 'n'
'compute' takes its input from an operator, checked against its input_schema; no realm command supplies it
Run 573ff99d-44fc-42c9-98e8-c394fed45e6e stays open (phase 'running'): for 'compute', start a run with params that fit, or correct its input_schema and register the workflow again; then, after a fix, realm run move 573ff99d-44fc-42c9-98e8-c394fed45e6e --force and realm run advance 573ff99d-44fc-42c9-98e8-c394fed45e6e — or end it: realm run abandon 573ff99d-44fc-42c9-98e8-c394fed45e6e
```

For a step refused for its input that builds no input from an `input_map`, like `compute` here, the line after `Cannot run` says that an operator supplies its input, checked against its `input_schema`, and that no `realm` command does (added after version 0.47.0).

A waiting gate looks like this:

```text
Gate: draft (gate f0a1f2af-cdf5-4938-b477-e5de56136688, opened 0s ago (2026-10-01T22:52:36Z))
  Question: "Send this reply?"
  Choices: send, discard
  To answer: realm run respond 41b88dd5-e82e-426a-b39e-00229fb01cef --gate f0a1f2af-cdf5-4938-b477-e5de56136688 --choice <one of: send, discard>
```

The `Question:` line is the gate's message as it read when the gate opened — never the workflow's current text. For a gate with no message, it is the step's prompt, read from the run's version of the workflow and rendered with what the step had when the gate opened, and the line says so: `Question (the step's prompt, from its workflow): "…"`. When there is nothing to show, the line says why:

- `Question: none — the gate declares no message and its step no prompt`;
- `Question: not recorded — this gate was opened by a version of Realm that did not keep its message`;
- `Question: not shown — the workflow's definition cannot be read`;
- `Question: not shown — the gate's step is not in the workflow's definition`;
- `Question: not shown — the step's prompt could not be rendered`.

The `To answer:` line is printed while the question can be answered here. Both were added after version 0.47.0.

After the question's block, or after `Updated:` when no question is open, two lines say what `realm agent` recorded of the question's Slack reminders and escalation in the store's outbound ledger (added after version 0.49.0):

```text
Reminders: 1 sent (of at most 3), last 30m ago (2030-01-01T00:10:00Z); 1 skipped; 1 not confirmed
Escalation: sent 28m ago (2030-01-01T00:12:00Z)
```

`N sent` counts the reminders Slack took, of at most the gate's `reminder_max` (3 when the gate sets `reminder_seconds` and no `reminder_max`; 1 when it sets no `reminder_seconds`), and `last` says when the latest was recorded as sent. `K skipped` counts the earlier reminders that were never posted, for example ones that came due while the computer slept or while no `realm agent` attended the question. On a question that was open at the upgrade from version 0.49.0, `skipped` may count reminders that a 0.49 `realm agent` sent, since they left no record. `U not confirmed` counts the reminders a `realm agent` or `realm listen --send-reminders` started to send and never recorded as sent or failed, for example because it stopped, or because Slack took neither the post nor its retries. `F failed (not retried)` counts the reminders Slack refused because the channel is gone or archived. A count of zero is left out, except `N sent`. A reminder or the escalation that is being sent right now, its lease still running, is not counted yet: it shows as sent once Slack took it, and as not confirmed if its lease ends first. The lines are about the question that is open; when none is, about the latest question that has a reminder or an escalation recorded. The escalation reads `sent <when>`, `not confirmed` or `failed (not retried)`. An open question with no reminder recorded reads `Reminders: none recorded`. A run with neither an open question nor a recorded reminder or escalation prints neither line, and so does a store that keeps no outbound ledger, or one whose ledger cannot be read.

After those two lines, or where they would be, a run whose request named a callback address has one `Callback:` line, which says how its callback stands (added after version 0.50.0). One line per state:

```text
Callback: delivered to 127.0.0.1:5678 1s ago (2026-11-22T14:17:57Z), attempt 1
Callback: pending, attempt 1, last answer 503, next try in 1m (2026-11-22T14:20:02Z)
Callback: due since 2s ago (2026-11-22T14:19:30Z), attempt 1, last answer 503; it waits for the next pass of a realm listen that can send it
Callback: failed after 2 attempts, last answer 410
Callback: expired at attempt 2, not delivered within its time limit
Callback: waiting for the run to finish
```

A callback that was sent shows its host and when. For one that is waiting, `pending` means the next try is still to come, and `due` means a try is due now and waits for the next pass of a `realm listen` that can send it (one with `--callback-allow` or `--callback-allow-private`, the workflow, a key it can read and an entry for the receiver); `waiting for the run to finish` means the run has not ended. After a try the line also says the attempt and, when the try got an answer, the last answer; a callback never tried says only when it fell due, and one that expired before a first try says `expired before its first try`.

#### `Version`

The run's version of its workflow, then one line for each time the run was moved. A copy's number is Realm's own: `copy 1` is the first time the workflow was registered in this store, `copy 2` the second. It is not the `version` in the file. Added after version 0.51.0.

| The run                                                                                                       | `Version:`                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is on the newest version                                                                                      | `copy 2 of refund, registered 4s ago (2026-12-27T12:20:10Z).`                                                                                                                                                          |
| Is on an earlier version                                                                                      | `copy 1 of refund, registered 5s ago (2026-12-27T12:20:06Z). The newest is copy 2: realm run move <id> shows what it would change.` When the run is completed or aborted, the sentence ends at `The newest is copy 2.` |
| Was open when the store moved to format 4                                                                     | The same, then `Held to copy 1 since the store moved to format 4, 7s ago (2026-12-27T12:20:24Z); which version its earlier steps ran with was not recorded.`                                                           |
| Was started from a file that was never registered                                                             | `a file that was never registered, kept 1s ago (2026-12-27T12:20:34Z).`                                                                                                                                                |
| Is of a workflow with [`open_runs: follow`](../workflow/top-level-fields.md#open_runs)                        | `follows the newest (open_runs: follow).`, or `followed …` when the run is completed or aborted                                                                                                                        |
| Is held to no version, or to one this store does not have, such as a run imported without its workflow's text | `not held to one; its next step takes the newest.` A completed or aborted run reads `not recorded.` or `one this store does not have.`                                                                                 |

A run that was moved has one line more for each move:

```text
Version: copy 2 of refund, registered 4s ago (2026-12-27T12:20:10Z).
Moved from copy 1 to copy 2, 1s ago (2026-12-27T12:20:13Z), by ops@server-1 (from the OS user, via move).
```

When the move brought today's code too, the line reads `Moved from copy 3 to copy 4, with the project's code of that day, …`; when it brought only the code, `Moved to the project's code of that day, …`. A file or folder that the move brought with `--take` is named the same way: `Moved to 'scripts' of that day, …`. When only its Node changed, it reads `Moved to Node 24, …`, or `Moved to the Node of that day, …` when that Node [can't be kept](../project-extensions.md#which-code-a-run-runs).

#### `Code`

[Which code of the project the run has](../project-extensions.md#which-code-a-run-runs), under its `Version:` line. `inspect` reads the files to compare them, and runs none of them. A run started by 0.51.0 or earlier, one of a project with no code of its own, and one that follows the newest version have no such line. Added after version 0.51.0.

| The run                                                        | `Code:`                                                                                                                                                                                   |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keeps the code that the project has today                      | `kept on 28 Dec, 09:41. The project's code is still the same.`                                                                                                                            |
| Keeps older code                                               | `kept on 28 Dec, 09:37. The project's code has changed since: part1.ts, part2.ts, part3.ts and 4 more. realm run move <id> shows what it would change.`                                   |
| Kept a copy that is gone from Realm's home folder              | `kept on 28 Dec, 09:37, and no longer in Realm's folder.`, then the same command when the project's code is different today                                                               |
| Goes on with another major version of Node than this command's | `kept on 28 Dec, 09:37, with Node 22. This is Node 24. realm run move <id> shows what it would change.` When its code is older too, the files that changed come before `This is Node 24.` |
| Has ended, with nothing left to run                            | `the project's code of 28 Dec, 09:41.`                                                                                                                                                    |
| Has no copy                                                    | `not kept (over the limit of 50,000 files or 500 MB): it uses the project's code of the day.`, or `not kept (it could not be copied): …`. A run that has ended reads `it used …`.         |

When the project's code can't be read, the line ends after the time.

### The blocks in the middle

Each block is printed only when the run has something for it.

| Block                              | Printed when                                                                     | Holds                                                                                                                                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Drive failures`                   | `realm agent` gave up on the run at least once                                   | The time, the step, the model provider, the kind of failure, and what the provider had billed; with prices, what that cost (added after version 0.47.0). Under it, the step's `Model:` line, as below (added after version 0.51.0). |
| `Tries that are not on the record` | A step `realm agent` was driving was cut, or failed, after it had begun its work | Which tools each such try had called, and whether each one answered (added after version 0.51.0). See [below](#a-try-that-is-not-on-the-record).                                                                                    |
| `Run Health`                       | Realm finds something wrong with the run                                         | One line for each finding: its name, the step, and a sentence.                                                                                                                                                                      |
| `Extension Identity`               | The run used code from the project                                               | Each time the code was loaded: the files, their hashes, and which folder the hashes cover.                                                                                                                                          |
| `Drift check`                      | `--check-drift` was given                                                        | For each recorded file, `same`, `DIFFERS` or `MISSING`; for the lockfile, `same`, `DIFFERS` or `not checked` (added after version 0.50.0).                                                                                          |
| `Trace Summary`                    | A step recorded trace entries                                                    | How many steps have entries, how many entries were kept and dropped, and the most frequent events.                                                                                                                                  |

```text
Drive failures:
  2026-10-05T23:01:39.186Z  classify  openai  validation_rejected after 30ms: Invalid input for step 'classify'
    usage: 3 requests billed before the output was rejected — 1236 prompt tokens (totals across 3 requests), 114 output tokens (totals across 3 requests), cache not reported
```

```text
Run Health (1 finding(s)):
  structured_output_downgraded: 1 step(s) requested strict structured output but ran without it (classify: compat_endpoint) — outputs were validated post-hoc (L1), not grammar-constrained
```

```text
Trace Summary:
  steps_with_trace:        1
  steps_with_trace_unique: 1
  stored_entries_total:   2
  discarded_entries_total:0
  truncated_steps:        0
  top_events:             read_ticket (1), checked_history (1)
```

With `--check-drift`, after one of the project's files was edited:

```text
Drift check (pure recompute of the last execution entry under its recorded rules):
  module /srv/shop/handlers.mjs: DIFFERS (recorded 074edb9b29c550845e841aa1cc5a50a3e3db987fcb7d0507578386c94636c5a2, current 47deda97f85b1ad782597ae27a4d52018e681f1d12faed33d081fbe507609fa4)
  manifest /srv/shop/realm.yaml: same
  tree: DIFFERS (recorded 651600beac492f14fe9677119e5a98e61490fb3f28dca090d5eae80fbb9e4f0a, current 6dec55f0ef0b606aa70ea9c0414b86d3749fe594b4efd9dfb47acfd3b37d7fa4)
  lockfile: same
```

The check reads the files and computes their hashes. It does not load or run them. For a run that used no project code, it prints `Drift check: no extension identity recorded for this run.`; for a run whose only entry is the one written when it was created, `Drift check: no execution has recorded project code yet; the run's creation entry is not compared.`

#### A try that is not on the record

Maria's parcel is lost, and the step `refund` sends her the money. Then the machine dies, before the step's result is saved. The run's record says nothing of the refund, so was Maria paid? `realm run inspect` shows what the step had done:

```text
Tries that are not on the record:
  refund, last seen 6s ago (2026-12-27T21:10:24Z): did not save its result.
    shop:lookup_parcel: answered
    shop:send_refund: answered
    shop:add_note: no answer (it may still have run)
```

The shop got the refund and answered it. The note may or may not have been added: look in the shop itself.

Every such try of the run is listed, the oldest first; at most the last five of a step are kept. The try's line ends with one of these:

| Words                                                                                          | Meaning                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<step>: working now, last seen <when>.`                                                       | A program is working on the step at this moment. The list grows as it goes.                                                                                                                                                                                          |
| `did not save its result.`                                                                     | The try was cut, or it failed.                                                                                                                                                                                                                                       |
| `an earlier try; the step finished later. Its entry shows the calls of the try that finished.` | The step has its result now. A tool that is both here and on the step's entry was called twice. One rare exception: when the program was killed in the few milliseconds between saving the result and removing its working copy, the calls here are the entry's own. |
| `it can't be told from here whether it still works.`                                           | The step is still held, and whether its program still runs cannot be read on this computer: its lease file is gone, for example.                                                                                                                                     |

A tool is listed as `no answer` when its call broke off, when its [`tool_timeout`](../workflow/agent-step-controls.md#tools-and-the-tool-limits) passed, or when the program ended while it ran. A tool that answered with an error of its own is `answered`. A try that called none says `no tool called`.

With `--verbose`, the text of the try's model requests follows, printed as a drive failure's is, so you can read what the step asked for: which order, how much. Where there is no text, one line says why:

- `Model text: not kept here. If it was recorded, it is with the step's drive failure or on the step's own entry.` The drive failed and recorded its failure, so the text is there.
- `Model text: not kept. Recording was off for this drive (--no-record-model-text).`
- `Model text: none for this try. A provider module's requests are kept once its call has ended.`

When a saved try cannot be read, one line stands in place of the list, and the rest of the run prints as usual: `Tries that are not on the record: could not be read. realm db check names the damaged row.`

Only `realm agent` and `realm listen` keep these tries. A step an MCP client works on has none.

### The entry for each step

`Evidence` has one entry for each step that ran, in the order they first ran.

| Line                                  | Printed when                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First line                            | Always                                                                                                                                                                                                                                                                                                                                                                                                                                      | The step's name, `[profile: <name>]` if it has an agent profile, `success` or `error`, how long it took, and the first 8 characters of its hash, or its type and size when the masking hid anything inside the step's output or the run's values are withheld. When the step ran with another version of the workflow than the run is on, `with copy 1` follows; when the version was not recorded for this entry and was for others, `version not recorded`. When a move has given the step a new name since, `(then named <old name>)` comes last. Those words are added after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `Input`                               | Always                                                                                                                                                                                                                                                                                                                                                                                                                                      | What the step was given. Text longer than 120 characters is cut, and ends in `…`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Resolved`                            | The step called a service                                                                                                                                                                                                                                                                                                                                                                                                                   | The parameters after `input_map` was applied.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Output`                              | Always                                                                                                                                                                                                                                                                                                                                                                                                                                      | What the step produced, cut in the same way.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Output source`                       | The entry is a bare `auto` step's (no handler, no service, no `recall`)                                                                                                                                                                                                                                                                                                                                                                     | Where its output came from: `Output source: driven_step — what the call that named the step returned`, `dependency — '<step>''s recorded output`, `run_params — the run's params` or `none — nothing to copy, so {} was recorded`; or, for an entry written before Realm recorded it, `Output source: not recorded — this entry was written before Realm recorded it`. Added after version 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Code`                                | The attempt ran code that is not Realm's own, ran Realm's catalog code in place of a built-in, found nothing registered, failed before any code was chosen, or its record of the code cannot be read; or the attempt's record does not say which code ran, its step runs a handler or an adapter, and the run's version of its workflow can be read (for a run held to none, the registered workflow, while it has the same version number) | Which code ran the attempt: the project's module with its entry file's fingerprint; the module passed by --extensions-module; code the host states came from; code a program registered, with its code text's fingerprint, or (its code text could not be read); or Realm's catalog adapter configured by the project. A project module whose files could not be hashed says so. Each ends `, in place of Realm's built-in <kind> '<name>'` when it replaced one. `Code: nothing was registered as <kind> '<name>'` and `Code: none: the attempt failed before any code was chosen` say no code ran. `Code: not recorded — …` marks an entry written before Realm recorded it, or by a store that did not keep it, and `Code: recorded in a form this version of Realm cannot read` an entry whose record of its code is in a form this Realm cannot read (a newer Realm's, or a damaged one). For a run held to no version, it can also appear under an entry of a step that ran no code, when the workflow registered now has the run's version number but is not the copy the run used, for example after its file was changed and registered again under the same number. Realm's own code that replaced nothing prints no line. A program's code is fingerprinted by its text as loaded, so a class whose code reads `import.meta.url` gets a different fingerprint in each folder it is loaded from when the loader writes the file's address into its text, as jiti does for TypeScript. The line is Realm's record of which code it chose; it is not a proof that this code ran. Added after version 0.50.0. |
| `Model`                               | `realm agent` or `realm listen` sent the agent step to a model, and its record says which                                                                                                                                                                                                                                                                                                                                                   | The model, and why that one: `(the step's own)`, `(given with --model)`, `(the workflow's default)`, `(realm.yaml's line for this step; its own is claude-haiku-5-5)` or `(given with --force-model; the step's own is claude-haiku-5-5)`. When a line of [`realm.yaml`](../deployment-manifest.md#models) or `--bind` put it in another's place, that one too: `gpt-6.1 (realm.yaml replaces the step's own claude-sonnet-4-6)`. At a name's own address, the name: `qwen3:8b at local_small`. The model that answered is under `Diagnostics`. Added after version 0.51.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `Warn`                                | The step's handler returned a warning                                                                                                                                                                                                                                                                                                                                                                                                       | The warning, whole; it is never cut. Added after version 0.47.1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `Taken by`, `Question opened through` | The attempt's entry names the program whose code ran it                                                                                                                                                                                                                                                                                                                                                                                     | The program, how its name is known, and the door, as in `In Progress`. On a step whose gate is open, has been answered or has expired, the line under its last attempt reads `Question opened through:` — the program through which the question was opened, not who answered it; earlier attempts read `Taken by:`. Added in 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `… supplied by the <role>`            | The attempt's input came from a party other than the one its step is designed for                                                                                                                                                                                                                                                                                                                                                           | Who supplied the attempt's input, as a role, at the end of its `Taken by` line — said only when it is not the step's own party (an engine step given an operator's input); an agent's answer to an agent step, and an entry that records none, add nothing. Added after version 0.47.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Trace`                               | The step recorded trace entries                                                                                                                                                                                                                                                                                                                                                                                                             | How many.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Message`                             | The answered gate had a message                                                                                                                                                                                                                                                                                                                                                                                                             | The question as the person read it, in quotes, printed before its answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Answer`                              | The step's gate was answered                                                                                                                                                                                                                                                                                                                                                                                                                | One line for each answer: the choice, who answered, and the proof of the `claim_token`. See below. Added in 0.46.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Tool calls`                          | An agent step called tools                                                                                                                                                                                                                                                                                                                                                                                                                  | One line for each call: the server, the tool and the time taken. `Tools declared, none called` if it had tools and used none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Diagnostics`                         | The step is an agent, an auto or a guard step                                                                                                                                                                                                                                                                                                                                                                                               | An estimate of the input's size, the measured prompt and output tokens if `realm agent` drove the step, each precondition with its result, and what the provider reported about its cache. Where the step's requests recorded them, also the model that answered and what Realm asked the provider to cache (added after version 0.47.0). With prices, it ends with what the step's requests cost and what caching saved or cost; see below (added after version 0.47.0). On a guard's entry, each of its conditions, whether it passed, and the value it read: `\| guard: a.ok == true → passed (true)` (added after version 0.47.1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `cache miss`                          | A request read less from the cache than the one it is compared with left there                                                                                                                                                                                                                                                                                                                                                              | One line per such request, under its cost; see below (added after version 0.48.0).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `cost`                                | An agent step's attempt recorded no usage, or recorded it in a form realm cannot read                                                                                                                                                                                                                                                                                                                                                       | Why: `not recorded — realm has no usage figures for this attempt (…)`, `not recorded — tool-calling step with no recorded usage (realm 0.48.0 or earlier recorded none)`, or `unreadable — the recorded usage is not a list`. A step that runs code prints no `cost` line. Such an attempt has no money figure; the run's `Cost:` line names it (added after version 0.47.0).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

A step that `realm agent` drove has measured numbers:

```text
  1. classify               [profile: support-lead] success   0ms   hash: 93b4b175
     Taken by: ops@server-1 (from the OS user, via agent)
     Input:  {"category":"bug","urgent":false,"reason":"A valid answer this time."}
     Output: {"category":"bug","urgent":false,"reason":"A valid answer this time."}
     Diagnostics: ~18 tokens (estimate, step input) | 412 prompt tokens (measured, first request) | 38 output tokens | no preconditions | cache: not engaged — read 0, wrote 0 (provider-reported, 1 request)
```

A step that called a tool, with `--verbose`:

```text
     Tool calls (1):
       [notes:list_directory]  7ms
         args:   {"path":"."}
         result: {"content":[{"type":"text","text":"[FILE] returns.md\n[FILE] shipping.md"}],"structuredContent":{"content":"[FILE] returns.md\n[FILE] shipping.md"}}
```

Without `--verbose`, only the `[notes:list_directory]  7ms` line is printed.

An agent step that `realm agent` drove with `--provider openai`, with `--verbose` (added after version 0.50.0). Its prompt is a template, `Classify this ticket: {{ run.params.ticket }}`, so its text up to the first value is its first 22 characters:

```text
  1. classify               success   0ms   hash: 28a2171c
     Taken by: ops@server-1 (from the OS user, via agent)
     Input:  {"category":"billing","urgent":true}
     Output: {"category":"billing","urgent":true}
     Diagnostics: ~9 tokens (estimate, step input) | 10 prompt tokens (measured, first request) | 1 output tokens | model gpt-test-1 | no preconditions | cache: not reported by the provider (1 request); asked for nothing but a cache key, a hint (the provider's own caching applies); cached head: 22 characters (marked: key)
     Model text: 1 request
       Request 1 (71cd2b73-96d1-46df-b4f4-ee5115323cf5): sent 1, 2; reply 3
         Checked against what was sent: system text matches, prompt first 22 characters match.
       Message 1 · system · 318 bytes
         You are an AI agent executing a step in a structured workflow.
         Your task is described below. Respond with a JSON object only — no markdown, no explanation.
         The JSON must conform to this schema: {"type":"object","properties":{"category":{"type":"string"},"urgent":{"type":"boolean"}},"required":["category","urgent"]}
       Message 2 · user · 64 bytes
         Classify this ticket: The customer was charged twice this month.
       Message 3 · assistant · 36 bytes
         {"category":"billing","urgent":true}
```

A part that `matches` is the part Realm sent: Realm keeps a hash of each answered request's system text, tool list and prompt, taken as it sent it (Anthropic's last request in a tool loop has none), and inspect hashes the stored text again. For a prompt built from a template, Realm hashed only its text up to the first value the run fills in, so inspect says `first <n> characters match`, or `not checked (only its empty start was hashed)` when the template starts with a value: the rest, which holds the run's values, has no hash. Replies and a tool loop's later messages have no hash either. `differs` means the text on the record is not the text that was sent. The hashes are kept on the same record, so an edit that changes both a text and its hash is not caught by this check.

A step that `realm agent` drives also names the model and what the drive asked the provider to cache. Here Anthropic was asked for 5 minutes by `realm agent`'s default, `auto`, and wrote the fixed part of the request to its cache:

```text
  1. classify               [profile: support-lead] success   0ms   hash: b92a7fe0
     Taken by: ops@server-1 (from the OS user, via agent)
     Input:  {"category":"billing","urgent":true,"reason":"The customer was charged twice this month."}
     Output: {"category":"billing","urgent":true,"reason":"The customer was charged twice this month."}
     Diagnostics: ~23 tokens (estimate, step input) | 1840 prompt tokens (measured, first request) | 38 output tokens | model claude-sonnet-5-5 | no preconditions | cache: read 0, wrote 1800 (included in the prompt; provider-reported, 1 request); asked for 5 minutes (the provider's default lifetime; realm agent's default; auto: Realm found no earlier request of this step from the last 7 days)
```

`model` names the model the provider's answer named; `models a, b (the requests used different models)` when the requests differ. After the cache figures, `asked for` says what Realm asked for and who chose it: `asked for 1 hour (sent as 1 hour; stated on realm agent)` for `--prompt-cache long`, `asked for no caching (stated on realm agent)` for `--prompt-cache off`, and `asked for nothing (the provider's own caching, if any, applies)` for a provider Realm asks for no caching; with `cache_key_sent`, Realm also sent a cache key, and the words are `asked for nothing but a cache key, a hint (the provider's own caching applies)` (added after version 0.48.0). On OpenAI GPT-5.6 and later at OpenAI's own address, a step without tools reads `asked for 30 minutes (sent as 30 minutes; …)` under every setting but `off`, or `asked for no caching (…)` when `auto` chose no caching (added after version 0.48.0). With `auto`, the brackets end with what it chose by and, after measured gaps, where its prices came from: `asked for 1 hour (sent as 1 hour; realm listen's default; auto: the last 2 gaps between this step's runs were about 7 minutes and 12 minutes; priced from your price file)`, and, when it chose off, `asked for no caching (realm listen's default; auto: the last gap between this step's runs was about 2 hours; priced from your price file)` (added after version 0.48.0). It adds `70 of the tokens written were kept for 5 minutes, not the 1 hour asked` when the provider kept a write for another lifetime than the one asked, and says what can cause it when a lifetime was asked and nothing was written or read. A step whose attempts asked differently shows each attempt's own words on its `attempt i/n` line. When only some of a step's requests recorded what was asked, the `asked for` words end with how many did: `asked for 5 minutes (…) (recorded by 2 of 3 requests)`. On Anthropic, a step that used up its tool calls shows this, because its last request is sent with no cache marker and records no ask. The `usage` line under a drive failure adds the same after its cache figures. A step recorded by version 0.47.0 or earlier prints none of these, as above. Added after version 0.47.0.

With prices, the `Diagnostics` line ends with what the step's requests cost, and the run has a `Cost:` line after `Phase:`. Here the project's `realm.yaml` names an [economics file](../cache-economics.md) holding the list rates for `claude-sonnet-5-5`. The step's first request wrote 1800 tokens to the cache and the second read them. The run record was written for these docs; no model was called:

```text
Phase: completed  ✓
Cost: $0.00575 (your economics file; current price; 2 of 2 requests priced); caching saved $0.00252
Sealed by: complete
```

```text
  1. classify               [profile: support-lead] success   2000ms   hash: c3a91e0d
     Taken by: ops@server-1 (from the OS user, via agent)
     Input:  {"ticket":"The customer was charged twice this month."}
     Output: {"category":"billing","urgent":true}
     Diagnostics: ~23 tokens (estimate, step input) | 3740 prompt tokens (measured, totals across 2 requests) | 79 output tokens (totals across 2 requests) | model claude-sonnet-5-5 | no preconditions | cache: read 1800, wrote 1800 (included in the prompt; provider-reported, totals across 2 requests); asked for 5 minutes (the provider's default lifetime; realm agent's default; auto: Realm found no earlier request of this step from the last 7 days) | $0.00575 (your economics file; current price); caching saved $0.00252
```

The figure has three significant figures below $1, with zeros at the end dropped, and two decimals from $1; a figure that is exactly zero is `$0`. In brackets: where the prices came from (`your economics file`, or `genai-prices <version>` for the price list), and whether they are the prices at the call's date or the model's one `current price`. When several sources priced the requests, the brackets start with `prices from: your economics file (2), genai-prices 0.1.12 (1)` in place of the one source's name; the rest follows as for one source. `priced as anthropic's claude-sonnet-5-5` follows when the prices are those of another name than the one recorded. A figure from the list adds `list price, your endpoint may bill differently` when the request went to an endpoint other than the provider's own. `caching saved $…` or `caching cost $… more` compares the figure with the same requests priced as if nothing had been cached. When a request cannot be priced, the figure starts with `≥`, is rounded down, and says how many were priced and why the others were not: `≥ $0.00496 (your economics file; current price; 1 of 2 requests priced; 1 not priced: your economics file has no 'cache_read' rate for 'claude-sonnet-5-5')`. When none was priced: `not priced (<why>)`. The same follows the cost figures on each `attempt i/n` line and on the `usage` line under a drive failure, and a step with more than one attempt adds the total to its first line: ` — $0.123 across 3 attempts (your economics file)` (`≥` when one of its attempts has no usage figures). When a request went to an endpoint other than the provider's own, the clause that says nothing was written or read also adds `, or the endpoint dropped the request to cache`. When the endpoint's refusal of the cache fields was recorded, that clause is not printed, and the step's cache line says instead `the endpoint refused the cache fields (400); sent without them for the rest of the drive — to stop sending them: --prompt-cache off` (added after version 0.48.0), as in `cache: not engaged — read 0, wrote 0 (provider-reported, 1 request); asked for 5 minutes (the provider's default lifetime; realm agent's default); the endpoint refused the cache fields (400); sent without them for the rest of the drive — to stop sending them: --prompt-cache off`. A step recorded by version 0.47.0 or earlier names no model, so it prints no figure. Added after version 0.47.0.

A request that read less from the cache than the request it is compared with left there gets a line of its own under its cost, under each `attempt i/n` line too and under a failed drive's `usage` line (added after version 0.48.0). On Anthropic any shortfall counts. On other providers it must read under 95% of that and at least 2000 tokens less. After the dash the line gives a sentence: the first difference the record holds between the two requests and what could have made it, or that the entry possibly expired (the pause was longer than its lifetime), or that the record cannot compare what the two requests sent, or that nothing the cache covers differs on the record. It is never a proven cause. When a request asked Anthropic to compare it with the request before it in the same call and Anthropic answered, the line adds what Anthropic said (added after version 0.48.0). A call's first request has no such comparison, so its line never does. For example: `cache miss: request 5 of 6 read 0 of 7181 expected tokens — possibly expired: it started 7 minutes after request 4, longer than the 5 minutes the provider granted; this miss cost about $0.0172 more than a full read (your economics file)`. The last clause appears only when your economics file prices the request. A step's first request in a drive is compared with the same step's request in an earlier run of the workflow when its own run holds none, and the line then says `an earlier run's request` (added after version 0.48.0). An earlier run is not used for a tool step's first request, or for a request OpenAI caches by its own rules: what those cache holds that run's own input, so a new input always reads less.

When `realm run reclaim` freed a step, the step's history has a line of its own under its name, `Reclaimed at <time>: its claim was removed so the step could run again.`, which is not an attempt: the attempts are counted without it, and the step's output and cost are its attempts' own. A step whose only entry is a reclaim shows its name and that line. Added after version 0.50.0, which listed the reclaim as an attempt. A step [`realm agent`](realm-agent.md) took back automatically, because no program held its claim's lease, has the line `Taken back at <time> by <program> from <program>: no program held the claim's lease when it was checked, so its claim was removed and the step could run again.` in the same place, which is not an attempt either: the first program is the drive that took it back, the second the one whose claim it was, and a program whose name was not recorded is left out with its `by` or `from` (added after version 0.50.0).

A step that ran more than once has one line for each attempt. `Input`, `Output` and `Diagnostics` are those of the last attempt:

```text
  1. fetch
     (attempt 1/2)  error   1001ms   hash: 44136fa3
       Code: the project's ./registry.mjs (entry file sha256 3c9e5a1f7b20)
       Taken by: ops@server-1 (from the OS user, via mcp-stdio)
     (attempt 2/2)  success   0ms   hash: e715712f
       Code: the project's ./registry.mjs (entry file sha256 3c9e5a1f7b20)
       Taken by: ops@server-1 (from the OS user, via mcp-stdio)
     Input:  {"sleep_ms":1500,"sleep_calls":1}
     Output: {"ok":true,"calls":2}
     Diagnostics (attempt 2/2): ~9 tokens (estimate, step input) | no preconditions
```

A step that took its default answer after its model request failed (`on_model_failure: default`) ends with two attempts: the failed request, with its failure's line under its row (as on the `Failed:` line, without the step's name and the attempt), and then the default answer, which has no cost line. Its `Trace:` line is the failed request's. Added after version 0.50.0.

A step with a gate prints, for each answer, the question as the person read it (when the gate has a message) and then the answer on one line. Nothing else from the answer's entry is printed: the choice is on the `Answer:` line, and the step's output, when there is one, is the `Output:` line above it.

```text
     Message:  "Approve the refund?"
     Answer: approve · answered by "alice" (as stated) · through a terminal (realm run respond) (as its door declared), recorded by respond, running as ops@server-1 (from the OS user) · given at 2026-11-12T10:02:14Z · no claim token passed (a token is passed only from the conversation that opened the question — by Realm's MCP answer tool, or by the form sent by the call that opened it — or by a program that calls the library with it)
```

The answerer is the name the caller gave with `realm run respond --by` or `responded_by`, which Realm does not check. It is shown in double quotes, with a `"` or `\` inside it written `\"` or `\\`, so it can never close its quotes (added after version 0.49.0). Without one it reads the account the answer's channel reported, when the record holds one: `answered by U0ALICE (as Slack reports it)` for a Slack answer, `(as its channel reports it)` for another route; Realm does not check it either. With both, the name comes first: `answered by "Ana" (as stated), U0ALICE (as Slack reports it)`. With neither it reads `(not stated)` (the account was added after version 0.49.0). A recorded account that cannot be printed reads as a name that cannot be printed does, with no label. A recorded name that cannot be printed reads `a recorded name that cannot be printed (control characters, or not a name with its source)`. A name longer than 200 characters is shown cut at 200 characters, ending in `…[truncated]`.

Then the line says how the answer arrived, as its door declared it — `through the user's app, as a form`, `through Realm's MCP answer tool` or `through a terminal (realm run respond)`, each followed by `(as its door declared)` — and the program that recorded it: its channel, the name it runs as, and how that name is known. For an answer sent with one of `realm serve`'s named keys it reads `recorded by mcp-http, for <name> (from the server's key)`: the key's name, which is not what the server runs as (added after version 0.50.0). Then `given at <time>`: when the answer was given, in UTC to the second (added after version 0.49.0). An answer from a program that declared no route reads `through a route its program did not declare`; one from a program that did not name itself reads `as recorded by a program that did not name itself`; an answer recorded by an earlier version, or with no route, reads `how it arrived was not recorded`. When the server's transport authenticated someone, the line adds `authenticated by API key <id>`, `through realm serve's shared token, which names no one`, or `with authentication turned off (dev mode)`; when the app was asked to have the person approve the call, `client prompt requested (anthropic/requiresUserInteraction); Realm cannot tell whether anyone approved`. The route, the program, the transport and the `token:` label were added after version 0.47.0, which labelled the last part `proof:`. See [Gate answers over MCP](../mcp/gate-answers.md).

The token part is one of these:

| It reads                                                                                                                                                                                                                      | When                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `the claim token matched the reply that opened this question`                                                                                                                                                                 | The caller passed back the question's token.           |
| `no claim token passed (a token is passed only from the conversation that opened the question — by Realm's MCP answer tool, or by the form sent by the call that opened it — or by a program that calls the library with it)` | No token was passed, over either door.                 |
| `the claim token passed is not this question's`                                                                                                                                                                               | A token was passed and it is not this question's.      |
| `the claim token could not be checked — no claim on this record` / `— the claim has no token` / `— this store keeps no claims`                                                                                                | There was nothing to check it against.                 |
| `the claim token could not be checked — already settled by an earlier answer` / `— already settled by its expiry`                                                                                                             | The question was settled before this call.             |
| `no claim token recorded`                                                                                                                                                                                                     | The answer was written before the proof was recorded.  |
| `the claim token proof recorded cannot be read`                                                                                                                                                                               | The record holds a proof that is not one of the above. |

The token never decides whether the answer was recorded. See [The claim token](../mcp/tools.md#the-claim-token).

An answer the gate's expiry wrote with its default choice reads `Answer: hold · settled by the gate's expiry (no answer in time)`, with no answerer, route or token part: no answer came before the time was up, or one came after it and was not recorded. An `on_expiry: abort` expiry answers nothing: the step has no `Answer:` line, the expiry's entry prints no lines, and the step is listed under `Skipped:` as `gate_expired`. The run's `Cause:` line says the gate expired and the run aborted.

After the record comes one `Disclosure:` line (added after version 0.47.1). It counts what this command hid while it printed the record. On your terminal Realm hides only the secrets a deployment manifest declares, so the line says so and names each secret it hid:

```text
Disclosure: declared values resolved; environment values and values after a credential's name are shown on this terminal; hidden 1 declared: declared:SHOP_TOKEN; 0 not checked; 0 too short to hide.
```

Sent to a file or a pipe, the output is a log: environment values and the value after a credential's name are hidden too, and the line counts by kind, without names:

```text
Disclosure: declared values resolved; environment swept; hidden 1 declared, 1 environment, 0 by pattern; 0 not checked; 0 too short to hide.
```

`declared values` reads `resolved`, `resolved (no manifest)`, `partial (manifest changed)`, `unknown (load failed)` or `unknown (no manifest)`, as for [`export`](#export). When the record shows a gate's question, the line ends `; question: declared tier only`: a question hides only the declared secrets, except a failure's message the question reads through `$settlement.<step>.message`, in which every secret Realm knows of was hidden when the question opened; when a `realm` command other than `realm mcp` and `realm serve` opened the question, your home folder and user name were not among them (added after version 0.50.0). Under `--accept-partial-disclosure`, where the values would have been withheld, `inspect` prints `Values shown on --accept-partial-disclosure (…)` first and, when the record shows a gate's question, the line ends `; question: shown with what is known (--accept-partial-disclosure)`.

When the run's workflow copy cannot be read, `inspect` reads the deployment manifest the run's record names. When Realm still cannot read the run's declared secrets, because that manifest cannot be read, or changed or is gone since the run recorded it, `inspect` withholds the run's values: the first line says why and names the flag, each stored value prints as its type and size, the question prints as `Question: withheld (declared values could not be read — pass --accept-partial-disclosure)` (or `declared values changed`), and the `Disclosure:` line ends `; values withheld: <n> shown as their type and size`. When it printed none as its type and size, the line ends `; values withheld (none to show)`. Ids, step names, the phase, the health findings and the commands it prints still show. With `--accept-partial-disclosure`, the values print masked with what is known. A hash of a value the masking hid, or shaped, is shown as its type and size with it (a short value's digest would confirm a guess); where values print whole, so do their hashes. Added after version 0.47.1.

```text
Values withheld (declared values could not be read): Realm does not know every declared secret of this run, so each stored value prints as its type and size, and a question is not shown. Pass --accept-partial-disclosure to print them masked with what is known.
```

**Exit code:** 0, or 1 if the run is not in the store.

## `attempts`

```text
realm run attempts <run-id> [--json] [--accept-partial-disclosure]
```

Lists the answers to agent steps that Realm refused because they did not fit the step's schema. A run recorded by an earlier version may also list a refused call that named an engine step. Realm keeps the shape of each refused answer and not its values.

| Flag                          | What it does                                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--json`                      | Prints the full records as a JSON object.                                                                                           |
| `--accept-partial-disclosure` | Prints the problems when Realm cannot read every declared secret of the run, masked with what is known. Added after version 0.47.1. |

```bash
realm run attempts 419c3c51-c4e7-4066-970f-8f877844709a
```

```text
Failed attempts for run 419c3c51-c4e7-4066-970f-8f877844709a (1):

2026-10-01T22:52:32.649Z  classify  VALIDATION_INPUT_SCHEMA  2 key(s)  3 problems
    - (root): must have required property 'reason' [required] (missing property: 'reason')
    - /category: must be equal to one of the allowed values [enum]
    - /confidence: must be <= 1 [maximum]
```

`attempts` reads the run's declared secrets as `inspect` does. When it cannot read them — or cannot read the run's record — and it has attempts to show, it says so on standard error and prints each problem as its type and size; with `--accept-partial-disclosure` it prints them masked with what is known and says so. Added after version 0.47.1.

Each answer's first line holds the time, the step, the error code, how many fields the answer had, and how many problems it had. Below it come every rule it broke, up to 10, each with the field that broke it, and `and N more` when it broke more. An answer recorded by version 0.47.0 or earlier holds only the first problem that version found, so its count is a floor: `≥1 problem` (an `anyOf` miss may read `≥3 problems`).

With `--json`:

```json
{
  "records": [
    {
      "run_id": "419c3c51-c4e7-4066-970f-8f877844709a",
      "workflow_id": "triage",
      "step_id": "classify",
      "ts": "2026-10-01T22:52:32.649Z",
      "error_code": "VALIDATION_INPUT_SCHEMA",
      "validation_error_summary": [
        {
          "instancePath": "",
          "schemaPath": "#/required",
          "keyword": "required",
          "message": "must have required property 'reason'",
          "missing_property": "reason"
        },
        {
          "instancePath": "/category",
          "schemaPath": "#/properties/category/enum",
          "keyword": "enum",
          "message": "must be equal to one of the allowed values"
        },
        {
          "instancePath": "/confidence",
          "schemaPath": "#/properties/confidence/maximum",
          "keyword": "maximum",
          "message": "must be <= 1"
        }
      ],
      "submitted_key_count": 2,
      "submitted_keys": ["category", "confidence"],
      "submitted_bytes": 36,
      "trace_entry_count": 0,
      "error_count": 3
    }
  ],
  "capped": false
}
```

`capped` is `true` when the run had so many refused answers that Realm stopped recording them.

A run with none, and an ID that is not in the store, both get the same line:

```text
No failed attempts recorded for run 2b2fd502-f418-4b67-838d-6838b8dd4fa1.
```

**Exit code:** 0.

## `diff`

```text
realm run diff <run-id-a> <run-id-b> [--accept-partial-disclosure]
realm run diff <replay-id-a> <replay-id-b>
```

Compares two runs step by step. Its one flag is `--accept-partial-disclosure`: `diff` reads each run's declared secrets as `inspect` does, and while it cannot read them all, the first line says so and the hashes print as their type and size unless the flag is given.

| Flag                          | What it does                                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `--accept-partial-disclosure` | Prints the outputs' hashes when Realm cannot read every declared secret of either run, masked with what is known. Added after version 0.47.1. |

```bash
realm run diff 419c3c51-c4e7-4066-970f-8f877844709a fd894510-2017-4018-8087-1b1f357b6dfd
```

```text
Diff: 419c3c51-c4e7-4066-970f-8f877844709a  vs  fd894510-2017-4018-8087-1b1f357b6dfd
Workflow: triage

Step                   A status     B status   A hash     B hash     Δ ms
─────────────────────  ─────────  ─────────  ─────────  ─────────  ─────────
classify               success    ≠ success    09a1b61c   fa915a2f   0
draft                  success    ≠ success    626ebbef   0296aa12   0
send                   success      missing    3144c559   —          —
```

| Column                 | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `A status`, `B status` | `success`, `error`, or `skipped` (a handler that stopped the step) for the step in each run, or `missing` if the run has no entry for it (the step did not run, or was skipped by its `when` or its trigger rule). A step with a question reads `success` once its question is put — answered, settled or ended by its expiry, or still open; the mark compares its answer.                                                                                                                                                    |
| Between them           | `=` if the step has the same status and the same output in both runs (the same fields and values, the fields in any order, a list's items in the same order) and, for a step that failed, the same error message, and for a step with a question, the same last answer — the same choice, both answered or both settled by the gate's expiry (who answered is not compared), or, with no answer, both still open or both ended by an `on_expiry: abort` expiry — `≠` if not, and blank if the step is missing from either run. |
| `A hash`, `B hash`     | The first 8 characters of the hash of the step's output as recorded. The same output with its fields in another order can have a different hash, so the mark between the status columns, not the hashes, compares the outputs. Equal hashes can also sit beside `≠`, when only the error message or the answer differs: a failed step's output is `{}`. A hash is shown as its type and size while the run's declared secrets cannot all be read, or when the masking hid anything inside that output (as `inspect` does).     |
| `Δ ms`                 | The step's duration in B minus its duration in A.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The status, the output and the error message come from each step's last entry other than the entries its question's answers or its expiry wrote; the answer comes from those entries, and a question an `on_expiry: abort` expiry ended is read from the run's record of skipped steps.

Under the table, after an empty line, `diff` says where the code the two runs ran differs (added after version 0.50.0). It compares each step's last entry that some code could have made, and prints nothing for a step whose code is the same, that ran no code, or whose record shows neither. In table order:

```text
Step 'quote_check' ran different code.
  A: the project's ./ext/quotes.mjs (entry file sha256 0123456789ab), in place of Realm's built-in handler 'check_quotes'
  B: Realm's own handler 'check_quotes'
Step 'quote_check' ran different code: handler 'check_quotes' in A, handler 'check_strict' in B.
Step 'quote_check' ran the same module (entry file sha256 0123456789ab), but another file in its folder differs.
The project's lockfile differs between A and B, so its packages may differ.
Code not compared for 'quote_check', 'ship': the record of run A does not say which code ran (Realm records it since 0.51.0).
Code not compared for 'quote_check': the record of run A is in a form this version of Realm cannot read.
Code not compared for 'quote_check': the files of run A's code could not be read when it ran.
```

The second form, for a handler or adapter of another name or kind, is followed by the same `A:` and `B:` lines. The lockfile line reads `The project's lockfile was not compared: it could not be read for run A.` when a run recorded that it could not be read, and no lockfile line is printed for a run that recorded none. These lines cannot see a file that a module imports from outside its own folder, and they say nothing for two runs that both lack the record when Realm has no copy of their workflow. They name no file that changed inside a folder, and they do not compare Realm's version. The table and its marks are unchanged.

If the two runs are of different workflows, a warning is printed first, and the comparison is still made: `Warning: runs are from different workflows (w3 vs ex-default)`.

Given two replay IDs, which begin with `rpl_`, `diff` compares two saved replays:

```text
Replay diff: rpl_26bfbaf4-2069-422d-853d-616e900f3fce  vs  rpl_928fd9ef-ba28-4d5b-b3f7-33aebe8e99a1
Origin runs: 419c3c51-c4e7-4066-970f-8f877844709a  vs  419c3c51-c4e7-4066-970f-8f877844709a
Overrides A: classify.confidence=0.5
Overrides B: classify.confidence=0.95
Overrides B: classify.category=bug

Step                   Replay A                               Replay B                               Diff?
─────────────────────  ─────────────────────────────────────  ─────────────────────────────────────  ─────
classify               none                                   none                                   =
draft                  PASS → BLOCKED                         PASS → PASS                            ≠
send                   none                                   none                                   =
```

**Exit code:** 0, or 1 if an ID is not in the store, or if one ID is a run and the other a replay:

```text
Error: cannot diff a run against a replay. Provide two run IDs or two replay IDs.
```

## `replay`

```text
realm run replay <run-id> [--with <step>.<field>=<value> ...] [--save]
```

Takes the outputs the run's steps recorded, changes the ones you name, and checks every step's `preconditions` against the result. It runs no step and changes no run.

| Flag                            | What it does                                                          |
| ------------------------------- | --------------------------------------------------------------------- |
| `--with <step>.<field>=<value>` | Replaces one field of one step's output. Can be given more than once. |
| `--save`                        | Stores the result in the Realm home's store and prints its ID.        |

A value of `true` or `false` is read as a boolean, a number as a number, and anything else as text. `<field>` can be a path with dots, such as `result.score`.

```bash
realm run replay 419c3c51-c4e7-4066-970f-8f877844709a --with classify.confidence=0.5 --save
```

```text
Replay of 419c3c51-c4e7-4066-970f-8f877844709a
Override: classify.confidence = 0.5

Step                   Preconditions (original → replay)      Changed?
─────────────────────  ─────────────────────────────────────  ────────
classify               none                                   no
draft                  PASS → BLOCKED                         YES ⚠
send                   none                                   no

Saved replay: rpl_26bfbaf4-2069-422d-853d-616e900f3fce
```

| Column          | Holds                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Preconditions` | `none` for a step without preconditions. Otherwise the result with the recorded outputs, then with the changed ones. |
| `Changed?`      | `YES ⚠` if the two results differ.                                                                                   |

For a run that has not ended, a warning comes first: `Warning: run <id> is not in a terminal state. Partial replay.`

**Exit code:** 0, or 1 if the run is not in the store or a `--with` value is malformed:

```text
Invalid override 'classify': missing '='
Invalid override 'confidence=1': missing '.'
```

## `export`

```text
realm run export <run-id> [--out <path>] [--accept-partial-disclosure]
```

Writes one JSON file with the run's record, its refused answers, its trace entries and what its cut tries had done (added after version 0.51.0). The file is masked: the run's declared secrets, the values of the environment it runs in and the text after a credential's name are written as `[REDACTED]` (added after version 0.47.1; see [the export file](../run-record-and-export.md#the-export-bundle)).

| Flag                          | Default                 | What it does                                                                                                                                                                     |
| ----------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--out <path>`                | `./<run-id>.realm.json` | The file to write. If `<path>` is an existing folder, the file is `<run-id>.realm.json` in it.                                                                                   |
| `--accept-partial-disclosure` | Off                     | Writes the file even when Realm does not know all of the run's declared secrets. It is masked with what is known, and the last line names the state. Added after version 0.47.1. |

`--out` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.

```bash
realm run export 419c3c51-c4e7-4066-970f-8f877844709a --out ./exports
```

```text
Exported run '419c3c51-c4e7-4066-970f-8f877844709a' to '/srv/shop/exports/419c3c51-c4e7-4066-970f-8f877844709a.realm.json' (4.3 KB).
  phase: completed, attempts: 1, WAL steps: 0, sealed artifacts: 0
  masked in the file: declared secrets resolved; environment swept; hidden 0 declared, 0 environment, 0 by pattern; 0 too short to hide
```

The second line gives:

| Part               | Holds                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `phase`            | The run's phase.                                                                                             |
| `attempts`         | How many refused answers the file holds.                                                                     |
| `WAL steps`        | How many steps have trace entries that were sent with `append_trace` and whose step has not yet been called. |
| `sealed artifacts` | How many sets of trace entries Realm set aside when a step was taken over from another caller.               |

The third line is about the file: what its masking knew, how many values it hid, by kind, and how many declared secrets are too short to hide (under 4 characters). Piped or redirected, the first line is masked as any printed line is, so it can hide a value the third line does not count. When the file holds a gate's question, the third line says `question: declared tier only`: a question hides only the declared secrets, except a failure's message the question reads through `$settlement.<step>.message`, in which every secret Realm knows of was hidden when the question opened; when a `realm` command other than `realm mcp` and `realm serve` opened the question, your home folder and user name were not among them (added after version 0.50.0). When `--accept-partial-disclosure` wrote a run that `export` refuses without it, the line ends `; written on --accept-partial-disclosure (refused without it)`; where the run's manifest changed or could not be read, the question's clause before it reads `question: shown with what is known` instead, and the file's own `disclosure` keeps `question: declared_only`. It was added after version 0.47.1; its opening, its question clause and its last clause changed after version 0.48.0.

When Realm does not know all of the run's declared secrets, `export` writes nothing and says why:

| Case                                                  | Message ends                                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| The run's deployment manifest changed, or is gone     | `— its deployment manifest changed since the run recorded it, or is gone. …`  |
| The manifest, or a secret it names, could not be read | `— its deployment manifest or a secret it names could not be read (<why>). …` |
| The run has no project                                | `— the run has no project (its workflow copy records no deployment root). …`  |

Each starts `Refusing to export run '<run-id>': Realm does not know all of its declared secrets` and ends `A bundle written now could hold a secret the masking cannot recognise. Restore the manifest the run used, or pass --accept-partial-disclosure to write it masked with what is known; the last line it prints then names the state.` For a run with no project, the end reads `The run has no manifest to restore, so pass --accept-partial-disclosure to write it masked with what is known; the last line it prints then names the state.` For a run whose workflow copy cannot be read and whose record names no manifest, it reads `Repair the run's workflow copy first (realm run inspect <run-id> names the repair), or pass --accept-partial-disclosure to write it masked with what is known; the last line it prints then names the state.`

A run that has not ended can be exported. A warning comes first:

```text
⚠ best-effort snapshot: run 'fd894510-2017-4018-8087-1b1f357b6dfd' is still gate_waiting; its artifacts are read at slightly different instants and may be mid-flight
```

`export` does not replace a file:

```text
Refusing to overwrite existing file '/srv/shop/419c3c51-c4e7-4066-970f-8f877844709a.realm.json'. Choose a different --out.
```

See [The run record and export file](../run-record-and-export.md) for the fields of the file.

**Exit code:** 0 if the file was written and is complete. 1 if the run is not in the store, if the file exists, if Realm does not know all of the run's declared secrets and `--accept-partial-disclosure` was not given, or if part of the run's data could not be read; in the last case the file is still written, and the output names what is missing.

## See also

- [Operate runs](../../guides/operate-runs.md)
- [`realm run`: commands that act](realm-run-acting.md)
- [Run state and health findings](../mcp/run-state-and-health.md)
- [Evidence](../../concepts/evidence.md)
