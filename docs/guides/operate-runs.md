# Operate runs

<!-- description: For the person who looks after runs: find the runs that need attention, get each kind moving again or end it, and keep the store tidy. -->

This guide is for the person who looks after runs once workflows are in use. It shows how to find the runs that need attention, how to get each kind moving again or end it, and how to keep the store tidy. Every output shown is from a real run of the command.

## Find the runs that need attention

List the runs, newest first:

```bash
realm run list
```

It prints one line for each run: its ID, workflow, phase, last change and number of steps.

```text
566ba1b6-8e67-4255-9fd9-ed9b270b452d  sync v1  abandoned  10/2/2026, 12:33:38 AM  1 step(s)
7be2233c-2f2d-4f22-98cd-f561496c129b  sync v1  failed  10/2/2026, 12:32:56 AM  3 step(s)
```

Narrow the list with `--status <phase>` or `--workflow <id>`.

To see only the runs that need someone — such as a run that cannot go on until its workflow is corrected (listed the moment it cannot), or an open run that has not moved for a while — use `--stuck`:

```bash
realm run list --stuck
```

It prints:

```text
No stuck runs found (threshold 24h).
```

By default a run counts as stuck after 24 hours without a change. Set another limit with `--older-than`, for example `--older-than 30m`. A run that is listed says why:

```text
Stuck runs (threshold 0m):
f4dee18d-e5a4-4989-885d-bea2a7b60483  sync v1  running  2026-10-01T21:35:37.208Z  1 step(s)  idle: 0s ago (2026-10-01T21:35:37Z)
```

## Look at one run

```bash
realm run inspect <run-id>
```

The first lines say where the run stands and, for a finished run, what ended it:

```text
Phase: failed
Sealed by: step_failure
Cause: Step 'fetch' failed: Step 'fetch' failed after 3 attempts
Completed: page_on_call, release_lock
Failed: fetch
  fetch: SERVICE_RATE_LIMITED (SERVICE) — stopped: attempts; next: report_to_user (attempt 3); code: the project's ./registry.mjs (entry file sha256 3c9e5a1f7b20) — upstream returned 503
Skipped: summarise
```

The line under `Failed:` was added after version 0.50.0. Further down, `Run Health` lists anything Realm finds wrong with the run, and `Drive failures` lists the times a driver gave up on it. See [Evidence](../concepts/evidence.md) for how to read the rest.

## Decide what to do

