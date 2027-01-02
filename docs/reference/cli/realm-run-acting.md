# `realm run`: commands that act

<!-- description: Reference for the realm run subcommands that change a run or the store: their arguments, flags, output and exit codes. -->

`realm run` has seventeen subcommands. This page covers the eleven that change a run or the store. The six that only read are in [`realm run`: commands that read](realm-run-reading.md). Every output shown came from a run of the command.

| Subcommand            | What it does                                                   | Acts when                   |
| --------------------- | -------------------------------------------------------------- | --------------------------- |
| [`respond`](#respond) | Answers a gate.                                                | Always                      |
| [`advance`](#advance) | Runs what a run owes the engine, with no model.                | Always                      |
| [`resume`](#resume)   | Makes a failed step runnable again.                            | Always                      |
| [`move`](#move)       | Brings an open run to the newest version of its workflow.      | Only with `--force`         |
| [`abandon`](#abandon) | Ends an open run.                                              | Always                      |
| [`cleanup`](#cleanup) | Abandons every open run that has been idle for a given time.   | Unless `--dry-run` is given |
| [`reclaim`](#reclaim) | Frees a step that was started and never finished.              | Only with `--force`         |
| [`drain`](#drain)     | Runs the cleanup steps a finished run still owes.              | Only with `--force`         |
| [`purge`](#purge)     | Deletes finished runs.                                         | Only with `--force`         |
| [`migrate`](#migrate) | Records the ending of runs that were written by old versions.  | Only with `--force`         |
| [`import`](#import)   | Brings run records and exports from JSON files into the store. | Always                      |

A duration is a whole number followed by `d`, `h` or `m`: `30d`, `6h`, `10m`. A run ID that is not in the store gets `Run not found: <id>` and exit code 1.

When the `@sensigo/realm` the workflow's code imports is not the version the command runs, the command prints [`REALM_RELEASE_LINE_MISMATCH`](../workflow/loader-diagnostics.md#warning-codes) to stderr once per copy and goes on. This was added in 0.46.0.

## `respond`

```text
realm run respond <run-id> --gate <gate-id> --choice <choice> [--by <name>] [--project <dir>] [--extensions-module <path>]
```

Answers the gate a run is waiting at. `realm run inspect <run-id>` prints the gate's ID and its choices.

| Flag                         | Required | What it does                                                                                                                                                                                                                                                                                      |
| ---------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--gate <gate-id>`           | Yes      | The ID of the open gate.                                                                                                                                                                                                                                                                          |
| `--choice <choice>`          | Yes      | One of the gate's choices.                                                                                                                                                                                                                                                                        |
| `--by <name>`                | No       | Who made the choice, as you state it. Recorded with the answer, not checked, and shown with it: to anyone whose later answer is not recorded, and in Slack when the question closes. At most 200 characters, no control characters. Added in 0.46.0.                                              |
| `--project <dir>`            | No       | Used only for a workflow registered without a project folder (made by an agent or from a string): the folder whose `realm.yaml` and code it loads. Default: the current folder. A workflow registered from a folder loads its code from there, and `--project` is not used (the command says so). |
| `--extensions-module <path>` | No       | Loads this code file in place of the files named by the workflow's `extensions`.                                                                                                                                                                                                                  |

`--by` and `--project` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.

```bash
realm run respond 3ebc1158-1d29-41b5-9ca5-df054a681b58 --gate 0d499c26-a6b4-406f-ae29-6d6ef5c75fcb --choice approve
```

```text
Responded: 3ebc1158-1d29-41b5-9ca5-df054a681b58 | choice 'approve' | new state 'running'
```

`new state` is the run's phase after the answer: `running` if steps remain, `completed` if the gate's step was the last.

When the answer leaves `auto` steps that only the engine can run, one more line names them and the command that runs them (`runs it` for one step, `runs them until a step opens a question, fails or ends the run` for more: see [`advance`](#advance)), where that command loads the steps' project code from (the workflow's own project folder, whatever folder the shell is in; for a workflow made without one, the folder it runs in or its `--project`), and that the environment is that shell's. Added after version 0.46.0:

```text
Responded: b178179a-998d-457e-85e6-6d38439d0585 | choice 'approve' | new state 'running'
Owed to the engine: 'process', 'notify' — realm run advance b178179a-998d-457e-85e6-6d38439d0585 runs them until a step opens a question, fails or ends the run, with the project code under /home/me/project, in the environment of the shell it runs in.
If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; the line above is for when none is.
```

When the workflow's own project folder holds no project code (no `realm.yaml`, no extension module), the line says `with no project code (nothing to load under <folder>)` instead. When `--project` is given for a workflow that has its own project folder, the first line says it was not used: `--project <dir> was not used: workflow '<id>' has its own project, <folder>, and its code is loaded from there.`, or, when that folder holds no project code, `… has its own project, <folder> (no project code there).` Both added after version 0.46.0. With `--extensions-module`, that folder's extension modules are not loaded, and the line ends `…, and its realm.yaml is loaded from there.`, or `… <folder> (no realm.yaml there).` when it has none.

When the answer leaves an agent step ready, the line says so in the words `realm run advance` uses, with the command that drives it. Added after version 0.46.0:

```text
Responded: 4168cf62-7ae2-4ed9-a688-e149ccbe06a6 | choice 'approve' | new state 'running'
An agent step is ready: 'finish' — drive it with realm agent --run-id 4168cf62-7ae2-4ed9-a688-e149ccbe06a6 --provider <provider> --model <model>
If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; the line above is for when none is.
```

After the lines that name a command — `Owed to the engine: …`, `An agent step is ready: …` — one more line says that a `realm workflow run` or `realm agent` still waiting on the run goes on by itself (`the lines above are` when there are two): the run's record does not show whether one is waiting, so the line holds either way. Added after version 0.46.0.

When the answer leaves nothing that can run from here — no agent step ready, no owed step that can run, only `auto` steps that cannot run — each such step is named, then the way out. Added after version 0.46.0. A step refused for its input that builds no input from an `input_map`, like `compute` here, gets one more line: an operator supplies its input, checked against its `input_schema`, and no `realm` command does (added after version 0.47.0):

```text
Responded: 77772f0c-a80d-49d3-b665-4ac186186fd1 | choice 'approve' | new state 'running'
'compute' cannot run (input_schema): Invalid input for step 'compute': the input must have required property 'n'.
'compute' takes its input from an operator, checked against its input_schema; no realm command supplies it.
Run 77772f0c-a80d-49d3-b665-4ac186186fd1 stays open (phase 'running'): for 'compute', the engine gives it no input, so correct its input_schema and register the workflow again; then, after a fix, realm run move 77772f0c-a80d-49d3-b665-4ac186186fd1 --force and realm run advance 77772f0c-a80d-49d3-b665-4ac186186fd1 — or end it: realm run abandon 77772f0c-a80d-49d3-b665-4ac186186fd1
```

A step that needs a handler or adapter this program lacks ends with its own way out (`— load the missing extension, or run the step on a runner that has it.`), and when no step is refused before its claim the last line is `To end the run instead: realm run abandon <id>`

A run that keeps [its own copy of the project's code](../project-extensions.md#which-code-a-run-runs) gets the handler only by a move. For it, `respond` and `advance` say (added after version 0.51.0):

```text
'pay' cannot run here (capability): handler 'bank' is not registered here.
If realm.yaml doesn't have 'bank' yet: add it, then realm run move b18c94e5-ecb6-485d-a869-f55fc9069dd4 --force and realm run advance b18c94e5-ecb6-485d-a869-f55fc9069dd4
If the workflow names the wrong handler: correct it, register it again, then realm run move b18c94e5-ecb6-485d-a869-f55fc9069dd4 --force and realm run advance b18c94e5-ecb6-485d-a869-f55fc9069dd4
```

When the answer leaves nothing to name but a step in flight in another program, the line is that step's held line, in the words `realm run advance` uses (see [`advance`](#advance)). Added after version 0.46.0; the held line by its claim's state after version 0.50.0:

```text
Responded: 5c1e8a42-3f0b-4d7e-9a61-2b8f0c4d7e13 | choice 'approve' | new state 'running'
'pack' is held; wait for it. Its deadline is ahead (2026-10-04T23:32:05.120Z); if its program is still running, the step runs twice. It is not declared idempotent, so running it again may repeat its effects. To free it anyway, run: realm run reclaim 5c1e8a42-3f0b-4d7e-9a61-2b8f0c4d7e13 --step pack --claimed-at 2026-10-04T22:31:05.120Z --force
```

`respond` records the answer. Without `--by` the answer names nobody, and `realm run inspect` shows `(not stated)`. With `--by`, the `Responded:` line names the answerer: `Responded: <id> | choice '<choice>' | answered by "<name>" (as stated) | new state '<phase>'`. The name is in double quotes, with a `"` or `\` inside it written `\"` or `\\`, so it can never close its quotes (added after version 0.49.0). A name is never taken from the operating system or from `REALM_OPERATOR`: those name a program, and `respond` uses `REALM_OPERATOR` only for the cleanup steps its answer runs. An empty, long or control-character name is refused before the run is read:

```text
--by: empty; nothing was recorded. Give a name of at most 200 characters with no control characters, or leave it out.
```

A `REALM_OPERATOR` that cannot be used refuses the answer too, even when the workflow has no cleanup steps, because `respond` checks it before it reads the run:

```text
REALM_OPERATOR: contains a control character; it is written as the program's name on any cleanup steps the answer lets run, and respond checks it before reading the run, so nothing was recorded. Unset it or give it a name of at most 200 characters with no control characters.
```

The middle word is `empty`, `longer than 200 characters` or `contains a control character`. `respond` never passes a `claim_token`; the answer's proof reads `no claim_token passed` on `inspect`.

A guard step that the answer makes ready is decided in the same write, and what it did is printed before the `Responded:` line. No other step runs: the steps that follow run when a driver next calls the run.

A guard that passed, with steps still to run:

```text
Guard step 'only_if_shipping' passed.
Responded: 989c0619-1bda-4b2e-b5e3-4d33d6519a67 | choice 'ship' | new state 'running'
An agent step is ready: 'ship' — drive it with realm agent --run-id 989c0619-1bda-4b2e-b5e3-4d33d6519a67 --provider <provider> --model <model>
If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; the line above is for when none is.
```

A guard that ended the run. `Reason:` is the guard's `abort_message`, and is left out when the guard has none:

```text
Guard step 'only_if_shipping' aborted the run.
Reason: The order was held.
Responded: c267f37e-bddb-46aa-aea2-b14f62ba358e | choice 'hold' | new state 'aborted'
```

The first line is one of three sentences: `Guard step '<step>' aborted the run.`, `Guard step '<step>' failed with a resolution error. Run is terminated.`, or `Guard step '<step>' passed and completed the run.` A guard that failed is listed as a failed step `realm run resume` takes, so the second sentence goes on with the way back in: `To make the failed step runnable again: realm run resume <id> --from <step>` (added after version 0.46.0). When the run ended and it has cleanup steps, they run in this process, and one line follows for each cleanup step this ending ran or left pending: `finalizer '<name>': <status>`. A cleanup step that completed or failed at an earlier ending, before `realm run resume`, does not run again and gets no line. When one is left `pending` (this program has no handler for it), the next line names the command that runs it: `Cleanup step left pending: '<name>' — to run it with code that has its handler: realm run drain <id> --force` (added after version 0.46.0).

Giving the same answer again records nothing. In place of the `Responded:` line, `respond` says whose answer stands: `Not recorded: the question on step '<step>' already had this answer — <choice>, by "<name>" (as stated), <door>, at <time>.` The door is how that answer arrived: `from a terminal`, `through an assistant`, `through a form in an assistant's app` or `in a Slack thread`. The time is when it was given, in UTC to the second. What the run owes follows, and `respond` exits 0: the answer you asked for holds, and Realm cannot tell a retry from a second person. Version 0.49.0 printed the `Responded:` line again.

The `by` part names the stated name, then the account the answer's channel reported: `, by "<name>" (as stated), U0ALICE (as Slack reports it)`, or `(as its channel reports it)` for another route (the account was added after version 0.49.0). It is left out when the recorded answer names nobody and holds no account. A recorded name that cannot be printed, which only a record written outside these commands can hold, reads `by a recorded name that cannot be printed (control characters, or not a name with its source)`, the words `realm run inspect` uses. A repeat after the run has ended is told the same way, and exits 0. An answer after the question's time limit ended the run (`on_expiry: abort`, carried out by another command) is told `Not recorded: the question on step '<step>' reached its time limit, and the run ended as aborted.`, then `An aborted run is never resumed; 'realm run purge <id>' previews what it would remove.`, and exits 1. The refusal "The run has ended" below is for any other answer to a run that has ended.

An answer that arrives after the gate's time is up is not recorded, and for a gate that was settled with its default choice `Not recorded:` takes the place of `Responded:`. The lines after it are the ones above: what the run owes (added after version 0.46.0). When this answer is the call that carried out the expiry, its first line says so, as `realm run advance`'s does (where the expiry's choice made a guard ready, `respond` prints the guard's line on its own, after the first line; `realm run advance` adds the guard's sentence to the end of its first line): `⚠ gate '<gate>' on '<step>' had expired <how long> before this call — this respond call first carried out its declared settle_default: the default choice '<choice>' was recorded (enacted_via: respond).`, or `… its declared abort: the run ended (enacted_via: respond).` (added after version 0.46.0). See [An answer after the time is up](../workflow/gates.md#an-answer-after-the-time-is-up).

**Exit code:** 0 if the call succeeded, otherwise 1. An answer that was recorded exits 0, also when the guard it made ready aborted the run. A late answer that names the choice the gate was settled with exits 0, although it was not recorded. A refused answer exits 1. This differs from `realm workflow run`, which exits 1 for a run that ended as aborted.

The refusals:

| Case                                                           | Message                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--gate` is not the open gate                                  | `Gate 'wrong' is not the open gate and matches no committed resolution.`                                                                                                                                                                                                                                                                                                                                                                           |
| `--choice` is not one of the choices                           | `Choice 'maybe' is not valid. Expected one of: approve, reject`                                                                                                                                                                                                                                                                                                                                                                                    |
| The gate was answered differently                              | `Not recorded: your choice 'reject'. The question on step 'review' was already answered — approve, by "alice" (as stated), from a terminal, at 2026-11-12T10:02:14Z.` The `by` part is left out when that answer names nobody and holds no account. Version 0.49.0 said `Gate '70d76b3b-…' was already resolved with choice 'approve' — your choice 'reject' was not recorded.`                                                                    |
| The gate's time was up, and it was settled with another choice | `Gate '80e024ee-…' was settled by timeout with choice 'hold' — your choice 'ship' was not recorded.`, after the `⚠` line when this answer carried out the expiry. Then what the guard did, if this answer carried out the expiry — a guard that failed goes on with the way back in, `To make the failed step runnable again: realm run resume <id> --from <step>` (added after version 0.46.0) — the `Not recorded:` line, and what the run owes. |
| The run has ended                                              | `Run '00b33778-…' is terminal (aborted); cannot submit a gate response — an aborted run is never resumed; 'realm run purge 00b33778-…' previews what it would remove.` The words after the dash name the way out that kind of ending has, as `submit_human_response` names it: see [A run that has ended](../mcp/tools.md#a-run-that-has-ended).                                                                                                   |

When its output goes to a file or a pipe, `realm run respond` runs its work in a second process and keeps the first to mask what reaches the file or pipe, as `realm agent` does; `kill` on the first process stops both.

When the answer's own call ran a step, a cleanup step included, with a project's or host's code in place of one of Realm's built-ins, `respond` prints `⚠ Step '<step>' was served by <code>.` with the lines of what the answer settled, on every ending: recorded, recorded late, a repeat, beaten by another answer, or refused (the lines then follow what the refusal says). Added after version 0.50.0.

## `advance`

```text
realm run advance <run-id> [--project <dir>] [--extensions-module <path>]
```

`--project` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.

`realm run list --stuck` points here: a run whose next work is the engine's, and that has not changed for a minute, ends its line with `<step>=owed_undriven (realm run advance <run-id>)` (added after version 0.50.0).

Added after version 0.46.0. Runs what a run owes the engine, from this shell — no model provider, no key: first, when the open question's time is up and it declares `on_expiry`, that default or abort (the preview names it as `the expired question on '<step>' (its declared <on_expiry>)`, and for a declared default goes on `; then it runs what that leaves owed until a step opens a question, fails or ends the run.`, and the command prints the line from its reply before the steps it runs: `⚠ gate '<gate>' on '<step>' had expired <how long> before this call — this advance call first carried out its declared settle_default: the default choice '<choice>' was recorded (enacted_via: advance).`, or `… its declared abort: the run ended …`; when the default's choice made a guard ready, the guard's sentence follows on the same line: `… (enacted_via: advance). Guard step '<guard>' passed.`); then the guards and `auto` steps that are ready. It runs them one at a time, and the steps the run owes after them, and stops at the first step that opens a question, fails or ends the run: a step named after that one does not run in that call. When the preview names more than one, its line says so: `Owed to the engine: 'approve', 'fetch'; it runs them until a step opens a question, fails or ends the run.` It loads the project's extensions exactly as `respond` does (`--project`, `--extensions-module`) — from the workflow's own project folder, whatever folder the shell is in, or, for a workflow made without one, from `--project` or the folder it runs in — names this program with `REALM_OPERATOR` or the OS user (a `REALM_OPERATOR` that cannot be used prints one line and exits 1 before any work), and prints what it is about to do before it runs anything:

```text
Advancing run <id> (workflow 'cli-owed-wf') with no project code (nothing to load under /home/me/project), in this shell's environment.
This program: tester (from REALM_OPERATOR) · project code: neither side records project code.
Last recorded driver: none recorded.
Owed to the engine: 'after'.
→ after
Stopped: an agent step is ready: 'finish' — drive it with realm agent --run-id <id> --provider <provider> --model <model>
If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; the line above is for when none is.
Run <id>: phase 'running'
```

Each guard it decides prints `Guard step '<guard>' passed.`, also when a later step completes the run, in the order the steps ran: a guard decided before a later step is printed before that step's line. The guard that ended the run prints its sentence (`Guard step '<guard>' aborted the run.`) and `Reason:` when it has one. A guard that failed — its path found nothing — is a step that failed: a `Stopped: '<guard>' failed: <reason>` line follows, and the exit code is 1, as for an `auto` step that failed.

The first line names the folder the project code is loaded from, or says `with no project code (nothing to load under <folder>)` when that folder holds none (no `realm.yaml`, no extension module); a `--project` the workflow's own project folder overrides is said on the next line, `--project <dir> was not used: workflow '<id>' has its own project, <folder>, and its code is loaded from there.`, or `… <folder> (no project code there).` when it holds none (both added after version 0.46.0). With `--extensions-module`, the first line names that module, `with the module <path> (--extensions-module)`, followed by `and the realm.yaml of <folder>` only when that folder has a `realm.yaml`, which the command then reads; the folder's extension modules are not loaded, so the `--project` line ends `…, and its realm.yaml is loaded from there.`, or `… <folder> (no realm.yaml there).` when it has none. `--project` is used only for a workflow registered without a project folder (`realm run advance --help` says so). The expiry line is printed when the call carries the expiry out, before the steps it led to; every other line in the reply's `warnings` is printed as `⚠ <line>` after the steps that ran (added after version 0.46.0, which printed only the expiry line, on stderr, after the steps). At an open question the command runs nothing, and its `Nothing is owed to the engine: a question is open — realm run respond …` line is composed from the run's record as the command read it: when another program answers the question meanwhile, the steps that answer made ready are left for the next `realm run advance`. That command, here and in the `Stopped:` line of a question the call opened, gives the choices as `--choice <one of: approve, reject>`, a placeholder to replace, or the choice itself when the question has only one.

For a run that goes on with [its own copy of the project's code](../project-extensions.md#which-code-a-run-runs), because the project's code has changed since, the first line says so: `… with the project code of <folder> as it was on 28 Dec, 09:24, in this shell's environment.` When it goes on with the [Node it began with](../project-extensions.md#which-code-a-run-runs), and that is not this shell's, `, on Node 22` follows the time. The `Owed to the engine:` line of `respond` has the same words. When a step fails in that older code, a line follows its `Stopped:` line, before the way back. Added after version 0.51.0:

```text
Stopped: 'pay' failed: Handler 'pay' threw: the bank wants the amount in cents
This run uses the code kept on 28 Dec, 09:24. The project's code has changed since: `pay.ts`. To use today's: realm run move 727df288-3c5b-4837-ae05-3e5dc7880d03 --force
Stopped: the run has ended (failed) — to make 'pay' runnable again: realm run resume 727df288-3c5b-4837-ae05-3e5dc7880d03 --from pay
```

A step can also be handed the place of [the run's own copy of a file or folder](../workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with), a script for example. When today's is different, the same line says so: `This run uses its own copy of 'scripts', kept on 28 Dec, 09:24. Today's is different.` The command then has `--take scripts`. When the code has changed too, it is one line, with one command for both.

The preview's `project code` words compare the code this program loaded with what the run last recorded:

| Words                                                       | Means                                                                                                                                                                             |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `same as the run's last record`                             | The same files with the same hashes.                                                                                                                                              |
| `differs from the run's last record`                        | Comparable, and different: a code file, an entry module, the `realm.yaml` or the `--extensions-module` override, or the project's lockfile changed.                               |
| `not comparable with the run's last record`                 | The run records project code and this program loaded none, the two fingerprints were taken under different rules, one was cut short at its size limit, or one side's load failed. |
| `not comparable — the run has recorded no project code yet` | This program loaded project code, and the run has recorded none: no program with project code has run a step of it yet, as on a run just created. It is not a mismatch.           |
| `neither side records project code`                         | Neither the run nor this program loaded project code.                                                                                                                             |

`Last recorded driver:` names the program on the run's newest evidence entry that names one, with that entry's step and time: `<program> at step '<step>', <time>.`, or `none recorded.` A step's own entry names the program that ran it when that program recorded its name; an answer to a question is skipped (its entry names the program that recorded the answer, added after version 0.47.0), and so is a guard's decision. So the program that answered a question is not named here: after an answer whose write ran no cleanup step, the line still names the program that ran the question's step and opened the question. `realm run inspect` shows who answered, on that step's `Answer:` line (`answered by "<name>"`, the name `--by` gave; `answered by U0ALICE (as Slack reports it)`, the account Slack reported for a Slack answer; or `answered by (not stated)`). When newer entries name no program, the line ends `; 1 newer entry records no driver.` (or `; <n> newer entries record no driver.`). Each one counts but a question's answer, the entry its expiry writes and a guard's decision: a step run by a program that recorded no name (a library call made without `driver`, for one), and an entry realm writes without running a step, such as the one `realm run reclaim` writes for the step whose claim it frees.

When another program holds an owed step, the preview says so before anything runs, once, with the program and the time: `In flight: '<step>' is in flight, taken by <program> since <time>.` For a claim that names a lease it reads `In flight: '<step>' was taken by <program> at <time>.`, and, when work is owed or a question is open, `In flight: '<step>' was taken by <program> at <time> (<what the lease check found>).`: the preview prints no held line then (a `Stopped:` held line after the work reads the record again) (added after version 0.50.0).

`Stopped:` lines say why it stopped, one line for each reason that holds, in this order: a step that failed (`'<step>' failed: <error>`, only when the run's record lists the step as failed, and never for a step it started whose outcome was not recorded: when another program's run of that step failed, the step's own line says so, `…, and failed; this program's outcome for it was not recorded.` (below), and no failed line is printed), a refusal that failed no step (`'<step>': <error>`: the step it is about, with the engine's words, or the engine's words alone when the refusal names no step), the run ended (`the run has ended (<phase>)`; when the run had already ended as the command read it, or another program ended it during the call, it goes on with one sentence of how it ended, read from the run's record only — `. Step '<step>' failed.`, `. Guard step '<step>' aborted the run.`, `. It was abandoned, with the reason "<reason>".` (`It was abandoned; no reason was given.` when none was given; `It was abandoned with 'realm run abandon', by <name> (<how>), with the reason "<reason>".`, `It was abandoned with the assistant's 'abandon_run' tool, on the Realm server running as <name> (<how>), with the reason "<reason>".` or, for a caller with one of `realm serve`'s named keys, `It was abandoned with the assistant's 'abandon_run' tool, by <name> (from the server's key), with the reason "<reason>".` when the record names the program that ended it, added after version 0.50.0), and so on, none for a run that simply completed — then, for an abandoned run, ` To run the work again, start a new run.`, never `realm run resume`, which would erase that ending and its reason, and, for a failed run with a step `realm run resume` takes, ` To make '<step>' runnable again: realm run resume <id> --from <step>` (added after version 0.50.0, which said how it ended only for an abandoned run, and said an operator ended it); when this call's own step, guard or expiry ended the run, its own lines above say how, and when an engine failure ended it and a step failed that `realm run resume` takes, it goes on `— to make '<step>' runnable again: realm run resume <id> --from <step>`, or, for several, `— to make a failed step runnable again: realm run resume <id> --from <one of: …>` with their names), a question opened (with the `realm run respond` command; when steps wait for its answer — ready by what they depend on, but held while a question is open — it names them first: `a question is open ('<step>' waits for its answer) — realm run respond …`, and the preview's `Nothing is owed to the engine:` line does the same), each step that cannot run (`'<step>' cannot run (<check>): <why>`, or `cannot run here (capability)` for a handler or adapter this program lacks, ending with its way out: `— load the missing extension, or run the step on a runner that has it`), work the engine still owes when the call stops, after a refusal for one (`the engine still owes '<step>' — to run it: realm run advance <id>`, or, for several, `the engine still owes '<a>', '<b>' — to run them until a step opens a question, fails or ends the run: realm run advance <id>`), agent steps ready (`an agent step is ready: '<step>' — drive it with realm agent --run-id <id> --provider <provider> --model <model>` for one, `agent steps are ready: '<a>', '<b>' — drive them with …` for several; put the provider and model you drive the run with in place of the two placeholders; the next line is the one `respond` prints after its commands, `If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; the line above is for when none is.`, also after a preview line that names agent steps ready), each step another program holds (its held line, below), and otherwise `nothing is ready to run now`. A run the command completes gets no `Stopped:` line: the phase line says it. When the run ends during the call and has cleanup steps, one line per cleanup step that ending ran or left pending follows, just before the phase line, in the order the engine runs them, with the status the run's record holds for it: `finalizer '<name>': <status>` — `completed`, `failed` when its handler threw, or `pending` when this program could not run it (a `⚠` line above says why). A cleanup step that completed or failed when the run ended before, and `realm run resume` reopened the run, does not run again and gets no line. When the ending left cleanup steps `pending`, the next line names them and the command that runs them: `Cleanup step left pending: '<name>' — to run it with code that has its handler: realm run drain <id> --force` (`Cleanup steps left pending: '<a>', '<b>' — to run them with code that has their handlers: …` for several); the preview of a run that ended with cleanup steps pending prints the same line after its last line. While another drainer's lease on one of them has not passed, the line is `Cleanup step left pending: '<name>' — held by another drainer's lease until <time> (realm cannot tell whether it is still running) — after <time>: realm run drain <id> --force`, and a `⚠ finalizer '<name>' left pending — held by another drainer's lease until <time> (realm cannot tell whether it is still running)` line above says why it is `pending` (added after version 0.46.0). A step another process took while this one was about to run it is said as a fact, and the command goes on with what is left. The command prints `→ <step>` as it starts a step, before it claims it, so the losing program prints both lines, in this order — the second says another program took the step first, so it did not run here:

```text
→ process
• Step 'process' was taken by racer-a (from REALM_OPERATOR, via advance) at 2026-10-05T00:02:25.302Z; not run here.
```

When another program settles the step or takes it over (after `realm run reclaim` freed this program's claim, for one), or ends the run (`realm run abandon`, for one), while this one is running it, the outcome this program reached for the step is not recorded. The command says so, read from the run's record, never that the step failed, and goes on with what is left:

```text
→ process
• Step 'process' was taken by racer-b (from REALM_OPERATOR, via advance), and completed; this program's outcome for it was not recorded.
→ notify
Run 65d2afc8-2cb3-4401-808c-1d83a40bf989: phase 'completed'
```

The line ends `, and failed; …` when the other program's run of the step failed. While the other program still holds the step it reads `• Step '<step>' was taken by <program> at <time>; this program's outcome for it was not recorded.` (for a claim that names a lease, `…; <what the lease check found>; this program's outcome for it was not recorded.`, added after version 0.50.0), and when the run ended without the step settling, `• Step '<step>': the run ended (<phase>) before this program's outcome for it was recorded.` When no program holds the step and it has not settled, it reads `• Step '<step>': another process removed the claim this program held on it; this program's outcome for it was not recorded.`, and the step is owed again: the command goes on with it as with any owed step. A step whose outcome was not recorded did not fail here, also when the other program's run of it failed: the exit code is the one for what is left. When the record changed after the command read it and before it claimed the step (another program ended the run, or opened a question on another step), the step did not run here: no line says it did, and the `Stopped:` lines say what the record shows. Added after version 0.46.0.

When the engine can run nothing, the last preview line says why and nothing runs. It opens `Nothing is owed to the engine: <reason>` when nothing is owed (the run ended, a question is open, only agent steps are ready), and `The engine can run nothing now: <reason>` when steps are still owed to the engine but none can run here now (a step that cannot run, or a step in flight in another program). A reason that ends with a command ends the line there, with no full stop, so the command can be copied as printed; any other ends with a full stop. With more than one reason, the opening ends with its colon and each reason is a line of its own, indented two spaces (added after version 0.46.0, which joined them with `; ` and ended the line with a full stop). When the run stops on a step refused before its claim (an invalid `trust`, a failed precondition, an input its schema refuses) and nothing else is ready, the last line gives the way out — for a refused `trust` or precondition, correcting the workflow, registering it again and moving the run to it ([`move`](#move)) is the fix; for an input its schema refuses, the line names each such step's own way (a new run with params that fit, or a corrected `input_schema`; with `depends_on` the engine gives the step no input, so a corrected `input_schema`; for a step that builds its input with an `input_map`, a corrected `input_map` or `input_schema`, or a new run with params that fit when the key its schema refuses is built from `run.params`):

```text
The engine can run nothing now: 'compute' cannot run (input_schema): Invalid input for step 'compute': the input must have required property 'n'.
Run 507090b5-3b5b-4a6c-a814-3faa03404f95 stays open (phase 'running'): for 'compute', start a run with params that fit, or correct its input_schema and register the workflow again; then, after a fix, realm run move 507090b5-3b5b-4a6c-a814-3faa03404f95 --force and realm run advance 507090b5-3b5b-4a6c-a814-3faa03404f95 — or end it: realm run abandon 507090b5-3b5b-4a6c-a814-3faa03404f95
```

After a call that ran other steps, the same way out takes the place of the `Run <id>: phase '<phase>'` line. A step another program holds:

```text
In flight: 'process' is in flight, taken by crown (from REALM_OPERATOR, via advance) since 2026-10-04T22:26:13.994Z.
The engine can run nothing now: 'process' is held; wait for it. Its deadline is ahead (2026-10-04T23:27:13.994Z); if its program is still running, the step runs twice. It is not declared idempotent, so running it again may repeat its effects. To free it anyway, run: realm run reclaim 65d2afc8-2cb3-4401-808c-1d83a40bf989 --step process --claimed-at 2026-10-04T22:26:13.994Z --force
```

A step another program holds gets one line, by the state of its claim, ending with the command that frees it (for an agent step whose claim's lease no program held, then the `realm agent` sentence below; added after version 0.50.0, which printed `'<step>' is in flight in another program — wait for it, or see realm run inspect <id>` for each):

- Its deadline is ahead: `'<step>' is held; wait for it.`, then `Its deadline is ahead (<time>); if its program is still running, the step runs twice.`, and `To free it anyway, run:` before the command.
- Its deadline has passed: `'<step>' was claimed and its deadline passed at <time>; no result is recorded for it.`, and `To free it, run:` before the command. Nothing says to wait for it.
- Its claim has no deadline, its deadline cannot be read, or the run keeps no claim record for it: `'<step>' is held since <time>; wait for it, or free it if its program has stopped.` (no `since <time>` when the claim records no time), then `Its claim has no deadline, so whether its program still runs is not known; if it does, the step runs twice.` (`Its claim's deadline cannot be read, so …`, `It is held with no claim record, so …`), and `To free it, run:` before the command.
- A step not declared `idempotent: true` adds `It is not declared idempotent, so running it again may repeat its effects.` before the command.

The command is the one [`reclaim`](#reclaim) takes: `realm run reclaim <id> --step <step> --claimed-at <time> --force`, with the time the claim was taken, or with no `--claimed-at` when the claim records none. A step whose claim names a lease is read by that lease, as it was when checked. One whose program held it reads `'<step>' is held; wait for it.`, then `Its program held the claim's lease when it was checked; if that program is still running, the step runs twice.`, and `To free it anyway, run:` before the command. One whose lease no program held reads `'<step>' was claimed, and no program held the claim's lease when it was checked; no result is recorded for it.`, and `To free it, run:` before the command; for the exit code it counts as a step past its deadline. For an agent step that `realm agent` has not taken back since a person last reclaimed it, the lines end with `Or let realm agent --run-id <run> --provider <provider> --model <model> take it back and run it (this step's one automatic take-back until a person reclaims it).` (added after version 0.50.0). One whose lease is absent, or could not be checked, reads `'<step>' is held since <time>; wait for it, or free it if its program has stopped.`, then what the check found among its conditions (the words listed under [`reclaim`](#reclaim)), and `To free it, run:` before the command. No line says that the program holding a step has stopped.

Exit code 1 when a `Stopped:` line gives a step that failed or a refusal, when a step cannot run, or when every step it waits on is held by a claim whose deadline has passed (added after version 0.50.0), else 0. The steps run in this shell's environment, with its secrets, and with the project's `.env` when [that counts](../environment-and-files.md#the-env-file-in-the-current-folder); two programs with the same code and different secrets look the same to the preview (#592).

When its output goes to a file or a pipe, `realm run advance` runs its work in a second process and keeps the first to mask what reaches the file or pipe, as `realm agent` does; `kill` on the first process stops both.

## `resume`

```text
realm run resume <run-id> --from <step> [--force]
```

Takes a failed step off the run's list of failed steps and opens the run again. The run must be in `failed` or `abandoned`, and `<step>` must be listed under `Failed` by `realm run inspect`. Steps that completed stay completed.

The step runs from its start again, so look first at what it had already done. If Maria's step sent her refund and then failed, `realm run inspect` shows `send_refund` as called: in the step's entry or, for a step `realm agent` drove, among the [tries that are not on the record](realm-run-reading.md#a-try-that-is-not-on-the-record) (added after version 0.51.0).

| Flag            | Required | What it does                                                                                                                                                                                                     |
| --------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--from <step>` | Yes      | The failed step to make runnable again.                                                                                                                                                                          |
| `--force`       | No       | Resumes even though another step of the run is marked in progress and Realm cannot tell how long it has been; never for a step claimed under a lease whose state cannot be checked (added after version 0.50.0). |

```bash
realm run resume 8d4053bf-ceb4-4bde-bbde-3595715fd7c5 --from fetch
```

```text
Resumed run '8d4053bf-ceb4-4bde-bbde-3595715fd7c5': step 'fetch' re-enabled and run reset to 'running'.
Drive it with: realm agent --run-id 8d4053bf-ceb4-4bde-bbde-3595715fd7c5 --provider <provider> --model <model>
Add the other flags the run was driven with, such as --extensions-module, --project or --prompt-cache (realm run inspect 8d4053bf-ceb4-4bde-bbde-3595715fd7c5 shows the extension module the run loaded, and, where it recorded them, the model and caching setting of each request).
```

Fill in `<provider>` and `<model>` before you run the second line. `<model>` is the model to drive the run with. When the workflow names a model for every agent step still to come, the line has no `--model <model>`: a model given there would win over the workflow's [`defaults.model`](../workflow/top-level-fields.md#defaults). That goes for every `realm agent` command this page shows with placeholders (added after version 0.51.0). Give the flags you drove the run with: the model flags (`--provider-module`, or `--provider`, `--model`, `--base-url` and `--strict-base-url`) as you used them, and `--extensions-module`, `--project`, `--schema-retries`, `--llm-timeout`, `--mint-writer-nonce`, `--prompt-cache` or `--cache-diagnostics off` if you used them. Realm records the model each request named and the caching it asked for, but not the other flags: `realm run inspect` shows the model and the caching setting of each request on its cost line (added after version 0.47.0), the provider of a drive failure, and the extension module the run loaded under `Extension Identity`. A run started by `realm workflow run` was never driven by a model: name any provider and model you want. Version 0.45.0 prints the second line without `--provider <provider> --model <model>`, and no third line. The third line's `--prompt-cache` and its words about the model and caching were added after version 0.47.0.

When the step that is ready again is one only the engine runs, one line names it (`the step` / `the steps`, and for more than one, `until a step opens a question, fails or ends the run,` before `without a model`) and the call that runs it without a model, and the `Drive it with:` lines are printed only when an agent step is ready too. Added after version 0.46.0, which prints the `Drive it with:` lines in this case too:

```text
Resumed run '8bc06d55-77fb-43f4-937f-8d166fad20cf': step 'a' re-enabled and run reset to 'running'.
To run the step the engine owes ('a') without a model, from a program that has handler 'boom': realm run advance 8bc06d55-77fb-43f4-937f-8d166fad20cf
```

When a step it names needs a handler or adapter other than the `filesystem` adapter and the `check_quotes` handler, which every Realm program has, `, from a program that has handler '<name>'` (or `adapter '<name>'`) comes before the `:` (resume loads no project code, so it cannot check). Added after version 0.48.0.

A run stays on one version of its workflow. When a newer one is registered, a line under the first says so and names the command that moves the run, which has to come before the step runs again if the correction was made in the workflow. Added after version 0.51.0:

```text
Resumed run 'f9b2993d-8b47-4614-b0ed-91efe6241a77': step 'pay' re-enabled and run reset to 'running'.
It goes on with an earlier version of refund. To use the newest: realm run move f9b2993d-8b47-4614-b0ed-91efe6241a77 --force
To run the step the engine owes ('pay') without a model, from a program that has handler 'picky': realm run advance f9b2993d-8b47-4614-b0ed-91efe6241a77
```

A run also keeps [the project code it was started with](../project-extensions.md#which-code-a-run-runs). When the project's code has changed since, a line under the first names up to three of the files that differ, and the same command. The line also names the [listed files and folders](../workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with) whose place the step is handed, when today's are different, and the command has `--take` for each. When the workflow has a newer version too, only the line above is printed, with those names in it (`It goes on with an earlier version of refund and its own copy of 'scripts'.`): the move brings all of it. Added after version 0.51.0:

```text
Resumed run '727df288-3c5b-4837-ae05-3e5dc7880d03': step 'pay' re-enabled and run reset to 'running'.
This run uses the code kept on 28 Dec, 09:24. The project's code has changed since: `pay.ts`. To use today's: realm run move 727df288-3c5b-4837-ae05-3e5dc7880d03 --force
To run the step the engine owes ('pay') without a model, from a program that has handler 'pay': realm run advance 727df288-3c5b-4837-ae05-3e5dc7880d03
```

When the step that is ready again cannot run — the run was moved to a version with a check the step fails — and nothing else can run, driving the run would only stop on that step: the step and the way out take the place of the `Drive it with:` lines. Added after version 0.46.0, which prints the `Drive it with:` lines in this case too:

```text
Resumed run '729eaab3-6203-46cb-9c5c-3714070723a8': step 'a' re-enabled and run reset to 'running'.
'a' cannot run (input_schema): Invalid input for step 'a': the input must have required property 'n'.
'a' takes its input from an operator, checked against its input_schema; no realm command supplies it.
Run 729eaab3-6203-46cb-9c5c-3714070723a8 stays open (phase 'running'): for 'a', start a run with params that fit, or correct its input_schema and register the workflow again; then, after a fix, realm run move 729eaab3-6203-46cb-9c5c-3714070723a8 --force and realm run advance 729eaab3-6203-46cb-9c5c-3714070723a8 — or end it: realm run abandon 729eaab3-6203-46cb-9c5c-3714070723a8
```

`resume` runs no step. Cleanup steps that had not yet run for the ended run are cancelled, and each is named on a line that starts with `⚠`.

**Exit code:** 0 if the run was resumed, otherwise 1:

| Case                                                                                                                       | Message                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The step did not fail                                                                                                      | `Step 'review' is not in failed_steps for run '00b33778-…'.`                                                                                                                            |
| The run is in another phase                                                                                                | `Run 4233aa3c-… is in phase 'completed', which is not resumable.`                                                                                                                       |
| The step is a cleanup step                                                                                                 | `Step 'release' is a finalizer — finalizers cannot be resumed via --from. Use 'realm run drain cba9901c-…' or '--void release' instead.`                                                |
| The run was aborted                                                                                                        | `Run <id> was aborted (step '<step>') — aborted runs are never resumable.`                                                                                                              |
| A step is in progress, and within its time limit                                                                           | `Step '<step>' has a HEALTHY claim (deadline <time>) — a live runner is presumed on it. Resume refuses to disturb live work.`                                                           |
| A step is in progress, for an unknown time                                                                                 | `Step '<step>' has an unknown-age claim (no reliable deadline) — its liveness cannot be verified. Re-run with --force to override (only after confirming the runner is actually dead).` |
| A step is in progress under a lease whose state cannot be checked, also with `--force` (added after version 0.50.0)        | `Step '<step>' was taken by <program> at <time>; <what the lease check found>. Resume does not release it, with or without --force.`                                                    |
| A step is in progress under a lease its program held when it was checked, also with `--force` (added after version 0.50.0) | `Step '<step>' was taken by <program> at <time>; its program held the claim's lease when it was checked, so resume does not release it, with or without --force.`                       |
| A cleanup step is being run now                                                                                            | `Run <id> has an active drain lease on finalizer '<name>' (expires <time>) — a program took it and may still be running it. …`                                                          |

## `move`

```text
realm run move <run-id> [--renamed <old>=<new>]... [--dropped <step>]... [--take <name>]... [--force]
realm run move --workflow <id> [--renamed <old>=<new>]... [--dropped <step>]... [--take <name>]... [--force]
```

An open run stays on one version of its workflow, and on the project code of that time: the one it began with, or the one it was last moved to. `move` brings it to the newest registered version and to today's code. Without `--force` it shows what would change and writes nothing. A failed or abandoned run can be moved too, by its ID: it stays ended, and [`resume`](#resume) goes on from there. Added after version 0.51.0.

| Flag                    | What it does                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--workflow <id>`       | Every run of this workflow that has not ended, in place of one run. Runs that fit are moved; the others are named with the reason and left alone. |
| `--force`               | Moves. Without it nothing is written.                                                                                                             |
| `--renamed <old>=<new>` | A step that has a new name in the newest version: its old name, then the new one. Repeat it for each step. It is kept on the run.                 |
| `--dropped <step>`      | A finished or failed step that the newest version removed on purpose. Repeat it for each step. It is kept on the run.                             |
| `--take <name>`         | A file or folder the workflow lists whose place a step is handed: the run gets today's in place of its own. Repeat it for each.                   |

`--workflow`, `--renamed`, `--dropped` and `--take` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.

Here a refund waits for the manager's answer, and the newest version no longer asks finance:

```bash
realm run move ed60b977-444e-4456-8d45-7b9d566480f1
```

```text
Run ed60b977-444e-4456-8d45-7b9d566480f1 (refund, waiting for an answer to 'manager_ok'):
  Will not run any more: finance_ok
  Changed, still to come: pay
It fits. Nothing was changed. To move it:
  realm run move ed60b977-444e-4456-8d45-7b9d566480f1 --force
```

With `--force` it prints the same lines, then what comes next:

```text
Run ed60b977-444e-4456-8d45-7b9d566480f1 (refund, waiting for an answer to 'manager_ok'):
  Will not run any more: finance_ok
  Changed, still to come: pay
Moved.
A question is open — realm run respond ed60b977-444e-4456-8d45-7b9d566480f1 --gate 069d338c-e619-4df3-adc1-57e02ea3146c --choice <one of: approve, refuse>
```

**Its models.** When a step still to come would be asked of another model, because the step or the workflow's `defaults` names another one now, a line says which. `the one given at the start` stands for `--model`. Another [`effort`](../workflow/step-fields.md#effort) is on a line of its own: `Asks for another effort: sort (none named → low)` (added after version 0.51.0):

```text
Run c6c58673-4747-401b-b0b2-0e0bdf6d5d78 (refund, waiting for an answer to 'manager_ok'):
  Changed, still to come: sort, decide
  Asks for another model: sort (claude-sonnet-5-5 → claude-opus-5-5), decide (claude-sonnet-4-6 → claude-haiku-5-5), write (claude-sonnet-5-5 → claude-haiku-5-5)
It fits. Nothing was changed. To move it:
  realm run move c6c58673-4747-401b-b0b2-0e0bdf6d5d78 --force
```

A run of a workflow with [`open_runs: follow`](../workflow/top-level-fields.md#open_runs) has nothing to move, and the command says so: `Run <id> follows the newest version by itself (open_runs: follow).` Only `--take` brings such a run something: its listed files stay as they were too.

**Its code.** When the project's code is no longer [the code the run keeps](../project-extensions.md#which-code-a-run-runs), the preview lists the files that differ, up to 10 of each kind (`changed`, `new`, `gone`, `packages`):

```text
Run 6cc50588-3d95-4ae3-a42e-b6f7ccec8d8f (refund, waiting for an answer to 'ask'):
  The steps still to come are the same.
  Its code was kept on 28 Dec, 09:38. Today's is different:
    changed: pay.ts
It fits. Nothing was changed. To move it:
  realm run move 6cc50588-3d95-4ae3-a42e-b6f7ccec8d8f --force
```

A run that began on another major version of Node moves to the one this command runs on, also when its code is today's. The preview has a line for it: `It began on Node 22. This is Node 24.` The move also takes the project's packages as they are installed today, so type it in a terminal with the Node they were installed for: a database driver installed under Node 22 doesn't load on Node 24. When this Node [can't be kept](../project-extensions.md#which-code-a-run-runs), the line ends: `This is Node 24, which can't be kept as it is installed here: from now on this run uses the Node of that day.`

The copy is made at the move. A run that has the newest version, today's code and this Node already has nothing to move: `Run <id> is already on the newest version, with today's code.` When the old copy is gone, the files can't be compared and the preview says so. When today's code is over the limit of 50,000 files or 500 MB, the run is moved without a copy: from then on it uses the code in the folder on that day. When today's code cannot be read or copied, the run is left as it was: `Today's code of the project can't be kept: <why> The run keeps the code it has, and nothing was changed.`

**Its listed files.** A run keeps the text or [the copy](../workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with) of each [`workflow_context`](../workflow/services-profiles-and-context.md#when-the-files-are-read) file it has read. At the move it reads the files that only the newest version lists. The others stay as they were: a letter that was approved is not changed by a move, also when the file was edited since. The preview names those that are different today.

Here a refund's step starts a script that had a bug. You corrected the script in `scripts`, and somebody edited the letter that the manager is reading:

```text
Run 1ff206c1-1dc4-4a7d-bd32-d48bf9dbd13f is already on the newest version, with today's code.
  'scripts', 'letter' have changed since. This run keeps its own. To give it today's 'scripts', add --take scripts
```

`--take scripts` gives this run today's folder. Without `--force` it shows what would change, as for any move. The letter can't be taken: `The text of 'letter' is shown to a person or a model, or sent, so a run keeps the one it began with. For a new one, start a new run. Nothing was changed.` Only an entry that steps are handed by its place (`.path`) and nothing else can be taken, and only while [Realm can keep a copy](../workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with) of what is there today. A name the newest version doesn't list is refused as well.

What a move leaves as it is: finished steps and their results, the run's history, and an open question with its choices and deadline. Steps skipped earlier stay skipped. The steps still to come follow the newest version. Under `Will run now`, a step whose `when` cannot be decided yet says so: `pay_refund (only if its condition holds)`. When a step is skipped, one that comes after it can be skipped too. When the newest version has nothing left for the run to do, the run ends in the same write, and the preview says so. When a program had recorded that it could not run a step because it lacked the step's handler or adapter, and the newest version names another one, that record is removed. A `realm agent` that is driving the run goes on with the newest version by itself. The run records each move in [`moves`](../run-record-and-export.md).

**A step with a new name.** Realm never guesses that a step was renamed: you say it with `--renamed`, once for each. Here the newest version calls two steps by other names, and two refunds are open: one is paid, the other waits for the manager.

```bash
realm run move --workflow refund --renamed pay=pay_refund --renamed manager_ok=boss_ok
```

```text
Run 38446c1c-2a12-4d51-951f-55192fc53861 (refund, waiting for an answer to 'manager_ok'):
  The rename of 'pay' doesn't touch this run.
  The question 'manager_ok' becomes 'boss_ok'. It stays open as it is.
  Changed, still to come: pay_refund, receipt
It fits.

Run 45567dc2-366c-447c-8dac-c75bd36347aa (refund, running):
  'pay', finished on 28 Dec, becomes 'pay_refund'. It will not run again.
  'manager_ok', finished on 28 Dec, becomes 'boss_ok'. It will not run again.
  Changed, still to come: receipt
It fits.

2 of 2 runs fit. Nothing was changed. To move those 2: realm run move --workflow refund --renamed pay=pay_refund --renamed manager_ok=boss_ok --force
```

A finished step does not run again, and the steps after it read its result under the new name. A step that failed stays failed: only `realm run resume` runs it again. The question stays the same one, so an answer in Slack after the move counts. An AI app that is working on a step when it is renamed can still send its answer under the old name. The run's history is not changed: [`realm run inspect`](realm-run-reading.md#inspect) shows an earlier attempt as `pay_refund` with `(then named pay)`. A later version can use the old name for another step, and the two are never mixed.

`--renamed` is refused, and nothing is changed for any run, when the newest version has no step of the new name, when it still has a step of the old name, when no run given has a step of the old name, or when two steps are given one new name or one step two. A run is left as it was when the new name is already another of its steps, or is another kind of step there: `'answer' is an agent step, and 'ask_first' is a question to a person: that is another step, not a new name.`

When the text of the version the run is on cannot be read any more, the run can still be moved. The preview says `The version it is held to can't be read, so the steps it had are not compared.`, and a finished step that the newest version does not have is then refused as below whenever that version has a step this run never ran.

A run does not fit, and is left exactly as it was, when:

- **its open question is gone:** the newest version has no such step, or the step asks nothing there. When the question was renamed, say so with `--renamed`. Otherwise answer it first.
- **a step is being worked on:** wait until it is done. When the program that took it is gone, the line prints the [`reclaim`](#reclaim) command that frees it.
- **a finished or failed step is gone and the version has new steps.** A new step may do the same work under another name, and moving would do it twice: a `pay` that already ran, now called `pay_refund`. When it was renamed, say so with `--renamed`. When it was really removed, name it with `--dropped`.
- **the run was not given an input the newest version needs,** or an input does not pass its `params_schema`.
- **a step still to come is handed the text of a file that is not there** (`workflow.context.<name>.raw` in its `input_map`), or that is not text in UTF-8; or the place (`.path`) of one that is not there or that [Realm keeps no copy of](../workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with). The line names the step and the file: put the file there, then move the run.
- **a cleanup step it still owes is gone:** the line prints the [`drain`](#drain) command that delivers it first.
- **it has failed or been abandoned, and nothing in it could be resumed on the newest version.** `--dropped` does not change this. `--renamed` does, when the step that failed has a new name.

A completed or aborted run is never moved.

**Exit code:** 0 when every chosen run fits, was moved, or had nothing to move. 1 when any did not fit or was not moved, and when the command was refused.

## `abandon`

```text
realm run abandon <run-id> [--reason <text>]
```

Ends an open run. Its phase becomes `abandoned`. The workflow's cleanup steps do not run.

| Flag              | What it does                                                             |
| ----------------- | ------------------------------------------------------------------------ |
| `--reason <text>` | Recorded as the run's cause. Default: `Abandoned via realm run abandon`. |

`--reason` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.

```bash
realm run abandon 00b33778-f504-4d65-93ca-6300441f41e7 --reason "upstream still down"
```

```text
Run '00b33778-f504-4d65-93ca-6300441f41e7' abandoned (phase: 'abandoned'). Reason: upstream still down.
To run the same work again, start a fresh run:
  realm workflow run /srv/shop/sync --params-from-run 00b33778-f504-4d65-93ca-6300441f41e7
  That is the directory it was registered from. This run's evidence stays at realm run inspect 00b33778-f504-4d65-93ca-6300441f41e7.
abandon is a kill — declared finalizers (if any) did NOT run and will not for this run. The graceful path is the workflow's own guard step (abort_unless), which runs them; there is no operator abort command.
```

The reason is stored text: it is masked like the record's values, and shown as its type and size while the run's declared secrets cannot all be read (`realm run inspect <id> --accept-partial-disclosure` reads it). Added after version 0.47.1.

The third line, a line of its own so it copies cleanly, is a command that starts a new run of the same workflow with the same parameters, read from this run's record: the parameters themselves are not printed. Version 0.47.1 prints them, as `--params '<json>'`.

Abandoning a run that is already abandoned changes nothing, and the first line says so: `… Already abandoned (no change this call). …`

**Who ended the run** (added after version 0.50.0). `realm run abandon` records on the run the program that ended it: its name, how the name is known, and the command. The name is `REALM_OPERATOR`'s value when it is set, and otherwise the OS user and host name, as on the steps `realm run advance` takes. Every sentence that says how the run ended then names them, such as `It was abandoned with 'realm run abandon', by ops@server-1 (from the OS user), with the reason "upstream still down".` (`It was abandoned with 'realm run abandon', by ops@server-1 (from the OS user); no reason was given.` with the default reason), and `realm run inspect` prints `Ended by: realm run abandon, by ops@server-1 (from the OS user)` under `Sealed by:`. Realm names a program, never a person. The name is plain text: your terminal shows it whole, and in piped output it is masked as environment values are: the part of it that matches an environment value of 8 characters or more, such as a long OS user name, shows as `[REDACTED]`; REALM_OPERATOR's own value is not counted. With neither `REALM_OPERATOR` nor an OS user name, nothing is recorded, and the sentence reads as before: `It was abandoned, with the reason "upstream still down".` When the OS user name is known but the host name is not, or the other way round, one line says `this program's name cannot be recorded on the runs it ends: <reason>` and no name is recorded.

A `REALM_OPERATOR` it cannot use (longer than 200 characters, or with a control character) does not stop the command: no name is recorded, the run is abandoned, and then one line goes to stderr:

```text
⚠ REALM_OPERATOR: longer than 200 characters; this ending names no program. Unset it or give it a name of at most 200 characters with no control characters.
```

A refused abandon and a run that was already abandoned print no such line.

**Exit code:** 0 if the run is abandoned, otherwise 1:

| Case                                                          | Message                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The run is waiting at a gate                                  | `Run '4233aa3c-…' is waiting on human gate 'review' (gate '70d76b3b-…'); it cannot be abandoned while its question is open. Answer it: realm run respond 4233aa3c-… --gate 70d76b3b-… --choice <one of: approve, reject>`                                                                         |
| The run ended in another way                                  | `Run '08c61d5d-…' is already terminal (failed); cannot abandon a finished run.`                                                                                                                                                                                                                   |
| The run is waiting at a gate, and its workflow's copy is gone | `Run '4233aa3c-…' is waiting on human gate 'review' (gate '70d76b3b-…'); it cannot be abandoned while its question is open. Its question cannot be answered until its workflow can be read. Repair it: realm workflow register <file>`                                                            |
| … and its copy is damaged or not a workflow                   | `Run '4233aa3c-…' is waiting on human gate 'review' (gate '70d76b3b-…'); it cannot be abandoned while its question is open. Its question cannot be answered until its workflow can be read. Repair it: re-register the workflow from its source (realm workflow register <path-to-workflow>)`     |
| … and an older Realm registered its copy                      | `Run '4233aa3c-…' is waiting on human gate 'review' (gate '70d76b3b-…'); it cannot be abandoned while its question is open. Its question cannot be answered until its workflow can be read. Re-register it with: realm workflow register <path-to-workflow>`                                      |
| … and a later Realm registered its copy                       | `Run '4233aa3c-…' is waiting on human gate 'review' (gate '70d76b3b-…'); it cannot be abandoned while its question is open. Its question cannot be answered until its workflow can be read. Use the Realm version that registered it, or register the workflow's source again with this version.` |
| `--reason` is empty or blank                                  | `--reason: empty; nothing was recorded. Give a reason, or leave it out: the default reason is 'Abandoned via realm run abandon'.`                                                                                                                                                                 |

## `cleanup`

```text
realm run cleanup --older-than <duration> [--dry-run]
```

Abandons every open run that has not changed for `<duration>`. It leaves runs that are waiting at a gate, a run whose step is held by a claim whose deadline has not passed, and a run whose step's claim names a lease that its program held when it was checked, or that could not be checked (added after version 0.50.0); a claim past its deadline, one with no recorded deadline and no lease, or one whose lease no program held, keeps nothing (added after version 0.48.0). Each run is judged at the time of the read that found it.

| Flag                      | Required | What it does                                             |
| ------------------------- | -------- | -------------------------------------------------------- |
| `--older-than <duration>` | Yes      | How long a run must have been idle.                      |
| `--dry-run`               | No       | Lists the runs that would be abandoned and changes none. |

```bash
realm run cleanup --older-than 7d --dry-run
```

```text
Would mark 4 run(s) as abandoned.
  • 0a8d87bf-b7fc-4983-96e2-3656718e231d
  • 3ebc1158-1d29-41b5-9ca5-df054a681b58
  • 6302fd4c-6a9f-4f17-b5ff-79574cb569b7
  • cba9901c-fa22-47dd-97e2-47439238d01f
abandon is a kill — declared finalizers (if any) did NOT run and will not for this run. The graceful path is the workflow's own guard step (abort_unless), which runs them; there is no operator abort command.
```

Without `--dry-run`, the first line reads `Marked 4 run(s) as abandoned.` A run it abandons shows `Sealed by: cleanup_sweep` and `Cause: Marked abandoned by realm cleanup` in `realm run inspect`.

`realm run cleanup` records the program that ran it on each run it abandons, with its name read as `realm run abandon` reads it (added after version 0.50.0). The sentence of how such a run ended then reads `'realm run cleanup', run by ops@server-1 (from the OS user), marked it abandoned.`, and `realm run inspect` prints `Ended by: realm run cleanup, run by ops@server-1 (from the OS user)`. With no name known, it reads `'realm run cleanup' marked it abandoned.` as before. A `REALM_OPERATOR` it cannot use does not stop the sweep: no name is recorded, and after the sweep marked at least one run, one line goes to stderr:

```text
⚠ REALM_OPERATOR: longer than 200 characters; the runs this cleanup marked abandoned name no program. Unset it or give it a name of at most 200 characters with no control characters.
```

A dry run and a sweep that marks no run print no such line.

**Exit code:** 0, also when no run matches. 1 for a duration that cannot be read.

## `reclaim`

```text
realm run reclaim <run-id>
realm run reclaim <run-id> --step <name> [--claimed-at <stamp>] --force
realm run reclaim --all [--workflow <id>] [--older-than <duration>] [--force]
```

When a step starts, Realm marks it in progress and, where it can, records a time by which the step must have finished. If the process running the step dies, the mark stays and the run cannot move. `reclaim` reports such marks and, with `--force`, removes one so that the step can run again. The step's work may then happen twice: if Maria's step had sent her refund when its program died, she may get a second one. For a step `realm agent` drove, [`realm run inspect`](realm-run-reading.md#a-try-that-is-not-on-the-record) shows which tools it had called (added after version 0.51.0).

| Flag                      | What it does                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--step <name>`           | The step to free. Needs `--force`.                                                                                                                                                          |
| `--claimed-at <stamp>`    | With `--step`: the time the step's claim was taken, as the command `reclaim` prints shows it. See below.                                                                                    |
| `--force`                 | Frees the step, or with `--all` every selected step.                                                                                                                                        |
| `--all`                   | Selects, across all runs, every step that is past its time with no lease, or whose lease no program held when it was checked, is declared `idempotent: true`, and is not waiting at a gate. |
| `--workflow <id>`         | With `--all`: only runs of this workflow.                                                                                                                                                   |
| `--older-than <duration>` | With `--all`: only steps that are past their time by at least this long.                                                                                                                    |

`--step`, `--claimed-at` and `--workflow` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.

With a run ID alone, it lists the steps in progress, the state of each, and what frees each:

```bash
realm run reclaim 70f9528e-4f45-4806-8690-c4e92a31760d
```

```text
Run '70f9528e-4f45-4806-8690-c4e92a31760d' (running) — in-progress claims:
  • fetch: claim_stale  (deadline: 2026-10-01T23:15:36.957Z)
      Its deadline passed at 2026-10-01T23:15:36.957Z; no result is recorded for it.
      It is not declared idempotent, so running it again may repeat its effects.
      To free it, run: realm run reclaim 70f9528e-4f45-4806-8690-c4e92a31760d --step fetch --claimed-at 2026-10-01T23:00:36.957Z --force

Reclaim re-drives a step (at-least-once — side effects may repeat). Run a step's command above to free it. realm run reclaim --all lists, across every run, the claims past their deadline whose steps are idempotent; with --force it frees them.
```

Under each step, for one past its deadline, `Its deadline passed at <time>; no result is recorded for it.` comes first; then each condition that holds, in the words listed below; then `To free it, run: <command>`, or `To free it anyway, run: <command>` while its deadline is ahead. The command carries `--claimed-at` with the time the claim was taken, when the claim records one. A step whose claim names a lease is listed by that lease, with `(taken at <time>)` after its state in place of its deadline: `healthy` when its program held it when it was checked, with `Its program held the claim's lease when it was checked; if that program is still running, the step runs twice.` among its conditions and `To free it anyway, run:` before its command; `claim_stale` when no program held it, led by `No program held the claim's lease when it was checked; no result is recorded for it.`; `claim_unknown_age` when it is absent or cannot be checked, with what the check found among its conditions. For an agent step whose claim's lease no program held, and which `realm agent` has not taken back since a person last reclaimed it, the lines end with `Or let realm agent --run-id <run> --provider <provider> --model <model> take it back and run it (this step's one automatic take-back until a person reclaims it).` (added after version 0.50.0). When a step listed names a lease, the footer says that `--all` lists the claims past their deadline with no lease, or whose lease no program held when it was checked, whose steps are idempotent. The footer leaves out `Run a step's command above to free it.` when no step above has a command, as for a run whose only step in progress waits at its question (changed after version 0.50.0). When the run's workflow cannot be read here, each step is listed all the same, with `Its workflow definition is not available here, so whether running it again is safe is not known.` among its conditions. Added after version 0.50.0, which listed a command only for a step that was not `healthy`, as `reclaim: realm run reclaim <id> --step <step> --force`.

| State               | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `healthy`           | The step's time has not passed, or its program held the claim's lease when it was checked; its program may still be running it.                                                                                                                                                                                                                                                                                                                                    |
| `claim_stale`       | The step's time has passed, or no program held the claim's lease when it was checked.                                                                                                                                                                                                                                                                                                                                                                              |
| `claim_unknown_age` | No time was recorded, and the claim names no lease, or its lease file is gone or could not be checked. This is so for an agent step a prompt or an MCP call took (`realm agent`'s own claims name a lease, added after version 0.50.0), and for every step of a workflow that has cleanup steps. Also a time that cannot be read, and a step the run keeps no claim record for (added after version 0.50.0, which listed a time that cannot be read as `healthy`). |

The time is the step's `timeout_seconds` across all its attempts plus one minute, and never less than 15 minutes after the step started.

A step that is waiting at a gate is listed with `open gate — answer it, not reclaim: realm run respond <run-id> --gate <gate-id> --choice <one of: …>`.

With `--step` and `--force`, `reclaim` first judges the claim the step holds now, and prints nothing before it is admitted. Once the step is freed, it says each condition that held, then that it is done:

```text
It is not declared idempotent, so running it again may repeat its effects.
Reclaimed step 'fetch' of run 70f9528e-4f45-4806-8690-c4e92a31760d: it can run again.
```

The conditions it can name:

- `Its deadline is ahead (<time>); if its program is still running, the step runs twice.`
- `Its claim has no deadline, so whether its program still runs is not known; if it does, the step runs twice.` (`Its claim's deadline cannot be read, so …` when the time cannot be read; `It is held with no claim record, so …` when the record keeps no claim for the step.)
- `This home has no lease file the claim names, so whether its program still holds it is not known; if the claim's program still holds it, the step runs twice.`, for a claim whose lease is absent or could not be checked (one sentence per way the check can fail: `Whether its program still holds the claim's lease was not checked on this read`, `… could not be checked: its lease file could not be opened`, `… could not be checked: the file the claim names is not a lease file`, `… could not be checked: this program cannot open its lease file for writing, which checking needs`, or `… could not be checked: accessing its lease file failed`, each ending `; if the claim's program still holds it, the step runs twice.`)
- `Its program held the claim's lease when it was checked; if that program is still running, the step runs twice.`
- `It is not declared idempotent, so running it again may repeat its effects.`
- `Its workflow definition is not available here, so whether running it again is safe is not known.` (when the run's workflow cannot be read; the reclaim still runs.)

`reclaim` runs no step. The freed step runs when a driver next calls the run. The run's record keeps an entry for the step that says it was reclaimed, with the state and the time it had, and the conditions it was freed under.

A claim that records when it was taken, and whose deadline is ahead or of unknown age, or whose lease its program held when it was checked, is freed only with `--claimed-at` set to that time: inside its window, its program may still be running. Without it, nothing is freed, and the command says what holds and the command to run:

```text
Step 'fetch' is claimed since 2026-10-01T23:00:36.957Z. Its deadline is ahead (2026-10-01T23:15:36.957Z); if its program is still running, the step runs twice. It is not declared idempotent, so running it again may repeat its effects. To reclaim this claim, run: realm run reclaim 70f9528e-4f45-4806-8690-c4e92a31760d --step fetch --claimed-at 2026-10-01T23:00:36.957Z --force
```

With `--claimed-at`, the step is freed only while that is still its claim. If another program took the step since, nothing is removed:

```text
Step 'fetch' is claimed since 2026-10-01T23:20:02.114Z, not since 2026-10-01T23:00:36.957Z as the command says; nothing was removed. See: realm run inspect 70f9528e-4f45-4806-8690-c4e92a31760d
```

A claim past its deadline, one whose lease no program held when it was checked (added after version 0.50.0), or one that records no time it was taken, is freed without `--claimed-at`. A step that is not in progress is not freed: `Step 'fetch' is not held; nothing to reclaim.`, followed by the run's ways on. A name the run's workflow does not have is refused: `Step 'fecth' is not a step of workflow 'w'; nothing was reclaimed.`, followed by the run's ways on. A step the workflow no longer names, still in progress from an older version, is freed with `Reclaimed step 'fetch' of run <id>. The workflow definition read here has no step named 'fetch'.`

With `--all`:

```text
2 claim(s) WOULD be auto-reclaimed (idempotent ∧ past-deadline ∧ non-gated):
  • 70f9528e-4f45-4806-8690-c4e92a31760d / fetch  (deadline 2026-10-01T23:15:36.957Z, EXPIRED 4s ago (2026-10-01T23:15:36Z))
  • 7252133d-1033-4300-8ddb-ff949f646a79 / fetch  (deadline 2026-10-01T23:15:34.551Z, EXPIRED 6s ago (2026-10-01T23:15:34Z))

Re-run with --force to reclaim them. WARNING: each re-executes its handler at-least-once with NO per-step human judgment — enable only for genuinely idempotent handlers.
```

When a selected claim names a lease, the header reads `… (idempotent ∧ (past its deadline with no lease, or no program held its lease) ∧ non-gated):` and its line `(taken at <time>; no program held the claim's lease when it was checked)` (added after version 0.50.0).

With `--all --force`:

```text
⚠ Auto-reclaiming 1 claim(s); each re-executes its handler — side effects may repeat.
  ✓ 7252133d-1033-4300-8ddb-ff949f646a79: Reclaimed 'fetch' (was claim_stale). It is eligible again — the next driver will re-drive it.
Reclaimed 1/1 selected claim(s).
```

Each selected claim is freed only while it is still the claim `--all` read when it selected it, judged with the workflow definition it read then (added after version 0.50.0). One that another program took since is not freed, and the others go on: `✗ <run-id> / '<step>': claimed since <time>, not since <time> when selected; nothing was removed.` Any other refusal reads `✗ <run-id> / '<step>': <why>`. `--all` frees only claims past their deadline, or whose lease no program held when it was checked, whose steps are declared `idempotent: true`, and it holds a claim to the one it read only from its selection to its write.

When nothing is selected, it prints `No auto-reclaimable claims found (idempotent ∧ concrete-past-deadline ∧ non-gated).` A run with no step in progress gets `Run '<id>' (running) has no in-progress claims. Nothing to reclaim.`, and a run that has ended gets `Run '<id>' is terminal (completed); it has no reclaimable claim.`

**Exit code:** 0 when the step is freed, also when there is nothing to free. 1 when the reclaim is refused (a name the workflow does not have, a claim that needs `--claimed-at`, a `--claimed-at` that is not the claim's, the step a question is open on, a run that has ended), and for a combination that cannot be used:

```text
Provide a <run-id> to inspect/reclaim, or use --all for batch mode.
Refusing to reclaim 'fetch' without --force. See realm run reclaim 70f9528e-4f45-4806-8690-c4e92a31760d, which prints each held step's command.
--force requires --step <name> (or use --all for batch). Run without arguments to see a dry-run.
--workflow and --older-than are only valid with --all.
Cannot combine a <run-id> with --all. Use one or the other.
--step is a per-run flag; it cannot be combined with --all.
--claimed-at requires --step <name>.
--claimed-at is a per-step flag; it cannot be combined with --all.
```

## `drain`

```text
realm run drain <run-id> [--force] [--expired] [--project <dir>] [--extensions-module <path>]
realm run drain <run-id> --void <finalizer>
realm run drain --all [--force] [--expired]
```

A workflow's cleanup steps, the steps with `execution: finalizer`, run after the run has ended. If the process stops before they finish, the run stays ended and still owes them. `drain` reports the cleanup steps a run owes and, with `--force`, runs them.

| Flag                         | What it does                                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `--force`                    | Runs the cleanup steps.                                                                                        |
| `--all`                      | Every run that owes a cleanup step that can be run now.                                                        |
| `--void <finalizer>`         | Cancels one owed cleanup step without running it. Acts at once, without `--force`.                             |
| `--expired`                  | Also carries out gates whose time has passed. See [Gates](../workflow/gates.md#what-happens-at-expiry).        |
| `--project <dir>`            | The project whose `realm.yaml` applies if the workflow has no project of its own. Default: the current folder. |
| `--extensions-module <path>` | Loads this code file in place of the files named by the workflow's `extensions`.                               |

`--project` and `--extensions-module` refuse a value that starts with `-`, except a lone `-`; write `--option=value` for one.

Without `--force`, it reports:

```text
Run '64e1c3a6-5882-4955-a796-a03355fe97f4' (completed) — pending finalizers, rank order:
  • [0] release: actionable — would lease and run on --force, if its handler resolves on this surface

Re-run with --force to actually drain. Use --void <finalizer> to void one instead.
```

A cleanup step that another process took less than its lease time ago is reported as held: that process may still be at it, or it has died, and Realm cannot tell which. The lease here was 30 seconds:

```text
  • [0] release: lease held until 2026-10-01T23:01:37.538Z — a program took it and may still be running it
```

With `--force` while that lease has not passed, the pass stops at that step and runs nothing more: it prints `⚠ finalizer '<name>' left pending — held by another drainer's lease until <time> (realm cannot tell whether it is still running)`, then `Cleanup step left pending: '<name>' — held by another drainer's lease until <time> (realm cannot tell whether it is still running) — after <time>: realm run drain <id> --force`, and exits 1 — never `has no pending finalizers`. After that time the command runs it. Added after version 0.46.0.

With `--force`:

```text
Drained run '64e1c3a6-5882-4955-a796-a03355fe97f4'.
```

With `--void`:

```text
finalizer 'release' voided by operator — may have executed without a recorded mark (its lease had already expired)
```

With `--all`, and then with `--all --force`:

```text
3 run(s) WOULD be drained:
  • 1bdb1307-af8b-4016-8189-f054621411b9
  • 41a348b2-e48e-48ee-8622-21df7135688e
  • 64e1c3a6-5882-4955-a796-a03355fe97f4

Re-run with --force to actually drain them.
```

```text
  ✓ 1bdb1307-af8b-4016-8189-f054621411b9: drained
Drained 1/1 run(s).
```

With `--expired`, a gate whose time has passed is reported first, with the choice it would be settled with. If the settled choice would make a guard step ready, the report says what the guard would then do: `would pass`, `would pass and complete the run`, `would then abort the run (<reason>)` or `would then fail the run (<reason>)`. Nothing is written:

```text
Run '0e0ace7e-e57c-400c-a63a-eaf685688d19': gate EXPIRED 18s ago (2026-10-09T09:14:00Z) — would enact settle_default 'hold'; guard 'only_if_shipping' would then abort the run (The order was held.) on --force.
Run '230b0939-9c61-40e4-8b6f-910594a81e92': gate EXPIRED 17s ago (2026-10-09T09:14:01Z) — would enact settle_default 'ship'; guard 'only_if_shipping' would pass on --force.
```

The report leaves the guard out when the run's registered workflow cannot be read.

With `--expired --force`, the gate is carried out. The same write decides the guard, and its lines follow. Then the run's cleanup steps are drained as usual:

```text
✓ gate enacted (settle_default 'hold').
Guard step 'only_if_shipping' aborted the run.
Reason: The order was held.
Run '0e0ace7e-e57c-400c-a63a-eaf685688d19' has no pending finalizers. Nothing to drain.
```

```text
✓ gate enacted (settle_default 'ship').
Guard step 'only_if_shipping' passed.
Run '230b0939-9c61-40e4-8b6f-910594a81e92' is not terminal (phase: 'running') — nothing further to drain.
An agent step is ready: 'ship' — drive it with realm agent --run-id 230b0939-9c61-40e4-8b6f-910594a81e92 --provider <provider> --model <model>
```

When the enacted gate leaves `auto` steps only the engine runs, one more line names them. Added after version 0.46.0:

```text
✓ gate enacted (settle_default 'approve').
Run 'daeede5e-c0dd-4b88-9caf-6efa089902dd' is not terminal (phase: 'running') — nothing further to drain.
To run the step the engine owes ('after'): realm run advance daeede5e-c0dd-4b88-9caf-6efa089902dd
```

When a step it names needs a handler or adapter other than the `filesystem` adapter and the `check_quotes` handler, which every Realm program has, `, from a program that has handler '<name>'` (or `adapter '<name>'`) comes before the `:`. drain loads a project's code only with `--force` on a run that has ended, so for a run still going it cannot check. Added after version 0.48.0.

When it leaves nothing that can run from here, the steps that cannot run and the way out follow instead. Added after version 0.46.0:

```text
✓ gate enacted (settle_default 'approve').
Run '1d703406-777f-4bc6-a6bc-6058b4d8f490' is not terminal (phase: 'running') — nothing further to drain.
'compute' cannot run (input_schema): Invalid input for step 'compute': the input must have required property 'n'.
'compute' takes its input from an operator, checked against its input_schema; no realm command supplies it.
Run 1d703406-777f-4bc6-a6bc-6058b4d8f490 stays open (phase 'running'): for 'compute', the engine gives it no input, so correct its input_schema and register the workflow again; then, after a fix, realm run move 1d703406-777f-4bc6-a6bc-6058b4d8f490 --force and realm run advance 1d703406-777f-4bc6-a6bc-6058b4d8f490 — or end it: realm run abandon 1d703406-777f-4bc6-a6bc-6058b4d8f490
```

When it leaves no work for the engine and nothing that cannot run, but an agent step ready or a step in flight in another program, the line `realm run advance` prints for it follows (the guard that passed above leaves the agent step `ship` ready). Added after version 0.46.0, which prints nothing after `nothing further to drain.` there:

```text
✓ gate enacted (settle_default 'approve').
Run '7d2e9b14-5a3c-4f81-b0e6-93c4a1f2d857' is not terminal (phase: 'running') — nothing further to drain.
'pack' is held; wait for it. Its deadline is ahead (2026-10-09T10:13:40.512Z); if its program is still running, the step runs twice. It is not declared idempotent, so running it again may repeat its effects. To free it anyway, run: realm run reclaim 7d2e9b14-5a3c-4f81-b0e6-93c4a1f2d857 --step pack --claimed-at 2026-10-09T09:12:40.512Z --force
```

With `--all --expired`, the list names what each gate declared, without the choice or the guard. With `--force`, what each guard did is printed under its run:

```text
2 run(s) WOULD be drained:
  • 962cb7f0-a894-4592-aadc-a4907ef14c9c: gate EXPIRED 41s ago (2026-10-09T09:13:37Z) — would enact settle_default
  • ce8296d1-c5d3-4ea6-b62c-7dc0f795fb09: gate EXPIRED 40s ago (2026-10-09T09:13:38Z) — would enact settle_default

Re-run with --force to actually drain them.
```

```text
  ✓ 962cb7f0-a894-4592-aadc-a4907ef14c9c: gate enacted
    Guard step 'only_if_shipping' passed.
  ✓ ce8296d1-c5d3-4ea6-b62c-7dc0f795fb09: gate enacted
    Guard step 'only_if_shipping' aborted the run.
    Reason: The order was held.
Drained 2/2 run(s).
```

When there is nothing to do, it prints one of:

```text
Run '03431f4f-7b71-4ad0-98b1-f1d51cc5c4c8' has no pending finalizers. Nothing to drain.
Run 'cba9901c-fa22-47dd-97e2-47439238d01f' is not terminal (phase: 'running') — nothing to drain. To end the run: realm run abandon cba9901c-fa22-47dd-97e2-47439238d01f
Run 'daeede5e-c0dd-4b88-9caf-6efa089902dd' is not terminal (phase: 'running') — nothing to drain. To run the step the engine owes ('after'): realm run advance daeede5e-c0dd-4b88-9caf-6efa089902dd
To end the run instead: realm run abandon daeede5e-c0dd-4b88-9caf-6efa089902dd
Run '573ff99d-44fc-42c9-98e8-c394fed45e6e' is not terminal (phase: 'running') — nothing to drain. 'compute' cannot run (input_schema): Invalid input for step 'compute': the input must have required property 'n'. 'compute' takes its input from an operator, checked against its input_schema; no realm command supplies it. Run 573ff99d-44fc-42c9-98e8-c394fed45e6e stays open (phase 'running'): for 'compute', start a run with params that fit, or correct its input_schema and register the workflow again; then, after a fix, realm run move 573ff99d-44fc-42c9-98e8-c394fed45e6e --force and realm run advance 573ff99d-44fc-42c9-98e8-c394fed45e6e — or end it: realm run abandon 573ff99d-44fc-42c9-98e8-c394fed45e6e
Run 'e1a7c2b4-6d90-4f3e-8b25-0c7d9e1f4a68' is not terminal (phase: 'running') — nothing to drain. An agent step is ready: 'write' — drive it with realm agent --run-id e1a7c2b4-6d90-4f3e-8b25-0c7d9e1f4a68 --provider <provider> --model <model>
To end the run instead: realm run abandon e1a7c2b4-6d90-4f3e-8b25-0c7d9e1f4a68
Run '5b3f90de-2c47-4a18-9e6d-f81a0b7c3d25' is not terminal (phase: 'running') — nothing to drain. 'fetch' is held; wait for it. Its deadline is ahead (2026-10-09T10:15:02.338Z); if its program is still running, the step runs twice. It is not declared idempotent, so running it again may repeat its effects. To free it anyway, run: realm run reclaim 5b3f90de-2c47-4a18-9e6d-f81a0b7c3d25 --step fetch --claimed-at 2026-10-09T09:14:02.338Z --force
To end the run instead: realm run abandon 5b3f90de-2c47-4a18-9e6d-f81a0b7c3d25
Run '22efc6a7-01f8-4256-9d2f-74621b621d28' is not terminal (phase: 'gate_waiting') — nothing to drain. To go on, answer its question first: realm run respond 22efc6a7-01f8-4256-9d2f-74621b621d28 --gate 817f3921-6ddd-4bda-9506-762892ae37e7 --choice <one of: approve, reject>
The answer can end the run by itself; if it does not, realm run respond names what the run owes next, and realm run abandon 22efc6a7-01f8-4256-9d2f-74621b621d28 ends it.
Run '94bf33c8-3933-47c4-ad50-556d0b298e6c' is not terminal (phase: 'gate_waiting') — nothing to drain. Its gate EXPIRED 25s ago (2026-10-09T09:13:53Z). To see what the expiry will do: realm run drain 94bf33c8-3933-47c4-ad50-556d0b298e6c --expired
To carry it out: realm run drain 94bf33c8-3933-47c4-ad50-556d0b298e6c --expired --force
No runs with an actionable pending finalizer.
```

The runs after the second — the work the engine owes, a step that cannot run and the way out, an agent step that is ready, a step in flight in another program, each with the way out after it — were added after version 0.46.0, which prints the second line's `To end the run: realm run abandon <id>` for every run in `running`. The second line is now for a run with none of these. A command ends its line: where the way out follows it, it is the next line (added after version 0.46.0, which printed them on one line, the command followed by a full stop). At a question, the second line says that after the answer `realm run respond` names what the run owes next (added after version 0.46.0, which named only `realm run abandon` for a run still open after the answer). A step in flight in another program gets its held line, as `realm run advance` prints it (added after version 0.50.0). When the run's workflow cannot be read, its held steps get `Its workflow definition cannot be read here; realm run reclaim <id> lists each held step's command.` (added after version 0.50.0).

In the `To run … the engine owes` line of a run still going, `, from a program that has handler '<name>'` (or `adapter '<name>'`) comes before the `:` when a step it names needs a handler or adapter other than the `filesystem` adapter and the `check_quotes` handler, which every Realm program has. Added after version 0.48.0.

**Exit code:** 0 if every cleanup step it tried ran, and when there is nothing to do. 1 if a cleanup step is left owed after `--force`, if `--force` prints one of the seven `is not terminal … nothing to drain` lines above, or for one of:

```text
Provide a <run-id>, or use --all for batch mode.
Finalizer 'release' is 'voided', not 'pending' — nothing to void.
No finalizer ledger entry named 'nope' on run '41a348b2-e48e-48ee-8622-21df7135688e'.
Finalizer 'release' has an active drain lease (expires 2026-10-01T23:02:59.535Z) — a program took it and may still be running it. Wait for the lease to expire (bounded — leases are clamped to 300s) and retry. Not force-bypassable.
```

When its output goes to a file or a pipe, `realm run drain` runs its work in a second process and keeps the first to mask what reaches the file or pipe, as `realm agent` does; `kill` on the first process stops both.

A cleanup step that ran a project's or host's code in place of one of Realm's built-ins gets a line, `⚠ Step '<step>' was served by <code>.`, with the pass's other warnings (in a pass over many runs, after the run's ID). Added after version 0.50.0.

## `purge`

```text
realm run purge <run-id> [--force]
realm run purge --older-than <duration> [--workflow <id>] [--force]
```

Deletes finished runs, with their refused answers and trace entries, and any `outbound` and `unsaved_tries` rows. A deleted run cannot be brought back. Runs that have not ended are never deleted. What a run saved for later runs with [`remember`](../workflow/step-fields.md#what-a-step-remembers-for-later-runs) stays: see [`realm memory`](realm-memory.md).

| Flag                      | What it does                                                   |
| ------------------------- | -------------------------------------------------------------- |
| `--force`                 | Deletes. Without it, `purge` lists what it would delete.       |
| `--older-than <duration>` | Selects every finished run that has not changed for this long. |
| `--workflow <id>`         | With `--older-than`: only runs of this workflow.               |

`--workflow` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.

```bash
realm run purge --older-than 30d
```

```text
3 run(s) WOULD be purged (7.2 KB to free):
  • 08c61d5d-8db8-4556-87e4-0ba4cc76dc6c  (failed, 2.4 KB)
  • 5ef64237-9f2d-4624-84c8-9686feb38998  (completed, 2.4 KB)
  • d0375dc9-35f5-462b-b12c-f145b404f276  (abandoned, 2.5 KB)

1 of 3 selected run(s) are resumable via 'realm run resume' — purging would destroy that path permanently.
Re-run with --force to actually delete.
```

With `--force`:

```text
Purged 2/3 run(s) (4.9 KB freed, store-reported; realm.db shrank by 4.0 KB). 0 already gone, 1 blocked, 0 failed.
Copies of the deleted runs in backups made before this purge are not touched.
  ⚠ 5ef64237-9f2d-4624-84c8-9686feb38998: drain_pending
1 of 3 selected run(s) were resumable via 'realm run resume' — purging has destroyed that path for them.
```

| Count          | Means                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------ |
| `Purged`       | Runs deleted, of the runs selected.                                                        |
| `already gone` | Runs that something else deleted first.                                                    |
| `blocked`      | Runs kept. `drain_pending` means the run still owes a cleanup step; see [`drain`](#drain). |
| `failed`       | Runs that could not be deleted because of an error.                                        |

When a copy of project code was kept only for runs that are gone, `purge --force` removes it (see [`code/`](../environment-and-files.md)) and prints one more line, such as `Removed 2 copies of project code that no run needs (4.1 MB).` The copies of [files that a workflow lists](../workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with) go the same way and are counted on the same line: `Removed 1 copy of project code and 2 copies of listed files that no run needs (4.2 MB).` A kept [Node](../environment-and-files.md) that no run needs goes the same way: `Removed Node 22, which no run needs (121 MB).` Added after version 0.51.0.

The bytes freed are what the store reports for the deleted runs; `realm.db shrank by` is what the file gave back on disk — a floor: SQLite gives back whole pages, and only once nothing is left on them — a page that still holds other rows stays, and so does each table's first page, so a few small runs often give back nothing — and pages still in the write-ahead log do not show in it yet. When another process was using the log, one more line says `realm.db's log was not reset: another process was using it. The space is returned at a later checkpoint; the deleted text may stay readable in realm.db-wal until a later purge resets the log.`

When the runs saved entries that are still in memory, one line says how many. The preview says `They saved 3 entries for later runs. Those stay: see realm memory list.`; with `--force` the line starts `These runs saved 3 entries`, and counts only the runs that were deleted. For one run it says `It saved` and `This run saved`. The count includes entries past their keep time. Added after version 0.50.0.

When the store's free pages could not all be returned, one more line says so: `realm.db's free pages were not all returned: <reason>. The next purge that deletes a run returns them.` `realm db check` reports the free-page count.

A run that changed after `purge` selected it is reported `blocked` and kept whole — a run that was resumed with the sentence that it is no longer terminal, and any other change, such as a cleanup step that completed, as `changed_since_selected` (added after version 0.48.0). A blocked run keeps every row: a run that owes a cleanup step is blocked as `drain_pending` with its trace entries and refused answers kept, and a dry run lists it among the runs that would be purged.

The line about `realm run resume` counts the selected runs that had a failed step `resume` could have made runnable again: a failed cleanup step is not counted, since `resume --from` refuses it. A run whose workflow cannot be read is counted when it has any failed step: `resume` refuses it until the workflow can be read again, and only the workflow tells a cleanup step from another.

Given a run ID in place of `--older-than`, `purge` works on that one run:

```text
1 run(s) WOULD be purged (2.7 KB to free):
  • 03431f4f-7b71-4ad0-98b1-f1d51cc5c4c8  (completed, 2.7 KB)

None of the 1 selected run(s) are resumable via 'realm run resume'.
Re-run with --force to actually delete.
```

When no run is old enough, it prints `No eligible runs found to purge.`

**Exit code:** 0, also when a run was blocked or nothing matched. 1 if a run could not be deleted because of an error, or for one of:

```text
Provide a <run-id> to purge, or use --older-than for batch mode.
Cannot combine a <run-id> with --older-than. Use one or the other.
Refusing to purge 'f78b61ba-3464-4802-8bc0-03fcaaeebb8d': not terminal (phase: 'gate_waiting').
```

## `migrate`

```text
realm run migrate --stamp-seals [--force] [--detailed-exitcode]
```

Since version 0.39, a run that ends records what ended it, which `realm run inspect` prints as `Sealed by`. `migrate --stamp-seals` works out that value for finished runs written by older versions and stores it. It does not change a run's time of last change.

| Flag                  | Required | What it does                                                                                                                |
| --------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `--stamp-seals`       | Yes      | The only kind of migration.                                                                                                 |
| `--force`             | No       | Writes. Without it, `migrate` lists what it would write.                                                                    |
| `--detailed-exitcode` | No       | Exits with 2 if a finished run is left whose ending cannot be worked out, or whose record disagrees with its stored ending. |

On two runs written by version 0.38:

```bash
realm run migrate --stamp-seals
```

```text
2 run(s) WOULD be stamped:
  • 9a45ca3c-2df1-4daf-ac77-832344422fed: complete (phase completed)
  • c9334380-2d09-463e-96c1-2a98f98a66c9: abandon_requested (phase abandoned)
Re-run with --force to actually stamp.
Residue: 2 terminal run(s) still without a recorded seal arm.
```

With `--force`, the first lines become:

```text
Stamped 2 run(s) with their seal arm.
  • 9a45ca3c-2df1-4daf-ac77-832344422fed: complete (phase completed)
  • c9334380-2d09-463e-96c1-2a98f98a66c9: abandon_requested (phase abandoned)
Residue: 0 terminal run(s) still without a recorded seal arm.
```

A run stamped in this way shows `Sealed by: complete (recovered by classifier)` in `realm run inspect`.

When every finished run has the value already:

```text
Nothing would be stamped — every terminal run already carries its seal arm.
3 run(s) already stamped, and their arms agree with the record.
Residue: 0 terminal run(s) still without a recorded seal arm.
```

**Exit code:** 0. 1 if a write failed, or if `--stamp-seals` was not given. 2 only with `--detailed-exitcode`, as described above.

## `import`

```text
realm run import <path...>
```

Added after version 0.48.0. Brings Realm's own JSON documents into the store: run records, as the old store kept them in its `runs/` folder, and the files [`realm run export`](realm-run-reading.md#export) writes. Each `<path>` is a file, or a folder whose `.json` files are imported. A folder is read for the `.json` files directly in it, not below it; its other entries are not read, and the command counts them. A run already in the store is never overwritten, and the files you give are never moved, changed or deleted.

Before the store is opened and before any file is read, every `<path>` is looked at. The first one that cannot be imported from is named, and nothing is imported: `Error: <path>: no such file or folder`, `Error: <path>: neither a file nor a folder`, `Error: <path>: no .json files (a folder is read for .json files directly in it, not below it)`, or `Error: <path>: <the system's reason>`. The store's own refusals, such as a home that still holds the old store's folders, are one `Error:` line, and nothing is imported.

Each file gets one line, in the order of the arguments, a folder's files in the order of their names by character code (`10.json` before `2.json`, `B.json` before `a.json`): a word, two spaces, the file, and after a colon why it was not imported.

| Word        | What it means                                                                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `imported`  | The run was not in the store, and now is.                                                                                                                                           |
| `unchanged` | The run is in the store with the same content. Nothing was done.                                                                                                                    |
| `diverged`  | The store holds the run at another version, or with other content at its version, or a live run already holds its idempotency key; the line names that run. The stored run is kept. |
| `purged`    | The run was deleted from this store, on the day the line names. It is not brought back.                                                                                             |
| `legacy`    | A run or an export in a format this Realm does not read: an old `state`-shaped record, a record whose times are not in the current form, or an export older than version 4.         |
| `not_a_run` | Not a run record or an export, or a file that could not be read. The line says which.                                                                                               |

A line ends with notes in square brackets when there is more to say: `run_phase re-derived` when the phase a record carried is not the one its record gives (the store keeps the one it works out), `exported with <n> values hidden` for an export that hid values, and, in this version, `wal_not_imported`, `attempts_not_imported`, `sealed_not_imported` and `unsaved_tries_not_imported` (added after version 0.51.0) for an export's write-ahead log, failed attempts, sealed artifacts and unsaved tries, which are not imported. An export is masked when it is written, and an import takes a file's values as they are: a run imported from an export holds its hidden values, and over the same run already in the store it reads `diverged`. The old store's `<id>.attempts.jsonl` files are not `.json` files: they are not imported.

On a folder holding a run record, an export, a file that is not a run and a note:

```bash
realm run import ./old-runs
```

```text
imported  ./old-runs/2f0c6d1e-4b7a-4c1e-9a3d-5e8f1b2c3d4e.json
imported  ./old-runs/9b4e2a7c-1d3f-4e5a-8b6c-7d9e0f1a2b3c.realm.json  [wal_not_imported: 1 line]
not_a_run  ./old-runs/broken.json: neither a run record nor an export (it has no id)
3 files: 2 imported, 1 not a run.
Ignored 1 entry that is not a .json file.
```

After the files' lines, one line counts the files by word; when a folder's entries were not read, one more line counts them.

When the store refuses a write for a reason that is not the file's (it stays busy, its disk is full, it cannot be written), or a file meets an error nothing expects, the import stops at that file. The lines already printed stand, then `Error: stopped at <path>: <message>`, and what to do: `<n> files were not started; run the same command again: runs already imported read unchanged.`, or, for an error nothing expects, its stack and `<n> files were not started; fix or move that file, then run the command again.` No count line is printed.

As in the CLI's other output, a path under your home folder has the home folder's name hidden when the output is piped or logged.

**Exit code:** 0 when every file was `imported` or `unchanged`. 1 when any file was not, when a path is refused, or when the import stopped. Running the same command again is safe: the runs it imported read `unchanged`. A folder that holds runs in an old format exits 1 even when every other file imported: their lines say `legacy`.

## See also

- [Operate runs](../../guides/operate-runs.md)
- [`realm run`: commands that read](realm-run-reading.md)
- [Handle failure](../../guides/handle-failure.md)
- [Upgrade Realm](../../guides/upgrade.md)
