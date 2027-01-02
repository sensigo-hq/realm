# Answer gates from Slack

<!-- description: Make realm agent post each human gate to a Slack channel and take the answer from a reply in the thread, so a person approves or rejects from Slack. -->

This guide makes `realm agent` post each human gate to a Slack channel and take the answer from a reply in the thread. At the end, a person approves or rejects from Slack and the run carries on within a second or two.

## Before you start

You need:

- a workflow with a human gate, driven by `realm agent`. See [Add a human gate](human-gates.md);
- a Slack workspace where you may create an app.

## How it works

When a gate opens, `realm agent` posts a message to a channel through a Slack app you own, and opens a connection to Slack to listen for replies in that message's thread. This connection is Slack's Socket Mode: it goes out from your machine, so you need no public address. When someone replies with one of the gate's choices, Realm records the answer and the run continues.

## 1. Create the Slack app

Go to [api.slack.com/apps](https://api.slack.com/apps) and create an app in your workspace. Give it four settings:

| Where in the app's settings                   | Setting                             |
| --------------------------------------------- | ----------------------------------- |
| OAuth & Permissions → Bot Token Scopes        | `chat:write` and `channels:history` |
| Socket Mode                                   | Enable Socket Mode: on              |
| Event Subscriptions                           | Enable Events: on                   |
| Event Subscriptions → Subscribe to bot events | `message.channels`                  |

The last two are easy to miss. Without the event subscription, Slack never tells Realm about a reply, and the gate stays open.

Then install the app to the workspace, and add it to the channel where gates should appear.

## 2. Collect three values

- The **bot token**, from OAuth & Permissions. It starts with `xoxb-`.
- An **app-level token**, from Basic Information → App-Level Tokens. Socket Mode uses it to open the connection. It starts with `xapp-`.
- The **channel ID**, from the channel's details in Slack. It looks like `C08V0S1ABCD`.

Put them in a file named `.env` in your project's top folder: the nearest folder at or above your workflow that holds a `package.json` or a `.git`. A workflow with neither above it is its own project, so there `.env` goes beside it. Realm reads these three wherever you start it, because `realm.yaml` names them (next section). Keep this file out of version control.

```text
SLACK_BOT_TOKEN=xoxb-your-bot-token
SLACK_APP_TOKEN=xapp-your-app-token
SLACK_CHANNEL_ID=C08V0S1ABCD
```

## 3. Tell Realm about Slack

Create `realm.yaml` in that same folder, or add this block to it:

```yaml
version: 1
notifiers:
  slack_gate:
    type: slack
    config:
      bot_token: '${secret:SLACK_BOT_TOKEN}'
      channel_id: '${secret:SLACK_CHANNEL_ID}'
      app_token: '${secret:SLACK_APP_TOKEN}'
```

`${secret:NAME}` is replaced with the value from `.env`. Realm reads Slack settings only from this block. Setting `SLACK_…` variables in your shell has no effect.

## 4. Run to the gate

This guide uses a workflow with one gate:

```yaml
id: slack-test
name: Slack gate test
version: 1

steps:
  review:
    description: A person decides from Slack whether the message goes out.
    execution: auto
    trust: human_confirmed
    gate:
      choices: [send, discard]
      message: |
        Realm docs test. Reply in this thread with one word: send or discard.
      resolution_messages:
        send: 'Recorded: send.'
        discard: 'Recorded: discard.'

  send:
    description: Send the message.
    execution: auto
    depends_on: [review]
    when: "review.choice == 'send'"
```

Start it with `realm agent`. Use `--register`, so that the gate can also be answered from the command line:

```bash
realm agent --workflow ./ --register
```

This workflow's steps call no model, so `realm agent` needs no model provider key and no `--model`. Up to version 0.51.0 it needs both: set `ANTHROPIC_API_KEY` and add `--provider anthropic --model claude-sonnet-5-5`, or, with an OpenAI key, `--provider openai --model <a model from OpenAI's list>` ([OpenAI's models](https://developers.openai.com/api/docs/models)). Version 0.45.0 has a default model, so `--model` can be left out there.

It prints:

```text
Realm Agent — Slack gate test v1
Run ID: 71b0ed55-f198-41b1-a6e2-e9234b1fab1c

→ [auto] review

⏸  Gate: review | ID: cc12fb7f-4157-4502-b41b-e07e2582f919

   Realm docs test. Reply in this thread with one word: send or discard.

   (no output)

   Waiting for approval...
  ℹ  Socket Mode connected.
```

The `Caching:` line says that no request asks to be cached: this workflow has no agent step (the line was added after version 0.47.0; see [`realm agent`](../reference/cli/realm-agent.md#what-it-prints)).

Under the question, the terminal shows the step's output; `review` has none, so it says `(no output)`.

Notice `Socket Mode connected`. Realm is now listening. In Slack, the channel shows a message headed "Workflow gate waiting for approval". It has four parts: the gate's name (and its `owner`, when set); your gate message, with the step's output below it when room is left; how to answer; and, when the message was cut to fit, the command that shows the step's whole output. How to answer is one `realm run respond` command; when Realm listens in the thread (`app_token`, or `signing_secret` and `events_port`), the post says `Reply in this thread with` and the choices first, unless no one the question names is a Slack member ID: then it says `Replies in this thread are not counted`. A long message takes several Slack blocks, shown open. In Slack, the step's output shows only as types and lengths (`‹string, 2000 characters›`), so put what the person must read in `gate.message`.

Text from the workflow and the agent is shown as written: `<`, `>` and `&` do not become Slack markup. An `owner` written as a Slack mention still pings: a person (`<@U024BE7LH>`, or `<@W…>` on Enterprise Grid), a user group (`<!subteam^SAZ94GDB8>`), or `<!here>`, `<!channel>` and `<!everyone>`. A bare member ID such as `U024BE7LH` is shown as a mention too. Any other `owner`, such as `@ana`, is shown as written and matches no reply. To find a person's member ID, open their full profile in Slack, choose **More**, then **Copy member ID**.

## 5. Answer in the thread

In Slack, open the message's thread and reply with one of the choices:

```text
send
```

Realm replies in the thread that the choice is recorded, with the line you set in `resolution_messages` below it:

```text
✅ Gate resolved: `send`, by U0ALICE (as Slack reports it)
Recorded: send.
```

`U0ALICE` is the member ID of the account that replied, as Slack reports it; Realm does not verify it. The question post's closing line names it the same way. When the answer ends the run, the reply says ``✅ Gate resolved: `send`, by U0ALICE (as Slack reports it). The run has ended.`` instead, and the run's ending is printed where `realm agent` runs.

While `realm agent` is still listening to the thread, a reply that is not recorded gets one post saying so, and why. It stops listening when the question closes: as soon as it has posted its confirmation when the answer came in this thread, and within a few seconds when the question was closed some other way, such as an answer from a terminal. A reply after that gets no answer; the thread already says how the question closed. When another answer was recorded first, it names that answer: its choice, the name as stated and the account Slack reported (each left out when the record has none), where it came from and when, in UTC to the second. For example, after someone answered from a terminal:

```text
Not recorded: your choice 'discard'. The question on step 'review' was already answered — send, by "alice" (as stated), from a terminal, at 2026-11-12T10:02:14Z.
```

A reply with the choice already recorded gets `Not recorded: the question on step 'review' already had this answer — …` in the same words, never `✅ Gate resolved`. A reply after the question's time limit reads `Not recorded: the question on step 'review' reached its time limit at 2026-11-12T10:11:18Z, and the run took the default discard. The run goes on.`, or ends `…, and the run ended as aborted.` when the time limit ended the run. When the run stopped before the reply arrived, it reads `Not recorded: this run stopped before your reply arrived.` None of these asks you to try again: ``⚠️ Couldn't record your response (`<code>`). Try again.`` is only for a failure a retry can fix, such as a busy store. Added after version 0.49.0.

When the question closes while `realm agent` attends it, Realm also edits its question post: the post keeps the gate and the question, and the part that said how to answer becomes the closing line, such as `This question is closed: it was answered — send, by "alice" (as stated), from a terminal, at 2026-11-12T10:02:14Z.` The edit needs no new permission: `chat:write` covers it. With only `webhook_url`, Slack gives back no address for the post, so it is not edited; the channel gets the closing line. Added after version 0.49.0.

If `realm agent` stops while a question is open and is started again for the same run, with the same Slack settings, while it is still open, it does not post the question again: it uses the same post, and listens on its thread when a listener is set. It prints `ℹ  This question is already in Slack, posted by a realm agent that has stopped; listening on that thread.` (with no listener, `…; using that post again.`). It finds the post through a small file in `~/.realm/slack-posts/`, one per open question, which it deletes when the question closes. A second `realm agent` started while the first is still running posts its own question. So does a restarted one when another program now has the process number the stopped agent had, as can happen after the computer restarts: Realm takes the stopped agent for one still running, and the old post and its file stay as they were. A question that closes while no `realm agent` attends it (answered, or out of time, while `realm agent` was stopped, even if a restarted agent then carries the time limit out) keeps its post as it was, and its file stays. Added after version 0.49.0.

In the terminal, the run carries on:

```text
→ [auto] send
  ✓ → completed

Run complete: 71b0ed55-f198-41b1-a6e2-e9234b1fab1c
```

Three rules about replies:

- **The reply must come from an account the question names**, when it names any (see [`owner` and `answerers`](../reference/workflow/gates.md#owner)). Anyone else who replies with a choice gets a private note, and their reply changes nothing.
- **The reply must be in the thread.** A new message in the channel is ignored.
- **The reply must be exactly one of the choices.** Capital letters do not matter, so `Send` works. `yes` or `looks good, send it` do not. For a reply that matches no choice, from someone who may answer, Realm answers in the thread with `Please reply with one of: send, discard`, at most twice.

## What is recorded

The run record keeps the choice and the account that replied, as Slack reports it. When a question names no one, the project's `answerers` ([`notifiers.slack_gate.config.answerers`](../reference/deployment-manifest.md)) can answer it, or without them anyone who can post in the channel, so post such gates to a channel whose members you trust to decide. `realm run inspect` and the thread's receipt name that account, as Slack reports it.

## Reminders

If nobody answers, Realm posts a reminder in the thread and an escalation, counted from when the question was posted (the reminders of a gate's own `reminder_seconds` count from when the gate opened): after 10 and 30 minutes by default. A `realm agent` started again that uses the stopped agent's question post keeps counting from the original post. Change either under the same `config` block, in milliseconds:

```yaml
reminder_interval_ms: 300000
escalation_threshold_ms: 900000
```

These timers live in the `realm agent` process. If that process stops, the reminders stop, unless `realm listen --send-reminders` runs on the same machine, with the same home folder (`HOME`), and mounts the workflow (one with a `trigger:` block): it then posts them in the question's thread, saying that Realm is not reading replies there (see [`realm listen`](../reference/cli/realm-listen.md#--send-reminders)). Added after version 0.49.0.

When the computer sleeps while a question is open, the last reminder that came due during the sleep is posted within a minute of waking, once, with the time the question has really been open (a reminder at most a minute late reads as if it had been posted on time); the ones that came due in between are not posted, and the later ones stay on their planned times. The escalation, if it came due, is posted too, as its own line; when the gate names no `owner` and the reminder and the escalation would read the same, only the first of them is posted. A `realm agent` started again does not post, at once, a reminder or an escalation when the other one was posted no earlier than a minute before the due one's time. A reminder that comes due while the computer is awake is posted at its time. If the time limit of a question that closes at its limit (`on_expiry`) has passed by the time a reminder would be posted (up to a minute after waking), no plain reminder and no escalation are posted: the question's closing line is, and so is the reminder that says the time ran out, if its own time has come by then. A question with no `on_expiry` is still open after its time limit, so its reminders follow the rules above. (`timeout_seconds`, `on_expiry` and `owner` are set on the gate: see [Gates](../reference/workflow/gates.md).) Added after version 0.49.0.

A reminder reads ``⏰ gate `review` has been open for 12m (since 2026-10-27T10:00:00Z). Please respond.``; the escalation is the same line with the gate's `owner` first. When Realm is not reading replies in the thread, the reminder and the escalation say so instead and give the command: ``⏰ gate `review` has been open for 12m (since 2026-10-27T10:00:00Z). Realm is not reading replies in this thread right now — to respond, open a terminal and run:``, then the `realm run respond` command. When the gate has a time limit, the last reminder says the question expired and what happens next, such as ``⏰ gate `review` expired 42s ago (2026-10-27T10:11:18Z) — its default choice will be recorded.`` Durations read like `1h 5m`, `12m` or `42s`, with the instant beside them in UTC; a reminder more than a minute late is counted to the moment it is posted. Added after version 0.49.0. When the question closes without an answer in the thread, Realm says so there: `This question is closed: its time ran out.`, `This question is closed: the run stopped.` or `This question is closed: it was answered — send, by "alice" (as stated), from a terminal, at 2026-11-12T10:02:14Z.` (the name is left out when that answer names nobody; version 0.49.0 said ``it was answered elsewhere as `send` ``) With only `webhook_url`, the post names the gate and the run first, since there is no thread.

While Realm is reading replies in the thread (a bot token with an `app_token` or a `signing_secret`), none of the lines Realm adds under the question names a command (the question's own post gives the terminal way as well). The command that carries out an expired question's `on_expiry`, `realm run drain --expired`, is printed where `realm agent` runs when it attends the thread with a bot token; with only `webhook_url`, nothing in `realm agent` carries the expiry out or prints it (#882).

`realm agent` records its reminders and the escalation in the store's outbound ledger, beside the run; nothing is written to the run. Before it posts one, it leases it there; once Slack took it, it marks it sent. So when two `realm agent`s attend one question, each reminder is posted once, and an agent started again does not post a reminder that was already sent. A post Slack did not take is tried once more about two minutes later, unless Slack refused it because the channel is gone or archived. When the store cannot record a reminder that is due, `realm agent` posts it anyway and says so once; a catch-up or a retry is not posted then. A `realm agent` started again while a question is open, which uses the stopped agent's question post, posts at once the latest reminder that came due, if it was not sent yet, with the time the question has really been open; the ones before it are not posted. It does so for every gate, the reminder of a gate with no `reminder_seconds` and the escalation too, never for the reminder that says the time ran out. `realm run inspect` and `realm run list` show what was recorded (see [Reading runs](../reference/cli/realm-run-reading.md)). Added after version 0.49.0.

## The command line still works

Every Slack gate can also be answered with `realm run respond`. `realm agent` notices the answer and carries on, whichever way it arrived.

## Other ways to connect

- **Post only.** Leave out `app_token`. Realm posts the gate to Slack with the `realm run respond` command, prints that no listener is configured and the same command on its terminal: the answer has to come from `realm run respond`. With only `webhook_url` set, Realm posts through a Slack incoming webhook in the same one-way manner.
- **Events API.** Set `signing_secret` and `events_port` in place of `app_token`. Slack then sends replies to an address you expose, and Realm checks each request's signature. Use this only if you cannot use Socket Mode. `app_token` and `signing_secret` cannot be set together.

## If you see something else

- **`Error: realm agent requires an LLM API key. Set OPENAI_API_KEY or ANTHROPIC_API_KEY. Nothing was started.`** Up to version 0.51.0, `realm agent` needs a model provider key to start, even for a workflow whose steps need no model; later versions start this one without it. Set one of the two variables.
- **`Error: --model is required: realm has no default model. ANTHROPIC_API_KEY is set, so the provider is Anthropic; name one of its models (Anthropic lists them at https://platform.claude.com/docs/en/models/overview). Nothing was started.`** Up to version 0.51.0, `realm agent` needs `--model` to start, even for a workflow whose steps need no model; later versions start this one without it. Add `--model` with a model the provider lists. The message names the provider Realm chose; it reads differently when another key is set or `--provider` is given. Version 0.45.0 does not print it: it has a default model.
- **`Workflow 'slack-test' is not registered in this workflow store, and the store does not know the file it came from, so no path to it is recorded.`** You answered with `realm run respond`, but version 0.51.0 or an earlier one started the workflow from a file, and it was never registered. Run `realm workflow register ./`, then answer again. A run started by a later version keeps the file's text, and can be answered without registering.
- **`⚠  Slack did not answer within 30 s`** or **`⚠  Slack refused the post: invalid_blocks`.** Realm waits up to 30 seconds for each call to Slack and reads Slack's answer; after the colon is Slack's reason. When the gate's message could not be posted, Realm prints the commands to answer on the terminal, one `realm run respond` per choice, and the gate waits for one of them. No reminders are posted, since there is no thread.
- **`⚠  Slack asked to wait 2 s before the post; retrying once`.** Slack limited the rate of posts. When the wait it asks for is 30 seconds or less, Realm waits and tries once more; otherwise the post is refused with `ratelimited`.
- **`⚠  Slack thread post not delivered within 2 s; the question is closed`.** A reply in the thread did not reach Slack within 2 seconds of the question closing, so Realm went on without it.
- **`⚠  Slack question post not updated to say the question closed — Slack refused the post: message_not_found`.** Realm could not edit its question post when the question closed; after the dash is Slack's reason. `message_not_found`: the post was deleted. `cant_update_message`: another Slack app posted it. The question is closed either way; only the post still reads as open. Added after version 0.49.0.
- **`⚠  Slack question post not updated within 2 s; the question is closed`.** The edit did not reach Slack within 2 seconds of the question closing, so Realm went on without it. Added after version 0.49.0.
- **The gate message appears in Slack, but a reply does nothing.** Check that the reply is in the thread, that it is exactly one of the choices, that it comes from an account the question names (when it names any), and that the app's Event Subscriptions include `message.channels`.

## See also

- [Deployment manifest (`realm.yaml`)](../reference/deployment-manifest.md) lists every `slack_gate` setting.
- [Gates reference](../reference/workflow/gates.md) covers reminders written into the workflow itself.
- [Human gates and trust levels](../concepts/gates-and-trust.md) explains who can answer a gate.