| The run is                            | Do this                                                                                            |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `gate_waiting`                        | Answer the gate. See [Waiting at a gate](#waiting-at-a-gate).                                      |
| `running`, and its driver has stopped | Start a driver on it again. See [Open, with no driver](#open-with-no-driver).                      |
| `failed`, and the cause is now fixed  | Resume it. See [Failed](#failed).                                                                  |
| open, on an earlier workflow version  | Leave it, or move it. See [Move an open run to a new version](#move-an-open-run-to-a-new-version). |
| open, and should not continue         | Abandon it. See [No longer wanted](#no-longer-wanted).                                             |
| finished, and old                     | Purge it. See [Keep the store tidy](#keep-the-store-tidy).                                         |

## Waiting at a gate

`realm run inspect` shows the gate's ID and choices. Answer with:

```bash
realm run respond <run-id> --gate <gate-id> --choice <choice>
```

See [Add a human gate](human-gates.md#6-answer-it).

## Open, with no driver

A run in `running` moves only when a driver calls it. If the driver has stopped, start one on the same run. When the run owes the engine work — an `auto` step or a guard, as the `Owed to the engine:` line of `realm run inspect` says — run it from your shell, with no model and no key:

```bash
realm run advance <run-id>
```

It stops where the run next needs something else, such as an agent step or a question, and says which. An agent step needs a driver with a model:

```bash
realm agent --run-id <run-id> --model <model>
```

`<model>` is the model to drive the run with. Leave `--model` out when the workflow names its models: a model given here wins over the workflow's [`defaults.model`](../reference/workflow/top-level-fields.md#defaults) (added after version 0.51.0). Give the flags you drove the run with: the model flags (`--provider-module`, or `--provider`, `--model`, `--effort`, `--base-url` and `--strict-base-url`) as you used them, and `--extensions-module`, `--project`, `--schema-retries`, `--llm-timeout`, `--mint-writer-nonce`, `--prompt-cache` or `--cache-diagnostics off` if you used them. Realm records the model each request named and the caching it asked for, but not the other flags: `realm run inspect` shows the model and the caching setting of each request on its cost line (added after version 0.47.0), the provider of a drive failure, and the extension module the run loaded under `Extension Identity`. A run started by `realm workflow run` was never driven by a model: name any provider and model you want. Version 0.45.0 has a default model, so `--model` can be left out there.

An assistant connected over MCP can pick the run up as well, by asking for its state and following the reply.

## Failed

When the cause of a failure has been fixed, re-enable the failed step:

```bash
realm run resume <run-id> --from <step>
```

It prints:

```text
Resumed run '4a0eafe2-afff-40ca-8b89-ad0e92db1a9c': step 'fetch' re-enabled and run reset to 'running'.
To run the step the engine owes ('fetch') without a model: realm run advance 4a0eafe2-afff-40ca-8b89-ad0e92db1a9c
```

The run is open again. Steps that had completed stay completed; the named step will run again. `fetch` is a step only the engine runs, so the second line names the call that runs it, with no model. When the step that is ready again is an agent step, the second line is `Drive it with: realm agent --run-id <run-id> --provider <provider> --model <model>` instead, with `<provider>` and `<model>` to fill in as above (without `--model <model>` when every step still to come has a model in the workflow, added after version 0.51.0), and a third line names the other flags to add. The `realm run advance` line was added after version 0.46.0, which prints the `Drive it with:` lines for every step. Version 0.45.0 prints the `Drive it with:` line without `--provider <provider> --model <model>`, and nothing after it.

`--from` must name a step the run lists under `Failed`. For any other step, the command refuses:

```text
Step 'fetch' is not in failed_steps for run '44df45a3-630d-4679-961e-4cc1616307b4'.
```

A failed run stays on the workflow version it began with. When you fixed the cause in the workflow itself and registered it again, `resume` prints one line more:

```text
It goes on with an earlier version of refund. To use the newest: realm run move f9b2993d-8b47-4614-b0ed-91efe6241a77 --force
```

Run that command before the next one, or the step runs as it was and fails again. Added after version 0.51.0.

**When you fixed the cause in your code,** the run needs the same move. A run keeps the project code it was started with: Maria's refund failed because of a bug in `pay.ts`, you corrected and saved `pay.ts`, and the refund still has the file with the bug. The lines printed when the step fails say so, and give the commands in the order to type them:

```text
Stopped: 'pay' failed: Handler 'pay' threw: the bank wants the amount in cents
This run uses the code kept on 28 Dec, 09:24. The project's code has changed since: `pay.ts`. To use today's: realm run move 727df288-3c5b-4837-ae05-3e5dc7880d03 --force
Stopped: the run has ended (failed) — to make 'pay' runnable again: realm run resume 727df288-3c5b-4837-ae05-3e5dc7880d03 --from pay
```

First `move`, then `resume`, then the command that `resume` prints: the refund is paid once, by the corrected code. When you correct the file only after the step has failed, `resume` prints the sentence. An assistant connected over MCP reads it too, and asks you to run the `move`. Nothing is said when the code has not changed. When the bug was in a script [listed under `workflow_context`](../reference/workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with), the command also has `--take` and the script's name there. Added after version 0.51.0.

A run that was `aborted` cannot be resumed. Start a new run.

## Move an open run to a new version

A run ends by the version of the workflow it began with. Registering a new version changes nothing for the runs that are open. When one of them should take the new version, move it. The same holds for your project's code: a run goes on with the handlers and adapters it was started with, and the move brings today's. Added after version 0.51.0.

Here Maria's refund waits for the manager. After the manager, finance has to approve it too. You take the finance approval out of the workflow and register it again:

```bash
realm workflow register refund
```

```text
Registered: refund v1 (2 steps)
1 open run stays on an earlier version, changed today. See what moving it would change: realm run move --workflow refund
```

Look at what would change for Maria's run. This writes nothing:

```bash
realm run move <run-id>
```

```text
Run 3fabdc8f-8a08-4694-a94d-dda729c67e0d (refund, waiting for an answer to 'manager_ok'):
  Will not run any more: finance_ok
  Changed, still to come: pay
It fits. Nothing was changed. To move it:
  realm run move 3fabdc8f-8a08-4694-a94d-dda729c67e0d --force
```

If that is what you want, run the last line. It prints the same changes, then `Moved.` and what comes next:

```text
Moved.
A question is open — realm run respond 3fabdc8f-8a08-4694-a94d-dda729c67e0d --gate 5cdc86b5-ec60-46ba-97e7-11594d98b91c --choice <one of: approve, refuse>
```

The question the manager already has stays open. When the manager approves, the refund is paid, and nobody asks finance.

`realm run move --workflow refund` shows every open run of the workflow at once, and with `--force` moves the ones that fit.

**When only the code changed,** the preview names the files that differ:

```text
Run 6cc50588-3d95-4ae3-a42e-b6f7ccec8d8f (refund, waiting for an answer to 'ask'):
  The steps still to come are the same.
  Its code was kept on 28 Dec, 09:38. Today's is different:
    changed: pay.ts
It fits. Nothing was changed. To move it:
  realm run move 6cc50588-3d95-4ae3-a42e-b6f7ccec8d8f --force
```

`realm workflow register` also names the open runs that are behind in their code alone. What a run keeps of your code, and what it does not, is in [Project extensions](../reference/project-extensions.md#which-code-a-run-runs).

**A run that does not fit** is left exactly as it was, and the command says why. Here `pay` had already run when the workflow was changed to call that step `pay_refund`:

```text
Run ccd3fc16-2051-4b90-adfc-ef536ca25d02 (refund, running):
It doesn't fit the newest version, and nothing was changed:
  'pay' has already run (it finished), and the newest version doesn't have it but has new steps: pay_refund. If one of them does the same work, moving would do it twice. If 'pay' was renamed, say so: --renamed pay=<new name>. If it was really removed: --dropped pay
```

Realm cannot know that `pay_refund` is the same step, and running it would pay the customer twice. You know it, so say it:

```bash
realm run move <run-id> --renamed pay=pay_refund
```

```text
Run ccd3fc16-2051-4b90-adfc-ef536ca25d02 (refund, running):
  'pay', finished on 27 Dec, becomes 'pay_refund'. It will not run again.
  Changed, still to come: receipt
It fits. Nothing was changed. To move it:
  realm run move ccd3fc16-2051-4b90-adfc-ef536ca25d02 --renamed pay=pay_refund --force
```

Moved, the run goes on after the payment, and the steps that follow read its result as `pay_refund`. Give `--renamed` once for each step with a new name. It works for an open question too: the manager can still answer the one in Slack. Use `--dropped pay` only when the step was taken out and no new step does what `pay` did.

**A run that cannot go on because of a mistake in the workflow** needs a move too: correct the workflow, register it again, move the run, then let it go on. Every line Realm prints for such a run gives the commands, with the run's ID filled in.

**A run that is stuck because a handler or an adapter is missing** needs one too when you add it to `realm.yaml` after the run began. The first line is for that, the second for a name written wrongly in the workflow:

```text
If realm.yaml doesn't have 'bank' yet: add it, then realm run move b18c94e5-ecb6-485d-a869-f55fc9069dd4 --force and realm run advance b18c94e5-ecb6-485d-a869-f55fc9069dd4
If the workflow names the wrong handler: correct it, register it again, then realm run move b18c94e5-ecb6-485d-a869-f55fc9069dd4 --force and realm run advance b18c94e5-ecb6-485d-a869-f55fc9069dd4
```

For every option and every reason a run does not fit, see [`realm run move`](../reference/cli/realm-run-acting.md#move).

## No longer wanted

To end an open run by hand:

```bash
realm run abandon <run-id> --reason "docs test"
```

It prints:

```text
Run '566ba1b6-8e67-4255-9fd9-ed9b270b452d' abandoned (phase: 'abandoned'). Reason: docs test.
…
abandon is a kill — declared finalizers (if any) did NOT run and will not for this run. …
```

Two things to know before you abandon:

- **Cleanup steps do not run.** A workflow's finalizers are skipped.
- **A run waiting at a gate cannot be abandoned.** Answer the gate first.

A run that has already finished is left alone:

```text
Run '0fdae340-…' is already terminal (failed); cannot abandon a finished run.
```

To abandon every open run that has been idle for a while, preview first:

```bash
realm run cleanup --older-than 7d --dry-run
```

It prints:

```text
Would mark 1 run(s) as abandoned.
  • 79b5ba95-7bc1-4779-ab12-2e653139eb29
abandon is a kill — declared finalizers (if any) did NOT run and will not for this run. …
```

Without `--dry-run`, the same command abandons them. It leaves runs that are waiting at a gate.

## Keep the store tidy

Run records stay on disk until you remove them. `realm db backup <path>` copies the whole store — every run, the registered workflows, replays, failed attempts, trace buffers and `realm listen`'s duplicate-webhook marks — to a new file outside the home and checks the copy; `realm run export` writes one run. See [`realm db`](../reference/cli/realm-db.md#backup).

### Keep a copy first

`realm run export` writes everything Realm holds about a run to one file:

```bash
realm run export <run-id> --out ./run-44df45a3.json
```

It prints:

```text
Exported run '44df45a3-630d-4679-961e-4cc1616307b4' to './run-44df45a3.json' (5.8 KB).
  phase: failed, attempts: 2, WAL steps: 0, sealed artifacts: 0
```

### Delete finished runs

`realm run purge` deletes finished runs for good. It only reports what it would delete, unless you add `--force`:

```bash
realm run purge --older-than 30d
```

It prints:

```text
6 run(s) WOULD be purged (21.3 KB to free):
  • 0fdae340-a7e5-4ff5-b83f-9fb6086a53be  (failed, 3.6 KB)
  …

3 of 6 selected run(s) are resumable via 'realm run resume' — purging would destroy that path permanently.
Re-run with --force to actually delete.
```

Read the list, then run it again with `--force`:

```text
Purged 6/6 run(s) (21.3 KB freed, store-reported; realm.db shrank by 20.0 KB). 0 already gone, 0 blocked, 0 failed.
Copies of the deleted runs in backups made before this purge are not touched.
3 of 6 selected run(s) were resumable via 'realm run resume' — purging has destroyed that path for them.
```

Purge never touches a run that is still open. To purge one run, give its ID in place of `--older-than`.

### Clear what workflows have saved

A run's deletion leaves what its steps saved with [`remember`](../reference/workflow/step-fields.md#what-a-step-remembers-for-later-runs). `realm memory list` counts it per workflow, and `realm memory purge` deletes it. Like `realm run purge`, it only says what it would delete, unless you add `--force`. Realm runs neither by itself. A nightly clean-up, as two lines of a crontab:

```text
0 3 * * *   realm run purge --older-than 30d --force
30 3 * * *  realm memory purge --expired --force
```

The second line deletes only entries past the keep time their workflow asked for. See [`realm memory`](../reference/cli/realm-memory.md). Added after version 0.50.0.

## What the output hides

A run's record keeps every value as it was given, except what `realm agent` records of what it sent the model (its drive failures and its tools' errors), which is kept as the model saw it, and the error of a project that failed to load, which is masked where it is caught. A message about the text of your own deployment manifest, such as a malformed `${secret:…}` reference, is masked wherever it is printed, so on your own terminal it shows as you typed it. What Realm prints hides secrets, depending on who reads it (added after version 0.47.1):

| Where it is shown                                             | What is hidden                                                                                                                                                                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Your terminal                                                 | The secrets a deployment manifest declares.                                                                                                                                                                              |
| Output sent to a file or a pipe, such as a CI log             | The declared secrets, every environment value of 8 or more characters (your home folder and user name included, when they are 8 or more characters long), and the value after a credential's name, such as `password=…`. |
| `realm listen`'s log, `realm agent --log-mode` and Slack      | The same as a log. A run's values also print as their type and size, such as `‹string, 42 characters›`.                                                                                                                  |
| An agent: MCP replies, and what `realm agent` sends the model | The same as a log.                                                                                                                                                                                                       |
| The file `realm run export` writes                            | The same as a log, except that your home folder and user name are shown.                                                                                                                                                 |

A gate's question hides only the declared secrets, wherever it is shown, except a failure's message the question reads through `$settlement.<step>.message`, in which every secret Realm knows of was hidden when the question opened; when a `realm` command other than `realm mcp` and `realm serve` opened the question, your home folder and user name were not among them (added after version 0.50.0). When Realm cannot read a run's declared secrets — the deployment manifest the run's record names cannot be read, or it changed or is gone since the run recorded it — it withholds the run's values. `realm run inspect`, `realm run attempts` and every MCP reply about the run print each stored value as its type and size, and the question as `withheld (declared values could not be read)` or `withheld (declared values changed)`. Ids, step names, phases and the commands Realm prints still show. Give `inspect` or `attempts` `--accept-partial-disclosure` to print the values masked with what is known; `realm run export` needs it to write the file. `inspect`'s first line and `export`'s last line say so; `inspect`'s receipt says so in its question clause when a question was shown. A run whose workflow names no manifest is not withheld (added after version 0.47.1).

Each run a `realm listen` drive or `realm agent --log-mode` drives ends with one `Disclosure:` line that counts what was hidden and how many values were printed as their type and size, also when the drive ends in an error. To show an environment variable's value, name it in `REALM_NOT_SECRET` or in a manifest's `disclosure.not_secret` (see [Environment variables and files](../reference/environment-and-files.md)).

When the output goes to a file or a pipe, what a program started by a step's handler writes there is hidden as the handler's own prints are — under `realm agent`, `realm run drain`, `realm run advance`, `realm run respond` and `realm workflow run`. After the command's work ends, the log keeps what reached it within five seconds; a program the command did not wait for that still holds the output open then is stopped, and Realm says so on its error output.

When the program reading a piped output falls behind, the command waits for it instead of dropping what it wrote. Ctrl-C on a terminal pipeline still ends it, because it reaches the reader too; a stop signal sent to the command alone takes effect once the reader reads again or goes away — the command may have finished by then — and `kill -KILL` ends it at once. One case is not covered: a program a handler started that writes to the same output and is still running when the command ends can still cost the command's last lines. (`realm mcp`, whose output is its client's channel, is the one command that does not wait; the five seconds above concern a program the command did not wait for, not the command's own output.)

Output that is piped or redirected reads as a log, so to see the full values, run the command on a terminal. A variable whose value is the working folder is not treated as a secret: npm's `INIT_CWD` and `npm_config_local_prefix` under `npx`, and a CI runner's workspace variable (`GITHUB_WORKSPACE`, `CI_PROJECT_DIR`) when the job runs in that folder. A variable that names a different folder still is, so paths under it read `[REDACTED]/…` in the log, and in the export file when the folder is not under your home folder, until you name the variable in `REALM_NOT_SECRET`. The home folder stays hidden in a log, so a path under it reads `[REDACTED]/…` for the home folder's part only. For a `realm mcp` that an MCP client starts, set `REALM_NOT_SECRET` in that client's settings for the server (its `env` block): the client starts the server with its own environment. The program label `user@host` that names who took a step is attribution, shown whole everywhere, as are a run's phase and the commands Realm prints; a secret whose value is your user name shows inside the label. A declared secret or an environment value printed in pieces, or relayed from a child program chunk by chunk, is hidden as one (unless another hidden value inside it ends before the pieces split): a log keeps back the unfinished end of a line for up to 200 ms, or until the next piece arrives; a line written to the other stream in the meantime comes first in a combined log.

## A command that doesn't end

Up to version 0.52.0, on Node 24, a `realm` command could do its work, print its last line and then never end. It is [a bug in Node](https://github.com/nodejs/node/issues/64274), and later versions of Realm avoid it. The sign: the last line is there, and minutes later the program still is, using no processor time.

1. Stop it once, with `kill <pid>` or Ctrl+C, and wait fifteen seconds. For `realm agent` in a nightly job, whose output goes to a file or to another program, this is enough.
2. Only if it's still there, use `kill -9 <pid>`. At a terminal you need this, and for most other commands too. Don't begin with it: with its output in a file, `realm agent` is two programs, and the second one would stay.
3. Look at the run with `realm run inspect <run-id>` before you start the work again. The job counts as failed, but the run has usually ended: started again, the refunds would be paid a second time.

Then upgrade Realm.

## Two rarer cases

- **A step was started and never finished**, for example because the process running it was killed. `realm run reclaim <run-id>` lists such steps, each with what holds for it and the command that makes it runnable again. The step's work may then happen twice, so read what it lists first. For a step `realm agent` was driving, `realm run inspect <run-id>` shows [which tools it had called](../reference/cli/realm-run-reading.md#a-try-that-is-not-on-the-record) (added after version 0.51.0).
- **A run ended but its cleanup steps did not finish.** `realm run drain <run-id>` reports them, and with `--force` runs them.

## If you see something else

- **`Run not found: <id>`** No run has that ID in this store. Check the ID with `realm run list`.

## See also

- [`realm run` commands that read](../reference/cli/realm-run-reading.md)
- [`realm run` commands that act](../reference/cli/realm-run-acting.md)
- [Run state and health findings](../reference/mcp/run-state-and-health.md) lists everything `Run Health` can report.
